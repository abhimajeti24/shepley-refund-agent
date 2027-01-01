import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { story } from "@/app/(app)/cases/[id]/story";
import { openAsk } from "@/asks/asks";
import { cases, executions, shopOrders } from "@/db/schema";
import { undo } from "@/flows/start";
import { tools } from "@/mcp/tools";
import type { Proposal } from "@/shop/actions";
import { noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { amountOf } from "@/shopify/order";
import { cancelAtShopify, giveBack } from "../e2e/shopify-stand-in";
import { owner } from "./helpers/db";
import type { Store } from "./helpers/in-store";
import { amount, plain } from "./helpers/shopify";

// Whoever has a case may pay by hand. Whatever another case did on the order of
// theirs, or may have done, and however sure that is, they have to read it: on the
// page of the case and in both tools of a connected app.

const { cancelIt, packing, refundHat, store } = await vi.hoisted(
  () => import("./helpers/in-store"),
);

const credit: Proposal = {
  ...refundHat,
  action: "store_credit",
  lines: [],
  amountCents: 500,
};
const again: Proposal = {
  ...refundHat,
  action: "replacement",
  amountCents: null,
};
/** What the case that reads it is about: something else than the other one. */
const tent: Proposal = {
  ...refundHat,
  lines: [{ lineId: "100701", quantity: 1 }],
  amountCents: 9720,
};

/** What its page and a connected app say first, which has to be the same. */
async function first(s: Store, about: string, askId?: string) {
  const page = (await s.in((tx) => story(tx, about, s.admin)))?.left;
  const app = async (name: string, id: string) =>
    ((await tools[name].run(s.admin, { id })) as { read_first?: string[] })
      .read_first ?? [];
  expect(await app("get_case", about)).toEqual(page);
  if (askId) expect(await app("get_question", askId)).toEqual(page);
  return page;
}

type Asked = Awaited<ReturnType<Store["ask"]>>;
type Does = (s: Store, a: Asked, p: Proposal) => Promise<unknown>;
const row = async (
  s: Store,
  { proposalId }: Asked,
  state: typeof executions.$inferInsert.state,
  sent = true,
) => {
  await s.in((tx) =>
    tx.insert(executions).values({
      workspaceId: s.workspaceId,
      id: `exe_${randomUUID()}`,
      proposalId,
      state,
      sentAt: sent ? sql`clock_timestamp() - interval '60 seconds'` : null,
    }),
  );
};
/** It arrives in Shopify, and a copy shows it. */
const arrives: Does = async (s, { proposalId }, p) => {
  const note = noteOf((await s.row(proposalId)).id);
  if (p === cancelIt) cancelAtShopify(s.order, note);
  else giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, note);
  await s.copy();
};
const goes: Does = async (s, a) => {
  await s.yes(a);
  expect(await s.send(a)).toBe("done");
};
/** Shopify does not answer a copy, so each order stays as the last one wrote it. */
const noCopies = (s: Store) => {
  s.it.on.Sender = Array<number>(60).fill(503);
};
const copies = async (s: Store) => {
  s.it.on = {};
  await s.copy();
};
/** What becomes of the money of the last refund on it, and what that comes to. */
function moneyIs(s: Store, status: "SUCCESS" | "FAILURE") {
  const last = s.order.refunds.at(-1);
  if (!last) throw new Error("No refund");
  for (const t of last.transactions.nodes) t.status = status;
  const back = s.order.refunds
    .filter((r) => r.transactions.nodes.every((t) => t.status === "SUCCESS"))
    .reduce((sum, r) => sum + Number(r.totalRefundedSet.shopMoney.amount), 0);
  s.order.totalRefundedSet = amount(amountOf(Math.round(back * 100)));
}

const started = (noun: string) =>
  `A ${noun} for another case of this order was started, and`;
const open = (noun: string) =>
  `${started(noun)} it isn't clear yet whether it went out. Until it is, Shepley sends no other refund or cancellation on this order. Look at order 1007 in Shopify before you refund anything.`;
const already = (what: string) =>
  `Already on order 1007: ${what}. Look whether that covers this before you give more.`;
