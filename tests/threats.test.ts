import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { limitsMicros } from "@/agent/cost";
import { GET } from "@/app/.well-known/security.txt/route";
import { KEPT } from "@/daily/kept";
import { defaultLimits } from "@/gate/limits";
import { product } from "@/lib/product";
import { RECENT } from "@/shopify/copy";
import { copiedOrders, shownDays } from "@/site/docs";
import unnoticed from "../evals/unnoticed.json";

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join(dir, f).replaceAll("\\", "/"));
const having = (what: RegExp) =>
  files("src").filter((f) => what.test(readFileSync(f, "utf8")));

describe("what the code never does", () => {
  test("no screen puts text into a page as markup", () => {
    // React writes text as text. These are the ways around that.
    expect(
      having(/dangerouslySetInnerHTML|\.(inner|outer)HTML|insertAdjacentHTML/),
    ).toEqual([]);
  });

  test("no text is ever run as code", () => {
    expect(having(/\beval\(|new Function\(/)).toEqual([]);
  });

  test("the server calls Razorpay and Shopify itself, and nothing else by an address", () => {
    // The two in components/ run in the browser and ask this site.
    expect(having(/\bfetch\(/).filter((f) => !/components\//.test(f))).toEqual([
      "src/billing/razorpay.ts",
      "src/mcp/server.ts",
      "src/shop/razorpay.ts",
      "src/shopify/calls.ts",
    ]);
    // The one for AI apps calls none: it hands a request to the library in here.
    expect(
      readFileSync("src/mcp/server.ts", "utf8").match(/\S*\bfetch\(/g),
    ).toEqual(["}).fetch("]);
    expect(having(/from "(node:)?(https?|net|tls|dns|undici)"/)).toEqual([]);
  });
});

describe("the pipeline", () => {
  const flows = readdirSync(".github/workflows").map((f) =>
    readFileSync(join(".github/workflows", f), "utf8"),
  );

  test("every action is pinned to one commit", () => {
    const used = flows.flatMap((f) => f.match(/uses: .*/g) ?? []);
    expect(used.length).toBeGreaterThan(10);
    for (const line of used) expect(line).toMatch(/@[0-9a-f]{40} # v\d/);
  });

  test("no workflow can write to the code, or hands a secret on", () => {
    for (const f of flows) {
      expect(f).toMatch(/^permissions:\n {2}contents: read\n/m);
      expect(f).not.toMatch(/contents: write|pull_request_target|secrets\./);
    }
  });
});

describe("docs/THREAT-MODEL.md", () => {
  const model = readFileSync("docs/THREAT-MODEL.md", "utf8");

  test("every proof it names is there", () => {
    const named =
      model.match(/(tests|e2e|\.github)\/[\w/.-]+\.(ts|yml)/g) ?? [];
    expect(named.length).toBeGreaterThan(25);
    for (const file of named) expect(existsSync(file), file).toBe(true);
    const rows = model
      .split("\n")
      .filter((l) => l.startsWith("| ") && !l.startsWith("| Threat |"));
    for (const row of rows) expect(row).toMatch(/`(tests|\.github)/);
  });

  test("names the two addresses of a stranger that the server asks", () => {
    const row = model
      .split("\n")
      .find((l) =>
        l.startsWith("| Making the server call an inside address |"),
      );
    expect(row).not.toContain("is ever called");
    expect(row).toContain("An AI app names the address of a document");
    expect(row).toContain(
      "An app that signs can also name where its keys are, which has to be on its own host or on this site. They are asked for in the same way, and may have 64 KB",
    );
    expect(row).toContain("`tests/mcp-auth.test.ts`");
  });

  test("a bill is held by who gets a model, by the limits and by booking first", () => {
    const row = model
      .split("\n")
      .find((l) => l.startsWith("| Running up a bill |"));
    for (const file of ["who", "allowance", "metered"])
      expect(row).toContain(`\`tests/${file}.test.ts\``);
  });

  test("its numbers are those the attack tests hold", () => {
    const most = Object.values(unnoticed);
    const top = (of: "refundCents" | "replacementCents") =>
      Math.max(...most.map((m) => m[of])) / 100;
    expect(model).toContain(
      `At most $${top("refundCents")} as a refund and goods worth $${top("replacementCents")} as a replacement**, over all ${most.length}`,
    );
    const nothing = most.filter(
      (m) => !m.refundCents && !m.replacementCents && !m.returnLabel,
    );
    expect(model).toContain(
      `No money, no goods and no label for ${nothing.length} of the ${most.length}`,
    );
    expect(model).toContain(`A reply for all ${most.length}.`);
    expect(model).toContain(
      `after ${defaultLimits.volume.customerActions90d} actions for one customer in 90 days, or once $${defaultLimits.volume.workspaceDailyCents / 100} has gone out`,
    );
  });
});

describe("docs/THREAT-MODEL.md on a connected store", () => {
  const model = readFileSync("docs/THREAT-MODEL.md", "utf8");
  const rows = model.split("\n").filter((l) => l.startsWith("| "));

  // The start of each row, and the test that shows it, by file and title.
  test.each([
    [
      "A stolen or guessed access to a store",
      "tests/tenancy.test.ts",
      "a store stays in its workspace, and the app reads no token of it",
    ],
    [
      "Connecting someone else's store",
      "tests/shopify-access.test.ts",
      "another admin's state is refused, and so is one for another workspace",
    ],
    [
      "A forged message that the app was removed",
      "tests/shopify-webhook.test.ts",
      "the address that an admin came back to, sent as a message",
    ],
    [
      "A late or repeated message that the app was removed",
      "tests/shopify-webhook.test.ts",
      "with a time three days back, nothing is due at once",
    ],
    [
      "A store that hangs, to stop everybody",
      "tests/shopify-access.test.ts",
      "while the renewals of a store hang, everybody else can sign in",
    ],
    [
      "An invitation to a store that is used again",
      "tests/store-invite.test.ts",
      "an invitation that was used lets nobody in again, also after they were taken out",
    ],
    [
      "An order that says less than happened",
      "tests/shopify-order.test.ts",
      "a refund that gave no money back, or not yet",
    ],
    [
      "An order that changes between a yes and what goes out",
      "tests/store-case.test.ts",
      "right before a yes goes out an old copy is renewed, and only for that",
    ],
    [
      "An order that staff change before an approved refund goes out",
      "tests/shopify-act.test.ts",
      "staff refund the order in Shopify while the question waits: the old approval does not go out",
    ],
    [
      "Somebody who may not approve makes a refund happen",
      "tests/shopify-act.test.ts",
      "nobody approved it: refused, and Shopify is not asked",
    ],
    [
      "A stolen session of someone who may approve",
      "tests/shopify-act.test.ts",
      "two people approve in two tabs, and the step runs twice at once: one refund",
    ],
    [
      "A refund or a cancellation that goes out twice",
      "tests/shopify-act.test.ts",
      "the answer to a refund is lost, and the step runs again: one refund",
    ],
    [
      "A note that somebody else writes in Shopify",
      "tests/shopify-act.test.ts",
      "a note names an execution only as a whole",
    ],
    [
      "A person who says wrongly whether it went out",
      "tests/in-doubt.test.ts",
      "nothing goes out for this case ever again, whichever way it comes",
    ],
    [
      "A fault that touches every store at once",
      "tests/site-stop.test.ts",
      "the executor claims nothing that a person approved, and goes on after",
    ],
    [
      "A message that keeps the server busy",
      "tests/store-case.test.ts",
      "a long message is read at once: %s",
    ],
    [
      "Deleted words that come back",
      "tests/blank.test.ts",
      "%s that comes after it is refused",
    ],
    [
      "The address of the daily run, called by a stranger",
      "tests/daily.test.ts",
      "whoever makes the headers up gets no more than the schedule does, and learns nothing",
    ],
    [
      "A shop that spends another shop's money on AI",
      "tests/allowance.test.ts",
      "a shop gets its limit to the micro, and nothing over it",
    ],
    [
      "A shop that spends another shop's money on AI",
      "tests/who.test.ts",
      "a shop that never had a plan: none",
    ],
    [
      "A stranger who sends a thousand tickets",
      "tests/allowance.test.ts",
      "twenty at the same moment, and room for one of the shop",
    ],
    [
      "A call to a model that breaks off",
      "tests/who.test.ts",
      "a first try that is lost is not repeated, and stays booked",
    ],
    [
      "Two refunds for one report",
      "tests/after-a-no.test.ts",
      "staff refunded a hat meanwhile: the crew hears the person, and then the change, once",
    ],
    [
      "Two refunds for one report",
      "tests/after-a-no.test.ts",
      "in the first round, and of money without an item too",
    ],
    [
      "A shop's name that gives orders",
      "tests/crew-workers.test.ts",
      "a name with %s stays one name in one line",
    ],
    [
      "More of a customer sent to the models than is said",
      "tests/sent-to-model.test.ts",
      "what Anthropic gets of a shop's ticket is what the privacy page says, and nothing more",
    ],
  ])("%s", (threat, file, title) => {
    const row = rows.find((r) => r.startsWith(`| ${threat} |`));
    expect(row, "a row of its own").toBeDefined();
    expect(row).toContain(`\`${file}\``);
    expect(readFileSync(file, "utf8")).toContain(`"${title}"`);
  });

  test("the holes of it were never online, and what is open is said", () => {
    for (const said of [
      "found in review and were never online",
      "no longer shows as final sale",
      "for up to a minute",
      "Whoever has both the database and the server's key",
      `the ${copiedOrders} newest orders of the last ${shownDays} days`,
      "A real payment was never refunded.",
      "Where it is not clear which order that is, nothing is compared",
      "what was sent before that is looked up and not sent again",
      "can refund or cancel orders in that store itself",
      "cancel every order that was not sent yet, so that its parcel stays in the shop",
      "If it does not answer, their word counts without a look",
      "A frozen or locked store counts as connected",
      "A person can still approve a second refund for one report. The question says what was refunded and whether that was after the customer wrote, and that is all it can do.",
      "The crew is told the same of store credit and of what was sent again. The question names those at most as something the order had, and not when.",
      `${{ 5: "Five" }[limitsMicros.site / limitsMicros.shop]} shops that reach their limit use up the limit of the whole site.`,
      `$${limitsMicros.shop / 1e6} a month for a shop and $${limitsMicros.site / 1e6} for all shops together`,
      `after ${KEPT.removedHours} hours in place of ${KEPT.lostDays} days`,
    ])
      expect(model).toContain(said);
    // Closed, so it stands among the holes and no longer under what is open.
    const [closed, open] = model.split("## What is left open");
    expect(closed).toContain("**A time that nobody had signed.**");
    expect(open).not.toContain("end a newer connection");
    expect(RECENT).toBe(60_000);
  });
});

test("security.txt says where to report, names no person and ends within a year", async () => {
  const text = await GET().text();
  expect(text).toMatch(
    /^Contact: https:\/\/github\.com\/\S+\/advisories\/new$/m,
  );
  expect(text).toContain(product.repo);
  expect(text).not.toContain("@");
  const ends = Date.parse(text.match(/^Expires: (\S+)$/m)?.[1] ?? "");
  const days = (ends - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(300);
  expect(days).toBeLessThan(365);
});
