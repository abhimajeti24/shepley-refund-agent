import { randomUUID } from "node:crypto";
import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { start } from "workflow/api";
import { apiCase } from "@/api/cases";
import { apiErrors } from "@/api/facts";
import { makeKey } from "@/api/keys";
import PlanPage from "@/app/(app)/(settings)/plan/page";
import {
  confirmPolicyAction,
  savePolicyAction,
} from "@/app/(app)/(settings)/policy/actions";
import PolicyPage from "@/app/(app)/(settings)/policy/page";
import AnswerPage from "@/app/(app)/answers/[id]/page";
import { Desk } from "@/app/(app)/asks/keys";
import AsksPage from "@/app/(app)/asks/page";
import { story } from "@/app/(app)/cases/[id]/story";
import { newTicketAction } from "@/app/(app)/cases/new/actions";
import NewTicketPage from "@/app/(app)/cases/new/page";
import CasesPage from "@/app/(app)/cases/page";
import OrdersPage from "@/app/(app)/shop/page";
import { POST } from "@/app/api/v1/tickets/route";
import { decide, openAsk } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { type Tx, withWorkspace } from "@/db/client";
import { beforeCrew } from "@/flows/before-crew";
import { answerAsk } from "@/flows/start";
import { defaultLimits, saveLimits } from "@/gate/limits";
import { execute } from "@/shop/executor";
import { builtInDays } from "@/shop/policy";
import { confirmPolicy, savePolicy } from "@/shop/policy-save";
import { missing } from "@/shop/ready";
import type { Currency } from "@/shop/store";
import { copyFor } from "@/shopify/copy";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";
import { shop as sampleShop } from "./helpers/shop";
import { lately, rowOf } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
afterAll(() => shopify.close());
// No workflow runs here: a start gives a run id, and a wake finds nobody.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  start: vi.fn(async () => ({ runId: `wrun_${Math.random()}` })),
  resumeHook: vi.fn(async () => {}),
}));
// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));
beforeEach(() => {
  asking = new Headers();
});

const inShop = <T>(ws: string, work: (tx: Tx) => Promise<T>) =>
  withWorkspace(ws, work);
/** Someone new in this workspace, signed in on this request. */
async function signedIn(ws: string, role: Role): Promise<Member> {
  const { userId, email } = await person(ws, role);
  asking = await signIn(email);
  return { userId, workspaceId: ws, role };
}
const set = (ws: string, what: string) =>
  owner.query(`update stores set ${what} where workspace_id = $1`, [ws]);
const ownLimits = (admin: Member) =>
  inShop(admin.workspaceId, (tx) =>
    saveLimits(
      tx,
      admin,
      { ...defaultLimits, refund: { maxCents: 500_000, alwaysAsk: false } },
      0,
    ),
  );
const casesOf = async (ws: string) =>
  (
    await owner.query(
      "select id, from_email, subject, message, state, run_id from cases where workspace_id = $1 order by created_at",
      [ws],
    )
  ).rows;

/** The words of a page as a person reads them. */
async function words(page: ReactNode) {
  const html = await renderToReadableStream(
    createElement(Desk, {} as { children: ReactNode }, page),
  );
  await html.allReady;
  return (await new Response(html).text())
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");
}
const props = <P>(params = {} as P) => ({
  params: Promise.resolve(params),
  searchParams: Promise.resolve({}),
});

describe("what is missing before the first ticket", () => {
  const of = (ws: string) => inShop(ws, missing);

  test("nothing in a sample shop", async () =>
    expect(await of(await bareWorkspace())).toEqual([]));

  test("before it is connected nobody knows whether it needs limits", async () => {
    const { workspaceId } = await shopify.shop();
    expect(await of(workspaceId)).toEqual(["connect", "policy"]);
    await set(workspaceId, "policy_confirmed_at = now()");
    expect(await of(workspaceId)).toEqual(["connect"]);
  });

  test.each<[Currency, "limits"[]]>([
    ["USD", []],
    ["INR", ["limits"]],
  ])("a store that sells in %s", async (currency, limits) => {
    const { workspaceId, admin } = await shopify.connected(currency);
    expect(await of(workspaceId)).toEqual(["policy", ...limits]);
    await set(workspaceId, "lost_at = now()");
    expect(await of(workspaceId)).toEqual(["connect", "policy", ...limits]);
    await set(workspaceId, "removed_at = now()");
    expect(await of(workspaceId)).toEqual(["connect", "policy", ...limits]);
    await set(workspaceId, "policy_confirmed_at = now()");
    expect(await of(workspaceId)).toEqual(["connect", ...limits]);
    expect(await ownLimits(admin)).toBe("ok");
    expect(await of(workspaceId)).toEqual(["connect"]);
    await set(workspaceId, "removed_at = null, lost_at = null");
    expect(await of(workspaceId)).toEqual([]);
  });
});

