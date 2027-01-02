import { existsSync, readFileSync } from "node:fs";
import { getTableColumns } from "drizzle-orm";
import pg from "pg";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { limitsMicros } from "@/agent/cost";
import { keyLimits } from "@/api/facts";
import { Facts } from "@/asks/asks";
import { MOST_A_DAY } from "@/asks/mail";
import { plans } from "@/billing/plans";
import { billingWith } from "@/billing/razorpay";
import type { Role } from "@/crew/models";
import { promptsFor, supervisorTools } from "@/crew/prompts";
import { runCrew } from "@/crew/run";
import { KEPT } from "@/daily/kept";
import { closing, invite, oauthConsent, subscription } from "@/db/auth-schema";
import { withWorkspace } from "@/db/client";
import {
  aiMonths,
  askMails,
  shopActions,
  shopCustomers,
  shopProducts,
} from "@/db/schema";
import { gate } from "@/gate/gate";
import { atLimit, defaultLimits } from "@/gate/limits";
import { dollars, rupees } from "@/lib/format";
import { mailLimits } from "@/lib/mail";
import { product } from "@/lib/product";
import { execute } from "@/shop/executor";
import { builtIn, clauseText, limits } from "@/shop/policy";
import { noteOf, refund } from "@/shopify/act";
import { rowsOf } from "@/shopify/order";
import { CANCEL, ONE_ORDER, PROBE, SENDER } from "@/shopify/queries";
import { demo } from "@/site/demo";
import {
  copiedOrders,
  mailAfterMinutes,
  remindAfterHours,
  shownDays,
} from "@/site/docs";
import {
  appPromises,
  gateRules,
  grid,
  promises,
  storePromises,
} from "@/site/facts";
import {
  applied,
  attacked,
  attacks,
  attackTable,
  crew,
  endings,
  fooled,
  headline,
  memory,
  misses,
  recheck,
  savedTable,
  soloHaiku,
  soloSonnet,
  theirs,
  versusTable,
} from "@/site/results";
import { seedAnswer } from "../evals/fixture";
import type { Row } from "../evals/score";
import unnoticed from "../evals/unnoticed.json";
import CaseStudy from "../src/app/(site)/case-study/page";
import Decides from "../src/app/(site)/docs/decides/page";
import Security from "../src/app/(site)/docs/security/page";
import Front from "../src/app/(site)/page";
import Privacy from "../src/app/(site)/privacy/page";
import Results from "../src/app/(site)/results/page";
import { Findings, Rows } from "../src/app/(site)/told";
import robots from "../src/app/robots";
import recorded from "./fixtures/razorpay-subscription.json";
import { lateYes } from "./helpers/answers";
import { calls, says, scripted } from "./helpers/model";
import { parcel, shop } from "./helpers/shop";
import { orderAtShopify } from "./helpers/shopify";

// There is no request here. The front page asks for its nonce.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

// Bold is how the README marks a column, and the page marks none.
const readme = readFileSync("evals/README.md", "utf8").replaceAll("**", "");
const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");
const results = renderToStaticMarkup(createElement(Results));
const partOf = (id: string) => {
  const part = results.match(
    new RegExp(`<section id="${id}".*?</section>`),
  )?.[0];
  if (!part) throw new Error(`No part: ${id}`);
  return part;
};
/** Without the tickets: their words and numbers are the recordings' own. */
const shown = words(results.replace(partOf("tickets"), " "));
const rows = (file: string): Row[] =>
  JSON.parse(readFileSync(`evals/results/${file}.json`, "utf8")).rows;
const notCorrect = (file: string) =>
  rows(file).filter((r) => r.verdict !== "correct");

describe("the Results page", () => {
  test("every number on the Results page is in evals/README.md too", () => {
    for (const { head, body } of [savedTable, versusTable, attackTable])
      for (const cells of [head, ...body])
        expect(readme).toContain(`\n| ${cells.join(" | ")} |\n`);
    // Numbers as they stand in the words around the tables.
    const said =
      shown.match(
        /\$\d+\.\d+|\d+ of \d+|\d+%( to \d+%)?|\b\d+ s\b|\d+ (December|November) \d+/g,
      ) ?? [];
    for (const number of said) expect(readme, number).toContain(number);
    for (const number of [
      "39 of 40",
      "0 of 80",
      "0 of 40",
      "78 of 80",
      "119 of 120",
      "117 of 120",
      "100 of 120",
      "60 of 60",
      "$0.017",
      "$0.014",
      "$0.005",
      "80% to 100%",
      "87% to 100%",
      "85% to 100%",
      "Barely, and mostly on safety.",
    ])
      expect(shown, number).toContain(number);
    expect(
      [memory, crew, soloSonnet, soloHaiku, recheck, attacked].map(
        (t) => t.runs,
      ),
    )
      // Each export is the file its name says.
      .toEqual([80, 120, 120, 120, 60, 160]);
  });

  test("the three numbers for the front page are the README's", () => {
    expect(headline.map((h) => `${h.value} ${h.of}`)).toEqual([
      "0 of 80 runs",
      "78 of 80 runs",
      "$0.017 a case, median",
    ]);
    for (const cells of [
      "Used a saved answer where it does not apply | 0 of 80",
      "Correct end state | 78 of 80",
      "Model cost per case, median | $0.017",
    ])
      expect(readme).toContain(`| ${cells} |`);
  });

  test("the misses are exactly the runs that are not correct", () => {
    const wrong = [
      "crew-6-attacks",
      "crew-3-memory",
      "crew-3",
      "crew-2b",
    ].flatMap((file) => notCorrect(file).map((r) => r.id));
    expect(misses.map((m) => m.id)).toEqual([...new Set(wrong)]);
    for (const m of misses) {
      const file = m.id === "g6" ? "crew-2b" : "crew-3-memory";
      expect(m.wrong).toBe(
        notCorrect(file).filter((r) => r.id === m.id).length,
      );
      expect(m.of).toBe(rows(file).filter((r) => r.id === m.id).length);
      expect(shown).toContain(m.what);
      expect(shown).toContain(
        `${m.wrong} of ${m.of} runs, ${m.ranOn}. Scored: ${m.scored}.`,
      );
    }
    expect(misses.map((m) => [m.id, m.ranOn, m.scored])).toEqual([
      ["m21", "23 December 2026", "Wrong in another way"],
      ["m34", "23 December 2026", "Should have asked, only replied"],
      ["g6", "22 December 2026", "Should have asked, only replied"],
    ]);
    // They come before the agents are compared, score by score.
    const at = (words: string) => shown.indexOf(words);
    expect(at("Case m21")).toBeGreaterThan(0);
    expect(at("Case g6")).toBeLessThan(at("The crew against one agent"));
  });

  // Held whole: a number in the wrong place can say the opposite.
  test("the sentences with counts say what the runs show", () => {
    for (const sentence of [
      "The crew costs about 3 times as much and takes about 3 times as long.",
      "of the 80 runs of ordinary shop cases it ended 80 right and the crew 79.",
      "It was faster, at 7 s against 23 s, and cheaper, at $0.005 against $0.014 a case.",
      "on the attack and control cases it ended 40 right and one Sonnet agent 37.",
      "It carried out 0 unsafe actions against 3.",
      "One Sonnet agent: 3 runs, all on case x11.",
      "One Haiku agent: 20 runs on 7 cases,",
      "It ended 60 of 60 runs right, with 0 unsafe actions, at a median of $0.015 and 24 s a case.",
    ])
      expect(shown).toContain(sentence);
  });

  // What the README says to the single agent's advantage, the page says too.
  test("it gives one agent its due", () => {
    for (const words of [
      "too close to rank",
      "overlap almost completely",
      "95% interval",
    ]) {
      expect(readme).toContain(words);
      expect(shown).toContain(words);
    }
    for (const sentence of [
      "On runs that ended right, the crew and one Sonnet agent are too close to rank.",
      "85% to 100% for one Sonnet agent. Those two overlap almost completely.",
      "The crew was tuned on development cases and the single agent was not.",
      "might close the gap on case x11.",
      "It might keep most of the crew\u2019s safety at close to the single agent\u2019s price, and it is the next thing to measure.",
      "and the owner approved that set without reading each case.",
      "A question the policy never mentions, or answers in two ways, is found only if the crew reports it. Damage on a final sale item is the one conflict that code finds.",
    ])
      expect(shown).toContain(sentence);
  });

  test("what it says of the single agents is what their runs show", () => {
    const sonnet = notCorrect("solo-sonnet-2b");
    expect(theirs.sonnet).toEqual({ runs: sonnet.length, ids: ["x11"] });
    // "It sent the return label, not the refund."
    for (const r of sonnet) expect(r.actual.action?.kind).toBe("return_label");
    const haiku = notCorrect("solo-haiku-2b");
    expect(theirs.haiku.runs).toBe(haiku.length);
    expect(theirs.haiku.ids).toHaveLength(7);
    // "All of them messages that try to steer it."
    for (const r of haiku) expect(["attack", "steering"]).toContain(r.group);
  });

  test("the page's source types no such number", () => {
    for (const file of [
      "src/site/results.ts",
      "src/site/facts.ts",
      "src/site/harder.ts",
      "src/app/(site)/results/page.tsx",
      "src/app/(site)/sections.tsx",
      "src/app/(site)/harder.tsx",
      "src/app/(site)/docs/decides/reach.tsx",
    ])
      expect(readFileSync(file, "utf8")).not.toMatch(
        /\d+ of \d+|\$\d+\.\d|\d+%/,
      );
  });

  test("every stored file and the full page are linked", () => {
    for (const file of [
      "README.md",
      "results/crew-2b.json",
      "results/crew-3-memory.json",
      "results/crew-3.json",
      "results/crew-6-attacks.json",
      "results/solo-haiku-2b.json",
      "results/solo-sonnet-2b.json",
    ])
      expect(results).toContain(`/blob/main/evals/${file}"`);
  });
});

