import { existsSync, globSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { type ApiCase, apiCase } from "@/api/cases";
import { apiErrors, caseStates, keyLimits, ticketLimits } from "@/api/facts";
import { TicketForm } from "@/api/tickets";
import { decide, openAsk } from "@/asks/asks";
import { askMail, MOST_A_DAY } from "@/asks/mail";
import { isFresh } from "@/auth/guard";
import { plans } from "@/billing/plans";
import { MCP } from "@/connect/scopes";
import { KEPT } from "@/daily/kept";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { most as mostOfLimits } from "@/gate/bounds";
import { defaultLimits, LimitsForm } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { exportOf } from "@/leaving/export";
import {
  dayCounts,
  dayNames,
  limited,
  limitNames,
  shopDayNote,
} from "@/lib/changes";
import { rupees, shortMoney } from "@/lib/format";
import { mailLimits } from "@/lib/mail";
import { product } from "@/lib/product";
import { mcpLimits } from "@/mcp/facts";
import { tools } from "@/mcp/tools";
import { checkProposal, saveProposal } from "@/shop/actions";
import { most } from "@/shop/clause";
import { execute } from "@/shop/executor";
import { builtInDays, writePolicy } from "@/shop/policy";
import { buildSampleShop } from "@/shop/sample";
import { RECENT } from "@/shopify/copy";
import { SENDER } from "@/shopify/queries";
import { cannotSee } from "@/shopify/seen";
import {
  appPages,
  appsReadOn,
  caseExamples,
  claudeTriedOn,
  copiedOrders,
  countedFrom,
  curlCase,
  curlTicket,
  docsPages,
  mailAfterMinutes,
  mailsADay,
  remindAfterHours,
  shownDays,
  signInHours,
  siteMailsADay,
  states,
  ticketExample,
  toolExample,
  triedInStore,
  undoSeconds,
  volumeDays,
  whoGetsAi,
} from "@/site/docs";
import { gateRules } from "@/site/facts";
import About from "../src/app/(site)/about/page";
import CaseStudy from "../src/app/(site)/case-study/page";
import Contact from "../src/app/(site)/contact/page";
import Api from "../src/app/(site)/docs/api/page";
import Decides from "../src/app/(site)/docs/decides/page";
import Limits from "../src/app/(site)/docs/limits/page";
import Mcp from "../src/app/(site)/docs/mcp/page";
import Start from "../src/app/(site)/docs/page";
import Plans from "../src/app/(site)/docs/plans/page";
import Recorded from "../src/app/(site)/docs/recorded/page";
import Security from "../src/app/(site)/docs/security/page";
import Front from "../src/app/(site)/page";
import Pricing from "../src/app/(site)/pricing/page";
import Privacy from "../src/app/(site)/privacy/page";
import Refunds from "../src/app/(site)/refunds/page";
import Results from "../src/app/(site)/results/page";
import Terms from "../src/app/(site)/terms/page";
import { shop } from "./helpers/shop";

// There is no request here. The front page asks for its nonce.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const render = (page: () => ReactNode) =>
  renderToStaticMarkup(createElement(page));
/** By address, as docsPages has them. */
const html: Record<string, string> = {
  "/docs": render(Start),
  "/docs/decides": render(Decides),
  "/docs/limits": render(Limits),
  "/docs/api": render(Api),
  "/docs/mcp": render(Mcp),
  "/docs/plans": render(Plans),
  "/docs/security": render(Security),
  "/docs/recorded": render(Recorded),
};
/** What a reader sees. Only tags that stand between words leave a space. */
const words = (markup: string) =>
  markup
    .replace(/<\/?(code|a|em|strong|wbr|span)\b[^>]*>/g, "")
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
const shown = Object.fromEntries(
  Object.entries(html).map(([path, markup]) => [path, words(markup)]),
);
const api = shown["/docs/api"];

/** A value's fields and what kind of thing each is, whatever it says. */
const shape = (value: unknown): unknown =>
  value && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, shape(inner)]),
      )
    : value === null
      ? null
      : typeof value;