const typed = {
  from: "mara@example.com",
  subject: "Torn hat",
  message: "My hat came torn.",
};
/** The form as a browser sends it. */
function form(ws: string, sent: Record<string, string> = {}) {
  const data = new FormData();
  const all = { workspace: ws, key: randomUUID(), ...typed, ...sent };
  for (const [name, value] of Object.entries(all)) data.append(name, value);
  return data;
}
const send = (ws: string, sent?: Record<string, string>) =>
  newTicketAction(form(ws, sent));
/** The case it opened. */
async function opened(ws: string, sent?: Record<string, string>) {
  const result = await send(ws, sent);
  if (typeof result !== "object" || !("caseId" in result))
    throw new Error(`no case: ${JSON.stringify(result)}`);
  return result.caseId;
}
/** Sends a ticket as the shop's own system does. */
async function api(admin: Member) {
  const made = await makeKey(admin, "Till");
  if (typeof made === "string") throw new Error(made);
  return async (idempotency: string = randomUUID()) => {
    const res = await POST(
      new Request("http://localhost:3000/api/v1/tickets", {
        method: "POST",
        headers: {
          authorization: `Bearer ${made.key}`,
          "idempotency-key": idempotency,
          "content-type": "application/json",
        },
        body: JSON.stringify(typed),
      }),
      { params: Promise.resolve({}) },
    );
    const { id, error, message } = await res.json();
    return { status: res.status, id, error, message };
  };
}
const NOT_READY = apiErrors.not_ready.message;

