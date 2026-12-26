import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { subscriptionId } from "@/billing/razorpay";
import { sync } from "@/billing/subscription";
import { bytesOf } from "@/lib/body";
import { env } from "@/lib/env";
import { logError } from "@/lib/log";

/** All that is read of an event: when it was, and which subscription to ask about. */
const Event = z.object({
  /** Seconds since 1970. */
  created_at: z.number(),
  payload: z.object({
    subscription: z.object({
      entity: z.object({ id: z.string().regex(subscriptionId) }),
    }),
  }),
});
const MOST_BYTES = 65_536;
/** In seconds. Razorpay repeats an event for 24 hours, and clocks differ. */
const OLDEST = 25 * 3_600;
const AHEAD = 5 * 60;

function isSigned(body: Buffer, signature: string, secret: string) {
  const right = Buffer.from(
    createHmac("sha256", secret).update(body).digest("hex"),
  );
  const given = Buffer.from(signature);
  return given.length === right.length && timingSafeEqual(given, right);
}

/** The subscription a signed body names, or null for one of another form or time. */
function named(body: Buffer): string | null {
  let sent: unknown;
  try {
    sent = JSON.parse(body.toString());
  } catch {
    return null;
  }
  const { data } = Event.safeParse(sent);
  if (!data) return null;
  const age = Date.now() / 1_000 - data.created_at;
  return age > OLDEST || age < -AHEAD
    ? null
    : data.payload.subscription.entity.id;
}

const where = "POST /api/billing/razorpay";
const no = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

/**
 * Razorpay knocks when a subscription changes. Its events come twice, late and
 * out of order, so nothing in one is believed: it only says which subscription
 * to ask Razorpay about. The same answer for one we do not have.
 */
export async function POST(req: Request): Promise<Response> {
  // Where it is set, so are the keys and the plan.
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return no(404, "not_found");
  const body = await bytesOf(req, MOST_BYTES);
  if (body === "too_large")
    return no(400, "bad_request", { Connection: "close" });
  if (
    body === "broken" ||
    !isSigned(body, req.headers.get("x-razorpay-signature") ?? "", secret)
  )
    return no(400, "bad_request");
  const id = named(body);
  if (!id) {
    // Razorpay itself sent it, so its form has changed or a clock is wrong.
    const why = "a signed event was refused, for its form or its time";
    logError(where, new Error(why));
    return no(400, "bad_request");
  }
  try {
    await sync(id);
  } catch (e) {
    // Razorpay is down, or our database: it knocks again later.
    logError(where, e);
    return no(503, "try_again");
  }
  return Response.json({ ok: true });
}