describe("the examples", () => {
  test("the ticket is one the API takes, as it stands", () => {
    expect(TicketForm.parse(ticketExample)).toEqual(ticketExample);
    // It stands between single quotes in a shell.
    expect(JSON.stringify(ticketExample)).not.toMatch(/['\\!]/);
    expect(ticketExample.from).toMatch(/@example\.com$/);
  });

  test("its sender has the order in every sample shop, and the refund fits it", () => {
    const { customers, orders } = buildSampleShop(new Date());
    const { action } = caseExamples.closed;
    const order = orders.find((o) => o.number === action?.orderNumber);
    const sender = customers.filter((c) => c.email === ticketExample.from);
    expect(sender.map((c) => c.id)).toEqual([order?.customerId]);
    expect(order).toMatchObject({
      status: "delivered",
      totalCents: action?.amountCents,
    });
    expect(ticketExample.message).toContain(String(action?.orderNumber));
  });

  test("the cases have exactly the fields that the API gives", async () => {
    const ws = await shop();
    const read = () => withWorkspace(ws, (tx) => apiCase(tx, "case1"));
    await withWorkspace(ws, async (tx) => {
      await tx
        .update(cases)
        .set({ idempotencyKey: "k1" })
        .where(eq(cases.id, "case1"));
      await openAsk(tx, {
        caseId: "case1",
        proposalId: null,
        rule: "model_unavailable",
        question: "Shall I?",
        found: [],
        wouldDo: "",
      });
    });
    const waiting = await read();
    expect(waiting?.state).toBe("waiting");
    expect(shape(caseExamples.waiting)).toEqual(shape(waiting));

    const { id } = await withWorkspace(ws, async (tx) => {
      await tx
        .update(cases)
        .set({ state: "working" })
        .where(eq(cases.id, "case1"));
      return saveProposal(
        tx,
        "case1",
        {
          action: "refund",
          orderNumber: 10001,
          lines: [{ lineId: "o1-hat", quantity: 1 }],
          amountCents: 2400,
          clauses: ["4.1"],
          reply: "Refunded.",
        },
        "agent",
      );
    });
    expect(await execute(ws, id)).toBe("done");
    const closed = await read();
    expect(closed?.state).toBe("closed");
    expect(shape(caseExamples.closed)).toEqual(shape(closed));
  });

  test("both are the same case of that ticket", () => {
    const { waiting, closed } = caseExamples;
    for (const field of ["id", "subject", "openedAt", "url"] as const)
      expect(closed[field]).toBe(waiting[field]);
    expect(waiting.subject).toBe(ticketExample.subject);
    expect(waiting.url).toContain(waiting.id);
  });

  test("the key is the name of a variable, and nothing looks like a key", () => {
    for (const curl of [curlTicket("https://a.example"), curlCase("")])
      expect(curl).toContain('-H "Authorization: Bearer $SHEPLEY_KEY"');
    for (const [path, text] of Object.entries(shown))
      expect(text, path).not.toMatch(/shp_\w/);
  });

  test("the page shows them with the address of the site it is on", () => {
    const origin = new URL(process.env.BETTER_AUTH_URL as string).origin;
    const flat = (text: string) => text.replace(/\s+/g, " ");
    expect(api).toContain(flat(curlTicket(origin)));
    expect(api).toContain(flat(curlCase(origin)));
    for (const example of Object.values<ApiCase>(caseExamples))
      expect(api).toContain(
        flat(
          JSON.stringify(
            { ...example, url: `${origin}/cases/${example.id}` },
            null,
            2,
          ),
        ),
      );
  });
});

describe("the API page", () => {
  test("says that no model is connected before the first example", () => {
    const said = html["/docs/api"].indexOf(
      "On this site no model is connected. A ticket you send goes straight to a person, and says so.",
    );
    expect(said).toBeGreaterThan(0);
    expect(said).toBeLessThan(html["/docs/api"].indexOf("<pre"));
    // The code still does so without one, and in these words.
    expect(readFileSync("src/agent/who.ts", "utf8")).toContain(
      `question: "${caseExamples.waiting.question?.text}"`,
    );
  });

  test("has every error with its status and its sentence, and every state", () => {
    for (const [code, { status, message }] of Object.entries(apiErrors))
      expect(api).toMatch(
        new RegExp(`${code} ${status} ${message.replaceAll(".", "\\.")}`),
      );
    for (const state of caseStates)
      expect(api).toContain(
        `${state} ${states[state].final ? "Final" : "Can change"} ${states[state].means.replaceAll("`", "")}`,
      );
  });

  test("a state marked final is one that nobody and nothing moves a case out of", async () => {
    for (const state of caseStates.filter((s) => s !== "executing")) {
      const ws = await shop();
      const moves = await withWorkspace(ws, async (tx) => {
        const { id: askId } = await openAsk(tx, {
          caseId: "case1",
          proposalId: null,
          rule: "model_unavailable",
          question: "Shall I?",
          found: [],
          wouldDo: "",
        });
        await tx.update(cases).set({ state }).where(eq(cases.id, "case1"));
        // What carries an action out looks at the case with this first.
        const goesOut = await checkProposal(tx, "case1", {
          action: "reply_only",
          orderNumber: null,
          lines: [],
          amountCents: null,
          clauses: [],
          reply: "Hello.",
        });
        const answered = await decide(
          tx,
          { userId: "u1", workspaceId: ws, role: "admin" },
          askId,
          { choice: "take_over" },
        );
        return (
          goesOut.ok || (typeof answered === "object" && answered.ok === true)
        );
      });
      expect(!moves, state).toBe(states[state].final);
    }
  });

  test("no code puts a case in the state that the page calls unused", () => {
    // The list of states, its database rule, and a page that would show it.
    const naming = globSync("src/**/*.{ts,tsx}")
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => /["'`]executing["'`]/.test(readFileSync(file, "utf8")));
    expect(naming.sort()).toEqual([
      "src/api/facts.ts",
      "src/app/(app)/cases/[id]/page.tsx",
      "src/db/schema.ts",
    ]);
    expect(states.executing.means).toMatch(/^Not used/);
  });

  test("names the headers that the routes read and send", () => {
    for (const [header, file] of [
      ["Idempotent-Replayed", "src/app/api/v1/tickets/route.ts"],
      ["Retry-After", "src/api/route.ts"],
    ]) {
      expect(api).toContain(header);
      expect(readFileSync(file, "utf8")).toContain(`"${header}`);
    }
    expect(readFileSync("src/app/api/v1/tickets/route.ts", "utf8")).toContain(
      '"Idempotent-Replayed": "true"',
    );
    expect(api).toContain("Idempotent-Replayed: true");
  });

  test("its numbers are the code's", () => {
    for (const said of [
      `${keyLimits.perMinute} requests a minute`,
      `${keyLimits.active} active keys`,
      `${ticketLimits.from} characters`,
      `1 to ${ticketLimits.subject} characters`,
      `1 to ${ticketLimits.message.toLocaleString("en-US")} characters`,
      `1 to ${ticketLimits.idempotencyKey} printable ASCII characters`,
      `${ticketLimits.bodyBytes / 1024} KB`,
      `A guest shop has ${keyLimits.guestActive} at a time, and ${keyLimits.guestEver} in all.`,
      `${guestLimits.cases} cases`,
      `${guestLimits.hours} hours`,
    ])
      expect(api).toContain(said);
  });

  test("says what a sender must know", () => {
    for (const said of [
      "Call it from your server, never from a web page: a key in a page is a key for everyone.",
      `${product.name} never writes to your customer.`,
      "It works until someone revokes it, also when that person has left.",
      "Each ticket opens a case.",
      "Send a POST request",
      "Give each ticket an Idempotency-Key of its own.",
      "Send a GET request",
      // The host can fail without our own form of an error.
      "a status of 500 or above, or no answer at all",
      "Until one try gets 201, the ticket may wait with nobody working on it.",
      "an error of the host, such as 502 or 504",
      "stop at a final state",
      "If an API key leaks, revoke it and give new tickets an Idempotency-Key with a new prefix.",
      // Which server remembers it is chance.
      'a key revoked while it is over its limit can hear "too many requests" until that minute is over.',
      "When a shop is deleted, so are its keys.",
      "Outside a guest shop, people are told by mail that a case waits, but an answer can still take days.",
      // Nobody is told by Shepley, however it ends.
      "Somebody has to write to your customer.",
    ])
      expect(api).toContain(said);
  });
});

describe("the page about AI apps", () => {
  const page = shown["/docs/mcp"].replaceAll("\u2019", "'");

  test("has the address of this site, and never one that was typed", () => {
    expect(MCP).toBe(
      `${new URL(process.env.BETTER_AUTH_URL as string).origin}/mcp`,
    );
    expect(html["/docs/mcp"]).toContain(`<code>${MCP}</code>`);
    expect(page).toContain(`claude mcp add --transport http shepley ${MCP}`);
    expect(
      readFileSync("src/app/(site)/docs/mcp/page.tsx", "utf8"),
    ).not.toMatch(/https?:|\/mcp`/);
  });

  test("has every tool in its order, with its title and how an app is told of it", () => {
    let last = 0;
    for (const [name, { title, description }] of Object.entries(tools)) {
      // Its first sentence. No tool has a full stop inside one.
      const [does] = description.split(/(?<=\.) /);
      const at = page.indexOf(`${name} ${title} ${does}`);
      expect(at, name).toBeGreaterThan(last);
      last = at;
    }
  });

  test("its numbers are the code's", () => {
    for (const said of [
      `${mcpLimits.callsPerMinute} calls a minute`,
      `${mcpLimits.samplesPerDay} sample cases a day`,
      `${mcpLimits.atOnce} at a time`,
      `a sign-in from the last ${signInHours} hours`,
    ])
      expect(page).toContain(said);
  });

  test("what the apps' own pages say is told as read there, and only Claude as tried", () => {
    expect(appsReadOn).toBe("1 January 2027");
    expect(page).toContain(
      `This is what the apps' own pages said on ${appsReadOn}. Of these, Shepley was tried only with Claude, on ${claudeTriedOn}.`,
    );
    for (const address of Object.values(appPages))
      expect(html["/docs/mcp"]).toContain(`href="${address}"`);
    const files = globSync(["src/app/**/*.tsx", "src/site/*.ts", "*.md"]);
    expect(files.length).toBeGreaterThan(80);
    for (const file of files)
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /(tried|tested|works) with (Claude Code|VS Code|ChatGPT|Cursor)/,
      );
  });

  test("the example is what came back, and says where it was made", () => {
    expect(page).toContain(
      JSON.stringify(toolExample.answer, null, 2).replace(/\s+/g, " "),
    );
    expect(page).toContain(
      `This was made on ${toolExample.madeOn} in a sample shop on a computer of ours, with the official client for MCP.`,
    );
    expect(Object.keys(tools)).toContain(toolExample.tool);
  });

  test("says what an app gets, what it does not, and how it is ended", () => {
    for (const said of [
      "It takes an account with a workspace. A guest shop cannot connect an app.",
      // tests/mcp-auth.test.ts: "who agreed is asked again at each new sign-in, ...".
      "Shepley asks you at each new sign-in of an app, also of one that you connected before. A program on your own computer can give the address of another app.",
      "Any app can choose any name, so check its whole address.",
      // tests/mcp-tools.test.ts.
      "the dates, why a person was asked and what they answered, in fixed words.",
      "Of a saved answer it gets when it was saved and is due for review, whether it counts and how often it was used.",
      "One that can only register itself cannot connect.",
      // The words of the page of agreement, src/app/(auth)/connect/page.tsx.
      "It can't approve, change or save anything.",
      "That includes the name or address of each customer and what they wrote, also in a ticket that somebody sent there.",
      // tests/mcp-tools.test.ts holds the code to these.
      "In a workspace that was made for a Shopify store, the names and addresses of your customers, and what they wrote, are left out.",
      "So is every text that can quote a customer: Shepley's question, what it found, its draft of a reply and the words of a saved answer.",
      "Somebody who can also open the shop's orders can find the customer by them.",
      "The policy is given whole, with the clauses that you wrote yourselves.",
      "A question, what Shepley found, a reply and a saved answer can quote a customer too, outside that field.",
      "Starting a sample case takes an approver or an admin. Any role can use the others.",
      // tests/connected.test.ts.
      "The next call of that app is refused.",
      "An admin does not see what others connected.",
    ])
      expect(page).toContain(said);
    for (const to of ["/privacy#apps", "/docs/security#apps"])
      expect(html["/docs/mcp"]).toContain(`href="${to}"`);
  });
});

test("what an AI app leaves open is said where its promises are", () => {
  const page = shown["/docs/security"].replaceAll("\u2019", "'");
  for (const said of [
    "What an app has read cannot be taken back.",
    "Any app can choose any name. Check the whole address before you connect one. A program on your own computer can also give the address of another app, so you are asked at each new sign-in, also of an app that you connected before.",
    "In a workspace without a store of its own, an app reads what customers wrote.",
    "Whoever takes over a session can connect an app of theirs for 24 hours after its sign-in, and the app goes on after the session has ended. The Account page lists it.",
    "Shepley was tried with the official client for MCP and, on 1 January 2027, with Claude. No other AI app was tried yet.",
  ])
    expect(page).toContain(said);
  // tests/mcp-auth.test.ts and tests/connected.test.ts hold the code to these.
  const security = readFileSync("SECURITY.md", "utf8");
  for (const said of [
    "Every app is asked about at each new sign-in, also one that was connected before, and a request that wants no question gets no code.",
    "Nobody can renew any more once it was used a second time, later than ten seconds after the first. An access that was given before still opens `/mcp` until its hour ends, or until **Disconnect**, which ends it at once",
    "The question, what was found, the reply and a saved answer can quote a customer outside that field",
  ])
    expect(security).toContain(said);
  // None of them makes an exception for some apps.
  for (const text of [
    page,
    security,
    shown["/docs/mcp"],
    readFileSync("docs/THREAT-MODEL.md", "utf8"),
  ])
    expect(text).not.toMatch(
      /program on [^.|]*computer (is asked|[^.|]*asked (every|each) time)|there they are asked|asked about it each time|not only at the first/,
    );
  // A model of Shepley's reads none there, but the one of an app can.
  expect(shown["/docs/recorded"]).toContain(
    "An AI app that you connect yourself can read it.",
  );
  for (const file of ["README.md", "SECURITY.md", "docs/THREAT-MODEL.md"])
    expect(readFileSync(file, "utf8"), file).toContain(
      "It was tried with the official client for MCP and, on 1 January 2027, with Claude. No other AI app was tried yet.",
    );
});

describe("the other pages", () => {
  test("the rules stand in the gate's order, each with its number", () => {
    let last = 0;
    for (const [i, { stops }] of gateRules.entries()) {
      const at = shown["/docs/decides"].indexOf(`${i + 1} ${stops}`);
      expect(at, stops).toBeGreaterThan(last);
      last = at;
    }
  });

  test("the time to undo is the one the run waits, and the screen shows", () => {
    expect(readFileSync("src/flows/case.ts", "utf8")).toContain(
      `const UNDO = "${undoSeconds}s";`,
    );
    expect(readFileSync("src/app/(app)/asks/keys.tsx", "utf8")).toContain(
      `Date.now() + ${undoSeconds}_000`,
    );
    expect(shown["/docs/decides"]).toContain(`waits ${undoSeconds} seconds`);
    expect(shown["/docs/decides"]).toContain(
      `A guest shop has ${guestLimits.undos} undos`,
    );
  });

  test("a sign-in is good for changing settings as long as the page says", () => {
    const hours = Number(
      shown["/docs/limits"].match(/sign-in from the last (\d+) hours/)?.[1],
    );
    const ago = (h: number) => ({
      createdAt: new Date(Date.now() - h * 3_600_000),
    });
    expect(isFresh(ago(hours - 0.1))).toBe(true);
    expect(isFresh(ago(hours + 0.1))).toBe(false);
  });

  test("mails come when the run sends them, and no more often", () => {
    const run = readFileSync("src/flows/case.ts", "utf8");
    expect(run).toContain(
      `const MAILS = [\n  ["${mailAfterMinutes}m", "first"],\n  ["${remindAfterHours}h", "reminder"],\n] as const;`,
    );
    expect(mailsADay).toBe(MOST_A_DAY);
    expect(siteMailsADay).toBe(mailLimits.forCases);
    for (const said of [
      `When a question has waited ${mailAfterMinutes} minutes, ${product.name} mails the approvers and admins of the shop. If nobody has answered ${remindAfterHours} hours after that, it mails them once more.`,
      `${product.name} never takes silence for a yes.`,
      `One person gets ${mailsADay} of these mails a day at most. The whole site sends at most ${siteMailsADay} of these mails a day.`,
      // tests/lost-mail.test.ts.
      `When a store loses its access at Shopify, every admin of it gets one mail about that, also with these turned off. It counts among the same ${siteMailsADay}.`,
      "A guest shop sends none. An account on this site is by invitation for now.",
    ])
      expect(shown["/docs/decides"]).toContain(said);
    expect(shown["/docs/recorded"]).not.toContain("the only email");
  });

  test("an account is by invitation, wherever it matters", () => {
    expect(shown["/docs/recorded"]).toContain(
      "You cannot sign up by yourself. An account is by invitation for now, and a sign-in link goes only to someone who is invited or has one. For everyone else a guest shop is the way in.",
    );
    expect(shown["/docs/plans"]).toContain(
      "A guest cannot, and an account on this site is by invitation for now.",
    );
    // Mail reached nobody but the owner before the site had an address of its own.
    for (const page of Object.values(shown))
      expect(page).not.toMatch(/only its owner|only the owner/);
  });

  test("a mail has what the page says, and is handed nothing else", () => {
    const { subject, text } = askMail(
      { id: "ask_1", rule: "over_limit" },
      { action: "refund", amountCents: 9500, currency: "USD" },
      "first",
    );
    expect(text).toMatch(/Why: .*\nIt would do: a refund of \$95\.00\./);
    // The question's page and the switch: neither address decides anything.
    expect(text.match(/https?:\S+/g)).toEqual([
      `${process.env.BETTER_AUTH_URL}/asks/ask_1`,
      `${process.env.BETTER_AUTH_URL}/account`,
    ]);
    expect(subject).toContain("refund of $95.00");
    for (const said of [
      `The mail says why the case waits and has a link to the question. If there is a draft, it says what would be done, and the amount, if money moves.`,
      "It leaves out the customer, the order number and the message.",
      "Nobody can decide from the mail.",
    ])
      expect(shown["/docs/decides"]).toContain(said);
  });

  test("the download has what the page says, and leaves out what it says", async () => {
    const ws = await shop();
    await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: null,
        rule: "model_unavailable",
        question: "Shall I?",
        found: [],
        wouldDo: "",
      }),
    );
    const parts: string[] = [];
    for await (const part of exportOf(
      { userId: "u1", workspaceId: ws, role: "admin" },
      new Date(),
    ))
      parts.push(part);
    const file = JSON.parse(parts.join(""));
    // Nor anywhere deeper: no part is named after a mail, a key or a sign-in.
    const names = [...parts.join("").matchAll(/"(\w+)":/g)].map((m) => m[1]);
    expect(
      names.filter((name) => /mail|key$|session|user/i.test(name)),
    ).toEqual(["idempotencyKey"]);
    // A part more or less, and the page has to say so.
    expect(Object.keys(file).sort()).toEqual([
      "answers",
      "cases",
      "currency",
      "exportedAt",
      "limits",
      "plan",
      "policies",
      "workspace",
    ]);
    expect(Object.keys(file.cases[0]).sort()).toEqual([
      "answersUsed",
      "asks",
      "blankedAt",
      "createdAt",
      "crewVersion",
      "done",
      "from",
      "id",
      "idempotencyKey",
      "limitsVersion",
      "message",
      "policyVersion",
      "proposals",
      "state",
      "subject",
    ]);
    for (const said of [
      "It has the currency of its amounts, the plan with its state, every version of the limits and the policy, the saved answers and every case. A case comes with the customer's email address, the message, the drafts and the saved answers they used, the questions, who decided what, and what was carried out. If the customer's name, address and messages were deleted from it, it says when, and has none of them.",
      "It leaves out the steps the agents took, the API keys, the AI apps that people connected, what is kept about mails, and the customers and orders of the sample shop or copied from Shopify. Nothing about your own sign-in is in it: no address, no passkeys and no sign-in records.",
      "A colleague without a name is called Someone.",
      "A ticket that comes in during the download, or what is decided during it, may be missing.",
    ])
      expect(shown["/docs"]).toContain(said.replaceAll("'", "\u2019"));
  });

  test("the buttons for the data are called what the page calls them", () => {
    const page = shown["/docs"];
    const at = "src/app/(app)/(settings)/account";
    for (const [name, file] of [
      ["Download your data", `${at}/leave.tsx`],
      ["Delete everything", `${at}/leave.tsx`],
      ["Delete my account", `${at}/leave.tsx`],
      ["Close this shop now", `${at}/page.tsx`],
      ["Delete this account", "src/app/(auth)/welcome/page.tsx"],
    ]) {
      expect(page).toContain(name);
      expect(readFileSync(file, "utf8")).toContain(name);
    }
    // An admin's button never deletes an approver's own account.
    expect(page).not.toContain("has to ask an admin");
    expect(page).toContain(
      "An admin finds both on the Account page, under Settings. Anyone else can ask an admin for the file, or to delete the workspace. Their own account stays then. To have it deleted, ask as Privacy says.",
    );
    expect(page).toContain(
      `You type the workspace\u2019s name first, and it takes a sign-in from the last ${signInHours} hours.`,
    );
    expect(readFileSync(`${at}/actions.ts`, "utf8")).toContain(
      'requireMember(cookie, "admin", { fresh: true })',
    );
  });

  test("every limit has where it starts and how far it goes", () => {
    expect(readFileSync("src/gate/gate.ts", "utf8")).toContain(
      `now.getTime() - ${volumeDays} * day`,
    );
    const { volume, ...actions } = defaultLimits;
    const highestIn = mostOfLimits("USD");
    const rows = [
      ...limited.flatMap((a) => {
        const { maxCents } = actions[a];
        return maxCents === null
          ? []
          : [[limitNames[a], maxCents, highestIn.actionCents]];
      }),
      [
        "The whole shop in a day",
        volume.workspaceDailyCents,
        highestIn.dayCents,
      ],
    ] as [string, number, number][];
    expect(rows).toHaveLength(5);
    for (const [name, start, highest] of rows)
      expect(shown["/docs/limits"]).toMatch(
        new RegExp(
          `${name}[^$]* \\${shortMoney(start, "USD")} \\${shortMoney(highest, "USD")} `,
        ),
      );
    expect(shown["/docs/limits"]).toContain(
      `One customer in ${volumeDays} days ${volume.customerActions90d} actions ${highestIn.customerActions} actions`,
    );
    // Neither is so where a shop sells in rupees.
    const inRupees = mostOfLimits("INR");
    expect(shown["/docs/limits"]).toContain(
      "Limit in the sample shop Starts at",
    );
    expect(shown["/docs/limits"]).toContain(
      "Total in the sample shop Starts at",
    );
    expect(shown["/docs/limits"]).toContain(
      `A shop that sells in rupees sets its own amounts before its first ticket, up to ${shortMoney(inRupees.actionCents, "INR")} for one action and ${shortMoney(inRupees.dayCents, "INR")} for a day.`,
    );
    // No higher: the form takes the most, and not one more.
    const form = LimitsForm("USD");
    const over = structuredClone(defaultLimits);
    over.refund.maxCents = highestIn.actionCents;
    expect(form.safeParse(over).success).toBe(true);
    over.refund.maxCents = highestIn.actionCents + 1;
    expect(form.safeParse(over).success).toBe(false);
  });

  test("the policy's numbers are the code's", () => {
    const page = shown["/docs/limits"];
    for (const key of dayCounts)
      expect(page).toContain(
        `${dayNames[key]} ${countedFrom[key]} ${builtInDays[key]} days ${most.days} days`,
      );
    // Where each count starts, in the policy's own words.
    const policy = writePolicy(
      { returnDays: 11, reportDays: 12, lostAfterDays: 13, priceClaimDays: 14 },
      [],
    );
    expect(countedFrom).toEqual({
      returnDays: "From the delivery.",
      reportDays: "From the order.",
      lostAfterDays: "From the day it was due.",
      priceClaimDays: "From the order.",
    });
    for (const said of [
      "within 11 days of delivery",
      "within 12 days of ordering",
      "13 or more days after its due date",
      "Within 14 days of ordering",
    ])
      expect(policy).toContain(said);
    expect(page).toContain(`${shopDayNote} A day starts at midnight UTC.`);
    for (const said of [
      `up to ${most.clauses} clauses`,
      `up to ${most.characters} characters`,
      `${guestLimits.versions} versions`,
    ])
      expect(page).toContain(said);
  });
});