describe("a ticket before the shop is set up", () => {
  test.each<[string, Currency, string]>([
    ["the store is not connected", "USD", "removed_at = now()"],
    // From the first moment, and not only once its words are due for deletion.
    ["lost a minute ago", "USD", "lost_at = now() - interval '1 minute'"],
    ["lost 31 days ago", "USD", "lost_at = now() - interval '31 days'"],
    ["nobody confirmed the policy", "USD", "policy_confirmed_at = null"],
    // So no question can name a limit that was chosen in dollars.
    ["a rupee shop has no limits", "INR", "lost_at = null"],
  ])("%s: none is taken, by any road, and nothing is stored", async (_, currency, what) => {
    const { workspaceId: ws, admin } = await shopify.ready(currency);
    await set(ws, what);
    const post = await api(admin);
    await signedIn(ws, "approver");
    vi.mocked(start).mockClear();
    expect(await post()).toEqual({
      status: 409,
      error: "not_ready",
      message:
        "This workspace takes no tickets at the moment. The Orders page lists what is missing, and an admin does that.",
    });
    expect(await send(ws)).toEqual({ problem: NOT_READY });
    expect(await casesOf(ws)).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  test.each([
    "removed_at",
    "lost_at",
  ])("one that was sent before still answers, under its own key: %s", async (column) => {
    const { workspaceId: ws, admin } = await shopify.ready();
    const post = await api(admin);
    await signedIn(ws, "approver");
    const first = await post("order-1");
    expect(first.status).toBe(201);
    const key = randomUUID();
    const caseId = await opened(ws, { key });
    await set(ws, `${column} = now()`);
    expect(await post("order-1")).toEqual(first);
    expect(await send(ws, { key })).toEqual({ caseId });
    expect((await post("order-2")).error).toBe("not_ready");
    expect(await casesOf(ws)).toHaveLength(2);
  });

  test("one that comes in before anybody noticed the loss goes to a person, who can answer it", async () => {
    const { workspaceId: ws, admin, address, it } = await shopify.ready();
    const post = await api(admin);
    // The message about it never arrives.
    it.follower = null;
    await shopify.remove(address);
    const { status, id: caseId } = await post();
    expect(status).toBe(201);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const question = await beforeCrew(ws, caseId, false);
    log.mockRestore();
    expect(question).toMatchObject({ rule: "store_gone" });
    // Now it is known.
    expect((await rowOf(ws)).lost_at).not.toBeNull();
    expect(await post()).toMatchObject({ status: 409, error: "not_ready" });
    await owner.query("update cases set state = 'waiting' where id = $1", [
      caseId,
    ]);
    const { id } = await inShop(ws, (tx) =>
      openAsk(tx, { caseId, ...(question as NonNullable<typeof question>) }),
    );
    expect(
      await answerAsk(admin, id, {
        choice: "change",
        proposal: {
          action: "reply_only",
          orderNumber: null,
          lines: [],
          amountCents: null,
          clauses: [],
          reply: "We are looking into it.",
        },
        seenHash: "",
        facts: null,
      }),
    ).toEqual({ ok: true });
  });
});

describe("a ticket that staff type", () => {
  /** A store that takes tickets, and an approver at the form. */
  async function atForm(role: Role = "approver") {
    const shop = await shopify.ready();
    const member = await signedIn(shop.workspaceId, role);
    return { ...shop, ws: shop.workspaceId, member };
  }

  test.each<Role>([
    "approver",
    "admin",
  ])("%s: it is a case, and its run starts", async (role) => {
    const { ws } = await atForm(role);
    vi.mocked(start).mockClear();
    const id = await opened(ws);
    expect(await casesOf(ws)).toEqual([
      {
        id,
        from_email: typed.from,
        subject: typed.subject,
        message: typed.message,
        state: "working",
        run_id: expect.stringMatching(/^wrun_/),
      },
    ]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("not by a viewer", async () => {
    const { ws } = await atForm("viewer");
    expect(await send(ws)).toEqual({
      problem: "Only approvers can take a ticket.",
    });
    expect(await casesOf(ws)).toEqual([]);
  });

  test("not by someone who is signed out", async () => {
    const { workspaceId } = await shopify.ready();
    await expect(send(workspaceId)).rejects.toThrow("NEXT_REDIRECT");
    expect(await casesOf(workspaceId)).toEqual([]);
  });

  test("not in a sample shop", async () => {
    const ws = await sampleShop();
    const before = await casesOf(ws);
    await signedIn(ws, "admin");
    expect(await send(ws)).toEqual({
      problem: "Only the workspace of a store takes typed tickets.",
    });
    expect(await casesOf(ws)).toEqual(before);
  });

  test("not in another workspace than the form was opened in", async () => {
    const { ws } = await atForm();
    const other = await shopify.ready();
    expect(await send(other.workspaceId)).toEqual({
      problem:
        "You are signed in to another workspace now, so no ticket was taken.",
    });
    for (const id of [ws, other.workspaceId])
      expect(await casesOf(id)).toEqual([]);
  });

  test.each([
    ["Mara Lind <mara@example.com>", "mara@example.com"],
    ['"Lind, Mara" <mara@example.com> ', "mara@example.com"],
    ["<mara@example.com>", "mara@example.com"],
    [" mara@example.com\n", "mara@example.com"],
    ["Mara Lind <Mara@Example.com>", "Mara@Example.com"],
  ])("%s is read as the address", async (from, address) => {
    const { ws } = await atForm();
    await opened(ws, { from });
    expect((await casesOf(ws))[0].from_email).toBe(address);
  });

  test("an address with capitals finds the customer, and the case shows it as it was typed", async () => {
    const { ws, it } = await atForm();
    it.orders = [lately()];
    const id = await opened(ws, { from: "Mara@Example.com" });
    await copyFor(ws, id);
    const { rows } = await owner.query(
      `select c.from_email, p.email from cases c
       join shop_customers p on p.workspace_id = c.workspace_id and p.id = c.customer_id
       where c.id = $1`,
      [id],
    );
    expect(rows).toEqual([
      { from_email: "Mara@Example.com", email: "mara@example.com" },
    ]);
  });

  test("a subject left empty, and the line ends of a browser", async () => {
    const { ws } = await atForm();
    const message = "  Hello,\r\n\r\nit came torn.\r\n";
    await opened(ws, { subject: "  ", message });
    expect(await casesOf(ws)).toMatchObject([
      { subject: "No subject", message: "  Hello,\n\nit came torn.\n" },
    ]);
  });

  const ADDRESS = "Use an email address, like mara@example.com.";
  const HIDDEN = "This has a character that can't be stored. Type it again.";
  test.each([
    ["from", "", ADDRESS],
    ["from", "Mara Lind", ADDRESS],
    ["from", "Mara <mara@example.com> <bo@example.com>", ADDRESS],
    ["from", "mara@example.com, bo@example.com", ADDRESS],
    ["from", `${"m".repeat(250)}@example.com`, ADDRESS],
    ["subject", "s".repeat(201), "Use up to 200 characters."],
    ["subject", "a\0b", HIDDEN],
    ["message", "", "Paste what the customer wrote."],
    ["message", " \n ", "Paste what the customer wrote."],
    ["message", "m".repeat(10_001), "Use up to 10,000 characters."],
    ["message", "a\0b", HIDDEN],
  ])("%s: what is wrong is said beside it (%#)", async (field, value, problem) => {
    const { ws } = await atForm();
    expect(await send(ws, { [field]: value })).toEqual({
      problems: { [field]: problem },
    });
    expect(await casesOf(ws)).toEqual([]);
  });

  test("every field that is wrong is named at once", async () => {
    const { ws } = await atForm();
    expect(await send(ws, { from: "Mara", message: "" })).toEqual({
      problems: { from: ADDRESS, message: "Paste what the customer wrote." },
    });
  });

  test("a key that is not one of the form is refused, and no part of it is logged", async () => {
    const { ws } = await atForm();
    for (const key of ["", "k".repeat(201), "caf\u00e9", "a\tb"])
      expect(await send(ws, { key })).toEqual({
        problem: "That could not be read. Reload the page and try again.",
      });
    expect(await casesOf(ws)).toEqual([]);
  });

  test("a second press, and one after the run did not start, lead to the same case", async () => {
    const { ws } = await atForm();
    const key = randomUUID();
    const both = await Promise.all([opened(ws, { key }), opened(ws, { key })]);
    expect(both[0]).toBe(both[1]);
    expect(await casesOf(ws)).toHaveLength(1);

    const next = randomUUID();
    vi.mocked(start).mockRejectedValueOnce(new Error("no answer"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await send(ws, { key: next })).toBe("failed");
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/mara|torn/i);
    logged.mockRestore();
    const [, stored] = await casesOf(ws);
    expect(stored.run_id).toBeNull();
    expect(await send(ws, { key: next })).toEqual({ caseId: stored.id });
    const all = await casesOf(ws);
    expect(all).toHaveLength(2);
    expect(all[1].run_id).not.toBeNull();
  });

  test("other words under a key that opened a case are refused", async () => {
    const { ws } = await atForm();
    const key = randomUUID();
    await opened(ws, { key });
    expect(await send(ws, { key, message: "Another one." })).toEqual({
      problem:
        "This form has opened a case already. Look for it on Cases before you open another.",
    });
    expect(await casesOf(ws)).toHaveLength(1);
  });

  test("two forms are two cases", async () => {
    const { ws } = await atForm();
    expect(await opened(ws)).not.toBe(await opened(ws));
  });

  test("a full plan says what openTicket says", async () => {
    const { ws } = await atForm();
    await owner.query(
      `insert into cases (workspace_id, id, from_email, subject, message, state)
       select $1, gen_random_uuid(), 'kim@example.com', 'Hat', 'Torn.', 'waiting'
       from generate_series(1, 50)`,
      [ws],
    );
    expect(await send(ws)).toEqual({
      problem: expect.stringContaining(
        "This workspace has 50 open cases, and its plan covers 50 in a month.",
      ),
    });
    expect(await casesOf(ws)).toHaveLength(50);
  });

  test("nobody is told that it came through the API, and the API does not serve it", async () => {
    const { ws, admin, member } = await atForm();
    const viaForm = await opened(ws);
    const { id: viaApi } = await (await api(admin))();
    const reply = "Dear Mara,\n\nWe are looking into it.";
    /** A person writes the reply, and it is carried out. */
    const finished = async (caseId: string) => {
      await owner.query("update cases set state = 'waiting' where id = $1", [
        caseId,
      ]);
      const { arrived, id } = await inShop(ws, async (tx) => {
        const { id } = await openAsk(tx, {
          caseId,
          proposalId: null,
          rule: "broken",
          question: "What should happen?",
          found: [],
          wouldDo: "",
        });
        const asked = await askDetail(tx, id);
        const said = await decide(tx, member, id, {
          choice: "change",
          proposal: {
            action: "reply_only",
            orderNumber: null,
            lines: [],
            amountCents: null,
            clauses: [],
            reply,
          },
          seenHash: "",
          facts: null,
        });
        expect(said).toMatchObject({ ok: true });
        return { arrived: asked?.arrived, id };
      });
      const { rows } = await owner.query(
        "select id from proposals where case_id = $1",
        [caseId],
      );
      await execute(ws, rows[0].id, undefined, id);
      return inShop(ws, async (tx) => {
        const { entries = [] } = (await story(tx, caseId, member)) ?? {};
        const told = entries.filter((e) => e.reply);
        expect(told).toMatchObject([{ quote: reply }]);
        return {
          arrived,
          first: entries[0].text,
          details: told[0].details,
          served: (await apiCase(tx, caseId)) !== null,
        };
      });
    };
    expect(await finished(viaForm)).toEqual({
      arrived: "typed",
      first: "Typed in by staff",
      // It is done, so nothing is still to come.
      details: [
        "Shepley sends your customer nothing. Copy the reply and send it yourself.",
      ],
      served: false,
    });
    expect(await finished(viaApi)).toEqual({
      arrived: "api",
      first: "Arrived through the API",
      details: ["Your own system passes this on to the customer."],
      served: true,
    });
  });
});

describe("the policy, confirmed", () => {
  const confirmed = async (ws: string) => {
    const row = await rowOf(ws);
    return [row.policy_confirmed_by, row.policy_confirmed_at !== null];
  };
  const press = (ws: string, version: unknown = 1) =>
    confirmPolicyAction(ws, version);
  const clause = { days: builtInDays, clauses: ["Be kind."] };

  test("by an admin", async () => {
    const { workspaceId: ws, admin } = await shopify.shop();
    expect(await inShop(ws, (tx) => confirmPolicy(tx, admin, 1))).toBe("ok");
    expect(await confirmed(ws)).toEqual([admin.userId, true]);
    // Whoever was first stays the one who did.
    const other = await shopify.member(ws);
    expect(await inShop(ws, (tx) => confirmPolicy(tx, other, 1))).toBe("ok");
    expect(await confirmed(ws)).toEqual([admin.userId, true]);
  });

  test.each<Role>([
    "viewer",
    "approver",
  ])("not by a %s, by any road", async (role) => {
    const { workspaceId: ws } = await shopify.shop();
    const member = await signedIn(ws, role);
    expect(await inShop(ws, (tx) => confirmPolicy(tx, member, 1))).toBe(
      "forbidden",
    );
    expect(await press(ws)).toBe("forbidden");
    expect(await confirmed(ws)).toEqual([null, false]);
  });

  test("not a version that is no longer the newest, or none at all", async () => {
    const { workspaceId: ws, admin } = await shopify.shop();
    await inShop(ws, (tx) => savePolicy(tx, admin, clause, 1));
    await set(ws, "policy_confirmed_at = null, policy_confirmed_by = null");
    const by = await signedIn(ws, "admin");
    expect(await press(ws, 1)).toBe("changed");
    expect(await press(ws, 3)).toBe("changed");
    expect(await press(ws, "x")).toBe("changed");
    expect(await confirmed(ws)).toEqual([null, false]);
    expect(await press(ws, 2)).toBe("ok");
    expect(await confirmed(ws)).toEqual([by.userId, true]);
  });

  test("not with a sign-in of a day ago, or for another workspace", async () => {
    const { workspaceId: ws } = await shopify.shop();
    const by = await signedIn(ws, "admin");
    expect(await press((await shopify.shop()).workspaceId)).toBe("elsewhere");
    await owner.query(
      "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
      [by.userId],
    );
    expect(await press(ws)).toBe("stale");
    expect(await confirmed(ws)).toEqual([null, false]);
  });

  test("by saving a version of it, and not by a save that is refused", async () => {
    const { workspaceId: ws } = await shopify.shop();
    const by = await signedIn(ws, "admin");
    expect(await savePolicyAction(ws, clause, 0)).toBe("changed");
    expect(await confirmed(ws)).toEqual([null, false]);
    expect(await savePolicyAction(ws, clause, 1)).toBe("ok");
    expect(await confirmed(ws)).toEqual([by.userId, true]);
    // Who saved last stands by what is in force.
    const next = await signedIn(ws, "admin");
    expect(await savePolicyAction(ws, { ...clause, clauses: [] }, 2)).toBe(
      "ok",
    );
    expect(await confirmed(ws)).toEqual([next.userId, true]);
  });

  test("another store's stays as it is", async () => {
    const [mine, other] = [await shopify.shop(), await shopify.shop()];
    await inShop(mine.workspaceId, (tx) => confirmPolicy(tx, mine.admin, 1));
    await inShop(mine.workspaceId, (tx) =>
      savePolicy(tx, mine.admin, clause, 1),
    );
    expect(await confirmed(mine.workspaceId)).toEqual([
      mine.admin.userId,
      true,
    ]);
    expect(await confirmed(other.workspaceId)).toEqual([null, false]);
  });
});

describe("the screens of a store", () => {
  const page = {
    orders: async () => words(await OrdersPage(props())),
    asks: async () => words(await AsksPage()),
    cases: async (state?: string) =>
      words(
        await CasesPage({
          ...props(),
          searchParams: Promise.resolve({ state }),
        }),
      ),
    form: async () => words(await NewTicketPage()),
    policy: async () => words(await PolicyPage()),
    plan: async () => words(await PlanPage()),
  };
  const LIST = "Before the first ticket";
  const WORKS = "Shepley works by this policy.";

  test("they list what is missing, in place of the form, until nothing is", async () => {
    const { workspaceId: ws, admin } = await shopify.connected("INR");
    await signedIn(ws, "admin");
    for (const show of [page.orders, page.asks, page.cases, page.form]) {
      const said = await show();
      expect(said).toContain(LIST);
      expect(said).toMatch(
        /Connect Shopify Done .*Read the policy and confirm it .*Set your limits in rupees/,
      );
      expect(said).not.toContain("New ticket Customer");
    }
    await inShop(ws, (tx) => confirmPolicy(tx, admin, 1));
    expect(await page.orders()).toMatch(
      /Read the policy and confirm it Done .*Set your limits in rupees/,
    );
    await ownLimits(admin);
    for (const show of [page.orders, page.asks, page.cases, page.form])
      expect(await show()).not.toContain(LIST);
    for (const show of [page.asks, page.cases])
      expect(await show()).toContain("New ticket");
    expect(await page.form()).toContain(
      "Shepley sends your customer nothing. You copy the reply when the case is done.",
    );
  });

  test("the limits are no step of a store that may not need any", async () => {
    const { workspaceId: ws } = await shopify.shop();
    await signedIn(ws, "approver");
    const said = await page.asks();
    expect(said).toContain("Connect Shopify");
    expect(said).not.toContain("limits");
    expect(said).toContain("An admin does this.");
  });

  test("a new ticket waits for the shop on every list of Cases", async () => {
    const { workspaceId: ws, admin } = await shopify.connected();
    await signedIn(ws, "admin");
    const waiting = await page.cases("waiting");
    expect(waiting).toContain("No waiting cases.");
    expect(waiting).not.toContain("New ticket");
    // The list stands only where there are no cases at all.
    expect(waiting).not.toContain(LIST);
    await inShop(ws, (tx) => confirmPolicy(tx, admin, 1));
    expect(await page.cases("waiting")).toContain("New ticket");
  });

  test.each([
    "removed_at",
    "lost_at",
  ])("a store that has cases, and whose access is over, reads what to do: %s", async (column) => {
    const { workspaceId: ws } = await shopify.ready();
    await signedIn(ws, "admin");
    await opened(ws);
    await set(ws, `${column} = now()`);
    for (const role of ["admin", "approver", "viewer"] as const) {
      await signedIn(ws, role);
      const shows = [page.orders, page.asks, page.cases];
      // A viewer has no form in any store.
      if (role !== "viewer") shows.push(page.form);
      for (const show of shows) {
        const said = await show();
        expect(said).toContain("Before the next ticket Connect Shopify again");
        expect(said).not.toContain(LIST);
        expect(said.includes("An admin does this.")).toBe(role !== "admin");
        expect(said).not.toContain("Customer's email");
      }
      for (const show of [page.asks, page.cases])
        expect(await show()).not.toContain("New ticket");
      // With a filter only the button is gone.
      const waiting = await page.cases("waiting");
      expect(waiting).not.toContain("Before the");
      expect(waiting).not.toContain("New ticket");
    }
  });

  test("a store that never had a case connects again too", async () => {
    const { workspaceId: ws } = await shopify.ready();
    await signedIn(ws, "admin");
    await set(ws, "lost_at = now()");
    expect(await page.asks()).toContain(`${LIST} Connect Shopify again`);
  });

  test("a viewer is offered no form", async () => {
    const { workspaceId: ws } = await shopify.ready();
    await signedIn(ws, "viewer");
    for (const show of [page.asks, page.cases])
      expect(await show()).not.toContain("New ticket");
    expect(await page.form()).toContain("Only approvers can take a ticket.");
    expect(await page.form()).not.toContain("Customer's email");
  });

  test("the policy asks an admin, says who confirmed it, and asks nobody else", async () => {
    const { workspaceId: ws, admin } = await shopify.shop();
    await signedIn(ws, "approver");
    expect(await page.policy()).not.toContain(WORKS);
    expect(await page.policy()).toContain("No admin has confirmed it yet.");
    await signedIn(ws, "admin");
    const before = await page.policy();
    expect(before).toContain(
      `${WORKS} You can change the numbers of days and add clauses. Its own clauses can't be taken out.`,
    );
    expect(before).toContain("This is our policy");
    await inShop(ws, (tx) => confirmPolicy(tx, admin, 1));
    const after = await page.policy();
    expect(after).not.toContain("This is our policy");
    expect(after).toMatch(/Confirmed by P on \d+ \w+ \d{4}\./);
  });

  test("whoever confirmed the policy is named as the sentence needs it", async () => {
    const { workspaceId: ws } = await shopify.shop();
    const colleague = await signedIn(ws, "admin");
    expect(await confirmPolicyAction(ws, 1)).toBe("ok");
    expect(await page.policy()).toContain("Confirmed by you on ");
    await signedIn(ws, "admin");
    await owner.query('delete from auth."user" where id = $1', [
      colleague.userId,
    ]);
    expect(await page.policy()).toContain("Confirmed by someone on ");
  });

  test("none of them speaks of samples, where a sample shop's does", async () => {
    const { workspaceId: store, admin } = await shopify.ready();
    const sample = await sampleShop();
    const now = new Date();
    for (const [ws, speaks] of [
      [store, false],
      [sample, true],
    ] as const) {
      const member = await signedIn(ws, "admin");
      const id = await inShop(ws, async (tx) => {
        const answer = await seedAnswer(tx, lateYes, now);
        const clause = { days: builtInDays, clauses: ["Be kind."] };
        await savePolicy(tx, { ...admin, ...member }, clause, 1);
        return answer;
      });
      const answer = async () => words(await AnswerPage(props({ id })));
      for (const show of [page.policy, page.plan, answer])
        expect(/sample/i.test(await show())).toBe(speaks);
    }
    await signedIn(store, "approver");
    for (const show of [page.orders, page.asks, page.cases, page.form])
      expect(await show()).not.toMatch(/sample|Tarn/i);
  });

  test("a sample shop has none of this", async () => {
    const ws = await sampleShop();
    await signedIn(ws, "admin");
    await expect(page.form()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    for (const show of [page.orders, page.asks, page.cases]) {
      const said = await show();
      expect(said).not.toContain(LIST);
      expect(said).not.toContain("New ticket");
    }
    expect(await page.policy()).not.toMatch(/Shepley works by|confirmed/i);
  });
});
