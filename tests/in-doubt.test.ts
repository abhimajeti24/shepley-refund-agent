import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { createElement, type ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { apiCase } from "@/api/cases";
import { Desk } from "@/app/(app)/asks/keys";
import { AskView } from "@/app/(app)/asks/screen";
import { whatIsLeft } from "@/app/(app)/cases/[id]/blanked";
import CasePage from "@/app/(app)/cases/[id]/page";
import { story } from "@/app/(app)/cases/[id]/story";
import { type Choice, openAsk } from "@/asks/asks";
import { askMail } from "@/asks/mail";
import { askDetail } from "@/asks/queries";
import { headingOf } from "@/asks/words";
import { isDue } from "@/daily/due";
import { withWorkspace } from "@/db/client";
import {
  asks,
  cases,
  decisions,
  executions,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { caseFlow, handOverStep } from "@/flows/case";
import { answerAsk, undo } from "@/flows/start";
import { offRecord } from "@/gate/record";
import { moment } from "@/lib/format";
import { tools } from "@/mcp/tools";
import { checkProposal, type Proposal, settledByOrder } from "@/shop/actions";
import { bookOf } from "@/shop/book";
import { execute } from "@/shop/executor";
import { sentOf } from "@/shop/sent";
import { noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { cancelAtShopify, giveBack } from "../e2e/shopify-stand-in";
import { crew } from "./helpers/crew";
import { caseOf, someone, workspaceWith } from "./helpers/customer";
import { owner } from "./helpers/db";
import type { Store } from "./helpers/in-store";
import {
  amount,
  inRupees,
  lately,
  orderAtShopify,
  plain,
} from "./helpers/shopify";

// A refund or a cancellation was sent, and nobody can say what became of it. A
// person is asked, and neither of their answers may pay twice or say too much.

const {
  answers,
  cancelIt,
  counts,
  hooks,
  packing,
  pastVolume,
  refundHat,
  reply,
  shopify,
  soon,
  step,
  stops,
  store,
  until,
} = await vi.hoisted(() => import("./helpers/in-store"));

/** Who has the page of a case open. */
const reader = vi.hoisted(() => ({ is: null as unknown }));
vi.mock("@/auth/page", () => ({ pageMember: async () => reader.is }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({}),
}));

const hat = [{ lineId: "100702", quantity: 1 }];
const credit: Proposal = {
  action: "store_credit",
  orderNumber: 1007,
  lines: [],
  amountCents: 500,
  clauses: ["7.1"],
  reply: "Your credit is there.",
};
const lastTry = () => {
  step.attempt = 4;
};
const always = (what: number) => Array<number>(60).fill(what);

type Ending = {
  /** The question whether it went out, or null when nobody was asked that. */
  askId: string;
  proposalId: string;
  /** Answers it, and gives how the case then ended. */
  say: (choice: "went_out" | "take_over") => Promise<string>;
  /** The same for an answer that was given some other way. */
  answered: () => Promise<string>;
};
/**
 * Runs a case whose draft a person approves, up to the question whether that went
 * out. `then` comes right after their yes.
 */
async function run(
  s: Store,
  p: Proposal = refundHat,
  then: (proposalId: string) => unknown = () => {},
): Promise<Ending | string> {
  await s.in((tx) =>
    tx
      .update(cases)
      .set({ replay: { turns: crew(p) } })
      .where(eq(cases.id, s.caseId)),
  );
  const asked = Promise.withResolvers<Ending>();
  const over = Promise.withResolvers<void>();
  let proposalId = "";
  answers.push(
    async (askId) => {
      const detail = await s.in((tx) => askDetail(tx, askId));
      proposalId = detail?.ask.proposalId ?? "";
      const proposalHash = detail?.proposal?.hash ?? "";
      const said = await s.answer(askId, { choice: "approve", proposalHash });
      // Thrown in here, it would only break the run, which has a way for that.
      if (typeof said === "string" || !said.ok)
        return asked.reject(new Error(`No yes: ${JSON.stringify(said)}`));
      s.it.calls = [];
      await then(proposalId);
    },
    async (askId) => {
      asked.resolve({
        askId,
        proposalId,
        say: async (choice) => {
          expect(await s.answer(askId, { choice })).toEqual({ ok: true });
          over.resolve();
          return ended;
        },
        answered: () => {
          over.resolve();
          return ended;
        },
      });
      await over.promise;
    },
  );
  const ended = caseFlow(s.workspaceId, s.caseId);
  return Promise.race([asked.promise, ended]);
}
// What was not asked must not wait for the next test.
afterEach(() => {
  answers.length = 0;
});
/** The same where it is sure to be asked. */
async function doubted(...given: Parameters<typeof run>) {
  const found = await run(...given);
  if (typeof found === "string") throw new Error(`Not asked, but ${found}`);
  return found;
}
/** Its row, as if this had been sent so many seconds ago and nobody heard of it. */
const sent =
  (s: Store, seconds: number, state: "pending" | "in_doubt" = "pending") =>
  (proposalId: string) =>
    s.in((tx) =>
      tx.insert(executions).values({
        workspaceId: s.workspaceId,
        id: `exe_${randomUUID()}`,
        proposalId,
        state,
        sentAt: sql`clock_timestamp() - make_interval(secs => ${seconds})`,
      }),
    );
const detailOf = async (s: Store, askId: string) => {
  const detail = await s.in((tx) => askDetail(tx, askId));
  if (!detail) throw new Error("no such ask");
  return detail;
};
const asksOf = (s: Store) =>
  s.in((tx) => tx.select().from(asks).orderBy(asks.createdAt));
const told = async (s: Store, caseId = s.caseId) => {
  const found = await s.in((tx) => story(tx, caseId, s.admin));
  if (!found) throw new Error("no such case");
  return { ...found, texts: found.entries.map((e) => e.text) };
};
/** What a connected app reads of the case, or of a question of it. */
const toApp = async (s: Store, askId?: string) => {
  const { output, run } = tools[askId ? "get_question" : "get_case"];
  const args = { id: askId ?? s.caseId };
  return output.parse(await run(s.admin, args)) as {
    read_first?: string[];
    outcome: { at: string | null; what: string } | null;
  };
};
/** What it reads in a list of the cases in one state, by the id of each. */
const listed = async (s: Store, state: string) => {
  const { output, run } = tools.list_cases;
  const got = output.parse(await run(s.admin, { state })) as {
    cases: { id: string; before_paying?: string }[];
  };
  return Object.fromEntries(got.cases.map((c) => [c.id, c.before_paying]));
};
const rows = (s: Store) =>
  s.in((tx) =>
    tx
      .select({
        id: shopActions.id,
        kind: shopActions.kind,
        cents: shopActions.amountCents,
        caseId: shopActions.caseId,
        createdAt: shopActions.createdAt,
      })
      .from(shopActions)
      .orderBy(shopActions.createdAt),
  );
/** No token works any more, as after the app was removed in Shopify. */
const noAccess = (s: Store) => {
  Object.assign(s.it, { access: [], refresh: [] });
};
const countsNothing = async (s: Store) =>
  expect(await pastVolume(s, 1, 1)).toBeNull();
/** How often Shopify was asked to act. */
const acted = (s: Store) => s.it.refunds.length + s.it.cancels.length;

const REFUND =
  "I can't tell whether this refund went out. Please look in Shopify.";
const CANCELLATION =
  "I can't tell whether this cancellation went out. Please look in Shopify.";

describe("every way that ends with something sent and not settled asks a person", () => {
  type Way = [string, (s: Store) => (proposalId: string) => unknown];
  const ways: Way[] = [
    [
      "the last try, and Shopify never says",
      (s) => () => {
        s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
        lastTry();
      },
    ],
    [
      "a run that breaks off after it was sent",
      (s) => () => {
        s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
      },
    ],
    [
      "the shop's own pause, on the last try",
      (s) => async (id) => {
        await sent(s, 31)(id);
        await stops[1][2](s, true);
        lastTry();
      },
    ],
    [
      "the shop's own pause, in a run that breaks off",
      (s) => async (id) => {
        await sent(s, 31)(id);
        await stops[1][2](s, true);
      },
    ],
    [
      "the stop for all shops, which would say that nothing went out",
      (s) => async (id) => {
        await sent(s, 31)(id);
        await stops[0][2](s, true);
      },
    ],
    [
      "access lost with the answer",
      (s) => () => {
        s.it.denied = ["refundCreate", "orderCancel"];
      },
    ],
    ["sent longer ago than Shopify remembers", (s) => sent(s, 24 * 3_600)],
    ["in doubt from an earlier step", (s) => sent(s, 60, "in_doubt")],
  ];
  test.each(
    ways.flatMap(([name, way]) => [
      [name, "refund", refundHat, REFUND, way] as const,
      [name, "cancellation", cancelIt, CANCELLATION, way] as const,
    ]),
  )("%s: a %s", async (_, __, p, question, way) => {
    const s = await store(p === cancelIt ? packing() : plain());
    const { askId, proposalId, say } = await doubted(s, p, way(s));
    const { ask, proposal } = await detailOf(s, askId);
    expect(ask).toMatchObject({ rule: "in_doubt", question, proposalId });
    expect(proposal?.id).toBe(proposalId);
    // Whatever stopped them says that nothing went out, or nothing at all.
    expect(ask.found.join("\n")).not.toMatch(
      /nothing went out|did not go out/i,
    );
    expect(await s.look()).toMatchObject({
      state: "waiting",
      reply: null,
      actions: [],
      executions: ["in_doubt"],
    });
    const { length } = s.it.calls;
    const before = acted(s);
    // Neither stop holds the answer, as it sends nothing.
    expect(await say("take_over")).toBe("taken_over");
    expect(acted(s)).toBe(before);
    expect(s.it.calls.slice(length).join()).not.toMatch(/Refund|Cancel\b/);
    expect(await asksOf(s)).toHaveLength(2);
  });

  test("a hand-over after too many pauses asks too", async () => {
    const s = await store();
    const asked = await s.approved();
    const over = () => handOverStep(s.workspaceId, s.caseId, asked.proposalId);
    await sent(s, 1)(asked.proposalId);
    expect(await over()).toMatchObject({
      ask: { rule: "in_doubt", proposalId: asked.proposalId },
    });
    // The step that asks looks first, so this has settled nothing yet.
    expect(await s.look()).toMatchObject({
      state: "working",
      executions: ["pending"],
    });
  });

  test("staff cancelled the order meanwhile: the question says so once", async () => {
    const s = await store(packing());
    const { askId } = await doubted(s, cancelIt, async (id) => {
      await sent(s, 31)(id);
      cancelAtShopify(s.order, "They called");
    });
    const { ask } = await detailOf(s, askId);
    expect(ask).toMatchObject({ rule: "in_doubt", question: CANCELLATION });
    const said = "Order 1007 was cancelled, but not by me.";
    expect(ask.found.filter((line) => line === said)).toHaveLength(1);
  });

  test("the same, and Shopify is away by the time of the question: it says so still", async () => {
    const s = await store(packing());
    const { askId } = await doubted(s, cancelIt, async (id) => {
      await sent(s, 31)(id);
      cancelAtShopify(s.order, "They called");
      s.it.on.Cancellation = ["yes", 503];
    });
    const { found } = (await detailOf(s, askId)).ask;
    expect(found).toContain("Order 1007 was cancelled, but not by me.");
    expect(found.join("\n")).toContain("but Shopify didn't answer.");
  });

  test("a payment that failed", async () => {
    const s = await store(plain());
    s.it.payments = "FAILURE";
    const { askId, say } = await doubted(s);
    const { ask } = await detailOf(s, askId);
    expect(ask).toMatchObject({ rule: "in_doubt", question: REFUND });
    expect(ask.found.join("\n")).toContain(
      "Shopify showed something that doesn't fit: a refund that failed or isn't as it was approved, or an order I can't read in full.",
    );
    expect(await say("take_over")).toBe("taken_over");
  });
});

describe("the question", () => {
  /** Of something that was sent a minute ago, with what Shopify shows by then. */
  async function found(
    p: Proposal,
    shows: (s: Store, note: string) => void,
    s?: Store,
  ) {
    const shop = s ?? (await store(p === cancelIt ? packing() : plain()));
    const { askId, proposalId } = await doubted(shop, p, async (id) => {
      await sent(shop, 60, "in_doubt")(id);
      shows(shop, noteOf((await shop.row(id)).id));
    });
    const { ask } = await detailOf(shop, askId);
    const row = await shop.row(proposalId);
    // The clock of the look is ours, and it can be the next minute.
    const looked = [ask.createdAt, new Date(+ask.createdAt - 60_000)]
      .map(moment)
      .find((at) => ask.found.join().includes(at));
    return {
      s: shop,
      row,
      found: ask.found.map((line) => line.replace(looked ?? "?", "NOW")),
    };
  }
  const again = "I looked again on NOW. Shopify showed";
  type Case = [string, Proposal, (s: Store, note: string) => void, string[]];
  const all = "$0.00 of this order was refunded in all.";
  const cases_: Case[] = [
    [
      "a refund that is not there",
      refundHat,
      () => {},
      [`${again} no refund of mine on this order. It can still turn up.`, all],
    ],
    [
      "one with its money on the way",
      refundHat,
      (s, note) => void giveBack(s.order, 2333, ["PENDING"], hat, note),
      [`${again} the refund, with its money still on the way.`, all],
    ],
    [
      "one without a payment",
      refundHat,
      (s, note) => void giveBack(s.order, 2333, [], hat, note),
      [`${again} the refund, but no payment with it.`, all],
    ],
    [
      "one that staff gave of the same amount",
      refundHat,
      (s) => void giveBack(s.order, 2333, ["SUCCESS"], hat),
      [
        `${again} no refund of mine on this order. It can still turn up.`,
        "$23.33 of this order was refunded in all.",
      ],
    ],
    [
      "an order that is not cancelled",
      cancelIt,
      () => {},
      [`${again} the order as not cancelled. That can still change.`, all],
    ],
    [
      "one cancelled with its money on the way",
      cancelIt,
      (s, note) => cancelAtShopify(s.order, note, ["PENDING"]),
      [
        `${again} the order as cancelled, with money still on its way back.`,
        all,
      ],
    ],
    [
      "one cancelled without its money",
      cancelIt,
      (s, note) => cancelAtShopify(s.order, note, []),
      [
        `${again} the order as cancelled, but not by whom, or not with all of its money back.`,
        all,
      ],
    ],
    [
      "one cancelled for another case",
      cancelIt,
      (s) => cancelAtShopify(s.order, noteOf(`exe_${randomUUID()}`)),
      [
        `${again} the order as cancelled for another case, or no longer showed it.`,
        "$148.86 of this order was refunded in all.",
      ],
    ],
    [
      "Shopify that does not answer",
      refundHat,
      (s) => {
        s.it.on.Acted = always(503);
      },
      [
        "I tried to look again on NOW, but Shopify didn't answer. So I don't know what it shows now.",
      ],
    ],
  ];
  test.each(cases_)("%s", async (_, p, shows, lines) => {
    const { row, found: said } = await found(p, shows);
    const what =
      p === cancelIt
        ? "cancelling order 1007 and refunding $148.86"
        : "a refund of $23.33 on order 1007";
    expect(said).toEqual([
      `I started this on ${moment(row.sentAt as Date)}: ${what}.`,
      ...lines,
      `What I do in Shopify has this note: ${noteOf(row.id)}`,
    ]);
  });

  // The reply was written for a cancellation that gives everything back.
  const plainly = "“It went out” closes the case and releases the reply.";
  const first =
    "“It went out” closes the case and releases the reply, which can say that all of the money goes back. If some of it is still missing in Shopify, give it back there first.";
  const without = (s: Store, by: string | null) =>
    cancelAtShopify(s.order, by, []);
  type Above = [string, Proposal, (s: Store, note: string) => unknown, string];
  test.each<Above>([
    ["cancelled without its money", cancelIt, without, first],
    [
      "cancelled by staff without its money",
      cancelIt,
      (s) => without(s, "They called"),
      first,
    ],
    [
      "cancelled without its money, and the order could not be copied",
      cancelIt,
      (s, note) => {
        without(s, note);
        s.it.on.Sender = always(503);
      },
      first,
    ],
    [
      "cancelled by staff with all of its money",
      cancelIt,
      (s) => cancelAtShopify(s.order, "They called"),
      plainly,
    ],
    [
      "cancelled with its money on the way",
      cancelIt,
      (s, note) => cancelAtShopify(s.order, note, ["PENDING"]),
      plainly,
    ],
    [
      "cancelled by staff with its money on the way",
      cancelIt,
      (s) => cancelAtShopify(s.order, "They called", ["PENDING"]),
      plainly,
    ],
    ["not cancelled", cancelIt, () => {}, plainly],
    [
      "a refund without a payment",
      refundHat,
      (s, note) => giveBack(s.order, 2333, [], hat, note),
      plainly,
    ],
  ])("what stands above the answers: %s", async (_, p, shows, line) => {
    const s = await store(p === cancelIt ? packing() : plain());
    const { askId } = await doubted(s, p, async (id) => {
      await sent(s, 60, "in_doubt")(id);
      shows(s, noteOf((await s.row(id)).id));
    });
    const page = await AskView({
      detail: await detailOf(s, askId),
      member: s.admin,
      level: 1,
      next: null,
    });
    const desk = {} as { children: ReactNode };
    const html = renderToStaticMarkup(createElement(Desk, desk, page));
    expect(/-went_out">(.*?)<\/p>/.exec(html)?.[1]).toBe(line);
  });

  test("Shopify that lets Shepley in no more", async () => {
    const other = await store(plain());
    const { askId } = await doubted(other, refundHat, async (id) => {
      await sent(other, 60, "in_doubt")(id);
      noAccess(other);
    });
    const { ask } = await detailOf(other, askId);
    expect(ask).toMatchObject({ rule: "in_doubt", question: REFUND });
    expect(ask.found.join("\n")).toMatch(
      /I tried to look again on .*, but Shopify no longer lets me in\. So I don't know what it shows now\./,
    );
    expect(ask.found.join("\n")).not.toContain("refunded in all");
  });

  test("Shopify that keeps them waiting: the question comes all the same", async () => {
    soon();
    const s = await store(plain());
    let from = 0;
    const { askId } = await doubted(s, refundHat, async (id) => {
      await sent(s, 60, "in_doubt")(id);
      s.it.held = ["Acted"];
      from = Date.now();
    });
    // The eight seconds, as `soon` makes them.
    expect(Date.now() - from).toBeLessThan(4_000);
    s.it.held = [];
    const { ask } = await detailOf(s, askId);
    expect(ask.found.join("\n")).toMatch(/but Shopify didn't answer\./);
  });

  test("a store that sells in rupees", async () => {
    const s = await store(inRupees(plain()), "INR");
    const { found: said } = await found(refundHat, () => {}, s);
    expect(said[0]).toContain("a refund of ₹23.33 on order 1007");
    expect(said).toContain("₹0.00 of this order was refunded in all.");
  });

  test("the mail names no customer, and says that this may have gone out", async () => {
    const s = await store(plain());
    const { askId } = await doubted(s, refundHat, (id) =>
      sent(s, 60, "in_doubt")(id),
    );
    const { ask, proposal } = await detailOf(s, askId);
    const about = proposal && {
      action: proposal.action,
      amountCents: proposal.amountCents,
      currency: "USD" as const,
      inStore: true,
    };
    const { subject, text } = askMail(ask, about, "first");
    expect(subject).toBe("A case is waiting for you: refund of $23.33");
    expect(text).toContain("It is about: a refund of $23.33.");
    expect(text).toContain("Why: Shepley cannot tell whether this went out.");
    expect(text).not.toMatch(/It would do|mara|1007|exe_|\bhat\b/i);
  });

  test("the API says that the case waits, and with which question", async () => {
    const s = await store(plain());
    const { say } = await doubted(s, refundHat, (id) =>
      sent(s, 60, "in_doubt")(id),
    );
    const asked = () => s.in((tx) => apiCase(tx, s.caseId));
    await owner.query(
      "update cases set idempotency_key = 'one' where workspace_id = $1",
      [s.workspaceId],
    );
    expect(await asked()).toMatchObject({
      state: "waiting",
      question: { text: REFUND },
      reply: null,
    });
    await say("take_over");
    expect(await asked()).toMatchObject({ state: "taken_over", reply: null });
  });
});

describe("what Shopify shows by the time it would be asked", () => {
  test("a refund that went out: the case is closed, and nobody is asked", async () => {
    const s = await store(plain());
    // The answer is lost, and so are the looks of the step that sent it.
    s.it.on = { Refund: ["lost"], Acted: [503] };
    expect(await run(s)).toBe("closed");
    expect(await asksOf(s)).toHaveLength(1);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: refundHat.reply,
      executions: ["done"],
      asked: 1,
      refunds: 1,
    });
    await counts(s, 1, 2333);
  });

  test("a cancellation that went through: the same", async () => {
    const s = await store(packing());
    s.it.on.Cancel = ["lost"];
    s.it.on.Cancellation = ["yes", 503];
    expect(await run(s, cancelIt)).toBe("closed");
    expect(await asksOf(s)).toHaveLength(1);
    expect(await s.look()).toMatchObject({
      state: "closed",
      executions: ["done"],
    });
    expect(s.it.cancels).toHaveLength(1);
  });

  test("what staff did was written down, and its step broke right after: closed, and nobody is asked", async () => {
    const s = await store(plain());
    expect(
      await run(s, credit, () =>
        s.in((tx) =>
          tx
            .update(cases)
            .set({ replay: { turns: crew(credit), flaky: true } })
            .where(eq(cases.id, s.caseId)),
        ),
      ),
    ).toBe("closed");
    expect(await asksOf(s)).toHaveLength(1);
    expect(await rows(s)).toMatchObject([{ kind: "store_credit" }]);
  });

  test("the sample shop has no such chance: there it is told as it always was", async () => {
    const ws = await workspaceWith(owner, null);
    await caseOf(owner, ws, someone());
    const { rowCount } = await owner.query(
      "select from executions where workspace_id = $1 and state = 'done'",
      [ws],
    );
    expect(rowCount).toBe(1);
    expect(await withWorkspace(ws, (tx) => sentOf(tx, "case1"))).toBeNull();
  });

  test("a copy found the refund, and now Shopify is away: closed too", async () => {
    const s = await store(plain());
    expect(
      await run(s, refundHat, async (id) => {
        await sent(s, 60, "in_doubt")(id);
        const { id: exe } = await s.row(id);
        giveBack(s.order, 2333, ["SUCCESS"], hat, noteOf(exe));
        await s.copy();
        s.it.on.Acted = always(503);
      }),
    ).toBe("closed");
    await counts(s, 1, 2333);
  });

  test("one that another step finished meanwhile is closed", async () => {
    const s = await store(plain());
    expect(
      await run(s, refundHat, async (id) => {
        await sent(s, 60)(id);
        await owner.query(
          "update executions set state = 'done' where workspace_id = $1",
          [s.workspaceId],
        );
        s.it.on.Sender = always(503);
      }),
    ).toBe("closed");
    expect(await asksOf(s)).toHaveLength(1);
  });
});

describe("the answers", () => {
  /** A question whether something went out that was sent a minute ago, and no run. */
  async function asking(
    s: Store,
    p: Proposal = refundHat,
    { about = s.caseId, seconds = 60 } = {},
  ) {
    // Of one order two at once are no longer let through, but whatever is there
    // has to be counted right.
    const { id: first, proposalId } =
      about === s.caseId
        ? await s.yes(await s.ask(p, about))
        : await s.slipped(p, about);
    await sent(s, seconds, "in_doubt")(proposalId);
    const row = await s.row(proposalId);
    const { id } = await s.in((tx) =>
      openAsk(tx, {
        caseId: about,
        proposalId,
        rule: "in_doubt",
        question: p.action === "refund" ? REFUND : CANCELLATION,
        found: [],
        wouldDo: "",
      }),
    );
    return { id, first, proposalId, row, note: noteOf(row.id) };
  }
  const refundShown = (s: Store, note: string | null, payments = ["SUCCESS"]) =>
    giveBack(s.order, 2333, payments, hat, note);
  const decisionOf = async (s: Store, askId: string) => {
    const [found] = await s.in((tx) =>
      tx.select().from(decisions).where(eq(decisions.askId, askId)),
    );
    return found;
  };
  const NOT_YET = {
    ok: false,
    why: "refused",
    problem:
      "Something may have gone out for this case. Say first whether it did.",
  };
  const no = (problem: string) => ({ ok: false, why: "refused", problem });
  const LOOK_FIRST =
    "Look at order 1007 in Shopify first. This refund can still turn up there.";
  const ENDED =
    "Shepley sends nothing more for this case, and released no reply.";
  const THEN = `${ENDED} If it isn't there, do in Shopify what is still to do.`;

  test("no other answer is taken, and nothing is stored of it", async () => {
    const s = await store();
    const { id, first, proposalId } = await asking(s);
    const detail = await detailOf(s, id);
    const proposalHash = detail.proposal?.hash ?? "";
    const change = (proposal: Proposal): Choice => ({
      choice: "change",
      proposal,
      seenHash: proposalHash,
    });
    for (const c of [
      { choice: "approve", proposalHash },
      change({ ...refundHat, amountCents: 2000 }),
      change(credit),
      change(reply),
      { choice: "decline", reason: "Look again." },
    ] satisfies Choice[])
      expect(await s.answer(id, c), c.choice).toEqual(NOT_YET);
    // Shopify is not even asked first, as for a yes that could count.
    expect(s.it.calls).toEqual([]);
    expect(await decisionOf(s, id)).toBeUndefined();
    expect(await s.look()).toMatchObject({
      state: "waiting",
      executions: ["in_doubt"],
      asked: 0,
    });
    // Nor can the yes before be taken back any more.
    expect(await undo(s.admin, first)).toBe("too_late");
    expect((await s.row(proposalId)).state).toBe("in_doubt");
  });

  test("whatever the question is, while something is not settled", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    const { id, hash } = await s.askAgain(asked);
    for (const action of [
      "store_credit",
      "replacement",
      "return_label",
    ] as const)
      expect(
        await s.answer(id, {
          choice: "change",
          proposal: {
            ...credit,
            action,
            lines: action === "store_credit" ? [] : hat,
            amountCents: action === "store_credit" ? 500 : null,
          },
          seenHash: hash,
        }),
        action,
      ).toEqual(NOT_YET);
    expect(await rows(s)).toEqual([]);
  });

  test("a case that they took over meanwhile stays theirs, though it went out", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on = { Refund: ["lost"], Acted: [503] };
    await s.later(asked);
    const { id } = await s.askAgain(asked);
    expect(await s.answer(id, { choice: "take_over" })).toEqual({ ok: true });
    expect(await s.send(asked)).toBe("done");
    expect(await s.look()).toMatchObject({
      state: "taken_over",
      reply: null,
      executions: ["done"],
      asked: 1,
    });
    await counts(s, 1, 2333);
  });

  test("only approvers answer, and Shopify is not asked for anybody else", async () => {
    const s = await store();
    const { id } = await asking(s);
    const viewer = await shopify.member(s.workspaceId, "viewer");
    s.it.calls = [];
    for (const choice of ["went_out", "take_over"] as const)
      expect(await answerAsk(viewer, id, { choice })).toBe("forbidden");
    expect(s.it.calls).toEqual([]);
    expect(await decisionOf(s, id)).toBeUndefined();
    const approver = await shopify.member(s.workspaceId, "approver");
    expect(await answerAsk(approver, id, { choice: "went_out" })).toEqual({
      ok: true,
    });
  });

  test("where nobody asks it, nothing can be said to have gone out", async () => {
    const s = await store();
    const { id } = await s.ask(refundHat);
    expect(await s.answer(id, { choice: "went_out" })).toEqual(
      no("Nobody asks whether something went out here."),
    );
    expect((await s.look()).state).toBe("waiting");
  });

  test.each([
    "went_out",
    "take_over",
  ] as const)("%s names no proposal, or it would be a yes to one", async (choice) => {
    const s = await store();
    const { id } = await asking(s);
    expect(await s.answer(id, { choice })).toEqual({ ok: true });
    expect(await decisionOf(s, id)).toMatchObject({
      choice,
      proposalId: null,
      proposalHash: null,
      reason: null,
      userId: s.admin.userId,
    });
  });

  test.each(
    stops.flatMap(([name, , stop]) =>
      (["went_out", "take_over"] as const).map(
        (choice) => [name, choice, stop] as const,
      ),
    ),
  )("stopped %s, %s is taken all the same", async (_, choice, stop) => {
    const s = await store();
    const { id } = await asking(s);
    await stop(s, true);
    expect(await s.answer(id, { choice })).toEqual({ ok: true });
    expect((await s.look()).state).toBe(
      choice === "went_out" ? "closed" : "taken_over",
    );
    expect(acted(s)).toBe(0);
  });

  describe("it went out", () => {
    test("Shopify shows the refund by then: settled with that, and told as seen", async () => {
      const s = await store();
      const { id, note } = await asking(s);
      const made = refundShown(s, note);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect(await s.look()).toMatchObject({
        state: "closed",
        reply: refundHat.reply,
        refundedInCopy: 2333,
        executions: ["done"],
      });
      expect(await rows(s)).toMatchObject([
        { id: made.id.replace(/.*\//, ""), caseId: s.caseId, cents: 2333 },
      ]);
      await counts(s, 1, 2333);
      const { texts } = await told(s);
      expect(texts).toContain("Refunded $23.33");
      expect(texts.join()).not.toContain("A person said");
    });

    test("the run ends with it, and carries nothing out", async () => {
      const s = await store(plain());
      const { askId, say } = await doubted(s, refundHat, (id) =>
        sent(s, 60, "in_doubt")(id),
      );
      expect(await say("went_out")).toBe("closed");
      expect(hooks.at(-1)).toBe(`ask:${askId}`);
    });

    test("Shopify does not show it: their word closes the case, and is told as that", async () => {
      const s = await store();
      const { id, row } = await asking(s);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect(await s.look()).toMatchObject({
        state: "closed",
        reply: refundHat.reply,
        executions: ["done"],
        asked: 0,
      });
      expect(await rows(s)).toEqual([
        {
          id: expect.stringMatching(/^act_/),
          kind: "refund",
          cents: 2333,
          caseId: s.caseId,
          createdAt: row.sentAt,
        },
      ]);
      await counts(s, 1, 2333);
      const { texts } = await told(s);
      expect(texts.at(-2)).toMatch(/ said that it went out$/);
      expect(texts.at(-1)).toBe(
        "A person said that the refund went out. Shepley did not see it in Shopify.",
      );
      expect(texts.join()).not.toContain("Refunded");
    });

    test.each([
      ["with our note", true],
      ["without it", false],
    ])("a copy finds the refund later, %s: its money counts once", async (_, ours) => {
      const s = await store(lately());
      const { id, note } = await asking(s);
      await s.answer(id, { choice: "went_out" });
      refundShown(s, ours ? note : null);
      await s.copy();
      expect(await rows(s)).toHaveLength(2);
      await counts(s, 1, 2333);
      const [{ id: order }] = await s.in((tx) => tx.select().from(shopOrders));
      const settled = await s.in((tx) => settledByOrder(tx, [order]));
      expect(settled.get(order)?.get("100702")).toBe(1);
      expect((await s.look()).refundedInCopy).toBe(2333);
      // What the gate says of the order counts it once as well.
      giveBack(s.order, 1000, ["SUCCESS"], []);
      await s.copy();
      const why = await s.in(async (tx) =>
        offRecord(
          tx,
          s.caseId,
          { ...refundHat, lines: [{ lineId: "100701", quantity: 1 }] },
          null,
          [],
          await bookOf(tx, s.caseId),
        ),
      );
      expect(why).toMatch(/^\$33\.33 was already refunded on this order, for/);
    });

    test("two that stand twice, and a cancellation of the rest that no copy has: all of the money counts", async () => {
      const s = await store(packing());
      const other = await s.ticket();
      await copyFor(s.workspaceId, other);
      const tent = await asking(s, {
        ...refundHat,
        lines: [{ lineId: "100701", quantity: 1 }],
        amountCents: 9339,
      });
      await s.answer(tent.id, { choice: "went_out" });
      giveBack(
        s.order,
        9339,
        ["SUCCESS"],
        [{ lineId: "100701", quantity: 1 }],
        tent.note,
      );
      await s.copy();
      await copyFor(s.workspaceId, other);
      const rest = await asking(
        s,
        { ...cancelIt, amountCents: 14886 - 9339 },
        { about: other },
      );
      await s.answer(rest.id, { choice: "went_out" });
      await counts(s, 2, 14886);
    });

    test("a refund of another amount is not taken for it", async () => {
      const s = await store();
      const { id } = await asking(s);
      await s.answer(id, { choice: "went_out" });
      giveBack(s.order, 1000, ["SUCCESS"], hat);
      await s.copy();
      await counts(s, 2, 3333);
    });

    test("one that staff gave long before it is not taken for it", async () => {
      const s = await store();
      const { id } = await asking(s);
      await s.answer(id, { choice: "went_out" });
      refundShown(s, null).processedAt = new Date(
        Date.now() - 600_000,
      ).toISOString();
      await s.copy();
      await counts(s, 2, 4666);
    });

    /** An order with three of the hat, and a second case about it. */
    async function threeHats() {
      const order = orderAtShopify();
      const line = order.lineItems.nodes[1];
      line.quantity = 3;
      line.originalTotalSet = amount("72.0");
      line.discountAllocations = [{ allocatedAmountSet: amount("7.2") }];
      line.taxLines = [{ priceSet: amount("5.19") }];
      const s = await store(order);
      const other = await s.ticket();
      await copyFor(s.workspaceId, other);
      return { s, other };
    }
    const settled = async (s: Store, line = "100702") => {
      const [{ id }] = await s.in((tx) =>
        tx.select().from(shopOrders).where(eq(shopOrders.number, 1007)),
      );
      const all = await s.in((tx) => settledByOrder(tx, [id]));
      return all.get(id)?.get(line) ?? 0;
    };
    /** As Shopify shows one that was asked for so many seconds ago. */
    const shownOf = (
      s: Store,
      note: string | null,
      secondsAgo: number,
      cents = 2333,
      lines = hat,
    ) => {
      const made = giveBack(s.order, cents, ["SUCCESS"], lines, note);
      made.processedAt = new Date(
        Date.now() - secondsAgo * 1_000,
      ).toISOString();
    };
    const wentOutBoth = async (s: Store, asked: { id: string }[]) => {
      for (const { id } of asked)
        expect(await s.answer(id, { choice: "went_out" })).toEqual({
          ok: true,
        });
    };
    /** Whether one more hat can be refunded, on a case of its own. */
    const thirdHat = async (s: Store) => {
      const third = await s.ticket();
      await copyFor(s.workspaceId, third);
      return s.in((tx) => checkProposal(tx, third, refundHat));
    };

    describe.each([
      ["ten minutes apart", 660, 60],
      ["ten minutes apart, the later one answered first", 60, 660],
      ["at the same moment", 60, 60],
    ])("two cases of one order, sent %s", (_, a, b) => {
      test.each([
        ["with our notes", true],
        ["without a note, as staff gave them back", false],
      ])("%s: each counts once, whichever Shopify shows first", async (_, ours) => {
        for (const firstShown of [0, 1]) {
          const { s, other } = await threeHats();
          const both = [
            { ...(await asking(s, refundHat, { seconds: a })), ago: a },
            {
              ...(await asking(s, refundHat, { about: other, seconds: b })),
              ago: b,
            },
          ];
          await wentOutBoth(s, both);
          await counts(s, 2, 4666);
          for (const i of [firstShown, 1 - firstShown]) {
            shownOf(s, ours ? both[i].note : null, both[i].ago);
            await s.copy();
            await counts(s, 2, 4666);
            expect(await settled(s)).toBe(2);
          }
          expect(await thirdHat(s)).toEqual({ ok: true });
          await s.copy();
          await counts(s, 2, 4666);
        }
      });

      test.each([
        ["with our notes", true],
        ["without a note", false],
      ])("both found by one copy, %s", async (_, ours) => {
        const { s, other } = await threeHats();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(s, refundHat, { about: other, seconds: b });
        await wentOutBoth(s, [one, two]);
        shownOf(s, ours ? one.note : null, a);
        shownOf(s, ours ? two.note : null, b);
        await s.copy();
        await counts(s, 2, 4666);
        expect(await settled(s)).toBe(2);
        expect(await thirdHat(s)).toEqual({ ok: true });
      });

      test("of different amounts, and one of them alone is shown", async () => {
        const { s, other } = await threeHats();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(
          s,
          { ...refundHat, amountCents: 2000 },
          { about: other, seconds: b },
        );
        await wentOutBoth(s, [one, two]);
        shownOf(s, two.note, b, 2000);
        await s.copy();
        await counts(s, 2, 4333);
        expect(await settled(s)).toBe(2);
        shownOf(s, one.note, a);
        await s.copy();
        await counts(s, 2, 4333);
        expect(await settled(s)).toBe(2);
      });

      test("staff gave one back before both: that one counts too", async () => {
        const { s, other } = await threeHats();
        shownOf(s, null, 3_600);
        await s.copy();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(s, refundHat, { about: other, seconds: b });
        await wentOutBoth(s, [one, two]);
        await counts(s, 3, 6999);
        shownOf(s, one.note, a);
        shownOf(s, two.note, b);
        await s.copy();
        await counts(s, 3, 6999);
        expect(await settled(s)).toBe(3);
      });

      test("a copy had staff's own refund before anybody said so: it stands for one of them", async () => {
        const { s, other } = await threeHats();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(s, refundHat, { about: other, seconds: b });
        shownOf(s, null, 0);
        await s.copy();
        await counts(s, 1, 2333);
        await wentOutBoth(s, [one, two]);
        await counts(s, 2, 4666);
        expect(await settled(s)).toBe(2);
        // The next one of theirs is of the other word.
        shownOf(s, null, 0);
        await s.copy();
        await counts(s, 2, 4666);
        expect(await settled(s)).toBe(2);
      });

      test("Shopify showed the first one at the answer: staff's own is of the other", async () => {
        const { s, other } = await threeHats();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(s, refundHat, { about: other, seconds: b });
        shownOf(s, one.note, a);
        await wentOutBoth(s, [one, two]);
        await counts(s, 2, 4666);
        shownOf(s, null, 0);
        await s.copy();
        await counts(s, 2, 4666);
        expect(await settled(s)).toBe(2);
      });

      test("our note says which one it is of, though it looks like the other", async () => {
        const { s, other } = await threeHats();
        const one = await asking(s, refundHat, { seconds: a });
        const two = await asking(
          s,
          { ...refundHat, amountCents: 2000 },
          { about: other, seconds: b },
        );
        shownOf(s, two.note, 0);
        await s.copy();
        await wentOutBoth(s, [one, two]);
        await counts(s, 2, 4666);
        expect(await settled(s)).toBe(2);
      });
    });

    test("Shepley refunded a hat for another case since, and no copy came of it: staff's own is of the word", async () => {
      const { s, other } = await threeHats();
      const { id } = await asking(s, refundHat, { about: other });
      await wentOutBoth(s, [{ id }]);
      const asked = await s.approved();
      s.it.on.Sender = always(503);
      expect(await s.send(asked)).toBe("done");
      s.it.on = {};
      await counts(s, 2, 4666);
      shownOf(s, null, 0);
      await s.copy();
      await counts(s, 2, 4666);
      expect(await settled(s)).toBe(2);
    });

    test("Shopify's clock is four minutes behind ours: it counts once", async () => {
      const s = await store();
      const { id } = await asking(s);
      await wentOutBoth(s, [{ id }]);
      shownOf(s, null, 60 + 240);
      await s.copy();
      await counts(s, 1, 2333);
    });

    test("our note names it, whatever the amount is, and whether the copy or the word was first", async () => {
      for (const copyFirst of [true, false]) {
        const s = await store();
        const { id, note } = await asking(s);
        shownOf(s, note, 60, 1000);
        if (copyFirst) await s.copy();
        await wentOutBoth(s, [{ id }]);
        await s.copy();
        await counts(s, 1, 1000);
        expect(await settled(s)).toBe(1);
      }
    });

    test("our note on a refund of another order hides nothing on this one", async () => {
      const s = await store();
      const { id, note } = await asking(s);
      await wentOutBoth(s, [{ id }]);
      const second = orderAtShopify(1008);
      s.it.orders = [s.order, second];
      giveBack(second, 2333, ["SUCCESS"], [], note);
      await s.copy();
      await counts(s, 2, 4666);
      expect(await settled(s)).toBe(1);
    });

    test("one that staff gave for another item is not taken for it", async () => {
      const tent = [{ lineId: "100701", quantity: 1 }];
      for (const copyFirst of [true, false]) {
        const s = await store();
        const { id } = await asking(s);
        shownOf(s, null, 0, 2333, tent);
        if (copyFirst) await s.copy();
        await wentOutBoth(s, [{ id }]);
        await s.copy();
        await counts(s, 2, 4666);
        expect([await settled(s), await settled(s, "100701")]).toEqual([1, 1]);
      }
    });

    test("the refund of a case whose words were deleted, and of one that somebody took over", async () => {
      for (const gone of ["blanked_at = now()", "state = 'taken_over'"]) {
        const s = await store();
        const { id, note } = await asking(s);
        await wentOutBoth(s, [{ id }]);
        const other = await s.ticket();
        await owner.query(`update cases set ${gone} where id = $1`, [s.caseId]);
        shownOf(s, note, 60);
        expect(await copyFor(s.workspaceId, other)).toBe("copied");
        await counts(s, 1, 2333);
        expect(await settled(s)).toBe(1);
      }
    });

    describe("while the other one is being stored", () => {
      /** Does this while the order is held, and `first` once it waits for that. */
      async function held(
        s: Store,
        doing: () => Promise<unknown>,
        first: (db: PoolClient, orderId: string) => Promise<unknown>,
      ) {
        const db = await owner.connect();
        try {
          await db.query("begin");
          const { rows } = await db.query(
            "select id from shop_orders where workspace_id = $1 for update",
            [s.workspaceId],
          );
          const done = doing();
          await vi.waitFor(
            async () => {
              const waits = await db.query(
                "select 1 from pg_stat_activity where datname = current_database() and pg_backend_pid() = any (pg_blocking_pids(pid))",
              );
              expect(waits.rowCount).toBe(1);
            },
            { timeout: 5_000, interval: 20 },
          );
          await first(db, rows[0].id);
          await db.query("commit");
          return await done;
        } finally {
          db.release();
        }
      }

      test("a word waits for the copy that has staff's refund", async () => {
        const s = await store();
        const { id } = await asking(s);
        const said = await held(
          s,
          () => s.answer(id, { choice: "went_out" }),
          (db, orderId) =>
            db.query(
              `insert into shop_actions (workspace_id, id, order_id, kind, amount_cents, lines)
               values ($1, '77', $2, 'refund', 2333, $3)`,
              [s.workspaceId, orderId, JSON.stringify(hat)],
            ),
        );
        expect(said).toEqual({ ok: true });
        expect(await rows(s)).toHaveLength(2);
        await counts(s, 1, 2333);
      });

      test("a copy waits for the word", async () => {
        const s = await store();
        const { row } = await asking(s);
        shownOf(s, null, 0);
        await held(s, s.copy, (db, orderId) =>
          db.query(
            `insert into shop_actions (workspace_id, id, order_id, kind, amount_cents, lines, case_id, execution_id, created_at)
             values ($1, 'act_1', $2, 'refund', 2333, $3, $4, $5, $6)`,
            [
              s.workspaceId,
              orderId,
              JSON.stringify(hat),
              s.caseId,
              row.id,
              row.sentAt,
            ],
          ),
        );
        expect(await rows(s)).toHaveLength(2);
        await counts(s, 1, 2333);
      });
    });

    test("a cancellation on their word, and Shopify shows it later: once too", async () => {
      const s = await store(packing());
      const { id, note } = await asking(s, cancelIt);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect(await rows(s)).toMatchObject([
        { kind: "cancel_order", cents: 14886, caseId: s.caseId },
      ]);
      await counts(s, 1, 14886);
      expect((await told(s)).texts.at(-1)).toBe(
        "A person said that the cancellation went out. Shepley did not see it in Shopify.",
      );
      cancelAtShopify(s.order, note);
      await s.copy();
      expect(await rows(s)).toHaveLength(2);
      await counts(s, 1, 14886);
    });

    const SOMETHING =
      "Shopify showed something of it, but not that it was finished.";
    test.each<[string, Proposal, (s: Store, note: string) => unknown, string]>([
      [
        "a refund without a payment",
        refundHat,
        (s, note) => refundShown(s, note, []),
        SOMETHING,
      ],
      [
        "a refund whose payment failed",
        refundHat,
        (s, note) => refundShown(s, note, ["FAILURE"]),
        "Shepley did not see in Shopify that it did.",
      ],
      [
        "an order that is cancelled without its money",
        cancelIt,
        (s, note) => cancelAtShopify(s.order, note, []),
        SOMETHING,
      ],
    ])("Shopify shows %s: not told as unseen, nor once its words are deleted", async (_, p, shows, how) => {
      const s = await store(p === cancelIt ? packing() : undefined);
      const { id, note } = await asking(s, p);
      shows(s, note);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      const words = `A person said that the ${p === cancelIt ? "cancellation" : "refund"} went out. ${how}`;
      expect((await told(s)).texts.at(-1)).toBe(words);
      await owner.query(
        "update cases set blanked_at = now() where workspace_id = $1",
        [s.workspaceId],
      );
      const left = await s.in((tx) => whatIsLeft(tx, s.caseId, s.admin));
      expect(left?.done).toBe(words);
    });

    test("its money is still on the way: closed, and told as that", async () => {
      const s = await store();
      const { id, note } = await asking(s);
      refundShown(s, note, ["PENDING"]);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect((await told(s)).texts.at(-1)).toBe(
        "A person said that the refund went out. Shopify showed its money still on the way.",
      );
      await counts(s, 1, 2333);
      // It arrives.
      s.order.refunds = [];
      refundShown(s, note);
      await s.copy();
      await counts(s, 1, 2333);
    });

    test.each<[string, (s: Store) => unknown]>([
      [
        "does not answer",
        (s) => {
          s.it.on.Acted = always(503);
        },
      ],
      ["lets nobody in any more", noAccess],
    ])("Shopify %s: their word is enough", async (_, away) => {
      const s = await store();
      const { id } = await asking(s);
      await away(s);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect((await s.look()).state).toBe("closed");
      expect((await told(s)).texts.at(-1)).toMatch(/did not see it in Shopify/);
    });
  });

  describe("it didn't", () => {
    test.each([
      ["refund", refundHat],
      ["cancellation", cancelIt],
    ])("Shopify shows this %s at that moment: it is said, and only the other answer is left", async (noun, p) => {
      const s = await store(p === cancelIt ? packing() : undefined);
      const { id, note } = await asking(s, p);
      if (p === cancelIt) cancelAtShopify(s.order, note);
      else refundShown(s, note);
      const shown = {
        ok: false,
        why: "shown",
        problem: `Shopify shows this ${noun} now.`,
      };
      expect(await s.answer(id, { choice: "take_over" })).toEqual(shown);
      // Asked as often as they like.
      expect(await s.answer(id, { choice: "take_over" })).toEqual(shown);
      expect(await decisionOf(s, id)).toBeUndefined();
      expect((await s.look()).state).toBe("waiting");
      // The order beside the question shows it too.
      expect((await s.look()).refundedInCopy).toBe(p.amountCents);
      if (p === refundHat) expect((await detailOf(s, id)).shown).toBe(true);
      expect(await s.answer(id, { choice: "went_out" })).toEqual({ ok: true });
      expect(await s.look()).toMatchObject({
        state: "closed",
        executions: ["done"],
      });
    });

    test.each([
      60,
      24 * 3_600,
    ])("its money is on the way, %i seconds after: not taken, as it would become untrue", async (seconds) => {
      const s = await store();
      const { id, note } = await asking(s, refundHat, { seconds });
      refundShown(s, note, ["PENDING"]);
      expect(await s.answer(id, { choice: "take_over" })).toEqual(
        no("Shopify shows this refund now, with its money still on the way."),
      );
      expect((await s.look()).state).toBe("waiting");
    });

    test("it is there without a payment: not taken on the first day, and after that it is up to them", async () => {
      const s = await store();
      const { id, note, proposalId, row } = await asking(s);
      refundShown(s, note, []);
      expect(await s.answer(id, { choice: "take_over" })).toEqual(
        no(
          `Shopify shows something of this refund now, and may still be at it. You can say that it didn't go out from ${moment(new Date(+(row.sentAt ?? 0) + 23 * 3_600_000 + 60_000))} on.`,
        ),
      );
      await owner.query(
        "update executions set sent_at = sent_at - interval '24 hours' where workspace_id = $1",
        [s.workspaceId],
      );
      expect(await s.answer(id, { choice: "take_over" })).toEqual({ ok: true });
      expect((await s.row(proposalId)).state).toBe("refused");
    });

    test("the case is theirs, and says what is left to do", async () => {
      const s = await store();
      const { id, row, proposalId } = await asking(s);
      expect(await s.answer(id, { choice: "take_over" })).toEqual({ ok: true });
      expect(await s.look()).toMatchObject({
        state: "taken_over",
        reply: null,
        actions: [],
        executions: ["refused"],
      });
      // It keeps when it was sent, which is what holds everything back.
      expect((await s.row(proposalId)).sentAt).toEqual(row.sentAt);
      await countsNothing(s);
      const { texts, left } = await told(s);
      expect(texts.at(-2)).toMatch(/ said that it didn't go out$/);
      expect(texts.at(-1)).toBe("Shepley sends nothing more for this case");
      expect(texts.join()).not.toMatch(/couldn't carry it out|took over/);
      expect(left).toEqual([LOOK_FIRST, THEN]);
    });

    test("nothing goes out for this case ever again, whichever way it comes", async () => {
      const s = await store();
      const { id, first, proposalId } = await asking(s);
      expect(await s.answer(id, { choice: "take_over" })).toEqual({ ok: true });
      s.it.calls = [];
      const still = async (how: string) => {
        expect(acted(s), how).toBe(0);
        expect(await rows(s), how).toEqual([]);
        expect(await s.look(), how).toMatchObject({
          state: "taken_over",
          reply: null,
        });
      };
      const back = () =>
        s.in((tx) =>
          tx
            .update(cases)
            .set({ state: "taken_over" })
            .where(eq(cases.id, s.caseId)),
        );
      // The step that sends runs once more, on its last try too.
      for (const last of [false, true])
        expect(await s.send({ id: first, proposalId }, last)).toBe("refused");
      expect(await execute(s.workspaceId, proposalId)).toBe("refused");
      await still("the step again");
      // Finishing it oneself, a change, a no with a reason.
      for (const c of [
        { choice: "went_out" },
        { choice: "change", proposal: reply, seenHash: "" },
        { choice: "change", proposal: credit, seenHash: "" },
        { choice: "decline", reason: "Try again." },
      ] satisfies Choice[])
        expect(await s.answer(id, c)).toMatchObject({ why: "answered" });
      expect(await undo(s.admin, first)).toBe("too_late");
      expect(await undo(s.admin, id)).not.toBe("undone");
      await still("another answer");
      // A new draft with a yes, for everything that a case can end with.
      for (const p of [
        { ...refundHat, amountCents: 2000 },
        credit,
        reply,
        refundHat,
      ]) {
        const asked = await s.ask(p);
        await s.answer(asked.id, {
          choice: "approve",
          proposalHash: asked.hash,
        });
        expect(await s.send(asked), p.action).toBe("refused");
        await back();
      }
      await still("a new draft");
      // The crew starts again, and has another draft.
      const before = (await asksOf(s)).length;
      await s.in((tx) =>
        tx
          .update(cases)
          .set({
            replay: { turns: crew({ ...refundHat, amountCents: 1000 }) },
          })
          .where(eq(cases.id, s.caseId)),
      );
      expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
      expect(await asksOf(s)).toHaveLength(before);
      await still("the crew again");
      // And nothing is handed over to be asked about once more.
      expect(await handOverStep(s.workspaceId, s.caseId, proposalId)).toEqual({
        ask: expect.objectContaining({ rule: "in_doubt" }),
      });
      await still("a hand-over");
    });
  });

  describe("at the same time", () => {
    test.each([
      ["went_out", "take_over"],
      ["take_over", "went_out"],
      ["went_out", "went_out"],
      ["take_over", "take_over"],
    ] as const)("%s and %s: one holds, and the other hears which", async (a, b) => {
      const s = await store();
      const { id } = await asking(s);
      const results = await Promise.all([
        s.answer(id, { choice: a }),
        s.answer(id, { choice: b }),
      ]);
      const ok = results.findIndex(
        (r) => typeof r === "object" && r.ok === true,
      );
      expect(results[1 - ok]).toMatchObject({ ok: false, why: "answered" });
      const won = [a, b][ok];
      expect(results[1 - ok]).toMatchObject({ choice: won });
      expect(await s.look()).toMatchObject({
        state: won === "went_out" ? "closed" : "taken_over",
        executions: [won === "went_out" ? "done" : "refused"],
      });
      expect(await rows(s)).toHaveLength(won === "went_out" ? 1 : 0);
      if (won === "went_out") await counts(s, 1, 2333);
      else await countsNothing(s);
    });

    test.each([
      "went_out",
      "take_over",
    ] as const)("a copy finds the refund after the look, before %s is stored", async (choice) => {
      const s = await store();
      const { id, note } = await asking(s);
      // This look finds nothing, and it takes until the copy is stored.
      s.it.held = ["Acted"];
      s.it.late = 1;
      s.it.before = structuredClone(s.order);
      const answering = s.answer(id, { choice });
      await until(() => expect(s.it.calls).toContain("Acted"));
      refundShown(s, note);
      s.it.late = 0;
      await s.copy();
      s.it.late = 1;
      s.it.held = [];
      const result = await answering;
      const row = [{ caseId: s.caseId, cents: 2333 }];
      expect(await rows(s)).toMatchObject(row);
      await counts(s, 1, 2333);
      if (choice === "take_over") {
        expect(result).toMatchObject({
          why: "shown",
          problem: "Shopify shows this refund now.",
        });
        expect((await s.look()).state).toBe("waiting");
        return;
      }
      expect(result).toEqual({ ok: true });
      expect(await s.look()).toMatchObject({
        state: "closed",
        executions: ["done"],
      });
      expect((await told(s)).texts.at(-1)).toBe("Refunded $23.33");
    });
  });

  describe("and what turns up before anybody answers", () => {
    test.each([
      ["refund", refundHat, "Shopify shows this refund now."],
      ["cancellation", cancelIt, "Shopify shows order 1007 as cancelled now."],
    ])("a %s: its page and a connected app say so", async (noun, p, shows) => {
      const s = await store(p === cancelIt ? packing() : undefined);
      const { id, note, row } = await asking(s, p);
      const nobody = [
        `Nobody knows whether this ${noun} went out. Look at order 1007 in Shopify before you refund anything.`,
      ];
      expect((await told(s)).left).toEqual(nobody);
      expect((await toApp(s, id)).read_first).toEqual(nobody);
      expect(await toApp(s)).toMatchObject({
        read_first: nobody,
        outcome: {
          at: row.updatedAt.toISOString(),
          what: "It may not have gone through. A person must check the shop.",
        },
      });
      if (p === cancelIt) cancelAtShopify(s.order, note);
      else refundShown(s, note);
      await s.copy();
      const first = [`${shows} Look there before you refund anything.`];
      expect((await told(s)).left).toEqual(first);
      expect((await toApp(s, id)).read_first).toEqual(first);
      // A copy shows that it is there, and not since when.
      expect(await toApp(s)).toMatchObject({
        read_first: first,
        outcome: { at: null, what: shows },
      });
    });

    test("with its money still on the way: that too", async () => {
      const s = await store();
      const { note } = await asking(s);
      refundShown(s, note, ["PENDING"]);
      await s.copy();
      expect((await told(s)).left).toEqual([
        "Nobody knows whether this refund went out. Look at order 1007 in Shopify before you refund anything.",
        "The last copy from Shopify shows a refund on order 1007 that gave no money back, or not yet. Look at it there before you refund anything.",
      ]);
    });
  });

  test("a list of the cases says so of each, in the state that a store gives them", async () => {
    const MAY =
      "Money or goods may have gone out already. Read get_case before anybody pays or sends anything.";
    const s = await store();
    const { id } = await asking(s);
    const other = await s.ticket();
    await s.ask(refundHat, other);
    // In doubt is the state of a sample shop. Here it is one that waits.
    expect(await listed(s, "in_doubt")).toEqual({});
    expect(await listed(s, "waiting")).toEqual({
      [s.caseId]: MAY,
      [other]: "Read get_case before anybody pays or sends anything.",
    });
    const { output, run } = tools.list_questions;
    const { questions } = output.parse(await run(s.admin, {})) as {
      questions: { id: string; before_paying?: string }[];
    };
    expect(questions.find((q) => q.id === id)?.before_paying).toBe(MAY);
    await s.answer(id, { choice: "take_over" });
    expect(await listed(s, "taken_over")).toEqual({ [s.caseId]: MAY });
    // Nobody is asked yet, and nobody knows.
    const states = (state: "working", its: "pending" | "in_doubt") =>
      s.in(async (tx) => {
        await tx.update(cases).set({ state }).where(eq(cases.id, s.caseId));
        await tx.update(executions).set({ state: its });
      });
    await states("working", "in_doubt");
    expect(await listed(s, "working")).toEqual({ [s.caseId]: MAY });
    // While it is being carried out there is nothing to do.
    await states("working", "pending");
    expect(await listed(s, "working")).toEqual({ [s.caseId]: undefined });
  });

  test("one that went out after all needs no such word once it is closed", async () => {
    const s = await store();
    const { id } = await asking(s);
    await s.answer(id, { choice: "went_out" });
    expect(await listed(s, "closed")).toEqual({ [s.caseId]: undefined });
  });

  test("one that went out while somebody took the case over: that it did", async () => {
    const s = await store();
    expect(await s.send(await s.approved())).toBe("done");
    await s.in((tx) =>
      tx
        .update(cases)
        .set({ state: "taken_over", reply: null })
        .where(eq(cases.id, s.caseId)),
    );
    const first = ["Refunded $23.33. Shepley released no reply."];
    expect((await told(s)).left).toEqual(first);
    expect((await toApp(s)).read_first).toEqual(first);
  });

  describe("and what turns up after it didn't", () => {
    test("a refund: the order shows it, tied to its case, which stays with the person", async () => {
      const s = await store();
      const { id, note, row } = await asking(s);
      await s.answer(id, { choice: "take_over" });
      refundShown(s, note);
      await s.copy();
      expect(await s.look()).toMatchObject({
        state: "taken_over",
        reply: null,
        refundedInCopy: 2333,
        actions: [{ cents: 2333, caseId: s.caseId, executionId: row.id }],
        executions: ["refused"],
      });
      await counts(s, 1, 2333);
      const first = [
        "Shopify shows the refund of $23.33 on order 1007 after all. Look there before you refund anything.",
        "Shepley sends nothing more for this case, and released no reply.",
      ];
      expect((await told(s)).left).toEqual(first);
      // Whoever asks an app what is left to do is not sent to pay again.
      expect(await toApp(s)).toMatchObject({
        read_first: first,
        outcome: {
          at: null,
          what: "A person said that the refund didn't go out. Shopify shows the refund of $23.33 on order 1007 after all.",
        },
      });
      expect((await toApp(s, id)).read_first).toEqual(first);
    });

    test("a cancellation: the case shows that the order is cancelled", async () => {
      const s = await store(packing());
      const { id, note } = await asking(s, cancelIt);
      await s.answer(id, { choice: "take_over" });
      cancelAtShopify(s.order, note);
      await s.copy();
      expect((await s.look()).state).toBe("taken_over");
      expect(await rows(s)).toMatchObject([{ kind: "refund", caseId: null }]);
      await counts(s, 1, 14886);
      expect((await told(s)).left[0]).toBe(
        "Shopify shows order 1007 as cancelled now. Look there before you refund anything.",
      );
    });

    describe.each([
      ["refund", refundHat],
      ["cancellation", cancelIt],
    ])("a %s, and the page from which a person then acts", (noun, p) => {
      const lookFirst = LOOK_FIRST.replace("refund", noun);
      const OPEN =
        "The last copy from Shopify shows a refund on order 1007 that gave no money back, or not yet. Look at it there before you refund anything.";
      const UNSEEN =
        "Shepley could not see order 1007 in Shopify just now, so it does not know what stands there.";
      const UNASKED =
        "Shopify could not be asked when a person said that it didn't go out.";
      /** The last copy is old enough for another. */
      const old = (s: Store) =>
        owner.query(
          "update shop_customers set copied_at = copied_at - interval '1 hour' where workspace_id = $1",
          [s.workspaceId],
        );
      const didnt = async (breaks: (s: Store) => unknown = () => {}) => {
        const s = await store(p === cancelIt ? packing() : undefined);
        const { id, note } = await asking(s, p);
        await breaks(s);
        expect(await s.answer(id, { choice: "take_over" })).toEqual({
          ok: true,
        });
        await old(s);
        return { s, note };
      };
      /** What the page says between its heading and what happened. */
      const page = async (s: Store) => {
        reader.is = s.admin;
        const html = await new Response(
          await renderToReadableStream(
            (await CasePage({
              params: Promise.resolve({ id: s.caseId }),
            } as never)) as ReactNode,
          ),
        ).text();
        return [...html.matchAll(/<p>(.*?)<\/p>/g)].map(([, text]) =>
          text.replaceAll("&#x27;", "'").replaceAll(/<!--.*?-->/g, ""),
        );
      };
      const blanked = async (s: Store) => {
        await owner.query(
          "update cases set blanked_at = now() where workspace_id = $1",
          [s.workspaceId],
        );
        return (await s.in((tx) => whatIsLeft(tx, s.caseId, s.admin)))?.done;
      };
      const said = `A person said that the ${noun} didn't go out.`;

      test("Shopify shows nothing of it: look there first", async () => {
        const { s } = await didnt();
        expect(await page(s)).toEqual([lookFirst, THEN]);
        const [{ updatedAt }] = await s.in((tx) =>
          tx.select().from(executions),
        );
        const app = {
          read_first: [lookFirst, THEN],
          // When they said so.
          outcome: { at: updatedAt.toISOString(), what: said },
        };
        expect(await toApp(s)).toMatchObject(app);
        expect(await blanked(s)).toBe(said);
        expect(await toApp(s)).toMatchObject(app);
      });

      test("its money has not arrived: that is said, and nobody is sent to refund", async () => {
        const { s, note } = await didnt();
        if (p === cancelIt) cancelAtShopify(s.order, note, ["PENDING"]);
        else refundShown(s, note, ["PENDING"]);
        const first = [
          p === cancelIt
            ? "Shopify shows order 1007 as cancelled now. Look there before you refund anything."
            : lookFirst,
          OPEN,
          ENDED,
          ...(p === cancelIt
            ? [
                "The last copy from Shopify shows order 1007 as cancelled, and not all of the money went back. Look there before you refund anything or say no.",
              ]
            : []),
        ];
        expect(await page(s)).toEqual(first);
        expect((await toApp(s)).read_first).toEqual(first);
        const cancelled =
          p === cancelIt ? " Shopify shows order 1007 as cancelled now." : "";
        expect(await blanked(s)).toBe(
          `${said}${cancelled} The last copy from Shopify shows a refund on order 1007 that gave no money back, or not yet.`,
        );
        expect((await toApp(s)).read_first).toEqual(first);
      });

      const NOT_SHOWN =
        "The last copy from Shopify did not show order 1007 for this customer, so Shepley does not know what stands there.";
      test.each<[string, (s: Store) => unknown, string, string[]]>([
        [
          "does not answer",
          (s) => {
            s.it.on.Sender = always(503);
          },
          UNSEEN,
          // An app has no Shopify asked, and the last copy did show the order.
          [],
        ],
        ["lets Shepley in no more", noAccess, UNSEEN, []],
        [
          "no longer shows the order",
          (s) => {
            s.it.orders = [];
          },
          NOT_SHOWN,
          [NOT_SHOWN],
        ],
        [
          "no longer knows the customer",
          (s) => {
            s.it.customers = [];
          },
          NOT_SHOWN,
          [NOT_SHOWN],
        ],
      ])("Shopify %s: the page says that it does not know", async (_, breaks, why, app) => {
        const { s } = await didnt();
        await breaks(s);
        expect(await page(s)).toEqual([lookFirst, why, THEN]);
        // The same for whoever looks a moment later.
        expect(await page(s)).toEqual([lookFirst, why, THEN]);
        expect((await toApp(s)).read_first).toEqual([lookFirst, ...app, THEN]);
      });

      test("Shopify could not be asked when they said so: that stays with the case", async () => {
        const away = (s: Store) => {
          s.it.on[p === cancelIt ? "Cancellation" : "Acted"] = [503];
        };
        const once = await didnt(away);
        expect(await page(once.s)).toEqual([lookFirst, UNASKED, THEN]);
        expect(await blanked(once.s)).toBe(
          `${said} Shopify could not be asked then.`,
        );
        const gone = await didnt(noAccess);
        expect(await page(gone.s)).toEqual([lookFirst, UNSEEN, UNASKED, THEN]);
        // Once it turned up that no longer matters, nor whether a copy fails.
        const { s, note } = await didnt(away);
        if (p === cancelIt) cancelAtShopify(s.order, note);
        else refundShown(s, note);
        await s.copy();
        await old(s);
        s.it.on.Sender = always(503);
        const [first, ...rest] = await page(s);
        expect(first).toMatch(/Look there before you refund anything\.$/);
        expect(rest).toEqual([ENDED]);
        expect(await blanked(s)).not.toContain("could not be asked");
      });
    });

    /** As if all of the case had happened so many days earlier. */
    const older = async (s: Store, days: number, but: string | null = null) => {
      for (const [table, columns] of [
        ["cases", ["created_at"]],
        ["case_events", ["created_at"]],
        ["asks", ["created_at"]],
        ["decisions", ["created_at"]],
        ["executions", ["created_at", "updated_at", "sent_at"]],
      ] as const)
        if (table !== but)
          await owner.query(
            `update ${table} set ${columns.map((c) => `${c} = ${c} - make_interval(days => $2)`)} where workspace_id = $1`,
            [s.workspaceId, days],
          );
    };
    const due = async (s: Store) => {
      const found = await s.in((tx) =>
        tx.select({ id: cases.id }).from(cases).where(isDue(tx)),
      );
      return found.length > 0;
    };

    test.each([
      "went_out",
      "take_over",
    ] as const)("%s: its words are due 90 days after the answer, however long it was open", async (choice) => {
      const s = await store();
      const { id } = await asking(s);
      await older(s, 200);
      expect(await due(s)).toBe(false);
      expect(await s.answer(id, { choice })).toEqual({ ok: true });
      expect(await due(s)).toBe(false);
      await older(s, 89);
      expect(await due(s)).toBe(false);
      await older(s, 2);
      expect(await due(s)).toBe(true);
    });

    test("the order goes with the words of its customer's last case: an app still says to look first", async () => {
      const s = await store();
      const { id } = await asking(s);
      await s.answer(id, { choice: "take_over" });
      await older(s, 91);
      await s.in((tx) => tx.execute(sql`select blank_case(${s.caseId})`));
      expect(await s.in((tx) => tx.$count(shopOrders))).toBe(0);
      expect((await toApp(s)).read_first).toEqual([LOOK_FIRST, THEN]);
    });

    test.each([
      ["refund", refundHat, "the refund of $23.33 on order 1007 after all"],
      ["cancellation", cancelIt, "order 1007 as cancelled now"],
    ])("a %s after the case's words were deleted: no copy fails, and the case tells it", async (noun, p, what) => {
      const s = await store(p === cancelIt ? packing() : undefined);
      const { id, note } = await asking(s, p);
      await s.answer(id, { choice: "take_over" });
      const later = await s.ticket();
      await older(s, 91);
      const blanked = await s.in((tx) =>
        tx.execute(sql`select blank_case(${s.caseId}) as done`),
      );
      expect(blanked.rows).toEqual([{ done: true }]);
      const left = () => s.in((tx) => whatIsLeft(tx, s.caseId, s.admin));
      expect((await left())?.done).toBe(
        `A person said that the ${noun} didn't go out.`,
      );
      const first = [LOOK_FIRST.replace("refund", noun), THEN];
      expect((await toApp(s)).read_first).toEqual(first);
      if (p === cancelIt) cancelAtShopify(s.order, note);
      else refundShown(s, note);
      expect(await copyFor(s.workspaceId, later)).toBe("copied");
      expect(await rows(s)).toMatchObject([
        { kind: "refund", caseId: p === cancelIt ? null : s.caseId },
      ]);
      const done = `A person said that the ${noun} didn't go out. Shopify shows ${what}.`;
      expect((await left())?.done).toBe(done);
      expect(await toApp(s)).toMatchObject({
        read_first: [
          `Shopify shows ${what}. Look there before you refund anything.`,
          "Shepley sends nothing more for this case, and released no reply.",
        ],
        outcome: { what: done },
      });
    });
  });
});

describe("once a case's words are deleted", () => {
  const blankedNow = async (s: Store) => {
    await owner.query(
      "update cases set blanked_at = now() where workspace_id = $1",
      [s.workspaceId],
    );
    return (await s.in((tx) => whatIsLeft(tx, s.caseId, s.admin)))?.done;
  };

  test("a claim that sent nothing is told as nothing", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Payment = [503];
    await s.later(asked);
    expect(await blankedNow(s)).toBe("Shepley changed nothing on an order.");
  });

  test("something that was sent, and nobody answered, stays unknown", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    expect(await blankedNow(s)).toBe(
      "The refund may or may not have gone through. Shepley does not know.",
    );
  });

  test("their word stays theirs", async () => {
    const s = await store(plain());
    const { say } = await doubted(s, refundHat, (id) =>
      sent(s, 60, "in_doubt")(id),
    );
    expect(await say("went_out")).toBe("closed");
    expect(await blankedNow(s)).toBe(
      "A person said that the refund went out. Shepley did not see it in Shopify.",
    );
  });
});

describe("what the history says", () => {
  test("of a claim that was held back before it was sent: that nothing has gone out", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Payment = [503];
    await s.later(asked);
    expect((await told(s)).texts.at(-1)).toBe("Nothing has gone out yet");
    await s.in((tx) =>
      tx
        .update(executions)
        .set({ sentAt: new Date() })
        .where(eq(executions.proposalId, asked.proposalId)),
    );
    expect((await told(s)).texts.at(-1)).toBe("Carrying it out");
  });

  test("of one that was replaced, or handed over: that it didn't go out", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Payment = [503];
    await s.later(asked);
    expect(await handOverStep(s.workspaceId, s.caseId, asked.proposalId)).toBe(
      "taken_over",
    );
    const { texts, left } = await told(s);
    expect(texts.at(-1)).toBe("It didn't go out");
    expect(texts.join()).not.toMatch(/couldn't carry it out/);
    expect(left).toEqual([]);
  });

  test("of a cancellation beside a part that staff refunded: not that it gave back all of it", async () => {
    const s = await store(packing());
    const asked = await s.approved(cancelIt);
    s.it.held = ["Job"];
    await s.later(asked);
    giveBack(s.order, 2333, ["SUCCESS"], hat);
    s.it.held = [];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    expect(await s.send(asked)).toBe("done");
    const { texts } = await told(s);
    expect(texts.at(-1)).toBe(
      "Cancelled order 1007 and refunded all that was left of it",
    );
    expect(texts.join()).not.toMatch(/refunded \$148\.86/);
  });

  test("Shopify never said which payment, up to the last try: surely nothing was sent", async () => {
    const s = await store(plain());
    s.it.on.Payment = always(503);
    lastTry();
    const found = await doubted(s);
    const { ask } = await detailOf(s, found.askId);
    expect(ask).toMatchObject({
      rule: "unable",
      question: "This could not be carried out. What should happen?",
      found: ["Shopify gave no usable answer, so nothing was sent."],
    });
    const row = await s.row(found.proposalId);
    expect(row).toMatchObject({ state: "refused", sentAt: null });
    // So it can be approved again, and then it goes out.
    s.it.on = {};
    const again = await detailOf(s, found.askId);
    expect(
      await s.answer(found.askId, {
        choice: "approve",
        proposalHash: again.proposal?.hash ?? "",
      }),
    ).toEqual({ ok: true });
    expect(await found.answered()).toBe("closed");
    expect(s.it.refunds).toHaveLength(1);
  });

  const SAID = "Staff said that this is done in Shopify.";
  const LEFT =
    "Staff said that the store credit of $5.00 for order 1007 is done in Shopify. Shepley did not close the case with it, so no reply was released. Look there before you do it again.";
  test("of what staff did, in a run that broke: that they said so", async () => {
    const s = await store(plain());
    // Its case has a row already, so the one of this word cannot be written.
    const found = await doubted(s, credit, () =>
      s.in((tx) =>
        tx.insert(shopActions).values({
          workspaceId: s.workspaceId,
          id: "in the way",
          caseId: s.caseId,
          orderId: "100700",
          kind: "return_label",
          lines: [],
        }),
      ),
    );
    const { ask } = await detailOf(s, found.askId);
    expect(ask.rule).toBe("broken");
    expect(ask.found).toContain(`${SAID} The case was not closed with it.`);
    // While it waits too, or an app would tell them to give it.
    const first = [LEFT];
    expect((await told(s)).left).toEqual(first);
    expect((await toApp(s, found.askId)).read_first).toEqual(first);
    expect(await found.say("take_over")).toBe("taken_over");
    expect((await told(s)).left).toEqual(first);
  });

  test("of what staff did, after ten waits for the pause: the same", async () => {
    const s = await store(plain());
    expect(await run(s, credit, () => stops[1][2](s, true))).toBe("taken_over");
    expect((await told(s)).left).toEqual([LEFT]);
    expect(await rows(s)).toEqual([]);
  });

  test("the question is told as one that nobody can answer but them", async () => {
    const s = await store(plain());
    const { askId } = await doubted(s, refundHat, (id) =>
      sent(s, 60, "in_doubt")(id),
    );
    expect(headingOf(await detailOf(s, askId))).toBe("What may have gone out");
    const { texts } = await told(s);
    expect(texts).toContain("Asked: nobody can tell whether it went out");
  });
});