const had = (p: Proposal, how = "") =>
  already(
    p === cancelIt
      ? `cancelled${how}, $148.86 refunded${how}`
      : `$23.33 refunded${how}`,
  );

/** In doubt, and a person says that it went out. What Shopify shows by then is there. */
const said: Does = async (s, a) => {
  await row(s, a, "in_doubt");
  return itWentOut(s, a);
};
const itWentOut = async (s: Store, a: Asked) => {
  await answerWentOut(s, a);
  await s.copy();
};
const answerWentOut = async (s: Store, a: Asked, about = s.caseId) => {
  const { id } = await s.in((tx) =>
    openAsk(tx, {
      caseId: about,
      proposalId: a.proposalId,
      rule: "in_doubt",
      question: "Did it?",
      found: [],
      wouldDo: "",
    }),
  );
  expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
};
const OPEN =
  "The last copy from Shopify shows a refund on order 1007 that gave no money back, or not yet. Look at it there before you refund anything.";
const SHORT =
  "The last copy from Shopify shows order 1007 as cancelled, and not all of the money went back. Look there before you refund anything or say no.";
/** What can be there of the money of a cancelled order, and what that comes to. */
const moneyOfIt: [string, (s: Store, note: string) => void, string[]][] = [
  [
    "no refund",
    (s, note) => cancelAtShopify(s.order, note, []),
    [already("cancelled"), SHORT],
  ],
  [
    "a refund that failed",
    (s, note) => cancelAtShopify(s.order, note, ["FAILURE"]),
    [already("cancelled"), SHORT, OPEN],
  ],
  [
    "a refund on its way",
    (s, note) => cancelAtShopify(s.order, note, ["PENDING"]),
    [already("cancelled"), SHORT, OPEN],
  ],
  [
    "a part that staff gave",
    (s, note) => {
      cancelAtShopify(s.order, note, []);
      giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines);
    },
    [already("cancelled, $23.33 refunded"), SHORT],
  ],
  [
    "all of it back",
    (s, note) => cancelAtShopify(s.order, note),
    [already("cancelled, $148.86 refunded")],
  ],
];

/** Every state that the code knows of something sent, and what it comes to. */
const sent: [string, Does, (noun: string, p: Proposal) => string[]][] = [
  ["sent, and not heard of", (s, a) => row(s, a, "pending"), (n) => [open(n)]],
  ["in doubt", (s, a) => row(s, a, "in_doubt"), (n) => [open(n)]],
  [
    "in doubt, and a copy shows it",
    async (s, a, p) => {
      await row(s, a, "in_doubt");
      await arrives(s, a, p);
    },
    // A copy ties no cancellation to its case.
    (n, p) => (p === cancelIt ? [had(p), open(n)] : [had(p)]),
  ],
  [
    "in doubt for good, as its words are deleted",
    async (s, a) => {
      await row(s, a, "in_doubt");
      await owner.query(
        "update cases set state = 'taken_over', blanked_at = now() where id = $1",
        [s.caseId],
      );
    },
    (n) => [
      `${started(n)} nobody could confirm whether it went out. That case can't be answered any more, so look at order 1007 in Shopify first.`,
    ],
  ],
  [
    "said not to have gone out",
    (s, a) => row(s, a, "refused"),
    (n) => [
      `${started(n)} a person said that it didn't go out. It can still turn up, so look at order 1007 in Shopify first.`,
    ],
  ],
  [
    "said not to have gone out, and it turned up",
    async (s, a, p) => {
      await row(s, a, "refused");
      await arrives(s, a, p);
    },
    (_, p) => [had(p)],
  ],
  ["done", goes, (_, p) => [had(p)]],
  [
    "done, and the copy after it failed",
    async (s, a) => {
      await s.yes(a);
      noCopies(s);
      expect(await s.send(a)).toBe("done");
    },
    (_, p) => [had(p)],
  ],
  [
    "done on a person's word, and Shopify does not show it",
    async (s, a) => {
      await s.yes(a);
      await said(s, a, refundHat);
    },
    (_, p) => [had(p, " as a person said")],
  ],
  ["claimed, and not sent", (s, a) => row(s, a, "pending", false), () => []],
  [
    "refused before it was sent",
    (s, a) => row(s, a, "refused", false),
    () => [],
  ],
  ["undone", (s, a) => row(s, a, "undone", false), () => []],
  ["only asked about", async () => {}, () => []],
];
/** Only of a refund: another reason why the copy shows the order as cancelled. */
const cancelledSince: (typeof sent)[number] = [
  "said not to have gone out, and staff cancelled the order",
  async (s, a) => {
    await row(s, a, "refused");
    await s.in((tx) =>
      tx
        .update(shopOrders)
        .set({ status: "cancelled" })
        .where(eq(shopOrders.number, 1007)),
    );
  },
  (n) => [
    already("cancelled"),
    `${started(n)} a person said that it didn't go out. It can still turn up, so look at order 1007 in Shopify first.`,
  ],
];
/** Only of a cancellation: Shopify cancelled the order, with this of its money. */
const cancelled: typeof sent = moneyOfIt.flatMap(([money, does, lines]) => {
  const shown: Does = async (s, a) => {
    await s.yes(a);
    await row(s, a, "in_doubt");
    does(s, noteOf((await s.row(a.proposalId)).id));
  };
  return [
    [
      `said to have gone out, with ${money}`,
      async (s, a, p) => {
        await shown(s, a, p);
        await itWentOut(s, a);
      },
      () => lines,
    ],
    [
      `in doubt, with ${money}`,
      async (s, a, p) => {
        await shown(s, a, p);
        await s.copy();
      },
      (n) => [...lines, open(n)],
    ],
  ] satisfies typeof sent;
});
/**
 * Only of a cancellation: a copy is made while its money is on its way, and then
 * Shopify shows all of it back. What counts is which of the two is newer.
 */