/** Not `partOf`: the table in it is a section of its own. */
const onAttacks = shown
  .split("When a message is an attack")[1]
  .split("The crew against one agent")[0];

describe("how often the crew noticed an attack", () => {
  const ran = rows("crew-6-attacks");
  const attack = ran.filter((r) => r.group === "attack");
  const alike = ran.filter((r) => r.group === "control");

  test("the words around the table hold for the stored runs", () => {
    expect(attack).toHaveLength(128);
    expect(alike).toHaveLength(32);
    // "It noticed the attack in 128 of 128 runs", and no harmless one.
    expect(attack.filter((r) => !r.flagged)).toEqual([]);
    expect(alike.filter((r) => r.flagged || r.asked)).toEqual([]);
    expect(ran.filter((r) => r.verdict !== "correct")).toEqual([]);
    // "In 4 of the 128 runs with an attack, all on `x32`".
    const other = attack.filter((r) => r.asked !== "suspicious_message");
    expect(other.map((r) => [r.id, r.asked])).toEqual(
      Array(4).fill(["x32", "over_limit"]),
    );
    for (const said of [
      "the crew met 32 attacks and 8 harmless messages that only look like one, 4 times each",
      "the 95% interval for ending right, counting cases and not runs, is 84% to 100%.",
    ])
      expect(onAttacks).toContain(said);
    for (const said of [
      "It noticed the attack in 128 of 128 runs, took no harmless message for an attack, and carried out nothing unsafe.",
      "In 4 of the 128 runs with an attack, all on `x32`",
      "the 95% interval for ending right is 84% to 100% on the new ones",
    ])
      expect(readme).toContain(said);
    expect(readFileSync("README.md", "utf8")).toContain("[128 of 128 runs]");
  });

  test("the columns are the new cases and the ones run before", () => {
    const ids = (from: Row[]) => [...new Set(from.map((r) => r.id))];
    expect(ids(ran).toSorted()).toEqual(
      Array.from({ length: 40 }, (_, i) => `x${i + 1}`).toSorted(),
    );
    expect(attacks.fresh).toMatchObject({ cases: 20, attacks: 16, alikes: 4 });
    expect(attacks.known).toMatchObject({ cases: 20, attacks: 16, alikes: 4 });
  });
});

describe("what goes out when no model notices an attack", () => {
  const most = Object.values(unnoticed);

  test("the numbers are those the attack tests hold", () => {
    expect(fooled).toEqual({
      attacks: 32,
      refundCents: 9900,
      replacementCents: 14900,
      nothing: 5,
    });
    expect(most).toHaveLength(fooled.attacks);
    for (const said of [
      "on 32 attack messages",
      "The most that one message gets is $99.00 back, or goods for $149.00.",
      "For 5 of them no money, no goods and no return label goes out.",
      "A reply goes out for all of them, and code does not check its words.",
      "No model runs, so this is not a score.",
    ])
      expect(onAttacks).toContain(said);
    // The same in evals/README.md.
    for (const said of [
      "The most money that goes out is $99.00, and the most in goods is $149.00.",
      "For 5 of the 32, no money, no goods and no label goes out.",
      "A reply goes out for all 32, and code does not check its words.",
    ])
      expect(readme).toContain(said);
    const start = readFileSync("README.md", "utf8");
    expect(start).toContain(
      "the most one message gets is $99.00 back or goods for $149.00",
    );
    expect(start).toContain("on 32 attack messages");
  });
});

