import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { wasUndone } from "@/agent/cases";
import { withWorkspace } from "@/db/client";
import { cases, executions, proposals, workspaceSettings } from "@/db/schema";
import { examine, type StoredProposal } from "./actions";
import { type Provider, sampleShopProvider } from "./provider";

type Outcome = "done" | "in_doubt" | "refused" | "paused" | "undone";
type State = (typeof executions.$inferSelect)["state"];
const outcome = (state: State): Outcome =>
  state === "done" || state === "in_doubt" ? state : "refused";

/**
 * Carries out one proposal at most once, in three short transactions: claim
 * it, act, record. If the process dies after the provider acted but before the
 * record, the next attempt asks the provider before acting again. When even
 * the provider cannot say, the case is in doubt and a person must look.
 * While an admin has stopped all runs it carries out nothing and says so, and
 * nothing a person approved on askId and then undid ever goes out.
 * Throws when the action surely did not happen, so the caller may try again.
 */
export async function execute(
  workspaceId: string,
  proposalId: string,
  provider: Provider = sampleShopProvider,
  askId: string | null = null,
): Promise<Outcome> {
  const claim = await withWorkspace(workspaceId, async (tx) => {
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    if (!p) throw new Error(`execute: no proposal ${proposalId}`);
    // The case first, as everywhere, so two claims on one case queue here.
    await tx
      .select({ id: cases.id })
      .from(cases)
      .where(eq(cases.id, p.caseId))
      .for("update");
    const [mine] = await tx
      .select({ id: executions.id, state: executions.state })
      .from(executions)
      .where(eq(executions.proposalId, proposalId));
    if (mine && mine.state !== "pending") return outcome(mine.state);
    if (askId && (await wasUndone(tx, p.caseId, askId))) return "undone";
    const [settings] = await tx
      .select({ paused: workspaceSettings.paused })
      .from(workspaceSettings);
    if (settings?.paused) return "paused";
    if (mine) return { p, id: mine.id, fresh: false };

    // Only one proposal per case is ever carried out.
    const [other] = await tx
      .select({ id: executions.id })
      .from(executions)
      .innerJoin(
        proposals,
        and(
          eq(proposals.workspaceId, executions.workspaceId),
          eq(proposals.id, executions.proposalId),
        ),
      )
      .where(
        and(
          eq(proposals.caseId, p.caseId),
          inArray(executions.state, ["pending", "done", "in_doubt"]),
        ),
      )
      .limit(1);
    if (other) return "refused";
    const id = `exe_${randomUUID()}`;
    await tx.insert(executions).values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id,
      proposalId,
      state: "pending",
    });
    return { p, id, fresh: true };
  });
  if (typeof claim === "string") return claim;

  const { p, id, fresh } = claim;
  const stored: StoredProposal = {
    id: p.id,
    caseId: p.caseId,
    hash: p.hash,
    action: p.action,
    orderNumber: p.orderNumber,
    lines: p.lines,
    amountCents: p.amountCents,
    clauses: p.clauses,
    reply: p.reply,
  };
  const set = (state: State, providerRef: string | null = null) =>
    withWorkspace(workspaceId, async (tx) => {
      await tx
        .update(executions)
        .set({ state, providerRef, updatedAt: new Date() })
        .where(eq(executions.id, id));
      if (state === "done")
        await tx
          .update(cases)
          .set({ state: "closed", reply: p.reply })
          .where(eq(cases.id, p.caseId));
      if (state === "in_doubt")
        await tx
          .update(cases)
          .set({ state: "in_doubt" })
          .where(eq(cases.id, p.caseId));
    });

  let acted: { ref: string | null } | State;
  try {
    acted = await withWorkspace(workspaceId, async (tx) => {
      // Two attempts on one execution queue here; the second finds the first.
      const [row] = await tx
        .select({ state: executions.state })
        .from(executions)
        .where(eq(executions.id, id))
        .for("update");
      if (row.state !== "pending") return row.state;
      if (!fresh) {
        const found = await provider.lookup(tx, id);
        if (found) return found;
      }
      const checked = await examine(tx, p.caseId, stored);
      if (!checked.ok) {
        // Perhaps because an overlapping attempt has acted since the claim.
        const found = fresh ? await provider.lookup(tx, id) : null;
        if (found) return found;
        await tx
          .update(executions)
          .set({ state: "refused", updatedAt: new Date() })
          .where(eq(executions.id, id));
        return "refused";
      }
      if (p.action === "reply_only") return { ref: null };
      return provider.apply(tx, id, stored);
    });
  } catch (error) {
    // It may or may not have happened. Ask the provider, once.
    let found: { ref: string } | null;
    try {
      found = await withWorkspace(workspaceId, (tx) => provider.lookup(tx, id));
    } catch {
      await set("in_doubt");
      return "in_doubt";
    }
    if (!found) throw error;
    acted = found;
  }
  if (typeof acted === "string") return outcome(acted);

  await set("done", acted.ref);
  return "done";
}