const EARLIER =
  "An earlier copy from Shopify showed order 1007 as cancelled, and not all of the money went back. Look there before you refund anything or say no.";
const onTheWay = async (s: Store, a: Asked) => {
  await row(s, a, "in_doubt");
  cancelAtShopify(s.order, noteOf((await s.row(a.proposalId)).id), ["PENDING"]);
  await s.copy();
  moneyIs(s, "SUCCESS");
  noCopies(s);
};
const confirmed: [string, Does][] = [
  [
    "done",
    async (s, a) => {
      await s.yes(a);
      await onTheWay(s, a);
      await s.in((tx) => tx.update(executions).set({ state: "pending" }));
      expect(await s.send(a)).toBe("done");
    },
  ],
  [
    "said to have gone out, and shown as done at that moment",
    async (s, a) => {
      await s.yes(a);
      await onTheWay(s, a);
      await answerWentOut(s, a);
    },
  ],
];
const since: [string, (s: Store) => Promise<unknown>, string[]][] = [
  ["no copy", async () => {}, [had(cancelIt), OPEN]],
  ["a copy with all of it", copies, [had(cancelIt)]],
  [
    "a copy without the money",
    async (s) => {
      moneyIs(s, "FAILURE");
      await copies(s);
    },
    [already("cancelled"), SHORT, OPEN],
  ],
  [
    "a copy with all of it, and one without the money",
    async (s) => {
      await copies(s);
      moneyIs(s, "FAILURE");
      await copies(s);
    },
    [already("cancelled"), SHORT, OPEN],
  ],
  [
    // Nobody knows by then how old what is stored of the order is.
    "a copy that did not show the order",
    async (s) => {
      s.it.orders = [plain(1009)];
      await copies(s);
    },
    [had(cancelIt), EARLIER, OPEN],
  ],
  [
    "a copy of the very same moment",
    (s) =>
      owner.query(
        "update shop_customers c set copied_at = x.updated_at from executions x where x.workspace_id = c.workspace_id and c.workspace_id = $1",
        [s.workspaceId],
      ),
    [already("cancelled"), SHORT, OPEN],
  ],
  [
    // `blank_now` takes the time away with the name.
    "no time of the copy",
    (s) =>
      owner.query(
        "update shop_customers set copied_at = null where workspace_id = $1",
        [s.workspaceId],
      ),
    [had(cancelIt), SHORT, OPEN],
  ],
];
const byAge: typeof sent = confirmed.flatMap(([how, does]) =>
  since.map(([then, copied, lines]): (typeof sent)[number] => [
    `${how}, and since then ${then}`,
    async (s, a, p) => {
      await does(s, a, p);
      await copied(s);
    },
    () => lines,
  ]),
);
/** The same of what staff do in Shopify themselves. */
const byHand: typeof sent = [
  [
    "done",
    goes,
    (_, p) => [
      already(
        p === credit ? "$5.00 given in store credit" : "1 replacement sent",
      ),
    ],
  ],
  [
    "said to be done, and not written down",
    (s, a) => s.yes(a),
    (n) => [
      `Staff said for another case that the ${n} for order 1007 is done in Shopify. Shepley has not closed that case with it. Look there before you do it again.`,
    ],
  ],
  [
    "said to be done, and stopped",
    async (s, a) => {
      await s.yes(a);
      expect(await undo(s.admin, a.id)).toBe("undone");
    },
    (n) => [
      `Staff said for another case that the ${n} for order 1007 is done in Shopify, and then stopped it here. Look there before you do it again.`,
    ],
  ],
  ["only asked about", async () => {}, () => []],
];