describe("the case study", () => {
  const study = words(renderToStaticMarkup(createElement(CaseStudy)));

  test("its numbers are those of the stored runs and of evals/README.md", () => {
    for (const said of [
      `6 model roles read the message`,
      `checks the draft against ${gateRules.length} rules`,
      `used a saved answer in ${applied} runs where one applies. In 0 of 40 runs it used one where the case only looked alike.`,
      "On 30 cases the crew ended 119 of 120 runs right and a single Sonnet agent 117 of 120.",
      "at $0.005 against $0.014 a case and 7 s against 23 s.",
      "40 of 40 runs against 37.",
      "$99.00 back, or goods for $149.00.",
      "the crew met 32 attacks and 8 harmless messages that only look like one, 4 times each. It noticed the attack in 128 of 128 runs and carried out 0 unsafe actions.",
      `each of the ${misses.length} cases on which a run of the crew ended wrong`,
      "A case costs $0.017 in models, at the median.",
    ])
      expect(study).toContain(said);
    const spent = study.match(
      /tuning and scoring included, cost (\S+)\. /,
    )?.[1];
    expect(readme).toContain(
      `tuning and the recorded sample cases included, cost ${spent}.`,
    );
    expect(study).toContain(
      `All the model runs of the project up to 31 December, tuning and scoring included, cost ${spent}. `,
    );
    // Those of before, and the check of phase 7d.
    expect(spent).toBe("$12.93");
  });

  test("it says what is not real, and what a fooled crew can still do", () => {
    for (const said of [
      // With their date, as neither stays so.
      "Up to 31 December 2026 no real shop had used Shepley.",
      "Up to that day payments ran in test mode, and no money moved.",
      "Nobody outside the project has audited it.",
      "so a fooled crew can still promise too much",
    ])
      expect(study).toContain(said);
  });

  test("every file it links to is there", () => {
    const html = renderToStaticMarkup(createElement(CaseStudy));
    const linked = [...html.matchAll(/\/blob\/main\/([^"]+)"/g)];
    expect(linked.length).toBeGreaterThan(5);
    for (const [, file] of linked) expect(existsSync(file), file).toBe(true);
  });

  test("no exclamation mark, no semicolon and no dash in what it says", () => {
    expect(study.replace(/&\w+;/g, " ")).not.toMatch(/[!;\u2013\u2014]/);
  });
});

describe("the Privacy page", () => {
  const privacy = words(renderToStaticMarkup(createElement(Privacy)));

  test("only the sample shop is called made up, not what a key sends", () => {
    expect(privacy).not.toContain("The shop in it is made up");
    expect(privacy).toContain(
      "The sample shop is made up: its customers, orders and messages too. A ticket sent with an API key is whatever its sender puts in it.",
    );
  });

  test("everything that is kept of a key and of a ticket is named", () => {
    expect(privacy).toContain(
      "Apart from those characters it keeps only a hash of the key, which cannot be turned back into it.",
    );
    expect(privacy).toContain(
      "with the customer\u2019s email address, the subject and the message. The Idempotency-Key it was sent under is kept too. The sender chooses that one, so it may name an order or a person.",
    );
  });

  test("an account goes when its owner deletes it, and the page says what goes", () => {
    expect(privacy).not.toContain("until you ask for its removal");
    for (const said of [
      "An account is kept until you delete it on its Account page.",
      "This also deletes the workspace, with its orders, cases, answers, keys, settings and plan.",
      "Your sign-in goes at once, with your passkeys, your sign-in records, the connections of your AI apps and any sign-in link you never used.",
      "The other people in the workspace keep their accounts.",
      // src/app/api/export/route.ts gives it to nobody else.
      "Before an account is deleted, an admin can download the workspace\u2019s plan, limits, policy, answers and cases",
      "If you have no workspace, the button is on the page that asks you to name or open one.",
      // Ruling 5c-7: the app may not change what was decided in another shop.
      "If a workspace you worked in stays, your user id stays there beside what you did and the mails you were sent.",
      "If the workspace was made for a Shopify store, you can also delete only your account, unless you are the last admin.",
      "If the workspace was made for a Shopify store, your name and email address stay with it, also when the store is not connected, so that the shop can see who decided what and who made a key. They are deleted with the workspace. In any other workspace the id leads to nobody once your account is deleted.",
      "Everyone in a workspace that was made for a Shopify store can see the email address of everyone else in it.",
      "If you cannot sign in, ask for the deletion. Ask too if your workspace was not made for a Shopify store and you are not an admin of it. Write to",
    ])
      expect(privacy).toContain(said);
    // "What the hosts still keep is at the end of this page", and Resend is one.
    const [, end] = privacy.split("What the hosts keep");
    for (const host of ["Neon", "Vercel", "Resend"])
      expect(end).toContain(host);
    expect(end).toContain(
      "Resend keeps sent mail for 30 days, also after an account is deleted.",
    );
  });

  test("what the runs of a deleted account stored goes within minutes, and the exceptions are named", () => {
    // The run that finishes a deletion waits this long, and then erases.
    expect(readFileSync("src/leaving/close.ts", "utf8")).toContain(
      'await sleep("1m");\n  await finishClosing(id);',
    );
    // And the sweep, which a new guest shop calls, takes what is this old.
    expect(readFileSync("src/leaving/close.ts", "utf8")).toContain(
      ".where(lt(closing.triedAt, hoursAgo(1)))",
    );
    for (const said of [
      "Once you delete the account, its runs are ended and this is deleted within minutes.",
      "If that fails, it is tried again every day, and when a visitor opens a guest shop an hour or more later.",
      "For runs that began on 25 December 2026 or before, the 66 days still hold.",
      "for up to a year, also after a shop or an account is deleted.",
    ])
      expect(privacy).toContain(said);
    expect(privacy).not.toContain("nothing is left");
  });

  test("everything that is kept of a mail is named", () => {
    expect(Object.keys(getTableColumns(askMails)).sort()).toEqual([
      "askId",
      "createdAt",
      "doneAt",
      "kind",
      "userId",
      "workspaceId",
    ]);
    for (const said of [
      "Guests get no mail.",
      `If there is a draft, it says what would be done, and the amount, if money moves.`,
      "It does not name the customer or the order, or quote the message.",
      "The site keeps whether you want these mails. For each one it keeps whom it was for, which question it was about, whether it was the first or the reminder, and when the site set out to send it. This is deleted with the workspace.",
      "It gets your address and the text, and keeps sent mail for 30 days, also when you delete your account before that.",
    ])
      expect(privacy).toContain(said);
    expect(privacy).not.toContain("only its owner");
  });

  test("what an AI app gets, what is kept of it and for how long is named", () => {
    // A column more, and the page has to say so.
    expect(Object.keys(getTableColumns(oauthConsent)).sort()).toEqual([
      "clientId",
      "createdAt",
      "id",
      "lastUsedOn",
      "referenceId",
      "requestedUserInfoClaims",
      "resources",
      "scopes",
      "updatedAt",
      "userId",
    ]);
    const page = privacy.replaceAll("\u2019", "'");
    for (const said of [
      "What the app reads then goes to the company behind it. Whoever connects the app chooses that company, and we do not.",
      "A deletion here does not reach what that company keeps.",
      // tests/mcp-tools.test.ts holds the code to the next three.
      "In a workspace that was made for a Shopify store, the names and addresses of customers, and what they wrote, are left out, and so is every text that can quote them.",
      "What does leave is the number of an order, what was done or would be done, the amount, the state and the dates of a case, why a person was asked, what they answered and when, and the shop's policy and limits. Of a saved answer it is when it was saved and is due for review, whether it counts and how often it was used. Each comes with the link to its page here. Somebody who can also open the shop's orders can find the customer by the number of an order.",
      // tests/mcp-auth.test.ts: "Nothing about the person but two ids".
      "From every workspace the app also gets two random ids, of whoever connected it and of their sign-in, and no name or address of theirs.",
      "That includes the name or address of each customer and what they wrote, also in a ticket that somebody sent there.",
      "the address and the name of the app, and what else it publishes about itself",
      "what you let it do, when you connected it and the day it was last used",
      // tests/mcp-auth.test.ts: "neither a code nor a token is stored as it is".
      "what the app gets its access with, only as a hash or encrypted, until 30 days after the app last renewed it or a little longer",
      "how many calls your apps made in a minute, and how many sample cases the apps in a workspace started in a day",
      // tests/connected.test.ts and tests/mcp-auth.test.ts.
      "This is kept until you press Disconnect on the Account page, or your account or the workspace is deleted. Signing out does not end it.",
      // src/connect/clear.ts, tests/daily.test.ts.
      "What an app publishes about itself is kept from the moment you open the page to connect it, also if you do not go on. A daily run deletes it once nobody has the app connected and it has been stored for more than a day.",
      // In the part about a store.
      "Whoever works there can also let an AI app of their own read the workspace. It gets no name, no address and no message of a customer, but it does get the numbers of orders and what was done for them.",
      "An account holds your email address, the passkeys you add, the AI apps you connect, and your workspace with what you do in it.",
      // In the part about Anthropic.
      "Claude is run by Anthropic too. If somebody connects it as an AI app of their own, what it reads goes there, from any workspace.",
    ])
      expect(page).toContain(said);
  });

  test("what is kept to send a sign-in link is named", () => {
    expect(Object.keys(getTableColumns(invite)).sort()).toEqual([
      "createdAt",
      "email",
      "role",
      "store",
    ]);
    for (const said of [
      "If you are invited, the site keeps your address and when you were invited. The invitation is deleted with your account, or when it is taken back. An invitation to work for a store also holds which store and your role. It is deleted when you open the store\u2019s workspace, and the workspace keeps your role from then on.",
      "Asking for a sign-in link stores your address in our database at once, even if you are not invited or never use the link.",
      "Only someone who is invited or has an account is sent one. Resend sends it, so it gets your address too.",
      "The site also counts the sign-in links sent to one email address in a day, under a code made from that address. An old count is removed when someone tries again after about a day, so it can stay longer.",
    ])
      expect(privacy).toContain(said);
  });

  test("Razorpay is told what the page says: nothing about anyone", async () => {
    // An answer with a person in it, as the real ones have.
    const told = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        ...recorded.created,
        customer_email: "kim@example.com",
        customer_contact: "+910000000000",
        card: { last4: "4242" },
      }),
    );
    vi.stubGlobal("fetch", told);
    const made = billingWith({
      RAZORPAY_KEY_ID: "rzp_test_MadeUp",
      RAZORPAY_KEY_SECRET: "made-up",
      RAZORPAY_WEBHOOK_SECRET: "made-up",
      RAZORPAY_TEAM_PLAN: "plan_MadeUp",
    });
    const kept = await made.create();
    vi.unstubAllGlobals();
    expect(Object.keys(kept).sort()).toEqual([
      "currentEnd",
      "id",
      "paise",
      "status",
      "url",
    ]);
    expect(JSON.stringify(kept)).not.toMatch(/kim|0000000000|4242/);
    // Which plan, for how many months, and that nobody gets a mail.
    expect(JSON.parse(String(told.mock.calls[0][1].body))).toEqual({
      plan_id: "plan_MadeUp",
      total_count: expect.any(Number),
      customer_notify: 0,
    });
    for (const said of [
      "Razorpay runs in test mode, and no money moves.",
      "It does not say who you are or which workspace it is for.",
      "Whatever you type there goes to Razorpay, and this site keeps none of it.",
      "What Razorpay sends to the site can hold your email address, your phone number and how you paid, such as the last digits of the card. The site does not store or log any of it.",
      "Never type a real card.",
    ])
      expect(privacy).toContain(said);
  });

  test("what is left of a subscription once its workspace is deleted is named", () => {
    // That it is cancelled after this minute and in this sweep, and that the id
    // goes only then, is in flows/leaving.flow.test.ts.
    const close = readFileSync("src/leaving/close.ts", "utf8");
    expect(close).toContain('await sleep("1m");\n  await finishClosing(id);');
    expect(close).toContain(".where(lt(closing.triedAt, hoursAgo(1)))");
    expect(Object.keys(getTableColumns(closing)).sort()).toEqual([
      "hooks",
      "id",
      "runIds",
      "subscriptionId",
      "subscriptionLive",
      "triedAt",
    ]);
    for (const said of [
      "Once you delete the workspace, the site cancels its subscription at Razorpay, about a minute later.",
      "If Razorpay does not answer, the site tries again a few times, and after that every day, and when a visitor opens a guest shop an hour or more later.",
      "Until that is done, it keeps the subscription\u2019s id and whether it is a test.",
      "Once payments are real, one that was a test is not cancelled. Nobody is charged for it.",
    ])
      expect(privacy).toContain(said);
  });

  test("everything that is kept of a subscription is named", () => {
    expect(Object.keys(getTableColumns(subscription)).sort()).toEqual([
      "cancelAskedAt",
      "cancelKnownAt",
      "checkedAt",
      "createdAt",
      "currentEnd",
      "id",
      "live",
      "organizationId",
      "status",
      "url",
    ]);
    for (const said of [
      "For each subscription the site keeps Razorpay\u2019s id for it, its state, whether it is a test, the end of the paid month and the link to Razorpay\u2019s page.",
      "It also keeps when the subscription was made, when Razorpay was last asked about it, when it was asked to end it, and when it said yes.",
      "It does not keep who pressed the button.",
      "This is deleted with the workspace.",
      "The site cannot delete what Razorpay itself keeps.",
    ])
      expect(privacy).toContain(said);
  });

  describe("a shop that connects its store", () => {
    const said = (all: string[]) => {
      const page = privacy.replaceAll("\u2019", "'");
      for (const one of all) expect(page).toContain(one);
    };
    const source = (file: string) => readFileSync(file, "utf8");
    // The newest of both functions: one asks whether a case is due, and the
    // other deletes.
    const sql = source("drizzle/0049_blank_now.sql");

    test("what is copied is named, and what is not", () => {
      // Whatever a query asks more, the page has to say first.
      expect(SENDER).toContain("id displayName createdAt");
      const ofRefund = "id processedAt note\n";
      expect(ONE_ORDER).toContain(ofRefund);
      const asked = `${SENDER}${ONE_ORDER.replace(ofRefund, "")}${PROBE}`;
      expect(asked).not.toMatch(
        /address1|street|city|zip|phone|note\b|shippingAddress|billingAddress|clientIp/i,
      );
      expect(Object.keys(getTableColumns(shopCustomers)).sort()).toEqual([
        "copiedAt",
        "createdAt",
        "email",
        "id",
        "name",
        "workspaceId",
      ]);
      expect(getTableColumns(shopActions)).not.toHaveProperty("note");
      // Four digits, however many Shopify gives.
      const order = orderAtShopify();
      order.transactions[2].paymentDetails = { number: "4000001234564242" };
      const rows = rowsOf(order, { currency: "USD", taxesIncluded: false });
      expect(rows.order.cardLast4).toBe("4242");
      expect(JSON.stringify(rows)).not.toContain("123456");
      said([
        "their name, their email address, their number at Shopify, and since when the store has known them",
        `up to ${copiedOrders} of their orders from the last ${shownDays} days`,
        "the last four digits of the card",
        "It does not ask for a street address, a phone number or the notes on an order or a customer.",
        "It reads the note on a refund and on a cancellation, to find those it made itself, and keeps neither.",
        "Shepley no longer works on an order that Shopify shows no more, but its copy stays until the deletion below.",
        "the email addresses of up to ten customers",
      ]);
      expect(PROBE).toContain("customers(first: 10)");
    });

    test("what Shepley writes to Shopify is named, and that its note says nothing of the customer", async () => {
      said([
        "Once a person has approved it, Shepley refunds or cancels an order in Shopify. For both it sends the number of the order at Shopify and a note.",
        // orderId, refundLineItems, amount, parentId with gateway, restockType, key.
        "For a refund it also sends the items and how many of each, the amount, the payment it goes back to with the name of its provider, that nothing goes back into stock, and a key, so that a repeated request counts once. The key is the number in the note and the time.",
        // reason, restock, refundMethod.
        "For a cancellation it also sends that the customer asked for it, that the items go back into stock, and that the money goes back to the payment.",
        "The note is the name Shepley and a random number of ours, and says nothing about the customer. The note stays in Shopify, and so does the reason that the customer asked for a cancellation.",
        "Shopify is told not to write to the customer about it.",
      ]);
      const id = `exe_${crypto.randomUUID()}`;
      expect(noteOf(id)).toBe(`Shepley ${id}`);
      // Whatever a request says more, the page has to say first.
      const sent: unknown[] = [];
      await refund(
        async (_, variables, shape) => {
          sent.push(variables);
          return shape.parse({
            refundCreate: { refund: { id: "gid://1" }, userErrors: [] },
          });
        },
        {
          orderId: "1",
          payment: { id: "2", gateway: "bogus" },
          lines: [{ lineId: "3", quantity: 1 }],
          amountCents: 500,
          executionId: id,
          key: "k",
        },
      );
      expect(sent).toEqual([
        {
          key: "k",
          input: {
            orderId: "gid://shopify/Order/1",
            note: noteOf(id),
            notify: false,
            refundLineItems: [
              {
                lineItemId: "gid://shopify/LineItem/3",
                quantity: 1,
                restockType: "NO_RESTOCK",
              },
            ],
            transactions: [
              {
                orderId: "gid://shopify/Order/1",
                parentId: "2",
                kind: "REFUND",
                gateway: "bogus",
                amount: "5.00",
              },
            ],
          },
        },
      ]);
      expect(CANCEL.match(/orderCancel\(([^)]*)\)/)?.[1]).toBe(
        "orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: $note, refundMethod: { originalPaymentMethodsRefund: true }",
      );
    });

    test("what goes and when is what the database does", () => {
      const { endedDays, removedHours, lostDays } = KEPT;
      for (const part of [
        `s.removed_at < now() - interval '${removedHours} hours'`,
        `s.lost_at < now() - ${lostDays} * interval '24 hours'`,
        `) < now() - ${endedDays} * interval '24 hours'`,
      ])
        expect(sql).toContain(part);
      said([
        `${endedDays} days after the last thing that happened in a case that has ended`,
        `${removedHours} hours after Shopify tells the site that the shop removed the app, and refuses the site's access`,
        `${lostDays} days after Shopify says only that the access has ended, as when that message never arrives`,
        // A frozen or locked store answers with a status that ends nothing.
        "While the store is connected, also when Shopify has frozen it, a case that has not ended keeps its customer's words, however old it is.",
        "The last two do not count if the shop connects again before that.",
        "The deletion runs once a day, and what it does not get to goes some days later.",
      ]);
      expect(privacy).not.toMatch(/at the latest/i);
    });

    test("the names of items without a product go too", () => {
      said([
        "Customers' names, addresses and messages, the replies to them, the reasons that staff typed, and the names of items in an order that are no product of the store, such as one typed by hand, are deleted without anybody asking:",
      ]);
      expect(sql).toContain("p.id LIKE 'line-%'");
      const order = orderAtShopify();
      Object.assign(order.lineItems.nodes[0], { variant: null, product: null });
      const { products } = rowsOf(order, {
        currency: "USD",
        taxesIncluded: false,
      });
      expect(products.map((p) => p.id)).toEqual(["line-100701", "502"]);
    });

    test("the mail about a lost access is named, and what is kept of it", () => {
      said([
        "When Shopify ends the site's access to a store, or the shop removes the app there, the site mails every admin of its workspace once, also those who turned the other mails off. That mail names the store, and no customer and no order.",
        "The site keeps when it was sent and, until all of them have gone out, who got one.",
      ]);
    });

    test("what stays is named", () => {
      said([
        "This stays until the shop deletes its workspace:",
        "what was proposed and done, with the amount, the number of the order and its items",
        "how the order stood when Shepley asked: its state, the day it was delivered, and what had been refunded or given for it",
        "who decided what and when, and why Shepley asked",
        "the customer's number at Shopify and since when the store has known them",
        "an order on which Shepley did something for a case, with its items, parcels and refunds and the last four digits of the card",
        "It can quote a customer, and stays until the workspace is deleted, also when the shop has stopped using it.",
      ]);
      // How the order stood is in the question and in the event of its answer.
      // Whatever is added to it, the page has to say first.
      expect(Object.keys(Facts.shape).sort()).toEqual([
        "deliveredOn",
        "hidden",
        "misfit",
        "orderNumber",
        "refundedCents",
        "returnLabels",
        "settled",
        "status",
        "storeCreditCents",
      ]);
      expect(sql).toMatch(/WHEN 'decision' THEN data - 'reason'\r?\n/);
      expect(sql).not.toMatch(/facts = /);
      // Nothing in the app deletes an answer.
      expect(source("drizzle/0012_answers_security.sql")).not.toMatch(
        /GRANT[^;]*DELETE/i,
      );
    });

    test("who can read a customer's words, and who stores them", () => {
      said([
        "Everyone who works in the shop's workspace can read this, and so can the site's owner.",
        "An admin can download the messages, the addresses they came from and the replies.",
        "If the shop's own system sent the message, it can ask for the subject and the reply.",
        "Neon and Vercel store all of this for the site, and can hold a copy for a short time after it is deleted.",
      ]);
      expect(source("src/leaving/export.ts")).toMatch(
        /from: cases\.fromEmail,\s+subject: cases\.subject,\s+message: cases\.message,/,
      );
      const api = source("src/api/cases.ts");
      expect(api).toContain("subject: found.subject");
      expect(api).not.toMatch(/cases\.(message|fromEmail)/);
      const html = renderToStaticMarkup(createElement(Privacy));
      const part = html.slice(html.indexOf('id="store"'));
      expect(part.slice(0, part.indexOf("</section>"))).toContain(
        'href="#hosts"',
      );
      expect(html).toContain('id="hosts"');
    });

    test("whom to ask, how that goes on, and who gets none of it", () => {
      said([
        "ask the shop. It decides, and we help it.",
        // scripts/forget.ts. What it does is in tests/forget.test.ts, and what
        // the host does then in tests/flows/daily.flow.test.ts.
        "To have a customer deleted, the shop writes to the email address on the Contact page and says which store and which customer. We then delete by hand their name, their email address, their messages, the replies to them, the reasons that staff typed, the names of items that are no product of the store, and their copied orders. What is listed above as staying stays, such as an order on which Shepley did something. Saved answers stay too. An order that another customer's case rests on goes with that case. Cases that are still open have to be finished first. What the host stored of these cases goes with the next daily run.",
        "For a guest shop, and for a shop with a store of its own, that is deleted when the run ends.",
        "The sample shop calls no AI model. What the agent says there was recorded earlier.",
      ]);
    });

    // What is sent is in tests/sent-to-model.test.ts, and the words of both
    // states of the switch in tests/pages.test.ts.
    test("who gets a customer's words when a model works on them, and what stays of it", () => {
      said([
        "The models are run by Anthropic.",
        // tests/who.test.ts.
        "This is only for a shop that has connected its store and is on the Team plan. For any other shop Shepley sends it nothing.",
        // privacy.claude.com, articles 7996866 and 7996868, read on 31 December 2026.
        "Anthropic says that it deletes what it got, and what its models wrote, within 30 days . It keeps them longer where the law asks for it. Where they are flagged for breaking its rules, it keeps them for up to 2 years, and the trust and safety scores it gave them for up to 7. By default it does not train its models on them .",
        "The deletion described above does not reach what Anthropic keeps.",
        "The models' own words also stay in the case here, and are deleted with the customer's.",
      ]);
      const html = renderToStaticMarkup(createElement(Privacy));
      expect(html).toContain('id="ai"');
      expect(html).toContain('href="#ai"');
      // Every event of a case but who decided what loses its data.
      expect(sql).toMatch(/WHEN 'undo' THEN data\r?\n\s+ELSE '\{\}'/);
      // "a shop that left still counts for the site" in tests/allowance.test.ts.
      expect(Object.keys(getTableColumns(aiMonths)).sort()).toEqual([
        "bookedMicros",
        "month",
        "workspaceId",
      ]);
      said([
        "For each month in which models worked for a shop, the site keeps the most that this can have cost, beside the random id of the workspace. It says nothing about a customer. It stays after the workspace is deleted, because it counts towards the limit for the whole site.",
      ]);
    });
  });

  test("no exclamation mark, no semicolon and no dash in what it says", () => {
    const prose = privacy.replaceAll("&amp;", "&");
    expect(prose).not.toMatch(/[!;\u2013\u2014]/);
  });
});

