import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { owner } from "./db";

/**
 * An answer, the status of an error, "lost" for a connection that breaks, or a
 * status with these very letters as the answer's body.
 */
type Answer =
  | Anthropic.Message
  | number
  | "lost"
  | { status: number; body: string };
export type Reply = Answer | (() => Answer | Promise<Answer>);

/**
 * Payments as they are set up. Nobody listens at the address: what the tests
 * need of a plan is in its row.
 */
export const payments = {
  RAZORPAY_API: "http://localhost:9",
  RAZORPAY_KEY_ID: "rzp_test_MadeUp",
  RAZORPAY_KEY_SECRET: "made-up-secret",
  RAZORPAY_WEBHOOK_SECRET: "w".repeat(32),
  RAZORPAY_TEAM_PLAN: "plan_MadeUp",
};

/**
 * Stands in for the API of the models on this computer, and sets what a shop
 * needs to ask one: the switch, a key that is made up, the address that leads
 * here, and payments. The app reads those once, so call this in `vi.hoisted`.
 */
export async function startModel() {
  const it = {
    /** What was asked, in that order. */
    asked: [] as Anthropic.MessageCreateParamsNonStreaming[],
    /** What comes next. With none left it is a 500. */
    replies: [] as Reply[],
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
  const server = createServer(async (req, res) => {
    // The workflow library looks for its own server on every port there is.
    if (req.url !== "/v1/messages") return res.writeHead(404).end();
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    it.asked.push(JSON.parse(Buffer.concat(parts).toString()));
    const next = it.replies.shift() ?? 500;
    const reply = typeof next === "function" ? await next() : next;
    if (reply === "lost") return res.destroy();
    const json = { "content-type": "application/json" };
    if (typeof reply === "object" && "body" in reply)
      return res.writeHead(reply.status, json).end(reply.body);
    const failed = typeof reply === "number";
    res
      .writeHead(failed ? reply : 200, json)
      .end(
        JSON.stringify(
          failed ? { type: "error", error: { type: "made_up" } } : reply,
        ),
      );
  });
  // The side that asks closes a resting connection first: see shopify-stand-in.ts.
  server.keepAliveTimeout = 0;
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  Object.assign(process.env, {
    LIVE_MODEL: "on",
    ANTHROPIC_API_KEY: "made-up",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ...payments,
  });
  return it;
}

const HOUR = 3_600_000;
/**
 * This workspace has Team. `over`: its month is, and nobody has asked since.
 * `live`: it was paid with real money, and otherwise with a test card.
 */
export async function onTeam(
  workspaceId: string,
  { over = false, live = false } = {},
) {
  const id = `sub_${crypto.randomUUID().replaceAll("-", "")}`;
  const days = over ? -1 : 20;
  await owner.query(
    `insert into auth.subscription (id, organization_id, status, current_end, url, checked_at, live)
     values ($1, $2, 'active', $3, 'https://rzp.io/rzp/made-up', $4, $5)`,
    [
      id,
      workspaceId,
      new Date(Date.now() + days * 24 * HOUR),
      new Date(Date.now() - 2 * HOUR),
      live,
    ],
  );
}
export const teamEnds = (workspaceId: string) =>
  owner.query(
    "update auth.subscription set status = 'cancelled' where organization_id = $1",
    [workspaceId],
  );

const thisMonth = () => new Date().toISOString().slice(0, 7);
/** What is booked for this shop this month. */
export async function booked(workspaceId: string): Promise<number> {
  const { rows } = await owner.query(
    "select booked_micros::float8 micros from ai_months where workspace_id = $1 and month = $2",
    [workspaceId, thisMonth()],
  );
  return rows[0]?.micros ?? 0;
}
export const book = (workspaceId: string, micros: number) =>
  owner.query(
    `insert into ai_months values ($1, $2, $3)
     on conflict (workspace_id, month) do update set booked_micros = excluded.booked_micros`,
    [workspaceId, thisMonth(), micros],
  );
