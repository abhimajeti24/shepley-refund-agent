// What the calls to a model that real shops made can have cost, this month and the
// one before. One that broke off counts with the most it could cost.
//   pnpm spend                                    shows it, and changes nothing
//   pnpm spend --give-back SHOP DOLLARS           takes that off a shop's sum of this month
//   pnpm spend --give-back SHOP DOLLARS 2026-12   the same for the month before
// The second is for after an outage of the provider: calls that failed stay
// counted, though they may have cost nothing. See the provider's bill first.
// Do it when no case is being worked on: a call that is still open is booked in
// the sum too, and what it cost is not counted once its booking was given back.
// Reads .env.local unless DATABASE_URL_OWNER is already set.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { limitsMicros } from "../src/agent/cost.ts";
import { withClient } from "../src/db/setup.ts";
import { isWhole } from "../src/db/url.ts";
import { logError } from "../src/lib/log.ts";

/** Part of a cent is a cent. */
const cents = (micros: number) => Math.ceil(micros / 10_000);
const dollars = (micros: number) => `$${(cents(micros) / 100).toFixed(2)}`;

async function run() {
  const { values, positionals } = parseArgs({
    options: { "give-back": { type: "boolean" } },
    allowPositionals: true,
  });
  const [shop, amount, inMonth] = positionals;
  // Whole cents, and more than none.
  const wellSaid = values["give-back"]
    ? (positionals.length === 2 || positionals.length === 3) &&
      /^\d+(\.\d\d?)?$/.test(amount) &&
      Number(amount) > 0
    : !positionals.length;
  if (!wellSaid)
    throw new Error(
      "Type pnpm spend, or pnpm spend --give-back SHOP DOLLARS, such as ws_1 2.50. For the month before, put it behind that, such as 2026-12. Do this when no case is being worked on. Nothing was changed.",
    );
  const now = new Date();
  const [thisMonth, before] = [0, 1].map((back) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back))
      .toISOString()
      .slice(0, 7),
  );
  const month = inMonth ?? thisMonth;
  if (month !== thisMonth && month !== before)
    throw new Error(
      `The month can be ${thisMonth} or ${before}. Nothing was changed.`,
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
    const line = (month: string, who: string, micros: number, limit: number) =>
      console.log(`${month} ${who}: ${dollars(micros)} of ${dollars(limit)}`);

    if (values["give-back"]) {
      await client.query("begin");
      // As long as a booking waits: a server that hangs can hold the row.
      await client.query("set local lock_timeout = '5s'");
      const { rows } = await client
        .query<{ micros: string }>(
          `select booked_micros micros from ai_months
           where workspace_id = $1 and month = $2 for update`,
          [shop, month],
        )
        .catch((e) => {
          throw e.code === "55P03"
            ? new Error(
                "The row is in use. Try again in a minute. Nothing was changed.",
              )
            : e;
        });
      if (!rows.length)
        throw new Error(
          `${shop} has no row for ${month}. Nothing was changed.`,
        );
      const was = Number(rows[0].micros);
      const back = Math.round(Number(amount) * 100);
      // Held to what is shown, so that all of it can be given back.
      if (back > cents(was))
        throw new Error(
          `${shop} has ${dollars(was)} booked for ${month}, and that is less. Nothing was changed.`,
        );
      const left = Math.max(0, was - back * 10_000);
      await client.query(
        "update ai_months set booked_micros = $3 where workspace_id = $1 and month = $2",
        [shop, month, left],
      );
      await client.query("commit");
      line(month, `${shop} before`, was, limitsMicros.shop);
      line(month, `${shop} after`, left, limitsMicros.shop);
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