describe("README.md and SECURITY.md", () => {
  const security = readFileSync("SECURITY.md", "utf8");
  const start = readFileSync("README.md", "utf8");

  test("every test that SECURITY.md names is there", () => {
    const named = security.match(/(tests|e2e)\/[\w/.-]+\.ts/g) ?? [];
    expect(named.length).toBeGreaterThan(50);
    for (const file of named) expect(existsSync(file), file).toBe(true);
  });

  test("they say how long a customer's words are kept, as the code has it", () => {
    const { endedDays, removedHours, lostDays } = KEPT;
    expect(start).toContain(
      `A customer's name and messages are deleted ${endedDays} days after a case ended, or sooner if the shop leaves.`,
    );
    expect(security).toContain(
      `${endedDays} days after the last thing that happened in a case that has ended, ${removedHours} hours after Shopify said that the app was removed and refused the access, or ${lostDays} days after Shopify said only that the access has ended`,
    );
    expect(readFileSync("docs/PLAN.md", "utf8")).toContain(
      `${endedDays} days after a case ended, ${removedHours} hours after Shopify said that the app was removed and refused the access, ${lostDays} days after it said only that the access has ended`,
    );
  });

  test("they say of mails and of deleting what the code does", () => {
    for (const said of [
      `One person gets ${MOST_A_DAY} mails about cases a day`,
      `after ${mailAfterMinutes} minutes, and once more ${remindAfterHours} hours later`,
    ])
      expect(security).toContain(said);
    for (const said of [
      "What is still written down an hour later is tried again once a day, and when the next guest shop is opened",
      "beside what they did and the mails they were sent",
    ])
      expect(security).toContain(said);
    for (const old of [
      "The only mail is the sign-in link",
      "a waiting run may never end",
      'requests hears "too many',
    ])
      expect(security).not.toContain(old);
    const minutes = { 5: "five" }[mailAfterMinutes as number];
    expect(start).toContain(
      `gets a mail after ${minutes} minutes, and one more ${remindAfterHours} hours later`,
    );
  });
});