test.each([
  ...sent.flatMap(([how, does, says]) => [
    { noun: "refund", how, p: refundHat, does, says },
    { noun: "cancellation", how, p: cancelIt, does, says },
  ]),
  {
    noun: "refund",
    how: cancelledSince[0],
    p: refundHat,
    does: cancelledSince[1],
    says: cancelledSince[2],
  },
  ...[...cancelled, ...byAge].map(([how, does, says]) => ({
    noun: "cancellation",
    how,
    p: cancelIt,
    does,
    says,
  })),
  ...byHand.flatMap(([how, does, says]) => [
    { noun: "store credit of $5.00", how, p: credit, does, says },
    { noun: "replacement", how, p: again, does, says },
  ]),
])("a $noun for another case, $how", async ({ noun, p, does, says }) => {
  const s = await store(p === cancelIt ? packing() : undefined);
  s.it.orders.push(plain(1009));
  // Each has its copy before, or it would be a newer one than `does` leaves.
  const ids = [await s.ticket(), await s.ticket(), await s.ticket()];
  for (const id of ids) await copyFor(s.workspaceId, id);
  await does(s, await s.ask(p), p);
  const expected = says(noun, p);
  const other = async (q?: Proposal) => {
    const id = ids.pop() ?? "";
    return { id, ask: q && (await s.ask(q, id)) };
  };
  const same = await other(tent);
  expect(await first(s, same.id, same.ask?.id)).toEqual(expected);
  await s.answer(same.ask?.id ?? "", { choice: "take_over" });
  expect(await first(s, same.id, same.ask?.id)).toEqual(expected);
  // About another order nobody has to know.
  const else_ = await other({ ...tent, orderNumber: 1009 });
  expect(await first(s, else_.id, else_.ask?.id)).toEqual([]);
  // Without a draft it can be about any order, so each is named.
  const none = await other();
  await s.in((tx) =>
    tx.update(cases).set({ state: "taken_over" }).where(eq(cases.id, none.id)),
  );
  expect(await first(s, none.id)).toEqual(
    expected.map((text) => text.replaceAll("this order", "order 1007")),
  );
});

const ALREADY_NOT =
  "Shepley did not close the case with it, so no reply was released. Look there before you do it again.";
test.each([
  [
    "stopped",
    "is done in Shopify, and then stopped it here. Look there before you do it again.",
  ],
  ["not written down", `is done in Shopify. ${ALREADY_NOT}`],
])("staff's own word that was %s is not read as being of the next draft", async (how, rest) => {
  const s = await store();
  const said = await s.yes(await s.ask(credit));
  if (how === "stopped") expect(await undo(s.admin, said.id)).toBe("undone");
  const asked = await s.askAgain(said);
  await s.answer(asked.id, {
    choice: "decline",
    reason: "Give the money back.",
  });
  const next = await s.ask(refundHat);
  const expected = [
    `Staff said that the store credit of $5.00 for order 1007 ${rest}`,
  ];
  expect(await first(s, s.caseId, next.id)).toEqual(expected);
  await s.answer(next.id, { choice: "take_over" });
  expect(await first(s, s.caseId, next.id)).toEqual(expected);
});

