// Stands in for Razorpay in the browser tests: the three calls the app makes,
// answered as the real test account does, and a page to pay on. A test tells it
// what to answer at /told/ and the id. Each subscription has a state of its own,
// as the tests run side by side.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { setTimeout as pause } from "node:timers/promises";

const {
  RAZORPAY_API: origin = "",
  RAZORPAY_KEY_ID: keyId,
  RAZORPAY_KEY_SECRET: secret,
  RAZORPAY_TEAM_PLAN: planId,
} = process.env;
const key = `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`;

export type Told = {
  /** Razorpay's word for its state. */
  status: string;
  /** The end of the paid month, in seconds since 1970. */
  current_end: number | null;
  /** "breaks" gives an error, and "waits" nothing until it is told otherwise. */
  answers: "yes" | "breaks" | "waits";
  /** The next call to cancel is done, and its answer lost. */
  loses: boolean;
  /** The next call to cancel gets a no. */
  refuses: boolean;
  /** What the app asked, in order. */
  calls: string[];
};
const all = new Map<string, Told>();
const MONTH = 30 * 24 * 3_600;

/** The JSON that was sent, or nothing: a form of the page to pay on has none. */
async function sentIn(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
}

const server = createServer(async (req, res) => {
  const json = (status: number, answer: object) =>
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(answer));
  const page = (html: string) =>
    res
      .writeHead(200, { "content-type": "text/html" })
      .end(`<!doctype html><title>Pay</title>${html}`);
  const refuse = (description: string) =>
    json(400, { error: { code: "BAD_REQUEST_ERROR", description } });

  const sent = await sentIn(req);
  const [, part, ...rest] = (req.url ?? "").split("/");

  if (part === "told" || part === "pay") {
    const it = all.get(rest[0]);
    if (!it) return page("<h1>Nothing here</h1>");
    if (part === "told") return json(200, Object.assign(it, sent));
    if (it.status !== "created")
      return page("<h1>This link can't be paid any more</h1>");
    if (req.method === "GET")
      return page('<form method="post"><button>Pay</button></form>');
    it.status = "active";
    it.current_end = Math.floor(Date.now() / 1_000) + MONTH;
    return page("<h1>Payment went through</h1>");
  }
  if (part !== "v1") return page("<h1>Not Razorpay</h1>");

  if (req.headers.authorization !== key) return json(401, {});
  let [, id, what] = rest;
  /** Only the answers to create and cancel carry the plan. */
  const answer = (it: Told, withPlan: boolean) =>
    json(200, {
      id,
      status: it.status,
      current_end: it.current_end,
      short_url: `${origin}/pay/${id}`,
      plan_id: planId,
      ...(withPlan && {
        plan: {
          id: planId,
          period: "monthly",
          interval: 1,
          item: { amount: 399_900, currency: "INR" },
        },
      }),
    });

  if (!id) {
    if (sent.plan_id !== planId)
      return refuse("The id provided does not exist");
    id = `sub_${randomUUID().replaceAll("-", "")}`;
    const made: Told = {
      status: "created",
      current_end: null,
      answers: "yes",
      loses: false,
      refuses: false,
      calls: ["create"],
    };
    all.set(id, made);
    return answer(made, true);
  }
  const it = all.get(id);
  if (!it) return refuse("The id provided does not exist");
  const atEnd = sent.cancel_at_cycle_end === 1;
  it.calls.push(what ? `cancel ${atEnd ? "at_end" : "now"}` : "read");
  while (it.answers === "waits" && !res.closed) await pause(50);
  if (it.answers === "breaks") return json(503, {});
  if (!what) return answer(it, false);
  if (["cancelled", "completed", "expired"].includes(it.status))
    return refuse(`Subscription is not cancellable in ${it.status} status.`);
  if (it.refuses) {
    it.refuses = false;
    return refuse("The request could not be completed");
  }
  if (!atEnd) it.status = "cancelled";
  else if (it.status === "created")
    return refuse(
      "Subscription cannot be cancelled since no billing cycle is going on",
    );
  if (it.loses) {
    it.loses = false;
    return res.destroy();
  }
  answer(it, true);
});
// The side that asks closes a resting connection first: see shopify-stand-in.ts.
server.keepAliveTimeout = 0;
server.listen(new URL(origin).port);
