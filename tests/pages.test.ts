import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { plans } from "@/billing/plans";
import { env } from "@/lib/env";
import { rupees } from "@/lib/format";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import AuthLayout from "../src/app/(auth)/layout";
import About from "../src/app/(site)/about/page";
import Contact from "../src/app/(site)/contact/page";
import Api from "../src/app/(site)/docs/api/page";
import Plans from "../src/app/(site)/docs/plans/page";
import Recorded from "../src/app/(site)/docs/recorded/page";
import SiteLayout from "../src/app/(site)/layout";
import Pricing from "../src/app/(site)/pricing/page";
import Privacy from "../src/app/(site)/privacy/page";
import Refunds from "../src/app/(site)/refunds/page";
import Terms from "../src/app/(site)/terms/page";

const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
const html = (page: () => ReactNode) =>
  renderToStaticMarkup(createElement(page));
const [about, contactPage, pricing, terms, refunds, privacy] = [
  About,
  Contact,
  Pricing,
  Terms,
  Refunds,
  Privacy,
].map((page) => words(html(page)));

test("Pricing and Terms have the plans as the code has them", () => {
  for (const { name, paise, cases } of Object.values(plans))
    expect(pricing).toContain(
      `${name} ${paise ? rupees(paise) : "Free"} ${cases}`,
    );
  expect(pricing).toContain("no money moves");
  expect(pricing).toContain("by invitation");
  expect(terms).toContain(`${plans.team.cases} cases a month`);
  expect(terms).toContain(`${rupees(plans.team.paise)} a month`);
});

test("Pricing says that a case the staff answer counts, and one they take over does not", () => {
  // tests/usage.test.ts holds the code to it.
  expect(pricing).toContain(
    "A ticket counts as a case while it is open, and when it has closed without a person taking it over. So one that your staff answer counts, and one that they take over does not.",
  );
});

test("Pricing and About say who can connect a store, and what everybody else has", () => {
  expect(pricing).toContain(
    "A shop can be invited to connect its Shopify store. Any other workspace comes with a sample shop.",
  );
  expect(about).toContain(
    "A shop can be invited to connect its Shopify store. Every other workspace has a sample shop with made-up orders.",
  );
});

test("the foot of every page is true of a sample shop and of a store", () => {
  const layout = renderToStaticMarkup(
    SiteLayout({ children: null, params: Promise.resolve({}) }),
  );
  expect(words(layout)).toContain(
    `${product.name} is in a pilot, by invitation. Payments for its plans are a test, and the sample shop is made up.`,
  );
});

test("Refunds promises what was agreed, and what the code does", () => {
  for (const said of [
    "within 7 days",
    "more than 24 hours in a row",
    "within 3 working days",
    "5 to 7 working days",
  ])
    expect(refunds).toContain(said);
  // What the Plan page says of its own button.
  const plan = readFileSync("src/app/(app)/(settings)/plan/shown.tsx", "utf8");
  expect(plan).toContain("Ending it keeps Team to the end of the paid month");
  expect(refunds).toContain(
    "You can end Team on the Plan page, under Settings, at any time. It stays to the end of the paid month and is not charged again. While a month\u2019s payment has not gone through, ending takes Team away at once.",
  );
  expect(plan).toContain(
    "This month isn't paid, so ending it takes Team away at once.",
  );
  // The word that people look for.
  expect(html(Refunds)).toContain(">Ending or cancelling Team</h2>");
});

test("Terms promises what was agreed", () => {
  for (const said of [
    "30 days\u2019 notice",
    "what you paid us in the last 12 months",
    "by email 14 days before",
    "Indian law applies.",
  ])
    expect(terms).toContain(said);
});

test("Pricing, Terms and About say that no AI model is connected yet", () => {
  for (const page of [Pricing, Terms, About]) {
    expect(words(html(page))).toContain(
      "No AI model is connected on this site yet, so for now every ticket",
    );
    expect(html(page)).toContain('href="/docs/recorded"');
  }
});

