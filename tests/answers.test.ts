import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import { answers, asks, cases, decisions } from "@/db/schema";
import {
  type Answer,
  countsFor,
  holds,
  inForce,
  mayAllow,
  overlaps,
  REVIEW_DAYS,
  type Stop,
  standing,
  stops,
  type When,
} from "@/memory/answers";
import type { QuestionFacts } from "@/memory/questions";
import { builtIn } from "@/shop/policy";
import { type Seed, seedAnswer } from "../evals/fixture";
import { any, lateYes } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";

const DAY = 86_400_000;
const now = new Date("2026-12-22T09:00:00Z");

const facts: QuestionFacts = {
  daysSinceOrder: 40,
  daysSinceDelivery: 30,
  daysLate: 5,
  finalSale: false,
  categories: ["tents"],
  orderStatus: "delivered",
  intent: "damaged_or_wrong",
};

test.each<[keyof When, Partial<When>, Partial<QuestionFacts>, object]>([
  [
    "daysSinceDeliveryAtMost",
    { daysSinceDeliveryAtMost: 30 },
    { daysSinceDelivery: 30 },
    { daysSinceDelivery: 31 },
  ],
  [
    "daysSinceOrderAtMost",
    { daysSinceOrderAtMost: 40 },
    { daysSinceOrder: 40 },
    { daysSinceOrder: 41 },
  ],
  ["daysLateAtLeast", { daysLateAtLeast: 5 }, { daysLate: 5 }, { daysLate: 4 }],
  [
    "category",
    { category: "tents" },
    { categories: ["tents"] },
    { categories: ["stoves"] },
  ],
  [
    "orderStatus",
    { orderStatus: "processing" },
    { orderStatus: "processing" },
    { orderStatus: "in_transit" },
  ],
  ["intent", { intent: "cancel" }, { intent: "cancel" }, { intent: "other" }],
])("%s holds just inside and fails just outside", (_, when, inside, outside) => {
  expect(holds({ ...any, ...when }, { ...facts, ...inside })).toBe(true);
  expect(holds({ ...any, ...when }, { ...facts, ...outside })).toBe(false);
});

test.each<[Partial<When>, Partial<QuestionFacts>]>([
  [{ daysSinceDeliveryAtMost: 365 }, { daysSinceDelivery: null }],
  [{ daysSinceOrderAtMost: 365 }, { daysSinceOrder: null }],
  [{ daysLateAtLeast: 1 }, { daysLate: null }],
  [{ category: "tents" }, { categories: [] }],
  [{ orderStatus: "delivered" }, { orderStatus: null }],
  [{ intent: "other" }, { intent: null }],
])("a missing fact fails its condition: %o", (when, missing) => {
  expect(holds({ ...any, ...when }, { ...facts, ...missing })).toBe(false);
});

test("two product types in one draft fail a product-type condition", () => {
  const two = { ...facts, categories: ["tents", "stoves"] };
  expect(holds({ ...any, category: "tents" }, two)).toBe(false);
  expect(holds(any, two)).toBe(true);
});

describe("overlap", () => {
  const late = (when: Partial<When> = {}) => ({
    kind: "late_parcel" as const,
    when: { ...any, ...when },
  });

  test("a yes and a no for the same cases overlap", () => {
    const yes = {
      ...late({ daysLateAtLeast: 1 }),
      actions: ["refund" as const],
    };
    const no = {
      ...late({ daysLateAtLeast: 9 }),
      actions: ["reply_only" as const],
    };
    expect(overlaps(yes, no)).toBe(true);
  });

  test("different product types do not overlap, any product overlaps both", () => {
    const tents = late({ category: "tents" });
    const stoves = late({ category: "stoves" });
    expect(overlaps(tents, stoves)).toBe(false);
    expect(overlaps(late(), tents)).toBe(true);
    expect(overlaps(stoves, late())).toBe(true);
  });

  test("another kind, order status or intent does not overlap", () => {
    expect(overlaps(late(), { ...late(), kind: "policy_silent" })).toBe(false);
    expect(
      overlaps(
        late({ orderStatus: "processing" }),
        late({ orderStatus: "delivered" }),
      ),
    ).toBe(false);
    expect(
      overlaps(late({ intent: "cancel" }), late({ intent: "price" })),
    ).toBe(false);
  });
});

test("money and goods move only for the two kinds code finds", () => {
  expect(mayAllow).toEqual({
    late_parcel: ["refund", "replacement", "reply_only"],
    final_sale_damage: ["refund", "replacement", "reply_only"],
    policy_silent: ["reply_only"],
    policy_conflict: ["reply_only"],
    person_decides: [],
  });
});

/** Given under version 3, and to be looked at again a millisecond from now. */
const under3 = {
  retiredAt: null,
  wrongAt: null,
  policyVersion: 3,
  earlierVersions: [1],
  reviewOn: new Date(+now + 1),
} as Partial<Answer> as Answer;

test("an answer counts for the version it was given under and those it had before", () => {
  const counts = [1, 2, 3, 4].filter((v) => countsFor(under3, v));
  expect(counts).toEqual([1, 3]);
});