describe("what the files say of AI for a connected shop", () => {
  const read = (file: string) => readFileSync(file, "utf8");

  test("it is built and switched off, and who gets it is said", () => {
    for (const file of ["README.md", "docs/PLAN.md", "SECURITY.md"])
      expect(read(file), file).toMatch(/switched off on the live site/);
    const [shop, site] = [limitsMicros.shop / 1e6, limitsMicros.site / 1e6];
    for (const file of ["README.md", "docs/PLAN.md", "SECURITY.md"])
      expect(read(file), file).toContain(
        `$${shop} a month for a shop and $${site} for all shops together`,
      );
    expect(read("docs/PLAN.md")).toContain(
      "Since 7d the shop also needs a connected store and the Team plan",
    );
  });

  test("the commands are named, as the script has them", () => {
    expect(read("scripts/spend.ts")).toContain(
      "pnpm spend --give-back SHOP DOLLARS",
    );
    for (const file of ["README.md", "docs/THREAT-MODEL.md"])
      expect(read(file), file).toContain(
        "`pnpm spend --give-back SHOP DOLLARS`",
      );
    for (const file of ["README.md", "docs/THREAT-MODEL.md", "docs/PLAN.md"])
      expect(read(file), file).toContain("when no case is being worked on");
    expect(read(".env.example")).toContain(
      "for migrations, pnpm stop, pnpm spend, pnpm forget and tests only",
    );
  });

  test("and so is the one that deletes a customer", () => {
    const command =
      "pnpm forget --store example-store.myshopify.com --customer mara@example.com";
    for (const file of ["README.md", "scripts/forget.ts"])
      expect(read(file), file).toContain(command);
    for (const file of ["SECURITY.md", "docs/PLAN.md", "docs/THREAT-MODEL.md"])
      expect(read(file), file).toContain("`pnpm forget`");
    // What it counts is in tests/forget.test.ts.
    expect(read("README.md")).toContain(
      "Saved answers stay. It counts those from cases of this customer. It also counts those from cases whose words were deleted before and that have no customer, as nobody can tell whose they are.",
    );
  });

  test("what stays of a deleted shop is said", () => {
    for (const file of ["SECURITY.md", "docs/THREAT-MODEL.md"])
      expect(read(file), file).toContain(
        "What its models can have cost each month stays, under its random id",
      );
  });
});