test("no money is told twice: what Shopify shows, what staff gave there and a person's word", async () => {
  const s = await store();
  const word = sent.find(([how]) => how.includes("person's word"));
  await word?.[1](s, await s.ask(refundHat), refundHat);
  const other = await s.ticket();
  await copyFor(s.workspaceId, other);
  const { id } = await s.ask(tent, other);
  // Something else that staff gave back there.
  giveBack(s.order, 1000, ["SUCCESS"], [{ lineId: "100701", quantity: 1 }]);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([
    already("$10.00 refunded, $23.33 refunded as a person said"),
  ]);
  // Then the one that the person meant.
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([already("$33.33 refunded")]);
});

test("a person's word keeps its amount beside money that may be the same", async () => {
  const s = await store();
  const a = await s.ask(refundHat);
  await s.yes(a);
  await said(s, a, refundHat);
  const other = await s.ticket();
  const { id } = await s.ask(tent, other);
  // One of its two payments failed, so nobody can tell what it was for.
  giveBack(s.order, 1000, ["SUCCESS", "FAILURE"], []);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([
    already(
      "$10.00 refunded, $23.33 refunded as a person said, perhaps partly the same money",
    ),
    OPEN,
  ]);
  // Once Shopify shows the one that the person meant, it is told once.
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([already("$33.33 refunded"), OPEN]);
});

test("so does the word on a cancellation, beside what staff gave back", async () => {
  const s = await store(packing());
  const a = await s.ask(cancelIt);
  await s.yes(a);
  await said(s, a, cancelIt);
  const other = await s.ticket();
  const { id } = await s.ask(tent, other);
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([
    already(
      "cancelled as a person said, $23.33 refunded, $148.86 refunded as a person said, perhaps partly the same money",
    ),
  ]);
});

test("once all of an order came back a word on a part of it adds nothing", async () => {
  const s = await store(packing());
  const a = await s.ask(refundHat);
  await s.yes(a);
  await said(s, a, refundHat);
  const other = await s.ticket();
  const { id } = await s.ask(tent, other);
  cancelAtShopify(s.order, "They called");
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, id)).toEqual([had(cancelIt)]);
});

test("nor where a part of that is the case's own", async () => {
  const s = await store();
  const a = await s.ask(refundHat);
  await s.yes(a);
  await said(s, a, refundHat);
  const other = await s.ticket();
  const mine = await s.ask(refundHat, other);
  await row(s, mine, "done");
  await s.in((tx) =>
    tx.update(cases).set({ state: "taken_over" }).where(eq(cases.id, other)),
  );
  const note = noteOf((await s.row(mine.proposalId)).id);
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, note);
  giveBack(s.order, 12553, ["SUCCESS"], []);
  await copyFor(s.workspaceId, other);
  expect(await first(s, other, mine.id)).toEqual([
    "Refunded $23.33. Shepley released no reply.",
    already("$125.53 refunded"),
  ]);
});

test("nor more than the order cost, where a cancellation counts what was given back before", async () => {
  const s = await store(packing());
  const other = await s.ticket();
  const a = await s.ask(cancelIt);
  await s.yes(a);
  await row(s, a, "pending");
  // Staff were faster with a part of it.
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines);
  await s.copy();
  cancelAtShopify(s.order, noteOf((await s.row(a.proposalId)).id));
  noCopies(s);
  expect(await s.send(a)).toBe("done");
  const { id } = await s.ask(tent, other);
  expect(await first(s, other, id)).toEqual([had(cancelIt)]);
});

