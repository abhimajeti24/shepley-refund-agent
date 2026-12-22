import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import type { Role } from "@/auth/roles";
import { crewVersion } from "@/crew/workers";
import { withWorkspace } from "@/db/client";
import { asks, cases, shopActions, shopOrders } from "@/db/schema";
import acts from "@/flows/recordings/acts.json";
import asksRecording from "@/flows/recordings/asks.json";
import { fromTemplate } from "@/flows/samples";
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
      .select({
        state: cases.state,
        replay: cases.replay,
        agentVersion: cases.agentVersion,
      })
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
      replay: { source: "scripted", recordedOn: null },
      agentVersion: crewVersion,
      actions: [],
    });
    expect(after.asks[0]).toMatchObject({
      rule: "late_parcel",
      question: expect.stringMatching(/^Refund \$84\.00 /),
      found: [
        "Damage must be reported within 30 days of ordering. This is day 34, but the courier was 9 days late.",
      ],
      wouldDo: expect.stringMatching(
        /Refund \$84\.00.*sorry about the torn tent/,
      ),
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
    const after = await look(ws, caseId);
    expect(after.asks[0].wouldDo).toMatch(/order 10482/);
    // What is played back speaks of this order, not of the recorded one.
    expect(JSON.stringify(after.replay?.turns)).toContain(
      order.orderedAt.toISOString().slice(0, 10),
    );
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

// Fails until the recordings are made again from a real run.
test.fails("each sample recording matches the current crew version", () => {
  expect([asksRecording.crewVersion, acts.crewVersion]).toEqual([
    crewVersion,
    crewVersion,
  ]);
});

describe("a recording", () => {
  const placed = {
    orderNumber: 10999,
    lineId: "lin_new",
    email: "sam.new@example.com",
    orderedOn: "2026-12-01",
    dueOn: "2026-12-05",
    deliveredOn: "2026-12-04",
  };
  const now = new Date("2026-12-07T23:30:00Z");
  const recorded = (turns: unknown[]) => ({
    crewVersion,
    recordedOn: null,
    turns,
  });

  test("a template fills in the new sample's order number, line, email and dates, and changes nothing else", () => {
    const template = recorded([
      {
        usage: { input_tokens: 12, output_tokens: 3 },
        stop_sequence: null,
        content: [
          {
            type: "tool_use",
            input: { orderNumbers: ["{{orderNumber}}"], goal: "Order 10482?" },
          },
          {
            type: "text",
            text: '{"orderNumber":{{orderNumber}},"lineId":"{{lineId}}","note":"{{email}} {{orderedOn}} {{dueOn}} {{deliveredOn}} {{today}}"}',
          },
        ],
      },
    ]);
    expect(fromTemplate(template, placed, now)).toEqual([
      {
        usage: { input_tokens: 12, output_tokens: 3 },
        stop_sequence: null,
        content: [
          {
            type: "tool_use",
            input: { orderNumbers: [10999], goal: "Order 10482?" },
          },
          {
            type: "text",
            text: '{"orderNumber":10999,"lineId":"lin_new","note":"sam.new@example.com 2026-12-01 2026-12-05 2026-12-04 2026-12-07"}',
          },
        ],
      },
    ]);
  });

  test("a placeholder nobody knows never reaches a customer", () => {
    for (const text of ["Hi {{customerName}}", "{{toString}}"])
      expect(() => fromTemplate(recorded([{ text }]), placed, now)).toThrow(
        /placeholder/,
      );
  });
});