describe("the plans", () => {
  const page = shown["/docs/plans"];
  const source = (file: string) =>
    readFileSync(file, "utf8").replace(/\s+/g, " ");

  test("each has its price and its cases, as the code has them", () => {
    for (const { name, paise, cases: covered } of Object.values(plans))
      expect(page).toContain(
        ` ${name} ${paise ? rupees(paise) : "Free"} ${covered} `,
      );
    expect(page).toContain(
      "Shepley is in a pilot, by invitation, and its plans are still a test: Razorpay runs in test mode, and no money moves.",
    );
  });

  test("what counts is said as the Plan page says it", () => {
    const plan = source("src/app/(app)/(settings)/plan/shown.tsx");
    for (const said of [
      "A case counts when it closes without a person taking it over.",
      "Cases open now count too, whenever they came.",
    ]) {
      expect(plan).toContain(said);
      expect(page).toContain(said);
    }
    expect(page).toContain(
      "So one that your staff answer counts, and one that they take over does not.",
    );
  });

  test("who gets AI and until when is what the code does", () => {
    // tests/who.test.ts holds the first, tests/allowance.test.ts the rest.
    for (const said of [
      `${whoGetsAi} In any other shop a person gets it.`,
      "What the models cost has a limit each month, one for each shop and one for all shops together. Once one of them is reached, tickets go to the shop\u2019s staff. From the next month on a model works new ones again. A month begins at midnight UTC.",
    ])
      expect(page).toContain(said);
    expect(html["/docs/plans"]).toContain('href="/privacy#ai"');
    expect(shown["/docs/decides"]).toContain(
      "A case can also reach a person without a draft, such as when no model is connected, when the month\u2019s AI is used up or when the models get stuck.",
    );
  });

  test("a guest's shop is held by its own number", () => {
    for (const said of [
      `A guest shop opens ${guestLimits.cases} cases in all, sample cases too, so it is full long before its plan is used up.`,
      "In a workspace that is not a guest's, sample cases can still be run too.",
    ])
      expect(page).toContain(said.replaceAll("'", "\u2019"));
    expect(page).not.toContain("and sample cases can still be run");
    expect(api).toContain(
      "Any other shop takes as many tickets a month as its plan covers. Sample cases do not count.",
    );
    // The part, and not the top of the page.
    expect(html["/docs/plans"]).toContain('href="/privacy#plans"');
  });

  test("its buttons, its error and its times are the code's", () => {
    const buttons = source("src/app/(app)/(settings)/plan/plan-buttons.tsx");
    for (const name of ["Start Team", "Pay at Razorpay", "End Team"]) {
      expect(buttons).toContain(name);
      expect(page).toContain(name);
    }
    expect(Object.keys(apiErrors)).toContain("plan_full");
    expect(page).toContain("is refused with plan_full, and is not kept.");
    expect(source("src/billing/subscription.ts")).toContain(
      "const GRACE = 3 * 24 * HOUR;",
    );
    expect(page).toContain("Team stays on for three days at most.");
    expect(source("src/leaving/close.ts")).toContain('await sleep("1m");');
    expect(page).toContain(
      "About a minute later the site cancels it at Razorpay.",
    );
    expect(page).toContain(
      `Only an admin can change the plan, with a sign-in from the last ${signInHours} hours.`,
    );
  });

  test("no refund on this site reaches Razorpay, and the plans do", () => {
    const using = globSync("src/**/*.{ts,tsx}")
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) =>
        readFileSync(file, "utf8").includes("razorpayProvider"),
      );
    expect(using).toEqual(["src/shop/razorpay.ts"]);
    const real = shown["/docs/recorded"];
    expect(real).toContain("On this site Shepley sends no refund to Razorpay.");
    expect(real).toContain("The payment for the Team plan.");
    expect(real).not.toContain("no payment provider");
  });
});