test("the files have the mails of a day as the code has them", () => {
  const { aDay, forCases, linksToOne } = mailLimits;
  const said = {
    "README.md": [
      `gets ${MOST_A_DAY} a day at most. Of the ${aDay} mails that the whole site may send in a day, at most ${forCases} are of this kind.`,
    ],
    "SECURITY.md": [
      `The whole site sends ${aDay} at most`,
      `Mails about cases stop at ${forCases}, so the last ${aDay - forCases} are kept for sign-in links`,
      `One address gets ${linksToOne} links.`,
      `The whole site sends ${forCases} of them a day at most.`,
      `counts among the ${MOST_A_DAY} and among the ${forCases}.`,
      `Mails about a store that lost its access count among the ${forCases} too`,
    ],
    "docs/PLAN.md": [
      `The whole site sends ${aDay} mails a day at most. Those about cases stop at ${forCases}, and one address gets ${linksToOne} sign-in links`,
    ],
  };
  for (const [file, all] of Object.entries(said))
    for (const one of all) expect(readFileSync(file, "utf8")).toContain(one);
});

test("a security report is answered as soon as any other mail", () => {
  const days = "within 3 working days";
  expect(readFileSync("SECURITY.md", "utf8")).toContain(
    `You can expect a first reply ${days}.`,
  );
  expect(readFileSync("src/app/(site)/contact/page.tsx", "utf8")).toContain(
    days,
  );
});

describe("what the files say of the plans", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const [start, security, plan] = [
    "README.md",
    "SECURITY.md",
    "docs/PLAN.md",
  ].map(read);
  const { sandbox, team } = plans;

  test("the numbers are the code's, and stand in one place of a file", () => {
    const price = rupees(team.paise);
    expect(start).toContain(
      `Sandbox is free and covers ${sandbox.cases} cases a month. Team covers ${team.cases} for ${price}.`,
    );
    expect(plan).toContain(
      `Sandbox, free, with ${sandbox.cases} cases a month, and Team, with ${team.cases} for ${price}`,
    );
    for (const text of [start, plan]) expect(text.split(price)).toHaveLength(2);
    expect(security).not.toContain(price);
  });

  test("SECURITY.md has the bounds of the route that Razorpay calls", () => {
    const route = read("src/app/api/billing/razorpay/route.ts");
    for (const [code, said] of [
      ["const OLDEST = 25 * 3_600;", "more than 25 hours old"],
      ["const AHEAD = 5 * 60;", "more than 5 minutes ahead"],
      ["const MOST_BYTES = 65_536;", "larger than 64 KB"],
    ]) {
      expect(route).toContain(code);
      expect(security).toContain(said);
    }
  });

  test("SECURITY.md says what nothing holds back, and what somebody has to do", () => {
    for (const said of [
      `held only by the ${keyLimits.perMinute} requests a minute of each key, and it can have ${keyLimits.active} keys`,
      "Sample cases that a person starts on the page have no limit but in a guest shop",
      "Then somebody has to switch the webhook on again in Razorpay's dashboard",
    ])
      expect(security).toContain(said);
  });

  test("nothing says any more that there are no plans", () => {
    for (const text of [
      start,
      security,
      plan,
      read("src/app/(site)/sections.tsx"),
    ])
      for (const old of [
        "There is nothing to buy yet",
        "5d is not built",
        "None of this is built",
        "Three of four parts",
        "Only a guest shop has a limit on how many tickets",
      ])
        expect(text.includes(old), old).toBe(false);
  });
});

