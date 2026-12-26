import { z } from "zod";
import { type Env, env, isTestKey } from "@/lib/env";

/** A subscription as Razorpay has it now. Nothing else it says is kept. */
export type Remote = {
  id: string;
  /** Razorpay's own word. A new one may appear, so it is not a list. */
  status: string;
  /** The end of the month that is paid. Null until the first payment. */
  currentEnd: Date | null;
  /** Razorpay's page to pay on. */
  url: string;
  /** What the plan costs a month. */
  paise: number;
};

/** No answer in 8 seconds, or a 5xx: nobody knows what Razorpay did. */
export class BillingDown extends Error {}

/** Razorpay understood and said no. */
class Refused extends Error {
  constructor(readonly status: number) {
    super(`Razorpay refused: ${status}`);
  }
}

const planShape = z.object({ item: z.object({ amount: z.number().int() }) });
const subscriptionShape = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  // Seconds since 1970.
  current_end: z.number().int().positive().nullable(),
  short_url: z.string(),
  plan_id: z.string().min(1),
  plan: planShape.optional(),
});
const read = <T>(shape: z.ZodType<T>, answer: unknown): T => {
  const result = shape.safeParse(answer);
  if (!result.success)
    throw new Error("Razorpay sent an answer of another form");
  return result.data;
};

type Settings = Partial<
  Pick<
    Env,
    | "RAZORPAY_KEY_ID"
    | "RAZORPAY_KEY_SECRET"
    | "RAZORPAY_WEBHOOK_SECRET"
    | "RAZORPAY_TEAM_PLAN"
    | "RAZORPAY_API"
  >
>;
type Ask = (path: string, body?: object) => Promise<unknown>;

/** The calls with these settings. Exported for the tests: the app uses `billing`. */
export function billingWith(settings: Settings) {
  const {
    RAZORPAY_KEY_ID: keyId,
    RAZORPAY_KEY_SECRET: keySecret,
    RAZORPAY_TEAM_PLAN: teamPlan,
    RAZORPAY_API: standIn,
  } = settings;
  const ready = Boolean(
    keyId && keySecret && teamPlan && settings.RAZORPAY_WEBHOOK_SECRET,
  );

  /** One call of ours, which may ask Razorpay more than once, in 8 seconds together. */
  const asking = (): Ask => {
    if (!keyId || !ready) throw new Error("Razorpay is not set up");
    if (!isTestKey(keyId)) throw new Error("RAZORPAY_KEY_ID is not a test key");
    const signal = AbortSignal.timeout(8_000);
    return async (path, body) => {
      let res: Response;
      let text: string;
      try {
        res = await fetch(
          `${standIn ?? "https://api.razorpay.com"}/v1${path}`,
          {
            method: body ? "POST" : "GET",
            headers: {
              authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
              "content-type": "application/json",
            },
            body: body && JSON.stringify(body),
            cache: "no-store",
            signal,
          },
        );
        text = await res.text();
      } catch {
        throw new BillingDown("Razorpay did not answer");
      }
      // No error says what the answer was: it may name a person.
      if (res.status >= 500)
        throw new BillingDown(`Razorpay is down: ${res.status}`);
      if (!res.ok) throw new Refused(res.status);
      try {
        return JSON.parse(text);
      } catch {
        // Its own error quotes the beginning of the text.
        throw new Error("Razorpay sent no JSON");
      }
    };
  };

  const remote = async (ask: Ask, answer: unknown): Promise<Remote> => {
    const s = read(subscriptionShape, answer);
    // The page makes a link of it.
    if (
      !s.short_url.startsWith("https://rzp.io/") &&
      !(standIn && s.short_url.startsWith(`${standIn}/`))
    )
      throw new Error("Razorpay sent a link to another host");
    // A new subscription comes with its plan. Razorpay's documents show the
    // other answers with the plan's id alone.
    const plan =
      s.plan ??
      read(planShape, await ask(`/plans/${encodeURIComponent(s.plan_id)}`));
    return {
      id: s.id,
      status: s.status,
      currentEnd: s.current_end === null ? null : new Date(s.current_end * 1e3),
      url: s.short_url,
      paise: plan.item.amount,
    };
  };
  const pathOf = (id: string) => `/subscriptions/${encodeURIComponent(id)}`;

  return {
    /** Whether plans can be changed on this copy of Shepley. */
    ready,

    /** Starts a subscription to Team. It is nothing until somebody pays at its url. */
    async create(): Promise<Remote> {
      const ask = asking();
      return remote(
        ask,
        await ask("/subscriptions", {
          plan_id: teamPlan,
          total_count: 120, // months: Razorpay wants a number
          customer_notify: 0,
        }),
      );
    },

    async read(id: string): Promise<Remote> {
      const ask = asking();
      return remote(ask, await ask(pathOf(id)));
    },

    /**
     * "at_end" leaves it active until the paid month is over, and nothing in
     * any answer says that it will end. One that has ended gives its state.
     */
    async cancel(id: string, when: "now" | "at_end"): Promise<Remote> {
      const ask = asking();
      try {
        return await remote(
          ask,
          await ask(`${pathOf(id)}/cancel`, {
            cancel_at_cycle_end: when === "at_end" ? 1 : 0,
          }),
        );
      } catch (error) {
        if (!(error instanceof Refused && error.status === 400)) throw error;
        const now = await remote(ask, await ask(pathOf(id)));
        if (["cancelled", "completed", "expired"].includes(now.status))
          return now;
        throw error;
      }
    },
  };
}

export const billing = billingWith(env);