describe("a shop with a store of its own", () => {
  const page = (path: string) => shown[path].replaceAll("\u2019", "'");

  test("the numbers the pages say are the code's", () => {
    expect(SENDER).toContain(`orders(first: ${copiedOrders},`);
    expect(cannotSee([1007])).toContain(`the last ${shownDays} days`);
    // "a minute", wherever it is said.
    expect(RECENT).toBe(60_000);
    expect(page("/docs/decides")).toContain("older than a minute");
    for (const path of ["/docs/decides", "/docs/security"])
      expect(page(path), path).toContain(
        "Where it is not clear which order that is, nothing is compared.",
      );
    expect(page("/docs/security")).toContain(
      `after ${KEPT.removedHours} hours in place of ${KEPT.lostDays} days`,
    );
    expect(page("/docs/api")).toContain(
      `${KEPT.endedDays} days after the last thing that happened in a case that has ended`,
    );
  });

  test("who can have one is said on every page that speaks of one, and what the others have", () => {
    for (const path of ["/docs/decides", "/docs/api", "/docs/security"])
      expect(page(path), path).toContain(
        "A shop can be invited to connect its Shopify store.",
      );
    for (const path of ["/docs/api", "/docs/security", "/docs/recorded"])
      expect(page(path), path).toContain(
        "Every other shop has the sample customers and orders.",
      );
    for (const text of Object.values(shown)) {
      expect(text).not.toContain("You cannot connect your own shop");
      expect(text).not.toContain("only the customers and orders of the sample");
    }
  });

  test("what it does in Shopify, and how far that was tried, is said everywhere alike", () => {
    // Asked of Shopify on that day, by hand. Nothing here can check it.
    expect(triedInStore).toBe(
      "Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded.",
    );
    for (const path of ["/docs/recorded", "/docs/security"])
      expect(page(path), path).toContain(triedInStore);
    for (const file of [
      "README.md",
      "SECURITY.md",
      "docs/THREAT-MODEL.md",
      "docs/PLAN.md",
    ])
      expect(readFileSync(file, "utf8"), file).toContain(triedInStore);
    expect(page("/docs/recorded")).toContain(
      "Shepley does nothing alone in a connected store. It cannot give store credit, send a replacement or make a return label there. Staff do that in Shopify.",
    );
    for (const said of [
      "A refund that a person approved is made at most once in Shopify",
      "It cannot always tell whether a refund or a cancellation went out. Then it asks a person, and takes their word unless Shopify shows otherwise.",
      "Whoever takes over the session of someone who may approve can have that shop's orders refunded, each up to what was paid for it, and those that were not sent yet cancelled.",
    ])
      expect(page("/docs/security")).toContain(said);
  });

  test("no text says that it only reads, or cannot do this yet", () => {
    const untrue =
      /not refund or change an order|(Shepley|name\}) cannot refund|refunds nothing|can only reply|which it doesn't do yet|no refund goes to shopify|moves no real money|not (been )?tried with a real store/i;
    const files = globSync([
      "src/app/**/*.tsx",
      "src/site/*.ts",
      "src/asks/*.ts",
      "README.md",
      "SECURITY.md",
      "docs/THREAT-MODEL.md",
      ".env.example",
    ]);
    expect(files.length).toBeGreaterThan(80);
    for (const file of files) {
      const text = readFileSync(file, "utf8").replaceAll("&rsquo;", "'");
      expect(text.replace(/\s+/g, " ").match(untrue), file).toBeNull();
    }
  });

  test("the API page says what becomes of a case whose words are deleted", () => {
    // tests/store-case.test.ts holds the code to it.
    for (const said of [
      "From then on reading the case gets not_found",
      "The same ticket sent again after that opens a new case.",
      "It opens no second case while the first can still be read.",
      "A person approves every reply there, and every refund and cancellation before Shepley makes it in Shopify.",
    ])
      expect(page("/docs/api")).toContain(said);
    expect(html["/docs/api"]).toContain('href="/privacy#store"');
  });

  test("how it decides there: a person approves all of it, a reply too", () => {
    // tests/store-case.test.ts holds the code to it.
    for (const said of [
      "Every draft goes to a person there, a plain reply too.",
      // tests/shopify-act.test.ts and tests/shopify-cancel.test.ts for these two.
      "Once a person has approved a refund or a cancellation, Shepley makes it in Shopify. The money goes back to the payment that the order was paid with, and Shopify is told not to write to the customer.",
      "It does so again right before a refund or a cancellation, and before a reply if its copy is older than a minute by then.",
      "If the order that this is about has changed, a person is asked again. Where it is not clear which order that is, nothing is compared. Nor is a reply that the person wrote.",
      // tests/alone.test.ts.
      "On the Orders page an admin reads how many cases Shepley would have done alone, and in how many of them a person decided otherwise.",
      // tests/by-hand.test.ts for these two.
      "Store credit, a replacement and a return label are done by your staff in Shopify. For these the button that approves reads Done in Shopify. It writes down what was done, closes the case and releases the reply. The order is not compared then, because staff have just changed it.",
      "It also holds for what a person approved, but not for a plain reply, nor for what staff did in Shopify themselves.",
      // tests/site-stop.test.ts and tests/flows/stop.flow.test.ts for this one.
      "Whoever runs this site can stop Shepley for all these shops at once. Until that ends nothing can be approved there, except what staff did in Shopify themselves. Meanwhile no new case is read by a model, and a person gets it. What was approved and has not gone out yet comes back as a question. What had already been sent to Shopify is looked up, and not sent again. A person can still decline a draft or take a case over.",
    ])
      expect(page("/docs/decides")).toContain(said);
  });
});