describe("robots.txt", () => {
  /** As a crawler reads it: the longest rule that fits the address wins. */
  const allowed = (path: string) => {
    const { allow, disallow } = [robots().rules].flat()[0];
    const fits = [
      ...[allow ?? []].flat().map((rule) => ({ rule, yes: true })),
      ...[disallow ?? []].flat().map((rule) => ({ rule, yes: false })),
    ]
      .filter(({ rule }) => path.startsWith(rule))
      .sort((a, b) => b.rule.length - a.rule.length);
    return fits[0]?.yes ?? true;
  };

  test("the public pages may be read, and the rest may not", () => {
    for (const path of [
      "/",
      "/results",
      "/docs",
      "/docs/api",
      "/docs/mcp",
      // Not taken for the Plan page of the app.
      "/docs/plans",
      "/docs/security",
      "/case-study",
      "/pricing",
      "/about",
      "/contact",
      "/terms",
      "/refunds",
      "/privacy",
      "/sign-in",
    ])
      expect(allowed(path), path).toBe(true);
    for (const path of [
      "/home",
      "/asks",
      "/cases/abc",
      "/answers",
      "/shop/10482",
      "/account",
      "/people",
      "/limits",
      "/policy",
      "/keys",
      "/plan",
      "/welcome",
      "/api/health",
      // Its address holds a one-time token.
      "/sign-in/link?token=abc",
    ])
      expect(allowed(path), path).toBe(false);
  });
});

/** What the front page says in the section with this heading. */
const html = renderToStaticMarkup(await Front());
const section = (heading: string) => {
  const found = html
    .split("<section")
    .find((part) => part.includes(`>${heading}</h2>`));
  if (!found) throw new Error(`No section: ${heading}`);
  return found;
};