describe("whether a model can be asked here", () => {
  afterEach(() => {
    env.LIVE_MODEL = "off";
    vi.unstubAllEnvs();
  });
  const turn = (live: "on" | "off", key: string) => {
    env.LIVE_MODEL = live;
    vi.stubEnv("ANTHROPIC_API_KEY", key);
    vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
  };
  const all = { Pricing, Terms, About, Api, Plans, Recorded, Privacy };
  // "No model is connected here" is a sample shop's own answer, true in both.
  const none =
    /no (AI )?model is connected(?! here)|calls no AI model on|switched off|sends nothing to Anthropic/i;
  const only =
    "A model works a ticket only in a shop that has connected its store and is on the Team plan.";

  // As src/agent/who.ts asks it: one of the two is not enough.
  test.each([
    ["off", ""],
    ["off", "made-up"],
    ["on", ""],
  ] as const)("with the switch %s and the key %j every page says no", (live, key) => {
    turn(live, key);
    for (const [name, page] of Object.entries(all))
      expect(words(html(page)), name).toMatch(none);
    expect(words(html(Privacy))).toContain(
      "On this site that is switched off, so Shepley sends nothing to Anthropic, and a person at the shop works on each message.",
    );
    // Where the store is spoken of, not only behind the link.
    expect(words(html(Privacy))).toContain(
      "AI models could also work on a message. On this site that is switched off. What Anthropic would get",
    );
    expect(words(html(Plans))).toContain(
      "The number of cases is all that differs for now, as no AI model is connected on this site yet.",
    );
    expect(words(html(Recorded))).toContain(
      "AI for a connected shop. It is built and switched off on this site, so a person gets every ticket there.",
    );
  });

  test("with both, none says so, and who gets one is said", () => {
    turn("on", "made-up");
    for (const [name, page] of Object.entries(all))
      expect(words(html(page)), name).not.toMatch(none);
    for (const page of [Pricing, About, Api, Plans])
      expect(words(html(page))).toContain(only);
    expect(words(html(Privacy))).toContain("On this site that is switched on.");
    expect(words(html(Privacy))).toContain(
      "On the Team plan, AI models also work on a message. What Anthropic gets",
    );
    expect(words(html(Recorded))).toContain(
      "No model reads a ticket that you send to a sample shop.",
    );
    expect(words(html(Plans))).toContain(
      "Team covers more cases, and only Team comes with AI, in a shop that has connected its store.",
    );
    for (const page of Object.values(all))
      expect(words(html(page))).not.toMatch(/[\u2014\u2013!]/);
  });

  test("the pages and the crew ask the same", () => {
    expect(readFileSync("src/agent/who.ts", "utf8")).toContain(
      "if (!modelOn()) return NONE;",
    );
  });
});

test("Terms says that payments are a test for now", () =>
  expect(terms).toContain("For now payments are a test, and no money moves."));

test("Terms and Refunds say what deleting the workspace does to Team", () => {
  // As the screen says it, and as Razorpay is told.
  expect(
    readFileSync("src/app/(app)/(settings)/account/leave.tsx", "utf8"),
  ).toContain("Team ends at once too.");
  expect(readFileSync("src/leaving/close.ts", "utf8")).toContain(
    '.cancel(left.subscriptionId, "now")',
  );
  for (const page of [terms, refunds])
    expect(page).toContain(
      "That ends Team at once. Deleting gives no money back by itself",
    );
  // Terms promises both, and that neither has to wait.
  expect(terms).toContain(
    "You can end Team on the Plan page, under Settings, at any time.",
  );
  expect(terms).toContain(
    "You can also delete your workspace on the Account page, under Settings, at any time.",
  );
  expect(refunds).toContain(
    "You can also delete your workspace on the Account page, under Settings.",
  );
  // Whoever deletes it can still ask, as for the first payment.
  expect(refunds).toContain("and the cases below still count.");
  expect(terms).toContain("and the cases on Refunds still count.");
  // Not everything goes: Privacy says what others keep.
  expect(terms).not.toContain("delete everything");
  expect(terms).toContain(
    "The hosts, the mail service and Razorpay keep some records after you delete your workspace.",
  );
});

test("Terms and Refunds say who offers the plan, and when they last changed", () => {
  expect(terms).toContain(contact.name);
  for (const page of [terms, refunds])
    expect(page).toMatch(/Last changed on 1 January 2027\.$/);
});

test("Contact shows all four details", () => {
  for (const detail of Object.values(contact))
    expect(contactPage).toContain(detail);
  expect(html(Contact)).toContain(`href="mailto:${contact.email}"`);
  // As a phone dials it.
  expect(html(Contact)).toMatch(/href="tel:\+\d+"/);
});

test("a private question goes by mail, and a security problem to GitHub", () => {
  for (const page of [About, Refunds, Privacy])
    expect(html(page)).toContain(`href="mailto:${contact.email}"`);
  expect(privacy).not.toContain("GitHub");
  expect(html(Contact)).toContain(`href="${product.repo}/security"`);
});

test("Privacy says who runs the site, and in which shops orders are copied", () => {
  expect(privacy).toContain("Who is behind this");
  expect(privacy).toContain(contact.name);
  expect(html(Privacy)).toContain('href="/contact"');
  expect(privacy).toContain(
    "A shop can be invited to connect its Shopify store. This holds once it has, also for its customers, who never signed up here. From any other shop the site copies no orders and no customers.",
  );
});

test("the sign-in screens say what is true of a sample shop and of a store", () => {
  const layout = renderToStaticMarkup(
    AuthLayout({ children: null, params: Promise.resolve({}) }),
  );
  expect(words(layout)).not.toMatch(/sample/i);
  expect(words(layout)).toContain(
    `${product.name} is in a pilot, by invitation. Payments for its plans are a test.`,
  );
});

test("no page has a dash, a semicolon or an exclamation mark", () => {
  for (const page of [about, contactPage, pricing, terms, refunds])
    expect(page).not.toMatch(/[—–;!]/);
});
