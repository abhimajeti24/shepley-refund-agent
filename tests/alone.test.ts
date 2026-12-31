import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { openCase } from "@/agent/cases";
import OrdersPage from "@/app/(app)/shop/page";
import { type Alone, aloneIn, aloneWords } from "@/asks/alone";
import { type Choice, decide, openAsk, undoDecision } from "@/asks/asks";
import type { Role } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { type Proposal, saveProposal } from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";
import { person, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";

// What Shepley would have done alone in a real shop, where a person has the last
// word on everything.

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
afterAll(() => shopify.close());
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));
beforeEach(() => {
  asking = new Headers();
});

const reply: Proposal = {
  action: "reply_only",
  orderNumber: null,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};
const other: Proposal = { ...reply, reply: "Another text." };
const of = (action: Proposal["action"]): Proposal => ({
  ...reply,
  action,
  orderNumber: 1007,
});

type Shop = Awaited<ReturnType<typeof shopify.ready>>;
/** A question with this rule, and what a person said to it: nothing without. */
type Asked = [rule: string, choice?: Choice["choice"] | "undone", p?: Proposal];

const inShop = <T>(s: Shop, work: Parameters<typeof withWorkspace<T>>[1]) =>
  withWorkspace(s.workspaceId, work);
const count = (s: Shop) => inShop(s, aloneIn);

async function put(s: Shop, caseId: string, rule: string, p: Proposal) {
  return inShop(s, async (tx) => {
    const { id: proposalId, hash } = await saveProposal(tx, caseId, p, "crew");
    const { id } = await openAsk(tx, {
      caseId,
      proposalId,
      rule,
      question: "Go ahead?",
      found: [],
      wouldDo: "",
    });
    return { id, hash, proposalId };
  });
}
const newCase = (s: Shop) =>
  inShop(s, (tx) =>
    openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Hat",
      message: "",
    }),
  );
/** A case with these questions, one after another. */
async function asked(s: Shop, ...all: Asked[]) {
  const caseId = await newCase(s);
  for (const [rule, choice, p = reply] of all) {
    const { id, hash, proposalId } = await put(s, caseId, rule, p);
    // Written as `decide` does, which takes less than the count has to bear.
    if (choice)
      await owner.query(
        `insert into decisions (workspace_id, ask_id, choice, proposal_id, proposal_hash, user_id)
         values ($1, $2, $3, $4, $5, $6)`,
        [s.workspaceId, id, choice, proposalId, hash, s.admin.userId],
      );
  }
  return caseId;
}
const counted = (cases: number, alone: number, otherwise: number): Alone => ({
  cases,
  alone,
  otherwise,
});

