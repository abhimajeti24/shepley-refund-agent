import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { apiCase } from "@/api/cases";
import AnswerPage from "@/app/(app)/answers/[id]/page";
import { CaseLinks } from "@/app/(app)/answers/answer-form";
import AnswersPage from "@/app/(app)/answers/page";
import AskPage from "@/app/(app)/asks/[id]/page";
import { Desk } from "@/app/(app)/asks/keys";
import CasePage from "@/app/(app)/cases/[id]/page";
import CasesPage from "@/app/(app)/cases/page";
import OrderPage from "@/app/(app)/shop/[number]/page";
import OrdersPage from "@/app/(app)/shop/page";
import { withWorkspace } from "@/db/client";
import { exportOf } from "@/leaving/export";
import { person, signIn } from "./helpers/auth";
import {
  caseOf,
  daysAgo,
  hoursAgo,
  put,
  type Someone,
  someone,
  workspaceWith,
} from "./helpers/customer";
import { owner } from "./helpers/db";

// What is left of a case once its customer's words were deleted: on each page,
// in the answer of the API and in the export. That they are deleted, and when,
// is in blank.test.ts.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {} }),
}));
afterEach(() => vi.restoreAllMocks());

/** The text of a page, and where its links lead. */
async function read(page: Promise<ReactNode>) {
  const html = await new Response(
    await renderToReadableStream(
      createElement(Desk, {} as { children: ReactNode }, await page),
    ),
  ).text();
  const plain = (part: string) =>
    part
      .replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, " ")
      .replaceAll(/&#x27;|’/g, "'")
      .replaceAll("&quot;", '"')
      .replace(/\s+/g, " ")
      .trim();
  return {
    html,
    text: plain(html),
    title: plain(html.match(/<h1[\s\S]*?<\/h1>/)?.[0] ?? ""),
    links: Object.fromEntries(
      [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(
        ([, href, words]) => [href, plain(words)],
      ),
    ),
  };
}
const day = (at: Date) =>
  at.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
const of = <T extends object>(params: T) =>
  ({
    params: Promise.resolve(params),
    searchParams: Promise.resolve({}),
  }) as never;
const casePage = (id = "case1") => read(CasePage(of({ id })));
const ENDED = daysAgo(91);

/** Someone signed in, in the workspace of a store. */
async function store(left: { removed_at?: Date } = {}) {
  const ws = await workspaceWith(owner, {
    policy_confirmed_at: daysAgo(200),
    ...left,
  } as { removed_at?: Date });
  const me = await person(ws, "admin");
  asking = await signIn(me.email);
  return { ws, me };
}
/** What this person said to the question of that case. */
const said = (choice: string, by: string, id = "case1") =>
  owner.query(
    `update decisions set choice = $1, user_id = $2, reason = null,
       proposal_id = case when $1 = 'approve' then $3 || '-p1' end
     where ask_id = $3 || '-a1'
       and workspace_id = (select organization_id from auth.member where user_id = $2)`,
    [choice, by, id],
  );
const blank = async (ws: string, id = "case1") => {
  const { rows } = await withWorkspace(ws, (tx) =>
    tx.execute(`select blank_case('${id}') as done`),
  );
  expect(rows).toEqual([{ done: true }]);
};
const nothingOf = (who: Someone, text: string) => {
  for (const words of [...Object.values(who), "null", "undefined"])
    expect(text).not.toContain(words);
};
const GONE = `The customer's name, address and messages were deleted from this case on ${day(new Date())}.`;

describe("the page of the case", () => {
  test("it says when it closed, what was done, on which order, who approved it, and that the rest is deleted", async () => {
    const { ws, me } = await store();
    const who = someone();
    await caseOf(owner, ws, who, { at: ENDED });
    await said("approve", me.userId);
    const before = await casePage();
    expect(before.title).toBe(`About ${who.sentence}`);
    expect(before.text).toContain("What happened");
    await blank(ws);

    const page = await casePage();
    expect(page.title).toBe(`Case closed on ${day(ENDED)}`);
    expect(page.text).toContain(GONE);
    expect(page.text).toContain("Refunded $24.00");
    expect(page.links["/shop/1007"]).toBe("1007");
    expect(page.text).toContain(`Approved by You, ${day(ENDED)}`);
    // No story, no quotes, and no guess at how the ticket came.
    for (const words of [
      "What happened",
      "Arrived through",
      "Typed in",
      "Sample case",
      "Replayed",
      "Asked:",
    ])
      expect(page.text).not.toContain(words);
    expect(page.html).not.toContain("<blockquote");
    nothingOf(who, page.html);
  });

  test("a colleague approved it: they are named", async () => {
    const { ws } = await store();
    const kim = await person(ws, "approver");
    await owner.query(`update auth."user" set name = 'Kim' where id = $1`, [
      kim.userId,
    ]);
    await caseOf(owner, ws, someone(), { at: ENDED });
    await said("approve", kim.userId);
    await blank(ws);
    expect((await casePage()).text).toContain(`Approved by Kim, ${day(ENDED)}`);
  });

  test("a reply that changed nothing names no order", async () => {
    const { ws, me } = await store();
    await caseOf(owner, ws, someone(), { at: ENDED });
    await said("approve", me.userId);
    await owner.query(
      "update proposals set action = 'reply_only', amount_cents = null where workspace_id = $1",
      [ws],
    );
    await owner.query("delete from shop_actions where workspace_id = $1", [ws]);
    await blank(ws);
    const page = await casePage();
    // Staff pass the reply on. Whether they did is not known here.
    expect(page.text).toContain(
      "A reply was written. Shepley changed nothing on an order.",
    );
    expect(page.text).not.toMatch(/Replied/);
    expect(page.text).not.toContain("1007");
  });

  test("a person took it over: it says so, and claims nothing of what they did", async () => {
    const { ws, me } = await store();
    await caseOf(owner, ws, someone(), { state: "taken_over", at: ENDED });
    await said("take_over", me.userId);
    await owner.query("delete from shop_actions where workspace_id = $1", [ws]);
    await owner.query("delete from executions where workspace_id = $1", [ws]);
    await blank(ws);
    const page = await casePage();
    expect(page.title).toBe(`Case taken over on ${day(ENDED)}`);
    expect(page.text).toContain(
      "Shepley changed nothing on an order. A person took the case over to finish it.",
    );
    expect(page.text).not.toContain("Nothing was changed");
    expect(page.text).toContain(`Taken over by You, ${day(ENDED)}`);
    expect(page.text).toContain(GONE);
  });

  test("the store left while it was open: no day is made up", async () => {
    const { ws } = await store({ removed_at: hoursAgo(49) });
    await caseOf(owner, ws, someone(), { state: "in_doubt", at: hoursAgo(60) });
    await owner.query(
      "update executions set state = 'in_doubt' where workspace_id = $1",
      [ws],
    );
    await owner.query(
      "update cases set state = 'taken_over' where workspace_id = $1",
      [ws],
    );
    await blank(ws);
    const page = await casePage();
    // Nor that anybody took it over.
    expect(page.title).toBe("Case not finished by Shepley");
    expect(page.text).toContain(
      "The refund may or may not have gone through. Shepley does not know.",
    );
    expect(page.text).not.toMatch(/person|taken over/i);
    expect(page.text).not.toContain("Refunded $24.00");
    expect(page.text).toContain(GONE);
  });

  test("the store left before anybody decided: nobody is said to have finished it", async () => {
    const { ws } = await store({ removed_at: hoursAgo(49) });
    await caseOf(owner, ws, someone(), {
      state: "taken_over",
      at: hoursAgo(60),
    });
    for (const table of ["decisions", "shop_actions", "executions"])
      await owner.query(`delete from ${table} where workspace_id = $1`, [ws]);
    await blank(ws);
    const page = await casePage();
    expect(page.title).toBe("Case not finished by Shepley");
    expect(page.text).toContain("Shepley changed nothing on an order.");
    expect(page.text).not.toMatch(/person|taken over/i);
  });
});

test("its question leads to it, and the question of another case is shown", async () => {
  const { ws } = await store();
  const [gone, kept] = [someone(), someone()];
  await caseOf(owner, ws, gone, { at: ENDED });
  await caseOf(owner, ws, kept, {
    id: "case2",
    at: daysAgo(3),
    customer: "c2",
    orders: [2001],
  });
  await blank(ws);
  const to = await AskPage(of({ id: "case1-a1" })).then(
    () => "a page",
    (e: { digest?: string }) => e.digest?.split(";")[2],
  );
  expect(to).toBe("/cases/case1");
  expect((await read(AskPage(of({ id: "case2-a1" })))).text).toContain(
    kept.sentence,
  );
});

test("in the lists it is Deleted, without a subject, and the next one is as before", async () => {
  const { ws } = await store();
  const [gone, kept] = [someone(), someone()];
  await caseOf(owner, ws, gone, { at: ENDED });
  await caseOf(owner, ws, kept, {
    id: "case2",
    at: daysAgo(3),
    customer: "c2",
    orders: [2001],
  });
  await blank(ws);
  const list = await read(CasesPage(of({})));
  expect(list.links["/cases/case1"]).toBe("Deleted");
  expect(list.links["/cases/case2"]).toBe(kept.name);
  expect(list.text).toContain(`About ${kept.sentence}`);
  nothingOf(gone, list.html);

  // The order something was done on stays, for the amounts. A store has no list
  // of its orders.
  const order = await read(OrderPage(of({ number: "1007" })));
  expect(order.text).toContain("Customer Deleted");
  expect(order.text).toContain("$24.00");
  nothingOf(gone, order.html);
});

test("the list of orders says the same as the order's own page", async () => {
  const ws = await workspaceWith(owner, null);
  asking = await signIn((await person(ws, "admin")).email);
  await caseOf(owner, ws, someone());
  await owner.query(
    "update shop_customers set name = '', email = '' where workspace_id = $1",
    [ws],
  );
  expect((await read(OrdersPage(of({})))).text).toMatch(/ 1007 Deleted /);
});

test("a saved answer that was used on it still has a link with words to it", async () => {
  const { ws, me } = await store();
  const who = someone();
  await caseOf(owner, ws, who, { at: ENDED });
  await put(owner, "answers", {
    workspace_id: ws,
    id: "answer1",
    kind: "policy_silent",
    question: "Does a crack count?",
    ruling: "A crack counts as damage.",
    actions: '["refund"]',
    '"when"': "{}",
    decided_by: me.userId,
    from_ask: "case1-a1",
    from_case: "case1",
    policy_version: 1,
    review_on: new Date(Date.now() + 86_400_000),
    wrong_case: "case1",
    wrong_by: me.userId,
    wrong_at: daysAgo(1),
  });
  await put(owner, "answer_uses", {
    workspace_id: ws,
    answer_id: "answer1",
    case_id: "case1",
    proposal_id: "case1-p1",
    facts: "{}",
  });
  await blank(ws);
  const page = await read(AnswerPage(of({ id: "answer1" })));
  expect(page.text).toContain(
    "Marked wrong on a case whose messages were deleted .",
  );
  expect(page.links["/cases/case1"]).toBe("A case whose messages were deleted");
  expect((await read(AnswersPage())).text).toContain(
    "Marked wrong on a case whose messages were deleted .",
  );
  // Where an answer is retired: the cases it was used on.
  const used = createElement(CaseLinks, {
    cases: [{ caseId: "case1", subject: "" }],
  });
  expect((await read(Promise.resolve(used))).links["/cases/case1"]).toBe(
    "A case whose messages were deleted",
  );
});

test("the API no longer knows it, as nothing says any more that it came from there", async () => {
  const { ws } = await store();
  await caseOf(owner, ws, someone(), { id: "sent", at: ENDED });
  await caseOf(owner, ws, someone(), { id: "typed", at: ENDED });
  await owner.query(
    "update cases set idempotency_key = 'typed·' || id where workspace_id = $1 and id = 'typed'",
    [ws],
  );
  const asked = (id: string) => withWorkspace(ws, (tx) => apiCase(tx, id));
  expect(await asked("sent")).toMatchObject({ id: "sent", state: "closed" });
  expect(await asked("typed")).toBeNull();
  for (const id of ["sent", "typed"]) {
    await blank(ws, id);
    expect(await asked(id)).toBeNull();
    const { text } = await casePage(id);
    expect(text).not.toMatch(/API|Typed in by staff/);
  }
});

test("an export with some of its cases blanked is whole, and says which", async () => {
  const { ws, me } = await store();
  const [gone, kept] = [someone(), someone()];
  await caseOf(owner, ws, gone, { at: ENDED });
  await caseOf(owner, ws, kept, {
    id: "case2",
    at: daysAgo(3),
    customer: "c2",
    orders: [2001],
  });
  await blank(ws);
  let text = "";
  const member = { userId: me.userId, workspaceId: ws, role: "admin" } as const;
  for await (const part of exportOf(member, new Date())) text += part;
  nothingOf(gone, text.replaceAll("null", ""));
  const { cases } = JSON.parse(text);
  expect(cases).toHaveLength(2);
  expect(cases[0]).toMatchObject({
    id: "case1",
    from: "",
    subject: "",
    message: "",
    idempotencyKey: null,
    state: "closed",
    proposals: [{ action: "refund", amountCents: 2400, reply: "" }],
    asks: [{ question: "", found: [], wouldDo: "" }],
    done: { amountCents: 2400, orderNumber: 1007 },
  });
  expect(Date.now() - +new Date(cases[0].blankedAt)).toBeLessThan(60_000);
  expect(cases[1]).toMatchObject({ id: "case2", blankedAt: null });
  expect(cases[1].message).toContain(kept.sentence);
  // The same names in both, so that whoever reads the file needs no two ways.
  expect(Object.keys(cases[0])).toEqual(Object.keys(cases[1]));
});
