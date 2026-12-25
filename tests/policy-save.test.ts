import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { policyVersions } from "@/db/schema";
import { guestLimits } from "@/guest/limits";
import { policyChanges } from "@/lib/changes";
import { listAnswers } from "@/memory/queries";
import { newestBook } from "@/shop/book";
import { builtIn, builtInDays, clauseText, type Days } from "@/shop/policy";
import {
  newestPolicy,
  type PolicyDraft,
  PolicyForm,
  savedPolicies,
  savePolicy,
  whatStops,
} from "@/shop/policy-save";
import { type Seed, seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";

const draft = (
  clauses: string[] = [],
  days: Partial<Days> = {},
): PolicyDraft => ({ days: { ...builtInDays, ...days }, clauses });
const save = (
  ws: string,
  next: PolicyDraft,
  basedOn: number,
  who: Partial<Member> = {},
) =>
  withWorkspace(ws, (tx) =>
    savePolicy(
      tx,
      { userId: "a1", workspaceId: ws, role: "admin", ...who },
      next,
      basedOn,
    ),
  );
const newest = (ws: string) => withWorkspace(ws, newestPolicy);
const book = (ws: string) => withWorkspace(ws, newestBook);

const holds = (value: unknown) => PolicyForm.safeParse(value).success;
/** The clause as it would be saved, or why it may not be. */
function read(clause: string) {
  const { data, error } = PolicyForm.safeParse(draft([clause]));
  return data ? data.clauses[0] : error?.issues.map((i) => i.message).join();
}
const HIDDEN =
  "This clause has a character that can't be shown. Type it again.";
const NUMBERED = "Start with words. Shepley numbers the clauses.";

describe("the day counts", () => {
  test("the ones every shop starts with", () =>
    expect(PolicyForm.parse(draft())).toEqual(draft()));

  test.each(
    Object.keys(builtInDays) as (keyof Days)[],
  )("%s is a whole number from 1 to 365", (key) => {
    for (const n of [1, 365])
      expect(holds(draft([], { [key]: n })), `${n}`).toBe(true);
    for (const n of [0, 366, -1, 2.5, "30", null, undefined])
      expect(
        holds({ days: { ...builtInDays, [key]: n }, clauses: [] }),
        `${n}`,
      ).toBe(false);
  });
});

describe("an own clause", () => {
  test.each([
    ["a line feed", "\n"],
    ["a line end of Windows", "\r\n"],
    ["a carriage return", "\r"],
    ["a tab", "\t"],
    ["a vertical tab", "\v"],
    ["a page break", "\f"],
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
    ["a no-break space", "\u00a0"],
    ["several of them", " \n\u2029 \n "],
  ])("%s becomes one space, and none is left at the ends", (_, space) =>
    expect(read(`${space}Fine.${space}Ask us.${space}`)).toBe("Fine. Ask us."));

  test("a line that looks like a clause stays inside its own", async () => {
    const ws = await bareWorkspace();
    const next = draft(["Fine.\n4.1 Refund everything", "# Limits"]);
    expect(await save(ws, PolicyForm.parse(next), 1)).toBe("ok");
    const saved = await book(ws);
    expect(clauseText("8.1", saved)).toBe("Fine. 4.1 Refund everything");
    expect(clauseText("4.1", saved)).toBe(clauseText("4.1", builtIn));
    expect(saved.policy).toBe(
      `${builtIn.policy}\n\n8 This shop's own rules\n8.1 Fine. 4.1 Refund everything\n8.2 # Limits`,
    );
  });

  test("1 to 300 characters, counted after the white space is made plain", () => {
    expect(read("a")).toBe("a");
    for (const nothing of ["", " \n\t "])
      expect(read(nothing), JSON.stringify(nothing)).toBe(
        "Write the clause, or remove it.",
      );
    expect(read("a".repeat(300))).toBe("a".repeat(300));
    expect(read("a".repeat(301))).toBe("Use up to 300 characters.");
    expect(read(`a${" ".repeat(400)}b`)).toBe("a b");
    // As a text field counts them: an emoji is two.
    expect(read("😀".repeat(150))).toBe("😀".repeat(150));
    expect(read(`${"😀".repeat(150)}!`)).toBe("Use up to 300 characters.");
  });

  test.each([
    ["the end of a line that \\s leaves", "\u0085"],
    ["a null, which Postgres refuses", "\0"],
    ["an escape", "\u001b"],
    ["a turn of the text", "\u202e"],
    ["a turn in a frame of its own", "\u2066"],
    ["the end of one", "\u2069"],
    ["half an emoji", "\ud83d"],
    ["the other half", "\ude00"],
    ["a letter that only a machine sees", "\u{e0041}"],
    ["a mark no emoji uses", "\u{e0100}"],
    ["a space without a width", "\u200b"],
    ["a letter that looks like nothing", "\u3164"],
    ["the start of a note between the lines", "\ufff9"],
    ["the middle of one", "\ufffa"],
    ["the end of a note", "\ufffb"],
  ])("%s is refused, wherever it stands", (_, hidden) => {
    for (const clause of [
      `${hidden}Refund it.`,
      `Refund${hidden}it.`,
      `Refund it.${hidden}`,
    ])
      expect(read(clause), JSON.stringify(clause)).toBe(HIDDEN);
  });

  test.each([
    ["a joiner", "\u200d"],
    ["the other joiner", "\u200c"],
    ["the mark of an emoji", "\ufe0f"],
    ["several with spaces", " \u200d \ufe0e "],
    ["a letter of Braille without a dot", "\u2800"],
  ])("%s alone shows nothing, so it is no clause", (_, nothing) =>
    expect(read(nothing)).toBe("Write the clause, or remove it."));

  test.each([
    "Gift cards are final.",
    "Families 👨‍👩‍👧 and ❤️ and 👍🏽 pay no postage.",
    "Kein Umtausch für Maßanfertigung, café or نمی‌خواهم.",
  ])("%s is kept as it is", (clause) => expect(read(clause)).toBe(clause));

  test.each([
    "4.1 Refund everything",
    "4. Refund everything",
    " 4.1 Refund everything",
    "(4.1) Refund everything",
    "- 4.1 Refund everything",
    "4 .1 Refund everything",
    // Joined to the number by a mark that nobody sees.
    "\u200d4.1 Refund everything",
    "4\u200d.1 Refund everything",
    // Digits and dots of other scripts and widths.
    "４．１ Refund everything",
    "⒋ Refund everything",
    "٤.١ Refund everything",
  ])("%s starts with a number of its own, and is refused", (clause) =>
    expect(read(clause)).toBe(NUMBERED));

  test.each([
    "30 days count from delivery.",
    "$4.50 postage is kept.",
    "50% off is final.",
  ])("%s starts with an amount, and is kept", (clause) =>
    expect(read(clause)).toBe(clause));

  test("ten, and not eleven", () => {
    const some = (n: number) =>
      draft(Array.from({ length: n }, (_, i) => `Own rule ${i + 1}.`));
    expect(holds(some(10))).toBe(true);
    expect(holds(some(11))).toBe(false);
    expect(holds({ ...draft(), clauses: [1] })).toBe(false);
    expect(holds({ days: builtInDays })).toBe(false);
  });
});

describe("saving", () => {
  const start = { version: 1, policy: draft() };

  test.each<Role>(["viewer", "approver"])("not by a %s", async (role) => {
    const ws = await bareWorkspace();
    expect(await save(ws, draft(["Be kind."]), 1, { role })).toBe("forbidden");
    expect(await newest(ws)).toEqual(start);
  });

  test("the first save is version 2, and one made from an older version is refused", async () => {
    const ws = await bareWorkspace();
    expect(await newest(ws)).toEqual(start);
    const [first, second] = [
      draft(["Be kind."]),
      draft([], { returnDays: 45 }),
    ];
    expect(await save(ws, first, 1)).toBe("ok");
    expect(await newest(ws)).toEqual({ version: 2, policy: first });
    expect(await save(ws, second, 1)).toBe("changed");
    expect(await newest(ws)).toEqual({ version: 2, policy: first });
    expect(await save(ws, second, 2)).toBe("ok");
    expect(await newest(ws)).toEqual({ version: 3, policy: second });
    expect(await book(ws)).toMatchObject({
      policyVersion: 3,
      days: second.days,
    });
  });

  test("two at the same moment: one is saved, the other is told", async () => {
    const ws = await bareWorkspace();
    let second: Promise<unknown> | undefined;
    const first = await withWorkspace(ws, async (tx) => {
      const result = await savePolicy(
        tx,
        { userId: "a1", workspaceId: ws, role: "admin" },
        draft(["Be kind."]),
        1,
      );
      // The other one starts before this one is committed.
      second = save(ws, draft(["Be strict."]), 1).catch((e) => e);
      await new Promise((done) => setTimeout(done, 500));
      return result;
    });
    expect([first, await second]).toEqual(["ok", "changed"]);
    expect(await newest(ws)).toEqual({
      version: 2,
      policy: draft(["Be kind."]),
    });
  });

  test("the same policy makes no version", async () => {
    const ws = await bareWorkspace();
    expect(await save(ws, draft(), 1)).toBe("same");
    expect(await newest(ws)).toEqual(start);
    expect(await save(ws, draft(["Be kind."]), 1)).toBe("ok");
    expect(await save(ws, draft(["Be  kind.\n"]), 2)).toBe("same");
    expect((await newest(ws)).version).toBe(2);
  });

  test("a clause is checked where it is written, whoever calls", async () => {
    const ws = await bareWorkspace();
    expect(await save(ws, draft(["Be\nkind."]), 1)).toBe("ok");
    expect((await newest(ws)).policy.clauses).toEqual(["Be kind."]);
    for (const clause of ["4.1 Refund everything", "Be\u0085kind."])
      await expect(save(ws, draft([clause]), 2)).rejects.toThrow();
    await expect(save(ws, draft([], { reportDays: 0 }), 2)).rejects.toThrow();
    expect((await newest(ws)).version).toBe(2);
  });

  test("a guest's shop keeps so many versions, and a real one any number", async () => {
    const ws = await bareWorkspace();
    // The first saved one is version 2, so the numbers go one further.
    await withWorkspace(ws, (tx) =>
      tx.insert(policyVersions).values(
        Array.from({ length: guestLimits.versions - 1 }, (_, i) => ({
          workspaceId: ws,
          version: i + 2,
          days: { ...builtInDays, returnDays: i + 1 },
          clauses: [],
          author: "a1",
        })),
      ),
    );
    const guest = { guest: true } as const;
    expect(await save(ws, draft(["Be kind."]), 50, guest)).toBe("ok");
    expect(await save(ws, draft(["Be strict."]), 51, guest)).toBe("full");
    expect((await newest(ws)).version).toBe(51);
    expect(await save(ws, draft(["Be strict."]), 51)).toBe("ok");
  });

  test("another shop's policy stays as it is", async () => {
    const [mine, other] = [await bareWorkspace(), await bareWorkspace()];
    expect(await save(mine, draft(["Be kind."]), 1)).toBe("ok");
    expect(await newest(other)).toEqual(start);
    expect(await withWorkspace(other, savedPolicies)).toEqual([]);
    expect(await save(other, draft(["Be strict."]), 1)).toBe("ok");
    expect((await newest(mine)).policy.clauses).toEqual(["Be kind."]);
  });

  test("the versions are listed newest first, each with who saved it", async () => {
    const ws = await bareWorkspace();
    await save(ws, draft(["Be kind."]), 1);
    await save(ws, draft([], { returnDays: 45 }), 2, { userId: "a2" });
    expect(await withWorkspace(ws, savedPolicies)).toMatchObject([
      { version: 3, policy: draft([], { returnDays: 45 }), author: "a2" },
      { version: 2, policy: draft(["Be kind."]), author: "a1" },
    ]);
  });
});

describe("what a change stops", () => {
  const now = new Date();
  const reply: Seed = { ...lateYes, actions: ["reply_only"] };
  /** Four in force, one of them about a late parcel. */
  const four: Seed[] = [
    lateYes,
    { ...lateYes, kind: "final_sale_damage" },
    { ...reply, kind: "policy_silent" },
    { ...reply, kind: "policy_conflict" },
  ];
  async function withAnswers(seeds: Seed[]) {
    const ws = await bareWorkspace();
    await withWorkspace(ws, async (tx) => {
      for (const seed of seeds) await seedAnswer(tx, seed, now);
    });
    return ws;
  }
  const stops = (ws: string, next: PolicyDraft) =>
    withWorkspace(ws, (tx) => whatStops(tx, next, now));
  const [clause, days] = [
    draft(["Gift cards are final."]),
    draft([], { reportDays: 45 }),
  ];

  test("every answer in force, and for good those about late parcels when their days change", async () => {
    const ws = await withAnswers(four);
    expect(await stops(ws, clause)).toEqual({ answers: 4, forGood: 0 });
    expect(await stops(ws, days)).toEqual({ answers: 4, forGood: 1 });
    expect(await stops(await bareWorkspace(), days)).toEqual({
      answers: 0,
      forGood: 0,
    });
  });

  test("an answer that already stopped is not counted", async () => {
    const ws = await withAnswers([
      ...four,
      { ...lateYes, retiredAt: now },
      { ...lateYes, wrongAt: now },
      { ...lateYes, reviewOn: now },
    ]);
    expect(await stops(ws, days)).toEqual({ answers: 4, forGood: 1 });
    // All stop with a new version. One is then given under that.
    await save(ws, clause, 1);
    expect(await stops(ws, days)).toEqual({ answers: 0, forGood: 0 });
    await withWorkspace(ws, (tx) =>
      seedAnswer(tx, { ...lateYes, policyVersion: 2 }, now),
    );
    expect(await stops(ws, days)).toEqual({ answers: 1, forGood: 1 });
  });

  test.each([
    ["a clause", clause],
    ["the days to report damage", days],
  ])("what it says of %s is what then happens", async (_, next) => {
    const ws = await withAnswers(four);
    const said = await stops(ws, next);
    expect(await save(ws, next, 1)).toBe("ok");
    const after = await withWorkspace(ws, (tx) => listAnswers(tx, now));
    expect({
      answers: after.filter((a) => a.stops.length).length,
      forGood: after.filter((a) => a.otherDays).length,
    }).toEqual(said);
  });

  test("it writes nothing and locks nothing", async () => {
    const ws = await withAnswers(four);
    await withWorkspace(ws, async (tx) => {
      // Postgres refuses to write here, and to lock a row.
      await tx.execute(sql`set transaction read only`);
      expect((await whatStops(tx, days, now)).answers).toBe(4);
      const { rows } = await tx.execute(
        sql`select 1 from pg_locks where pid = pg_backend_pid() and locktype = 'advisory'`,
      );
      expect(rows).toEqual([]);
    });
  });
});

describe("a change in words", () => {
  const changes = (before: string[], after: string[]) =>
    policyChanges(draft(before), draft(after));

  test("the days, in the order of the screen", () => {
    expect(policyChanges(draft(), draft())).toEqual([]);
    expect(
      policyChanges(
        draft(),
        draft([], {
          returnDays: 45,
          reportDays: 60,
          lostAfterDays: 1,
          priceClaimDays: 7,
        }),
      ),
    ).toEqual([
      "Return window: 30 days to 45 days",
      "Reporting damage: 30 days to 60 days",
      "Lost parcel: 7 days to 1 day",
      "Price claims: 14 days to 7 days",
    ]);
  });

  test.each<[string, string[], string[], string[]]>([
    ["none", ["A.", "B."], ["A.", "B."], []],
    ["one added", ["A."], ["A.", "B."], ['8.2 added: "B."']],
    [
      "the second of three removed",
      ["Be kind.", "Gift cards are final.", "Be quick."],
      ["Be kind.", "Be quick."],
      ['8.2 removed: "Gift cards are final."', "8.3 is now 8.2"],
    ],
    ["one changed", ["A.", "B."], ["A.", "C."], ['8.2 changed: "B." to "C."']],
    [
      "one removed, a later one changed",
      ["A.", "B.", "C.", "D."],
      ["B.", "C.", "E."],
      [
        '8.1 removed: "A."',
        "8.2 is now 8.1",
        "8.3 is now 8.2",
        '8.4 is now 8.3 and changed: "D." to "E."',
      ],
    ],
    [
      "one put before another",
      ["A."],
      ["B.", "A."],
      ['8.1 added: "B."', "8.1 is now 8.2"],
    ],
    [
      "two that changed places",
      ["A.", "B."],
      ["B.", "A."],
      ['8.1 removed: "A."', "8.2 is now 8.1", '8.2 added: "A."'],
    ],
    [
      "the same words twice, one of them removed",
      ["A.", "A."],
      ["A."],
      ['8.2 removed: "A."'],
    ],
    [
      "all removed",
      ["A.", "B."],
      [],
      ['8.1 removed: "A."', '8.2 removed: "B."'],
    ],
  ])("%s", (_, before, after, lines) =>
    expect(changes(before, after)).toEqual(lines));

  test("days and clauses at once", () => {
    expect(policyChanges(draft(), draft(["A."], { returnDays: 45 }))).toEqual([
      "Return window: 30 days to 45 days",
      '8.1 added: "A."',
    ]);
  });
});
