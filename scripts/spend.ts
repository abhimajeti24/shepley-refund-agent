// What the calls to a model that real shops made can have cost, this month and the
// one before. One that broke off counts with the most it could cost.
//   pnpm spend                            shows it, and changes nothing
//   pnpm spend --give-back SHOP DOLLARS   takes that off this month's sum of a shop
// The second is for after an outage of the provider: calls that failed stay
// counted, though they may have cost nothing. See the provider's bill first.
// Reads .env.local unless DATABASE_URL_OWNER is already set.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { limitsMicros } from "../src/agent/cost.ts";
import { withClient } from "../src/db/setup.ts";
import { isWhole } from "../src/db/url.ts";
import { logError } from "../src/lib/log.ts";

/** Part of a cent is a cent. */
const dollars = (micros: number) =>
  `$${(Math.ceil(micros / 10_000) / 100).toFixed(2)}`;

async function run() {
  const { values, positionals } = parseArgs({
    options: { "give-back": { type: "boolean" } },
    allowPositionals: true,
  });
  const [shop, amount] = positionals;
  // Whole cents, and more than none.
  const wellSaid = values["give-back"]
    ? positionals.length === 2 &&
      /^\d+(\.\d\d?)?$/.test(amount) &&
      Number(amount) > 0
    : !positionals.length;
  if (!wellSaid)
    throw new Error(
      "Type pnpm spend, or pnpm spend --give-back SHOP DOLLARS, such as ws_1 2.50. Nothing was changed.",
    );

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { DATABASE_URL_OWNER } = process.env;
  if (!DATABASE_URL_OWNER)
    throw new Error("Set DATABASE_URL_OWNER. See .env.example.");
  if (!isWhole(DATABASE_URL_OWNER))
    throw new Error(
      "DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
    );
  await withClient(DATABASE_URL_OWNER, async (client) => {
    console.log(`Database: ${client.database} on ${client.host}`);
    const now = new Date();
    const [thisMonth, before] = [0, 1].map((back) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back))
        .toISOString()
        .slice(0, 7),
    );
    const line = (month: string, who: string, micros: number, limit: number) =>
      console.log(`${month} ${who}: ${dollars(micros)} of ${dollars(limit)}`);

    if (values["give-back"]) {
      await client.query("begin");
      const { rows } = await client.query<{ micros: string }>(
        `select booked_micros micros from ai_months
         where workspace_id = $1 and month = $2 for update`,
        [shop, thisMonth],
      );
      if (!rows.length)
        throw new Error(
          `${shop} has no row for ${thisMonth}. Nothing was changed.`,
        );
      const was = Number(rows[0].micros);
      const left = Math.max(0, was - Math.round(Number(amount) * 100) * 10_000);
      await client.query(
        "update ai_months set booked_micros = $3 where workspace_id = $1 and month = $2",
        [shop, thisMonth, left],
      );
      await client.query("commit");
      line(thisMonth, `${shop} before`, was, limitsMicros.shop);
      line(thisMonth, `${shop} after`, left, limitsMicros.shop);
      return;
    }

    for (const month of [thisMonth, before]) {
      const { rows } = await client.query<{ id: string; micros: string }>(
        `select workspace_id id, booked_micros micros from ai_months
         where month = $1 order by booked_micros desc, workspace_id`,
        [month],
      );
      for (const { id, micros } of rows)
        line(month, id, Number(micros), limitsMicros.shop);
      const all = rows.reduce((sum, r) => sum + Number(r.micros), 0);
      line(month, "all shops", all, limitsMicros.site);
    }
  });
}

// One line that says why, instead of the whole error and where it came from.
await run().catch((e) => {
  logError("spend", e);
  process.exitCode = 1;
});
