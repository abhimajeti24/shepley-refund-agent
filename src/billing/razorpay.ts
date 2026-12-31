import { z } from "zod";
import { type Env, env, isLiveKey, isTestKey } from "@/lib/env";

/** A subscription as Razorpay has it now. Nothing else it says is kept. */
export type Remote = {
  id: string;
  /** Razorpay's own word. A new one may appear, so it is not a list. */
  status: string;
  /**
   * The end of the month that was paid. Null until the first payment. One that
   * was cancelled may keep it in the future: only the status says what holds.
   */
  currentEnd: Date | null;
  /** Razorpay's page to pay on. */
  url: string;
  /**
   * What the plan costs a month, or null where the answer does not say, and for
   * a plan that is not in rupees or not charged each month: somebody made it by
   * hand. Only the answers to `create` and `cancel` carry the plan, never one to
   * `read`.
   */
  paise: number | null;
};

/**
 * Nobody knows what holds at Razorpay: no answer in 8 seconds, or one that is
 * neither a subscription nor a clear no. The message says which, and nothing
 * of what was in it.
 */
export class BillingDown extends Error {}

/** Razorpay understood and said no: a 400, also for an id it has not, or a 404. */
export class Refused extends Error {
  constructor(readonly status: number) {
    super(`Razorpay refused: ${status}`);
  }
}

/** Razorpay never takes one of these back. The index in the schema has them too. */
export const ENDED = ["cancelled", "completed", "expired"];

/** The form of Razorpay's ids: what is of another reaches no database and no address. */
export const subscriptionId = /^sub_\w+$/;
const shape = z.object({
  id: z.string().regex(subscriptionId),
  status: z.string().min(1),
  // Seconds since 1970.
  current_end: z.number().int().positive().nullable(),
  short_url: z.string(),
  plan: z
    .object({
      item: z.object({
        amount: z.number().int(),
        currency: z.string().optional(),
      }),
      period: z.string().optional(),
      interval: z.number().optional(),
    })
    .optional(),
});

type Settings = Partial<
  Pick<
    Env,
    | "RAZORPAY_KEY_ID"
    | "RAZORPAY_KEY_SECRET"
    | "RAZORPAY_WEBHOOK_SECRET"
    | "RAZORPAY_TEAM_PLAN"
    | "RAZORPAY_API"
    | "VERCEL_ENV"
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
    // `loadEnv` refuses these too. This lock does not rest on that one.
    const onLiveSite = settings.VERCEL_ENV === "production";
    if (!isTestKey(keyId) && !(isLiveKey(keyId) && onLiveSite))
      throw new Error("RAZORPAY_KEY_ID is not a key for this copy of Shepley");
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
            redirect: "error",
            signal,
          },
        );
        text = await res.text();
      } catch {
        throw new BillingDown(
          signal.aborted
            ? "Razorpay did not answer in 8 seconds"
            : "The connection to Razorpay failed",
        );
      }
      if (res.status === 400 || res.status === 404)
        throw new Refused(res.status);
      if (!res.ok) throw new BillingDown(`Razorpay answered ${res.status}`);
      try {
        return JSON.parse(text);
      } catch {
        // Its own error quotes the beginning of the text, which may name a person.
        throw new BillingDown("Razorpay sent no JSON");
      }
    };
  };

  const remote = (answer: unknown): Remote => {
    const { success, data: s } = shape.safeParse(answer);
    if (!success)
      throw new BillingDown("Razorpay sent an answer of another form");
    // The page makes a link of it.
    if (
      !s.short_url.startsWith("https://rzp.io/") &&
      !(standIn && s.short_url.startsWith(`${standIn}/`))
    )
      throw new BillingDown("Razorpay sent a link to another host");
    const { item, period, interval } = s.plan ?? {};
    const eachMonth =
      item?.currency === "INR" && period === "monthly" && interval === 1;
    return {
      id: s.id,
      status: s.status,
      currentEnd: s.current_end === null ? null : new Date(s.current_end * 1e3),
      url: s.short_url,
      paise: eachMonth ? item.amount : null,
    };
  };
  const pathOf = (id: string) => {
    if (!subscriptionId.test(id))
      throw new Error("Not the id of a subscription");
    return `/subscriptions/${id}`;
  };

  return {
    /** Whether plans can be changed on this copy of Shepley. */
    ready,

    /** Starts a subscription to Team. It is nothing until somebody pays at its url. */
    async create(): Promise<Remote> {
      return remote(
        await asking()("/subscriptions", {
          plan_id: teamPlan,
          total_count: 120, // months: Razorpay wants a number
          customer_notify: 0,
        }),
      );
    },

    async read(id: string): Promise<Remote> {
      return remote(await asking()(pathOf(id)));
    },

    /**
     * "at_end" leaves it active until the paid month is over, and nothing in
     * any answer says that it will end. It is refused where no month is paid.
     * One that has ended already gives its state.
     */
    async cancel(id: string, when: "now" | "at_end"): Promise<Remote> {
      const ask = asking();
      const path = pathOf(id);
      try {
        return remote(
          await ask(`${path}/cancel`, {
            cancel_at_cycle_end: when === "at_end" ? 1 : 0,
          }),
        );
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const now = remote(await ask(path));
        if (ENDED.includes(now.status)) return now;
        throw error;
      }
    },
  };
}

export const billing = billingWith(env);