describe("what counts", () => {
  const yes: Asked = ["real_shop", "approve"];
  test.for<[string, Asked[], Alone]>([
    ["a plain yes", [yes], counted(1, 1, 0)],
    ["a change", [["real_shop", "change"]], counted(1, 1, 1)],
    ["a no", [["real_shop", "decline"]], counted(1, 1, 1)],
    ["taken over", [["real_shop", "take_over"]], counted(1, 1, 1)],
    ["no answer yet", [["real_shop"]], counted(0, 0, 0)],
    ["another rule", [["over_limit", "approve"]], counted(1, 0, 0)],
    ["another rule and a no", [["over_limit", "decline"]], counted(1, 0, 0)],
    // Shepley had stopped by itself, before it came to this.
    ["another rule first", [["over_limit", "decline"], yes], counted(1, 0, 0)],
    [
      "another rule first, that nobody answered",
      [["shopify_down"], yes],
      counted(1, 0, 0),
    ],
    [
      "another rule first, that nobody answered, and a no",
      [["shopify_down"], ["real_shop", "decline"]],
      counted(1, 0, 0),
    ],
    // The order changed meanwhile, and the gate still had only this.
    ["put again", [["real_shop"], yes], counted(1, 1, 0)],
    [
      "put again, and a no",
      [["real_shop"], ["real_shop", "decline"]],
      counted(1, 1, 1),
    ],
    // What came of the yes has a question of its own.
    ["in doubt after a yes", [yes, ["in_doubt"]], counted(1, 0, 0)],
    [
      "in doubt, and it went out",
      [yes, ["in_doubt", "went_out"]],
      counted(1, 0, 0),
    ],
    [
      "in doubt, and it didn't",
      [yes, ["in_doubt", "take_over"]],
      counted(1, 0, 0),
    ],
    ["refused by Shopify", [yes, ["unable", "take_over"]], counted(1, 0, 0)],
    // The question that follows a no is there because of it.
    [
      "a no, and then another rule",
      [
        ["real_shop", "decline"],
        ["declined", "approve"],
      ],
      counted(1, 1, 1),
    ],
    [
      "a no that still waits for more",
      [["real_shop", "decline"], ["declined"]],
      counted(1, 1, 1),
    ],
    ["a no, and then a yes", [["real_shop", "decline"], yes], counted(1, 1, 1)],
    ["a yes taken back", [yes, ["undone"]], counted(1, 1, 1)],
    [
      "a later yes taken back",
      [yes, ["facts_changed", "approve"], ["undone"]],
      counted(1, 0, 0),
    ],
    // The order changed after the yes, and the gate still had only this.
    [
      "a yes, put again, and no",
      [yes, ["real_shop", "decline"]],
      counted(1, 1, 1),
    ],
    [
      "a yes, put again, and taken over",
      [yes, ["real_shop", "take_over"]],
      counted(1, 1, 1),
    ],
    [
      "a yes, put again, and a change",
      [yes, ["real_shop", "change"]],
      counted(1, 1, 1),
    ],
    ["a yes, put again, and a yes", [yes, yes], counted(1, 1, 0)],
    [
      "a yes, put again, and no answer yet",
      [yes, ["real_shop"]],
      counted(1, 1, 0),
    ],
    [
      "a yes, put again twice, and no",
      [yes, ["real_shop"], ["real_shop", "decline"]],
      counted(1, 1, 1),
    ],
    [
      "two yeses, the later one taken back",
      [yes, yes, ["undone"]],
      counted(1, 1, 1),
    ],
    [
      "a no after two yeses, and then another rule",
      [yes, yes, ["real_shop", "decline"], ["declined"]],
      counted(1, 1, 1),
    ],
    [
      "put again, not answered, and then taken back",
      [yes, ["real_shop"], ["undone"]],
      counted(1, 0, 0),
    ],
    // From another rule on, nobody knows what Shepley would have done.
    [
      "a yes, another rule, and no",
      [yes, ["over_limit", "approve"], ["real_shop", "decline"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, another rule, and taken over",
      [yes, ["over_limit", "approve"], ["real_shop", "take_over"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, another rule, and a change",
      [yes, ["over_limit", "approve"], ["real_shop", "change"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, another rule, and a yes",
      [yes, ["over_limit", "approve"], ["real_shop", "approve"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, another rule that nobody answered, and no",
      [yes, ["shopify_down"], ["real_shop", "decline"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, another rule, and a yes taken back",
      [yes, ["over_limit", "approve"], yes, ["undone"]],
      counted(1, 0, 0),
    ],
    [
      "a yes, and no to another rule",
      [yes, ["over_limit", "decline"]],
      counted(1, 0, 0),
    ],
    ["a refund", [["real_shop", "approve", of("refund")]], counted(1, 1, 0)],
    [
      "a cancellation",
      [["real_shop", "approve", of("cancel_order")]],
      counted(1, 1, 0),
    ],
  ])("%s", async ([, questions, expected]) => {
    const s = await shopify.ready();
    await asked(s, ...questions);
    expect(await count(s)).toEqual(expected);
  });

  test("not what Shepley cannot do in Shopify, and staff do", async () => {
    const s = await shopify.ready();
    const byStaff = (
      ["store_credit", "replacement", "return_label"] as const
    ).filter(doneByHand);
    expect(byStaff).toHaveLength(3);
    for (const action of byStaff)
      for (const choice of ["approve", "decline"] as const)
        await asked(s, ["real_shop", choice, of(action)]);
    expect(await count(s)).toEqual(counted(6, 0, 0));
  });

  test("each case once, and only those of this shop", async () => {
    const [s, neighbour] = [await shopify.ready(), await shopify.ready()];
    expect(await count(s)).toEqual(counted(0, 0, 0));
    await asked(s, yes);
    await asked(s, yes);
    await asked(s, ["real_shop", "decline"], ["real_shop", "decline"], yes);
    await asked(s, ["over_limit", "approve"]);
    await asked(s, ["real_shop"]);
    await newCase(s);
    await asked(neighbour, ["real_shop", "change"]);
    expect(await count(s)).toEqual(counted(4, 3, 1));
    expect(await count(neighbour)).toEqual(counted(1, 1, 1));
  });

  test("the answers as people give them, also once the words are deleted", async () => {
    const s = await shopify.ready();
    const answered = async (
      choice: (hash: string) => Choice,
      undo = false,
    ): Promise<string> => {
      const caseId = await newCase(s);
      const { id, hash } = await put(s, caseId, "real_shop", reply);
      expect(
        await inShop(s, (tx) => decide(tx, s.admin, id, choice(hash))),
      ).toEqual({ ok: true });
      if (undo) {
        expect(await inShop(s, (tx) => undoDecision(tx, s.admin, id))).toBe(
          "undone",
        );
        await put(s, caseId, "undone", reply);
      }
      return caseId;
    };
    const approve = (proposalHash: string): Choice => ({
      choice: "approve",
      proposalHash,
    });
    const all = [
      await answered(approve),
      await answered((seenHash) => ({
        choice: "change",
        proposal: other,
        seenHash,
      })),
      await answered(() => ({ choice: "decline", reason: "Not this." })),
      await answered(() => ({ choice: "take_over" })),
      await answered(approve, true),
    ];
    expect(await count(s)).toEqual(counted(5, 5, 4));
    // Every word of them is due once the app was removed for long enough.
    await owner.query(
      "update stores set removed_at = now() - interval '49 hours' where workspace_id = $1",
      [s.workspaceId],
    );
    for (const id of all)
      expect(
        (await inShop(s, (tx) => tx.execute(`select blank_case('${id}') as d`)))
          .rows,
      ).toEqual([{ d: true }]);
    expect(await count(s)).toEqual(counted(5, 5, 4));
  });
});

test("the sentence, from one case on", () => {
  const says = (...of: [number, number, number]) => aloneWords(counted(...of));
  const which = " Only cases that a person has answered count.";
  expect(says(40, 12, 1)).toBe(
    `Shepley would have done 12 of 40 cases alone. In 1 of them a person decided otherwise.${which}`,
  );
  expect(says(40, 12, 3)).toBe(
    `Shepley would have done 12 of 40 cases alone. In 3 of them a person decided otherwise.${which}`,
  );
  expect(says(40, 12, 0)).toBe(
    `Shepley would have done 12 of 40 cases alone. Nobody decided otherwise.${which}`,
  );
  expect(says(1, 1, 0)).toBe(
    `Shepley would have done 1 of 1 case alone. Nobody decided otherwise.${which}`,
  );
  expect(says(2, 1, 1)).toBe(
    `Shepley would have done 1 of 2 cases alone. A person decided otherwise.${which}`,
  );
  expect(says(40, 0, 0)).toBeNull();
  expect(says(0, 0, 0)).toBeNull();
});

describe("on the store's card", () => {
  const SAYS =
    "Shepley would have done 1 of 1 case alone. A person decided otherwise.";
  async function page(s: Shop) {
    const html = renderToStaticMarkup(
      await OrdersPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({}),
      }),
    );
    // Whole, and inside the card of this store.
    const card = html.slice(html.indexOf('id="connect"'));
    expect(card).toContain(s.address);
    return card;
  }
  async function as(s: Shop, role: Role) {
    const { userId, email } = await person(s.workspaceId, role);
    asking = await signIn(email);
    return userId;
  }

  test("an admin reads it, also a day after the sign-in, and nobody else does", async () => {
    const s = await shopify.ready();
    const admin = await as(s, "admin");
    expect(await page(s)).not.toContain("would have done");
    await asked(s, ["real_shop", "decline"]);
    expect(await page(s)).toContain(SAYS);
    await owner.query(
      "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
      [admin],
    );
    expect(await page(s)).toContain(SAYS);
    for (const role of ["viewer", "approver"] as const) {
      await as(s, role);
      expect(await page(s)).not.toContain("would have done");
    }
  });
});