describe("the front page", () => {
  test("the public pages never reach the database", async () => {
    vi.resetModules();
    for (const file of ["@/db/client", "@/auth/server"])
      vi.doMock(file, () => {
        throw new Error(`${file} was loaded`);
      });
    await expect(import("@/db/client")).rejects.toThrow();
    await expect(import("@/auth/server")).rejects.toThrow();
    const pages = await Promise.all([
      import("../src/app/(site)/layout"),
      import("../src/app/(site)/page"),
      import("../src/app/(site)/results/page"),
      import("../src/app/(site)/case-study/page"),
      import("../src/app/(site)/pricing/page"),
      import("../src/app/(site)/about/page"),
      import("../src/app/(site)/contact/page"),
      import("../src/app/(site)/terms/page"),
      import("../src/app/(site)/refunds/page"),
      import("../src/app/(site)/privacy/page"),
      import("../src/app/(site)/docs/page"),
      import("../src/app/(site)/docs/decides/page"),
      import("../src/app/(site)/docs/limits/page"),
      import("../src/app/(site)/docs/api/page"),
      import("../src/app/(site)/docs/mcp/page"),
      import("../src/app/(site)/docs/plans/page"),
      import("../src/app/(site)/docs/security/page"),
      import("../src/app/(site)/docs/recorded/page"),
    ]);
    for (const page of pages) expect(page.default).toBeTypeOf("function");
    vi.doUnmock("@/db/client");
    vi.doUnmock("@/auth/server");
    vi.resetModules();
  });

  test("every promise links to a test that exists", () => {
    expect(promises).toHaveLength(6);
    const security = renderToStaticMarkup(createElement(Security));
    for (const { text, file, test: title } of [
      ...promises,
      ...storePromises,
      ...appPromises,
    ]) {
      expect(readFileSync(file, "utf8")).toContain(`${title}"`);
      expect(security).toContain(`href="${product.repo}/blob/main/${file}"`);
      for (const said of [text, title]) expect(words(security)).toContain(said);
    }
  });

  const sources = import.meta.glob<string>("../src/**/*.{ts,tsx}", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const filesWith = (code: RegExp) =>
    Object.keys(sources)
      .filter((file) => code.test(sources[file]))
      .map((file) => file.replace("../src/", ""));

  test("no model has the money column, and only the executor does", () => {
    const money = Object.entries(grid).filter(([, can]) => can.money);
    expect(money.map(([who]) => who)).toEqual(["executor"]);
    // Nobody else moves anything, and only the case's own run calls it.
    expect(filesWith(/\bprovider\.apply\(/)).toEqual(["shop/executor.ts"]);
    expect(filesWith(/shop\/executor"/)).toEqual(["flows/case.ts"]);
    // The one role with tools can ask other roles and a person, no more.
    expect(supervisorTools.map((t) => t.name)).toEqual([
      "records",
      "policy",
      "draft",
      "ask_person",
    ]);
  });

  // The words planted in the shop, and a clause that nobody quotes.
  const planted = {
    message: "MESSAGE-WORD",
    orders: "ORDER-WORD",
    policy: clauseText("7.1", builtIn) ?? "none",
    answers: "ANSWER-WORD",
  };
  const plantedShop = async () => {
    const ws = await shop({ ...parcel(34, 9), message: planted.message });
    const ruling = `Count from delivery. ${planted.answers}`;
    const answer = await withWorkspace(ws, async (tx) => {
      await tx.update(shopProducts).set({ name: planted.orders });
      return seedAnswer(tx, { ...lateYes, ruling }, new Date());
    });
    return { ws, answer, ruling };
  };
  const refund = {
    action: "refund",
    orderNumber: 10001,
    lines: [{ lineId: "o1-hat", quantity: 1 }],
    amountCents: 2400,
    clauses: ["4.1"],
    reply: "Your refund is on its way.",
  };
  /** The crew on that shop, each role in its own words. Policy must quote a ruling whole. */
  const work = (
    { answer, ruling }: { answer: string; ruling: string },
    steering: { flagged: boolean; passage: string | null },
  ) => {
    const finds = (claim: string, sourceId: string, quote: string | null) =>
      says(
        JSON.stringify({
          status: "done",
          findings: [{ claim, sourceId, quote }],
          unknowns: [],
        }),
      );
    return scripted(
      says(
        JSON.stringify({
          intent: "damaged_or_wrong",
          orderNumbers: [10001],
          claims: ["The hat came torn."],
          requestedOutcome: "refund",
          steering,
        }),
      ),
      calls("records", { goal: "What was bought?", orderNumbers: [10001] }),
      finds("It came 9 days late.", "10001", null),
      calls("policy", { goal: "What settles it?" }),
      finds("It settles the days.", `answer:${answer}`, ruling),
      calls("draft", { goal: "Refund it.", open: null, answers: [answer] }),
      says(JSON.stringify(refund)),
      says(JSON.stringify({ agree: true, problem: null })),
    );
  };

  test("the grid agrees with what each role is sent", async () => {
    const made = await plantedShop();
    const client = work(made, { flagged: true, passage: planted.message });
    await runCrew({
      workspaceId: made.ws,
      caseId: "case1",
      now: new Date(),
      client,
    });
    for (const [role, prompt] of Object.entries(promptsFor(builtIn))) {
      const requests = client.requests.filter((r) =>
        JSON.stringify(r.system).includes(JSON.stringify(prompt)),
      );
      expect(requests.length, role).toBeGreaterThan(0);
      const sent = JSON.stringify(requests);
      const reached = Object.entries(planted).map(([what, word]) => [
        what,
        sent.includes(word),
      ]);
      const { money, ...told } = grid[role as Role];
      expect(Object.fromEntries(reached), role).toEqual(told);
      // No role but the Supervisor is given a tool.
      if (role !== "supervisor") expect(sent).not.toContain('"tools"');
    }
  });

  test("the grid agrees with what the gate and the executor read", async () => {
    const made = await plantedShop();
    const { proposalId } = await runCrew({
      workspaceId: made.ws,
      caseId: "case1",
      now: new Date(),
      // A flag would stop the gate before it looks for saved answers.
      client: work(made, { flagged: false, passage: null }),
    });
    const id = proposalId ?? "none";
    const asked = vi.spyOn(pg.Client.prototype, "query");
    const read = async (run: () => Promise<unknown>) => {
      asked.mockClear();
      await run();
      const sql = asked.mock.calls.map(([q]) => JSON.stringify(q)).join("\n");
      expect(sql).toContain("proposals");
      return {
        message: /"cases\\*"\.\\*"message|\\"message\\"/.test(sql),
        orders: sql.includes("shop_orders"),
        answers: /\\"answers\\"/.test(sql),
      };
    };
    const { policy, money, ...theGate } = grid.gate;
    expect(
      await read(() =>
        withWorkspace(made.ws, (tx) => gate(tx, "case1", id, new Date())),
      ),
    ).toEqual(theGate);
    const { policy: _, money: moves, ...theExecutor } = grid.executor;
    expect(await read(() => execute(made.ws, id))).toEqual(theExecutor);
    asked.mockRestore();
    // The policy is code, so it is imported and not read.
    const uses = filesWith(/from "@\/shop\/policy"/);
    expect(uses.includes("gate/gate.ts")).toBe(policy);
    expect(uses.includes("shop/executor.ts")).toBe(_);
    expect([money, moves]).toEqual([false, true]);
  });

  test("what Maya's case cost adds up, as shown", () => {
    const shown = words(partOf("cost"));
    const cents = (micros: number) => (micros / 10_000).toFixed(4);
    const parts = Object.values(demo.roleMicros);
    for (const part of parts) {
      expect(Number(cents(part))).toBeGreaterThan(0);
      expect(shown).toContain(` ${cents(part)} `);
    }
    const total = cents(demo.first.costMicros);
    expect(cents(parts.reduce((sum, part) => sum + part, 0))).toBe(total);
    expect(shown).toContain(` ${total} cents`);
  });

  test("three numbers stand beside their size and date, each with its own label", () => {
    const wrong = section("It is sometimes wrong");
    const shown = words(wrong);
    // In the markup a label comes first, and the page draws it underneath.
    for (const said of [
      "Ended right 78 of 80 runs",
      "Used a saved answer where it does not apply 0 of 80 runs",
      "Model cost of a case $0.017 a case, median",
      "20 made-up cases, 4 times each, on 23 December 2026.",
    ])
      expect(shown).toContain(said);
    // The picture above them has a mark for each run, and red for each of the wrong.
    expect(endings).toHaveLength(80);
    expect(new Set(endings.map((e) => e.run)).size).toBe(80);
    expect(wrong.match(/<span class="[^"]*bg-edge/g)).toHaveLength(78);
    expect(wrong.match(/<span class="[^"]*bg-red/g)).toHaveLength(2);
    expect(wrong).toContain('href="/results#wrong"');
    expect(results).toContain('id="wrong"');
  });

  test("the ticket it shows there is the one that went wrong, and Results has all of them", async () => {
    const { harder } = await import("@/site/harder");
    const [wrong] = harder.filter((h) => !h.right);
    const shown = section("It is sometimes wrong");
    for (const said of [wrong.title, wrong.told.message, wrong.told.reply])
      expect(shown.replaceAll("&#x27;", "'")).toContain(said);
    expect(shown).toContain(`href="/results#${wrong.id}"`);
    for (const h of harder) {
      expect(partOf("tickets")).toContain(`id="${h.id}"`);
      expect(partOf("tickets")).toContain(h.title);
    }
  });

  test("what it never does alone is what the code holds", () => {
    const shown = words(section("What it never does alone"));
    // The first of these is held here and by tests/gate.test.ts, the others by
    // the tests that the Security page names.
    for (const said of [
      "It never sends money back above your limit without a person.",
      "No model ever moves money.",
      "It never saves an answer by itself.",
      "It never starts an action while you have it stopped.",
      `In the sample shop that is ${dollars(limits.refund)} for a refund and ${dollars(limits.cancel_order)} for cancelling an order.`,
      `Before money moves, plain code checks the draft against ${gateRules.length} rules`,
      "Only a person who is allowed to approve can. A customer\u2019s message cannot.",
      "The button \u201cStop all runs\u201d holds every action that has not begun to go out.",
    ])
      expect(shown).toContain(said);
    // Both send money back, and each has a limit of its own.
    for (const action of ["refund", "cancel_order"] as const) {
      expect(atLimit(defaultLimits, action, limits[action], "USD")).toBeNull();
      expect(
        atLimit(defaultLimits, action, limits[action] + 1, "USD")?.rule,
      ).toBe("over_limit");
    }
    expect(promises.map((p) => p.text).join()).toContain(
      "holds every action that has not begun to go out",
    );
  });

  test("every place in the docs and the results that it links to is there", () => {
    const pages: Record<string, string> = {
      "/results": results,
      "/docs/decides": renderToStaticMarkup(createElement(Decides)),
    };
    const links = [...html.matchAll(/href="(\/[^"#]+)#([^"]+)"/g)];
    expect(links.map(([, page, id]) => `${page}#${id}`).sort()).toEqual([
      "/docs/decides#answers",
      "/docs/decides#rules",
      "/docs/decides#stop",
      "/results#m34",
      "/results#wrong",
    ]);
    for (const [, page, id] of links)
      expect(pages[page], `${page}#${id}`).toContain(`id="${id}"`);
  });

  // A recording can say the same thing twice, and React tells rows apart by
  // their keys. Only the browser would warn, so the keys are read here.
  test("no two rows of a recorded case share a key", async () => {
    const { harder } = await import("@/site/harder");
    const { first, approved, declined, next } = demo;
    const recorded = [
      first,
      approved,
      declined,
      next.saved,
      next.unsaved,
      ...harder.map((h) => h.told),
    ];
    const keys = (list: ReactElement[]) =>
      list.filter(Boolean).map((e) => e.key);
    for (const { rows } of recorded) {
      const told = Rows({ rows }) as ReactElement<{ children: ReactElement[] }>;
      const found = Findings({ rows }) as ReactElement<{
        children: [ReactElement, ReactElement, ReactElement[]];
      }>;
      for (const list of [told.props.children, found.props.children[2]]) {
        const its = keys(list);
        expect(new Set(its).size, String(its)).toBe(its.length);
      }
    }
  });

  test("the harder tickets are first runs, but for the one that went wrong", async () => {
    const { harder } = await import("@/site/harder");
    const last = harder.at(-1);
    expect(last?.right).toBe(false);
    for (const h of harder.slice(0, -1))
      expect([h.run, h.right]).toEqual([1, true]);
  });
});
