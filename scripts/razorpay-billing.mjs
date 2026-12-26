// Checks that the plan at Razorpay is the one in src/billing/plans.ts. With the
// address of a site it also points the account's one webhook at it.
// Usage: node scripts/razorpay-billing.mjs [https://site]
// Reads .env.local for what is not set already. Prints ids and states, never a
// key, the secret or an answer.
import { existsSync } from "node:fs";
import { tsImport } from "tsx/esm/api";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
// Refuses a live key, before anything is asked.
const { env } = await tsImport("../src/lib/env.ts", import.meta.url);
const { plans } = await tsImport("../src/billing/plans.ts", import.meta.url);
if (!env.RAZORPAY_TEAM_PLAN)
  throw new Error(
    "RAZORPAY_TEAM_PLAN and RAZORPAY_WEBHOOK_SECRET are not set. See .env.example.",
  );

const site = process.argv[2] && new URL(process.argv[2]);
if (site && site.protocol !== "https:")
  throw new Error("The address of the site must begin with https://");

const auth = Buffer.from(
  `${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`,
).toString("base64");
const ask = async (method, path, body) => {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      authorization: `Basic ${auth}`,
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Razorpay refused: ${res.status} for ${path}`);
  return res.json().catch(() => {
    // Its own error quotes the beginning of the answer.
    throw new Error(`Razorpay sent no JSON for ${path}`);
  });
};

const id = env.RAZORPAY_TEAM_PLAN;
const plan = await ask("GET", `/plans/${id}`);
const other = [
  plan.item?.amount !== plans.team.paise && "amount",
  plan.item?.currency !== "INR" && "currency",
  plan.period !== "monthly" && "period",
  plan.interval !== 1 && "interval",
].filter(Boolean);
if (other.length) throw new Error(`${id} has another ${other.join(", ")}`);
console.log(`${id} ok`);

if (site) {
  const wanted = {
    url: `${site.origin}/api/billing/razorpay`,
    active: true,
    secret: env.RAZORPAY_WEBHOOK_SECRET,
    events: [
      "authenticated",
      "activated",
      "charged",
      "pending",
      "halted",
      "cancelled",
      "completed",
      "paused",
      "resumed",
      "updated",
    ].map((name) => `subscription.${name}`),
  };
  const hooks = async () => (await ask("GET", "/webhooks")).items;
  // Razorpay lets nobody delete a webhook with a key, so the one there is changed.
  const there = await hooks();
  if (there.length > 1)
    throw new Error(
      `There is more than one webhook: ${there.map((h) => h.id).join(", ")}`,
    );
  if (there.length) await ask("PUT", `/webhooks/${there[0].id}`, wanted);
  else await ask("POST", "/webhooks", wanted);

  // What it says now, not what it was told.
  const [now] = await hooks();
  // A list of names, or an object with the names that are on.
  const on = Array.isArray(now?.events)
    ? now.events
    : Object.entries(now?.events ?? {}).flatMap(([name, yes]) =>
        yes ? [name] : [],
      );
  if (
    now?.url !== wanted.url ||
    now.active !== true ||
    !wanted.events.every((name) => on.includes(name))
  )
    throw new Error(`${now?.id ?? "The webhook"} is not as asked`);
  console.log(`${now.id} active`);
}
