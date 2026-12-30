import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { plans } from "@/billing/plans";
import { rupees } from "@/lib/format";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import AuthLayout from "../src/app/(auth)/layout";
import About from "../src/app/(site)/about/page";
import Contact from "../src/app/(site)/contact/page";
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

test("Pricing and About say who can connect a store, and that nobody has yet", () => {
  expect(pricing).toContain(
    "A shop can be invited to connect its Shopify store, and none has been yet. Any other workspace comes with a sample shop.",
  );
  expect(about).toContain(
    "A shop can be invited to connect its Shopify store. None has been invited yet, and every other workspace has a sample shop with made-up orders.",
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
    "You can end Team on the Plan page, under Settings, at any time. It stays to the end of the paid month and is not charged again.",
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

test("Privacy says who runs the site, and that no shop has been invited", () => {
  expect(privacy).toContain("Who is behind this");
  expect(privacy).toContain(contact.name);
  expect(html(Privacy)).toContain('href="/contact"');
  expect(privacy).toContain("No shop has been invited yet");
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
