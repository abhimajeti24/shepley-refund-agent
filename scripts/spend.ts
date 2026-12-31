// What the calls to a model that real shops made can have cost, this month and the
// one before. One that broke off counts with the most it could cost.
//   pnpm spend
// Reads .env.local unless DATABASE_URL_OWNER is already set, and changes nothing.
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
  parseArgs({ options: {} });

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { DATABASE_URL_OWNER } = process.env;
  if (!DATABASE_URL_OWNER)
    throw new Error("Set DATABASE_URL_OWNER. See .env.example.");
  if (!isWhole(DATABASE_URL_OWNER))
    throw new Error(
      "DATABASE_URL_OWNER is not a whole address. See .env.example.",
    );
  await withClient(DATABASE_URL_OWNER, async (client) => {
    console.log(`Database: ${client.database} on ${client.host}`);
    const now = new Date();
    for (const back of [0, 1]) {
      const month = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back),
      )
        .toISOString()
        .slice(0, 7);
      const { rows } = await client.query<{ id: string; micros: string }>(
        `select workspace_id id, booked_micros micros from ai_months
         where month = $1 order by booked_micros desc, workspace_id`,
        [month],
      );
      const line = (who: string, micros: number, limit: number) =>
        console.log(`${month} ${who}: ${dollars(micros)} of ${dollars(limit)}`);
      for (const { id, micros } of rows)
        line(id, Number(micros), limitsMicros.shop);
      const all = rows.reduce((sum, r) => sum + Number(r.micros), 0);
      line("all shops", all, limitsMicros.site);
    }
  });
}

// One line that says why, instead of the whole error and where it came from.
await run().catch((e) => {
  logError("spend", e);
  process.exitCode = 1;
});