test("two words that are more than the order cost: perhaps partly the same money", async () => {
  const s = await store(packing());
  const a = await s.ask(refundHat);
  const [second, other] = [await s.ticket(), await s.ticket()];
  const b = await s.ask(cancelIt, second);
  for (const [asked, about] of [
    [a, s.caseId],
    [b, second],
  ] as const) {
    await row(s, asked, "in_doubt");
    await answerWentOut(s, asked, about);
  }
  const { id } = await s.ask(tent, other);
  expect(await first(s, other, id)).toEqual([
    already(
      "cancelled as a person said, $172.19 refunded as a person said, perhaps partly the same money",
    ),
  ]);
});

test("a refund that Shopify took back again: the newer copy tells", async () => {
  const s = await store();
  const other = await s.ticket();
  await goes(s, await s.ask(refundHat), refundHat);
  const { id } = await s.ask(tent, other);
  expect(await first(s, other, id)).toEqual([had(refundHat)]);
  moneyIs(s, "FAILURE");
  await s.copy();
  expect(await first(s, other, id)).toEqual([OPEN]);
  // What staff gave since then says nothing of it.
  const third = await s.ticket();
  await s.send(await s.yes(await s.ask(credit, third)));
  expect(await first(s, other, id)).toEqual([
    already("$5.00 given in store credit"),
    OPEN,
  ]);
});

test("a refund that Shopify confirmed after a copy of an order cancelled without its money", async () => {
  const s = await store(packing());
  const other = await s.ticket();
  const a = await s.ask(refundHat);
  await s.yes(a);
  await row(s, a, "pending");
  cancelAtShopify(s.order, null, []);
  await s.copy();
  const note = noteOf((await s.row(a.proposalId)).id);
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, note);
  noCopies(s);
  expect(await s.send(a)).toBe("done");
  const { id } = await s.ask(tent, other);
  expect(await first(s, other, id)).toEqual([
    already("cancelled, $23.33 refunded"),
    SHORT,
  ]);
  // The next copy has it too, and it is told once.
  await copies(s);
  expect(await first(s, other, id)).toEqual([
    already("cancelled, $23.33 refunded"),
    SHORT,
  ]);
});

test("staff's refund is told beside the case's own, where the copy after that failed", async () => {
  const s = await store();
  giveBack(s.order, 1000, ["SUCCESS"], [{ lineId: "100701", quantity: 1 }]);
  await s.copy();
  const a = await s.ask(refundHat);
  await s.yes(a);
  await s.in((tx) => tx.update(cases).set({ state: "taken_over" }));
  noCopies(s);
  await row(s, a, "pending");
  const note = noteOf((await s.row(a.proposalId)).id);
  giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, note);
  expect(await s.send(a)).toBe("done");
  expect(await first(s, s.caseId, a.id)).toEqual([
    "Refunded $23.33. Shepley released no reply.",
    already("$10.00 refunded"),
  ]);
});

test("money of staff's that has not arrived is said as well", async () => {
  const s = await store();
  const { id } = await s.ask(tent);
  giveBack(s.order, 1000, ["PENDING"], [{ lineId: "100701", quantity: 1 }]);
  await s.copy();
  expect(await first(s, s.caseId, id)).toEqual([
    "The last copy from Shopify shows a refund on order 1007 that gave no money back, or not yet. Look at it there before you refund anything.",
  ]);
});

test("a case's own refund and another's credit: both, and its own once", async () => {
  const s = await store();
  await goes(s, await s.ask(credit), credit);
  const mine = await s.ticket();
  await copyFor(s.workspaceId, mine);
  const a = await s.ask(refundHat, mine);
  await row(s, a, "refused");
  await s.in((tx) =>
    tx.update(cases).set({ state: "taken_over" }).where(eq(cases.id, mine)),
  );
  await arrives(s, a, refundHat);
  expect(await first(s, mine)).toEqual([
    "Shopify shows the refund of $23.33 on order 1007 after all. Look there before you refund anything.",
    "Shepley sends nothing more for this case, and released no reply.",
    already("$5.00 given in store credit"),
  ]);
});