test.each<[string, Partial<Answer>, number, Stop[]]>([
  ["nothing", {}, 3, []],
  ["nothing, under a version it had before", {}, 1, []],
  ["its date, on the millisecond", { reviewOn: now }, 3, ["review_due"]],
  ["a newer policy", {}, 4, ["policy_changed"]],
  ["one it was never confirmed for", {}, 2, ["policy_changed"]],
  [
    "three reasons at once",
    { wrongAt: now, reviewOn: now },
    4,
    ["wrong", "policy_changed", "review_due"],
  ],
  [
    "all of them",
    { retiredAt: now, wrongAt: now, reviewOn: now },
    4,
    ["retired", "wrong", "policy_changed", "review_due"],
  ],
])("every reason an answer stopped, in order: %s", (_, change, version, why) => {
  const a = { ...under3, ...change };
  expect(stops(a, now, version)).toEqual(why);
  expect(standing(a, now, version)).toBe(why[0] ?? "active");
});

const seed = lateYes;
const saved = async (change: Partial<Seed> = {}) => {
  const ws = await bareWorkspace();
  const id = await withWorkspace(ws, (tx) =>
    seedAnswer(tx, { ...seed, ...change }, now),
  );
  const read = (at: Date, version = builtIn.policyVersion) =>
    withWorkspace(ws, (tx) => inForce(tx, at, version));
  return { ws, id, read };
};

test("a seeded answer comes from a closed case and its approved ask", async () => {
  const { ws, id, read } = await saved();
  expect(id).toMatch(/^ans_[0-9a-f]{8}$/);
  const [answer] = await read(now);
  expect(answer).toMatchObject({
    ...seed,
    id,
    policyVersion: builtIn.policyVersion,
  });
  expect(+answer.reviewOn).toBe(+now + REVIEW_DAYS * DAY);
  const [source] = await withWorkspace(ws, (tx) =>
    tx
      .select({
        state: cases.state,
        choice: decisions.choice,
        opened: cases.createdAt,
        asked: asks.createdAt,
        decided: decisions.createdAt,
      })
      .from(answers)
      .innerJoin(cases, eq(cases.id, answers.fromCase))
      .innerJoin(asks, eq(asks.id, answers.fromAsk))
      .innerJoin(decisions, eq(decisions.askId, asks.id)),
  );
  expect(source).toEqual({
    state: "closed",
    choice: "approve",
    opened: now,
    asked: now,
    decided: now,
  });
});

test("only active answers are in force, newest first", async () => {
  const { ws, id, read } = await saved();
  const later = await withWorkspace(ws, async (tx) => {
    await seedAnswer(tx, { ...seed, retiredAt: now }, now);
    await seedAnswer(tx, { ...seed, wrongAt: now }, now);
    await seedAnswer(tx, { ...seed, reviewOn: now }, now);
    return seedAnswer(tx, seed, new Date(+now + 1000));
  });
  expect((await read(now)).map((a) => a.id)).toEqual([later, id]);
});

test("answers saved at the same moment always come in the same order", async () => {
  const { ws, read } = await saved();
  await withWorkspace(ws, async (tx) => {
    for (let i = 0; i < 7; i++) await seedAnswer(tx, seed, now);
  });
  const ids = (await read(now)).map((a) => a.id);
  expect(ids).toEqual([...ids].sort());
});

test("an answer is in force for the versions it counts for, until it is stopped for all", async () => {
  const { ws, id, read } = await saved({
    policyVersion: 3,
    earlierVersions: [1],
  });
  const under = async () => {
    const found: number[] = [];
    for (const v of [1, 2, 3, 4])
      if ((await read(now, v)).length) found.push(v);
    return found;
  };
  expect(await under()).toEqual([1, 3]);
  await withWorkspace(ws, (tx) =>
    tx.update(answers).set({ wrongAt: now }).where(eq(answers.id, id)),
  );
  expect(await under()).toEqual([]);
});

/** Drizzle wraps database errors, so the Postgres message sits on `cause`. */
const reason = (run: Promise<unknown>) =>
  run.then(
    () => "nothing was refused",
    (e) => String(e.cause?.message ?? e.message),
  );

test("the app cannot change an answer's ruling, actions or conditions", async () => {
  const { ws, id, read } = await saved();
  const change = (values: Partial<typeof answers.$inferInsert>) =>
    reason(
      withWorkspace(ws, (tx) =>
        tx.update(answers).set(values).where(eq(answers.id, id)),
      ),
    );
  for (const values of [
    { ruling: "Always refund." },
    { actions: ["replacement" as const] },
    { when: any },
    { question: "Another one?" },
    { kind: "policy_silent" as const },
  ])
    expect(await change(values)).toBe("permission denied for table answers");

  const [answer] = await read(now);
  expect(
    await change({
      policyVersion: builtIn.policyVersion,
      reviewOn: now,
      confirmedBy: "someone",
      wrongAt: now,
      wrongBy: "someone",
      wrongCase: answer.fromCase,
      retiredAt: now,
      retiredBy: "someone",
    }),
  ).toBe("nothing was refused");
  expect(await read(now)).toEqual([]);
});

test.each<[string, Partial<typeof answers.$inferInsert>]>([
  ["answers_ruling", { ruling: "" }],
  ["answers_ruling", { ruling: "x".repeat(301) }],
  ["answers_question", { question: "x".repeat(301) }],
  ["answers_kind", { kind: "person_decides" as "late_parcel" }],
])("the database refuses what %s does not allow", async (name, change) => {
  const { ws, read } = await saved();
  const [{ id: _, ...answer }] = await read(now);
  const run = withWorkspace(ws, (tx) =>
    tx.insert(answers).values({ ...answer, ...change }),
  );
  expect(await reason(run)).toContain(name);
});
