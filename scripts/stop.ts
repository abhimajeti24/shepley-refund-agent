// The switch for every shop with a store of its own. While it is on, nothing of
// them goes out, nobody there can approve anything, and no case of any shop goes
// to a model. An agent at work is stopped at its next call to the model, and a
// person gets the case. It works at once, without a deployment.
//   pnpm stop            stops them
//   pnpm stop --off      lets them go on
//   pnpm stop --status   says which
// Reads .env.local unless DATABASE_URL_OWNER is already set: only the owner of
// the tables may write the switch.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { withClient } from "../src/db/setup.ts";
import { isWhole } from "../src/db/url.ts";
import { logError } from "../src/lib/log.ts";

async function run() {
  // Anything else that is typed is refused, and changes nothing.
  const { values } = parseArgs({
    options: { off: { type: "boolean" }, status: { type: "boolean" } },
  });
  if (values.off && values.status)
    throw new Error("Give --off or --status, not both. Nothing was changed.");

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { DATABASE_URL_OWNER } = process.env;
  if (!DATABASE_URL_OWNER)
    throw new Error("Set DATABASE_URL_OWNER. See .env.example.");
  if (!isWhole(DATABASE_URL_OWNER))
    throw new Error(
      "DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
    );
  await withClient(DATABASE_URL_OWNER, async (client) => {
    // Before anything is changed: is it the real one, or the one for trying things?
    console.log(`Database: ${client.database} on ${client.host}`);
    if (values.off) {
      const { rowCount } = await client.query("delete from site_stop");
      console.log(rowCount ? "Going on again." : "It was not stopped.");
      return;
    }
    if (!values.status) {
      const { rowCount } = await client.query(
        "insert into site_stop (stopped_at) values (now()) on conflict do nothing",
      );
      console.log(
        rowCount
          ? "Stopped. Shops with a store of their own send nothing and approve nothing, and no case goes to a model."
          : "It was stopped already.",
      );
      if (rowCount) return;
    }
    const { rows } = await client.query<{ stopped_at: Date }>(
      "select stopped_at from site_stop",
    );
    console.log(
      rows.length
        ? `Stopped since ${rows[0].stopped_at.toISOString()}.`
        : "Not stopped.",
    );
  });
}

// One line that says why, instead of the whole error and where it came from.
await run().catch((e) => {
  logError("stop", e);
  process.exitCode = 1;
});