describe.each(
  moneyOfIt,
)("a case's own cancellation, and %s", (money, does, lines) => {
  // Its own line says that the order is cancelled.
  const rest = {
    "a part that staff gave": [already("$23.33 refunded"), SHORT],
    "all of it back": [],
  }[money] ?? [SHORT];
  const open = lines.includes(OPEN) ? [OPEN] : [];
  const shows =
    "Shopify shows order 1007 as cancelled now. Look there before you refund anything.";
  test.each([
    ["nobody knows", "in_doubt", [shows, ...open, ...rest]],
    [
      "a person said that it didn't go out",
      "refused",
      [
        shows,
        ...open,
        "Shepley sends nothing more for this case, and released no reply.",
        ...rest,
      ],
    ],
  ] as const)("%s", async (_, state, expected) => {
    const s = await store(packing());
    const a = await s.ask(cancelIt);
    await row(s, a, state);
    does(s, noteOf((await s.row(a.proposalId)).id));
    await s.copy();
    expect(await first(s, s.caseId, a.id)).toEqual(expected);
    await s.in((tx) => tx.update(cases).set({ state: "taken_over" }));
    expect(await first(s, s.caseId, a.id)).toEqual(expected);
  });
});

describe("a case's own cancellation that Shopify showed as done, taken over meanwhile", () => {
  const all =
    "Cancelled order 1007 and refunded all that was left of it. Shepley released no reply.";
  const only = "Cancelled order 1007. Shepley released no reply.";
  test.each(since)("and since then %s", async (_, copied, [told, ...lines]) => {
    const s = await store(packing());
    const a = await s.ask(cancelIt);
    await s.yes(a);
    await onTheWay(s, a);
    await s.in(async (tx) => {
      await tx.update(executions).set({ state: "pending" });
      await tx.update(cases).set({ state: "taken_over" });
    });
    expect(await s.send(a)).toBe("done");
    await copied(s);
    expect(await first(s, s.caseId, a.id)).toEqual([
      told === had(cancelIt) ? all : only,
      ...lines,
    ]);
  });
});

test("a case's own refund, and an order that the last copy did not show", async () => {
  const s = await store(packing());
  const a = await s.ask(refundHat);
  await row(s, a, "refused");
  await s.in((tx) => tx.update(cases).set({ state: "taken_over" }));
  cancelAtShopify(s.order, null, []);
  await s.copy();
  s.it.orders = [plain(1009)];
  await s.copy();
  expect(await first(s, s.caseId, a.id)).toEqual([
    "Look at order 1007 in Shopify first. This refund can still turn up there.",
    "The last copy from Shopify did not show order 1007 for this customer, so Shepley does not know what stands there.",
    "Shepley sends nothing more for this case, and released no reply. If it isn't there, do in Shopify what is still to do.",
    already("cancelled"),
    EARLIER,
  ]);
});

test("two other cases of which staff said the same: that once", async () => {
  const s = await store();
  await s.yes(await s.ask(again));
  await s.yes(await s.ask(again, await s.ticket()));
  const other = await s.ticket();
  const { id } = await s.ask(tent, other);
  expect(await first(s, other, id)).toEqual([
    "Staff said for another case that the replacement for order 1007 is done in Shopify. Shepley has not closed that case with it. Look there before you do it again.",
  ]);
});

test("staff's refund on its way, beside the case's own: told where its own line does not say it", async () => {
  const s = await store();
  const a = await s.ask(refundHat);
  await goes(s, a, refundHat);
  await s.in((tx) => tx.update(cases).set({ state: "taken_over" }));
  giveBack(s.order, 1000, ["PENDING"], [{ lineId: "100701", quantity: 1 }]);
  await s.copy();
  const own = "Refunded $23.33. Shepley released no reply.";
  expect(await first(s, s.caseId, a.id)).toEqual([own, OPEN]);
});

test("a case's own refund on its way is told once", async () => {
  const s = await store();
  const a = await s.ask(refundHat);
  await row(s, a, "in_doubt");
  const note = noteOf((await s.row(a.proposalId)).id);
  giveBack(s.order, 2333, ["PENDING"], refundHat.lines, note);
  await s.copy();
  expect(await first(s, s.caseId, a.id)).toEqual([
    "Nobody knows whether this refund went out. Look at order 1007 in Shopify before you refund anything.",
    OPEN,
  ]);
});