test("what is said of a no, of credit and of who may answer", () => {
  expect(shown["/docs/decides"]).toContain("An approver or an admin.");
  expect(shown["/docs/decides"]).toContain(
    "They can approve the draft, change it, decline it or take the case over. If there is no draft, they can write the action and the reply themselves, or press Answer, and the agents read it and carry on. Where no model can carry on, as when none is connected, there is no Decline and no Answer.",
  );
  // `nobodyReads` in src/asks/asks.ts leaves these three out.
  expect(shown["/docs/decides"]).toContain(
    "In a connected store, while AI is switched on, a person can still press Answer or Decline where the month\u2019s AI is used up, the plan has none or the AI is stopped for a time. If there is AI again when they do, the agents go on. If not, the case comes back to a person.",
  );
  // src/agent/who.ts and src/billing/razorpay.ts.
  expect(shown["/docs/recorded"]).toContain(
    "You can run Shepley yourself, with AI too. That takes an Anthropic key of your own, a connected Shopify store, and a Team plan paid at Razorpay in test mode. A sample shop gets no model there either. The example settings say how, and that it costs money.",
  );
  expect(shown["/docs/decides"]).toContain(
    "Store credit is not tied to an item, so two cases can each give some.",
  );
  // The form and the order's page show it.
  expect(shown["/docs/decides"]).not.toContain("does not show credit");
  expect(shown["/docs/recorded"]).toContain(
    "If you decline in a sample case, the agents do not read your reason.",
  );
  // A guest shop is gone before days have passed.
  expect(shown["/docs/recorded"]).not.toContain("wait days");
  expect(shown["/docs/limits"]).toContain(
    "names only built-in ones is not stopped for it, and can go out alone",
  );
});

