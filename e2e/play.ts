// The app has no button for the acts sample, so the browser tests play it here:
// the real crew, gate and executor, without the durable run around them.
import { eq } from "drizzle-orm";
import pg from "pg";
import { openCase } from "@/agent/cases";
import { replayClient } from "@/agent/run";
import { openAsk } from "@/asks/asks";
import { runCrew } from "@/crew/run";
import { crewVersion } from "@/crew/workers";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { fromTemplate, samples } from "@/flows/samples";
import { gate } from "@/gate/gate";
import { recordUses } from "@/memory/answers";
import { execute } from "@/shop/executor";
import { placeOrder } from "@/shop/scenario";

const { email, turns, recordedOn } = JSON.parse(process.argv[2]);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
await db.connect();
const { rows } = await db.query(
  `select m.organization_id as id from auth.member m
   join auth."user" u on u.id = m.user_id where u.email = $1`,
  [email],
);
await db.end();
const workspaceId: string = rows[0].id;

const now = new Date();
const { caseId, answers } = await withWorkspace(workspaceId, async (tx) => {
  const { scene, ticket } = samples.acts;
  const placed = await placeOrder(tx, scene, now.getTime());
  const caseId = await openCase(tx, ticket(placed));
  const answers = fromTemplate({ crewVersion, recordedOn, turns }, placed, now);
  await tx
    .update(cases)
    .set({
      replay: {
        turns: answers,
        source: recordedOn === null ? "scripted" : "recorded",
        recordedOn,
      },
    })
    .where(eq(cases.id, caseId));
  return { caseId, answers };
});

const client = replayClient(answers);
const { proposalId } = await runCrew({ workspaceId, caseId, now, client });
if (!proposalId) throw new Error("The crew saved no draft");
const verdict = await withWorkspace(workspaceId, async (tx) => {
  const verdict = await gate(tx, caseId, proposalId, now);
  if (verdict.result === "act")
    await recordUses(tx, caseId, proposalId, verdict.used ?? []);
  return verdict;
});
if (verdict.result === "act") await execute(workspaceId, proposalId);
else
  await withWorkspace(workspaceId, (tx) =>
    openAsk(tx, {
      caseId,
      proposalId,
      rule: verdict.rule,
      question: "Go ahead?",
      found: [verdict.why],
      wouldDo: "",
      open: verdict.result === "ask" ? verdict.open : undefined,
    }),
  );
console.log(caseId);
process.exit(0);
