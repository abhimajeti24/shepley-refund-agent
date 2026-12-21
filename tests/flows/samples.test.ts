import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import type { Role } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { asks, cases, shopActions, shopOrders } from "@/db/schema";
import { startSampleCase } from "@/flows/start";
import { bareWorkspace } from "../helpers/db";
import { shop } from "../helpers/shop";

const member = (workspaceId: string, role: Role = "approver") => ({
  userId: "u1",
  workspaceId,
  role,
});
const look = (ws: string, caseId: string) =>
  withWorkspace(ws, async (tx) => {
    const [found] = await tx
      .select({ state: cases.state, replay: cases.replay })
      .from(cases)
      .where(eq(cases.id, caseId));
    return {
      ...found,
      asks: await tx.select().from(asks).where(eq(asks.caseId, caseId)),
      actions: await tx
        .select({
          kind: shopActions.kind,
          amountCents: shopActions.amountCents,
        })
        .from(shopActions)
        .where(eq(shopActions.caseId, caseId)),
    };
  });
/** The run goes on in the background: wait until it reaches this point. */
const until = (check: () => Promise<void>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 200 });

describe.concurrent("sample cases", () => {
  test("the asks sample stops and asks with the reason in words", async () => {
    const ws = await shop();
    const { caseId } = await startSampleCase(member(ws), "asks");
    await until(async () => {
      expect((await look(ws, caseId)).asks).toHaveLength(1);
    });
    const after = await look(ws, caseId);
    expect(after).toMatchObject({
      state: "waiting",
      replay: { source: "scripted" },
      actions: [],
    });
    expect(after.asks[0]).toMatchObject({
      rule: "late_parcel",
      question: expect.stringMatching(/^Refund \$84\.00 /),
      found: [
        "Damage must be reported within 30 days of ordering. This is day 34, but the courier was 9 days late.",
      ],
      wouldDo: expect.stringMatching(/Refund \$84\.00.*Hi Priya/),
    });
  });

  test("the acts sample refunds and closes", async () => {
    const ws = await shop();
    const { caseId } = await startSampleCase(member(ws), "acts");
    await until(async () => {
      expect((await look(ws, caseId)).state).toBe("closed");
    });
    expect(await look(ws, caseId)).toMatchObject({
      asks: [],
      actions: [{ kind: "refund", amountCents: 1800 }],
    });
  });

  test("a sample works in an empty shop", async () => {
    const ws = await bareWorkspace();
    const { caseId } = await startSampleCase(member(ws), "asks");
    await until(async () => {
      expect((await look(ws, caseId)).asks).toHaveLength(1);
    });
    const [order] = await withWorkspace(ws, (tx) =>
      tx.select().from(shopOrders),
    );
    expect(order).toMatchObject({ number: 10482, totalCents: 8400 });
    expect((await look(ws, caseId)).asks[0].wouldDo).toMatch(/order 10482/);
  });

  test("a viewer cannot start one", async () => {
    const ws = await bareWorkspace();
    await expect(startSampleCase(member(ws, "viewer"), "acts")).rejects.toThrow(
      "forbidden",
    );
    const made = await withWorkspace(ws, (tx) =>
      tx.select({ id: cases.id }).from(cases),
    );
    expect(made).toEqual([]);
  });
});