describe("all of them", () => {
  test("no number is typed into a page, but for what never changes", () => {
    // Styles, headings, code that counts, the least a text may hold, a
    // status, a field's name, the name of a ticket.
    const allowed =
      /className="[^"]*"|<\/?h\d|i \+ 1|null,\s*2,?|\b1 to\b|status 201|try gets 201|status of 500 or above|502 or 504|404 or 405|customerActions90d|\/ 1024|min-h-11|#m34/g;
    for (const { href } of docsPages) {
      const typed = readFileSync(`src/app/(site)${href}/page.tsx`, "utf8");
      expect(typed.replace(allowed, "").match(/.*\d.*/g), href).toBeNull();
    }
  });

  test("no exclamation mark, no semicolon and no dash in what they say, and nothing empty", () => {
    for (const [path, markup] of Object.entries(html)) {
      const prose = words(markup.replace(/<pre[\s\S]*?<\/pre>/g, " "));
      expect(prose.length, path).toBeGreaterThan(500);
      expect(prose, path).not.toMatch(/[!;\u2013\u2014]/);
      expect(markup, path).not.toMatch(/<(li|p)[^>]*><\/\1>/);
    }
  });

  test("each lists its own headings, and marks itself in the list of pages", () => {
    expect(docsPages.map((p) => p.href)).toEqual(Object.keys(html));
    for (const { href, title } of docsPages) {
      const page = html[href];
      const list = page.match(/<nav aria-label="Docs"[\s\S]*?<\/nav>/)?.[0];
      const listed = [
        ...(list ?? "").matchAll(/href="#([\w-]+)"[^>]*>([^<]+)</g),
      ];
      const headings = [
        ...page.matchAll(/<section id="([\w-]+)"[^>]*><h2[^>]*>([^<]+)</g),
      ];
      expect(headings.length, href).toBeGreaterThan(1);
      expect(listed.map((m) => [m[1], m[2]])).toEqual(
        headings.map((m) => [m[1], m[2]]),
      );
      expect(page.match(/<h1/g)).toHaveLength(1);
      expect(page).toContain(`>${title}</h1>`);
      expect(page.match(/<a [^>]*aria-current="page"[^>]*>/g)).toEqual([
        expect.stringContaining(`href="${href}"`),
      ]);
    }
  });

  test("every link leads somewhere, also on the pages about the plan", async () => {
    const checked: Record<string, string> = {
      ...html,
      "/pricing": render(Pricing),
      "/about": render(About),
      "/contact": render(Contact),
      "/terms": render(Terms),
      "/refunds": render(Refunds),
    };
    const all: Record<string, string> = {
      ...checked,
      "/": renderToStaticMarkup(await Front()),
      "/results": render(Results),
      "/case-study": render(CaseStudy),
      "/privacy": render(Privacy),
    };
    for (const [from, markup] of Object.entries(checked))
      for (const [, to] of markup.matchAll(/href="([^"]+)"/g)) {
        if ([product.repo, `${product.repo}/security`].includes(to)) continue;
        if (/^(mailto|tel):/.test(to)) continue;
        // The apps' own pages.
        if (Object.values<string>(appPages).includes(to)) continue;
        const file = to.split(`${product.repo}/blob/main/`)[1];
        if (file) {
          expect(existsSync(file), to).toBe(true);
          continue;
        }
        const [path, id] = to.split("#");
        const target = all[path || from];
        expect(target, `${from} to ${to}`).toBeDefined();
        if (id) expect(target, `${from} to ${to}`).toContain(`id="${id}"`);
      }
  });
});
