import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Desk } from "@/app/(app)/asks/keys";
import { openAsk } from "@/asks/asks";
import { plans, teamIsFor } from "@/billing/plans";
import { billing } from "@/billing/razorpay";
import { withWorkspace } from "@/db/client";
import { env } from "@/lib/env";
import { rupees } from "@/lib/format";
import { aiLimit, whoGetsAi } from "@/site/docs";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";
import { LIVE_KEY } from "./helpers/live-keys";
import { shop } from "./helpers/shop";

// Holds every page to the settings. A live key may only go in while this passes:
// with one, no page says that payments are a test or shows a test card.

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
// What Next.js gives a page.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
  usePathname: () => "/plan",
}));
// Also what a button asks after the first press.
vi.mock("@/app/(app)/(settings)/account/ask-once-more", async (real) =>
  (await import("./helpers/second-question")).withSecondQuestion(await real()),
);

/**
 * What a page may not say once payments are real, in the words we have used and
 * near ones. A card's number counts however it is written.
 */
const A_TEST = new RegExp(
  [
    /\btest (cards?|modes?|payments?|keys?)\b/,
    /\bno (real )?money (moves|moved|is)\b|\bmoves? no real money\b/,
    /\b(is|are|was|were|still|only|just) (still )?a test\b/,
    /\breal cards?\b|\bnever type a real\b/,
    /\b(not|never|nothing is|\w+n't) charged\b(?! again)/,
    /\b(nobody|no one|no card) is charged\b(?! for (it|extra cases)\b)/,
    /\bsimulat|\brehears|\b(its|a|the|Razorpay's) sandbox\b/,
    // Not 8685-335209713592, which a random id can end in.
    /\b\d{16}\b|\b\d{4}(\W{1,3}\d{4}){3}\b/,
    new RegExp([..."4718609108204366"].join("\\W{0,3}")),
  ]
    .map((part) => part.source)
    .join("|"),
  "gi",
);
/**
 * What it may not say once a model works. "No model is connected here" is a
 * sample shop's own answer, and "when no model is connected" holds in both.
 */
const NO_MODEL =
  /(?<!when )no (AI )?model is connected(?! here)|calls no AI model on|switched off|nothing is sent to Anthropic|\bno AI (works|reads|answers|runs)\b/gi;

/** Why one case came to a person, on the day it did. */
const ofCase: Record<string, string[]> = {
  "src/app/(app)/cases/[id]/page.tsx": ["Asked: no model is connected"],
  "src/app/(app)/cases/[id]/story.ts": [
    'model_unavailable: "no model is connected"',
  ],
};
/** What ends with the first shop. */
const NO_SHOP =
  /(none|no shop) has (been|done|connected)|and none has been|no real shop has/gi;

const site = "src/app/(site)";
const settings = "src/app/(app)/(settings)";
const buttons = `${settings}/plan/plan-buttons.tsx`;
/** A part with sentences of its own, and the page it is on. */
const parts: Record<string, string> = {
  [buttons]: `${settings}/plan/page.tsx`,
  [`${settings}/account/leave.tsx`]: `${settings}/account/page.tsx`,
  [`${settings}/people/people.tsx`]: `${settings}/people/page.tsx`,
};
/** Shopify's own test payment in a store for trying things out, not one of ours. Two pages say it. */
const SHOPIFYS = "with orders that were paid with Shopify's test payment.";
/** True in both, so they stay: what was tried, and what is never real. By file. */
const always: Record<string, string[]> = {
  [`${site}/docs/recorded/page.tsx`]: [
    "A refund is an entry in the sample shop, and no real money moves.",
    "The executor is also tested with refunds in Razorpay's test mode.",
    // On a computer of your own no other key is taken.
    "a connected Shopify store, and a Team plan paid at Razorpay in test mode.",
  ],
  "src/site/docs.ts": [SHOPIFYS],
  [`${site}/case-study/page.tsx`]: [
    "and the refunds were tried against Razorpay's test mode too.",
    "Up to that day payments ran in test mode, and no money moved.",
  ],
  [`${site}/privacy/page.tsx`]: [
    "For each subscription the site keeps Razorpay's id for it, its state, whether it is a test, the end of the paid month and the link to Razorpay's page.",
    "Until that is done, it keeps the subscription's id and whether it is a test.",
  ],
  // What stops the app or a script, for whoever runs it. On no page.
  "src/lib/env.ts": ["must be off while payments are a test"],
  "src/shop/razorpay.ts": ["RAZORPAY_KEY_ID is not a test key"],
};
/** Said while payments are a test, and gone once they are real. By file. */
const inTest: Record<string, string[]> = {
  "src/app/(app)/(settings)/plan/page.tsx": [
    "This is a test. Razorpay runs in test mode, and no money moves.",
  ],
  [buttons]: [
    "Pay with this test card:",
    "4718 6091 0820 4366",
    "You pay at Razorpay, with a test card.",
  ],
  "src/app/(auth)/layout.tsx": ["Payments for its plans are a test."],
  [`${site}/layout.tsx`]: [
    "Payments for its plans are a test, and the sample shop is made up.",
  ],
  [`${site}/pricing/page.tsx`]: [
    "For now payments are a test, and no money moves.",
  ],
  [`${site}/terms/page.tsx`]: [
    "For now payments are a test, and no money moves.",
  ],
  [`${site}/results/page.tsx`]: [
    "The plans have prices, but they are a test and no money moves.",
  ],
  [`${site}/docs/plans/page.tsx`]: [
    "and its plans are still a test: Razorpay runs in test mode, and no money moves.",
    "Pay with the test card that the Plan page shows. Never type a real one.",
  ],
  [`${site}/docs/recorded/page.tsx`]: [
    "In test mode",
    "It is made on Razorpay's own page with a test card, and no money moves.",
  ],
  [`${site}/privacy/page.tsx`]: [
    "The plans are a test. Razorpay runs in test mode, and no money moves.",
    "Never type a real card.",
    "Once payments are real, one that was a test is not cancelled.",
  ],
};

/** The other way round: said once payments are real, and not before. By file. */
const inLive: Record<string, string[]> = {
  [buttons]: [
    "for the first month on Razorpay's own page.",
    "You can end Team on this page at any time.",
  ],
  [`${settings}/account/leave.tsx`]: [
    "Deleting your account does not end Team, and whoever pays for it can still be charged.",
  ],
  [`${settings}/people/people.tsx`]: [
    "Removing them does not end Team. If they pay for it, they can still be charged.",
  ],
  [`${site}/refunds/page.tsx`]: [
    "Whoever pays for Team and has no account in the workspace any more should write to us, and we end it.",
  ],
  [`${site}/layout.tsx`]: ["The sample shop is made up."],
  [`${site}/pricing/page.tsx`]: [
    "You pay for it each month through Razorpay, until you end it.",
  ],
  [`${site}/results/page.tsx`]: ["has the prices of the plans."],
  [`${site}/docs/plans/page.tsx`]: [
    "Team is paid each month through Razorpay, and Sandbox is free.",
    "If the store is disconnected later, Team goes on and is charged until you end it.",
    "You pay for the first month there.",
  ],
  [`${site}/terms/page.tsx`]: [
    "If the store is disconnected later, Team goes on and is charged until you end it.",
    "Whoever pays for Team and has no account in the workspace any more should write to us, and we end it.",
  ],
  [`${site}/privacy/page.tsx`]: [
    "Team is paid through Razorpay.",
    "One from the time when payments were a test is not cancelled.",
  ],
};

const flat = (text: string) =>
  text
    .replace(/&#x27;|&rsquo;|\u2019/g, "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
/** What is left of a text of this file, and may not stand there. */
const left = (
  text: string,
  words: RegExp,
  ...lists: (string[] | undefined)[]
) =>
  lists
    .flatMap((list) => list ?? [])
    .reduce((rest, said) => rest.replaceAll(said, ""), text)
    .match(words) ?? [];

/** Every page there is, and what stands around them. A new one is found by itself. */
const pages = globSync("src/app/**/page.tsx")
  .map((file) => file.replaceAll("\\", "/"))
  .sort();
const layouts = ["src/app/(auth)/layout.tsx", `${site}/layout.tsx`];
/** What stands in the address of a page about one thing. */
const params: Record<string, string> = { number: "10001" };

/** Who looks. Between them they see every page, and the Plan page in its states. */
const viewers: Record<string, Headers> = {};
beforeAll(async () => {
  vi.spyOn(billing, "ready", "get").mockReturnValue(true);
  const states = new Map<string, string>();
  vi.spyOn(billing, "read").mockImplementation(async (id) => ({
    id,
    status: states.get(id) ?? "",
    currentEnd: new Date(Date.now() + 20 * 24 * 3_600_000),
    url: "https://rzp.io/rzp/MadeUp",
    paise: null,
  }));
  /** An admin whose workspace has this subscription, once of the test and once live. */
  const onPlan = async (status: string, store?: "lost" | "removed") => {
    const ws = await bareWorkspace();
    await storeIn(ws, store);
    for (const live of [false, true]) {
      const id = `sub_${crypto.randomUUID().replaceAll("-", "")}`;
      states.set(id, status);
      await owner.query(
        `insert into auth.subscription (id, organization_id, status, current_end, url, live)
         values ($1, $2, $3, now() + interval '20 days', 'https://rzp.io/rzp/MadeUp', $4)`,
        [id, ws, status, live],
      );
    }
    const admin = await person(ws, "admin");
    // So that there is somebody to remove, and the admin can go alone.
    await person(ws, "admin");
    return signIn(admin.email);
  };

  const sample = await shop({ state: "waiting" });
  await withWorkspace(sample, async (tx) => {
    params.answer = await seedAnswer(tx, lateYes, new Date());
    params.ask = (
      await openAsk(tx, {
        caseId: "case1",
        proposalId: null,
        rule: "model_unavailable",
        question: "No model is connected here, so this one is yours.",
        found: [],
        wouldDo: "",
      })
    ).id;
  });
  const store = await shopify.ready();
  viewers.nobody = new Headers();
  viewers["someone without a workspace"] = await signIn(newEmail());
  viewers["the admin of a sample shop"] = await signIn(
    (await person(sample, "admin")).email,
  );
  viewers["the admin of a store"] = await signIn(
    (await person(store.workspaceId, "admin")).email,
  );
  viewers["a viewer"] = await signIn((await person(sample, "viewer")).email);
  for (const status of [
    "created",
    "authenticated",
    "active",
    "pending",
    "halted",
  ])
    viewers[`an admin whose Team is ${status}`] = await onPlan(status);
  viewers["an admin who lost the store before paying"] = await onPlan(
    "created",
    "lost",
  );
  viewers["an admin on Team who removed the store"] = await onPlan(
    "active",
    "removed",
  );
  env.REVIEW_LOGIN = "0".repeat(64);
});
afterAll(() => {
  env.REVIEW_LOGIN = undefined;
  vi.restoreAllMocks();
  shopify.close();
});

async function markup(node: ReactNode) {
  const stream = await renderToReadableStream(
    createElement(Desk, {} as { children: ReactNode }, node),
  );
  await stream.allReady;
  return (await new Response(stream).text()).replace(/<!--.*?-->/g, "");
}
const shown = (html: string) =>
  html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ");
/** As a person reads it. */
const words = (html: string) =>
  flat(shown(html).replace(/<[^>]*>/g, " ")).replace(/ ([.,])/g, "$1");
/**
 * With its tags: a picture's text, a label and a prop stand in one, and a
 * sentence that has a tag in the middle is only whole without them.
 */
const tagged = (html: string) =>
  // A place in a drawing has as many digits as a card.
  flat(shown(html)).replace(/\d\.\d{9,}/g, "");
/** A file without its comments and the spaces between its tags. */
const code = (file: string) =>
  readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|\s)\/\/.*$/gm, " ")
    .replace(/\{" "\}/g, " ");
/** The same without its tags. */
const source = (file: string) =>
  words(
    code(file)
      .replace(/<\/?[a-z][^<>]*>/gi, " ")
      // What is left of a sign for smaller or larger is no tag.
      .replace(/[<>]/g, " "),
  );
const load = (file: string) =>
  import(/* @vite-ignore */ pathToFileURL(resolve(file)).href);

/** What this page gives whoever looks, or null where it sends them elsewhere. */
async function read(file: string): Promise<string | null> {
  const { default: Page, metadata, generateMetadata } = await load(file);
  const id = file.match(/(ask|answer|case)s\/\[id\]/)?.[1];
  const props = {
    params: Promise.resolve({
      number: params.number,
      id: id === "case" ? "case1" : params[id ?? ""],
    }),
    // The page that a mailed link leads to is only there with a token.
    searchParams: Promise.resolve({ token: "abc" }),
  };
  try {
    const page = await markup(await Page(props));
    // Its title and its description are read too, in a search or a shared link.
    const about = metadata ?? (await generateMetadata?.(props));
    return `${page} ${JSON.stringify(about ?? "")}`;
  } catch (e) {
    if (/^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK);/.test(String(Object(e).digest)))
      return null;
    throw e;
  }
}
const around = async (file: string) =>
  markup(
    await (await load(file)).default({
      children: null,
      params: Promise.resolve({}),
    }),
  );

type Seen = { file: string; who: string; text: string; tagged: string };
/** All of the site with these settings, as everybody sees it. */
async function all(payments: "test" | "live", ai: "off" | "on") {
  const before = env.RAZORPAY_KEY_ID;
  env.RAZORPAY_KEY_ID = payments === "live" ? LIVE_KEY : "rzp_test_MadeUp";
  env.LIVE_MODEL = ai;
  vi.stubEnv("ANTHROPIC_API_KEY", ai === "on" ? "made-up" : "");
  vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
  try {
    const seen: Seen[] = [];
    const add = (file: string, who: string, html: string) =>
      seen.push({ file, who, text: words(html), tagged: tagged(html) });
    for (const file of layouts) add(file, "all", await around(file));
    for (const [who, headers] of Object.entries(viewers)) {
      asking = headers;
      for (const file of pages) {
        // The public pages are the same for everybody.
        if (file.startsWith(site) && who !== "nobody") continue;
        const html = await read(file);
        if (html !== null) add(file, who, html);
      }
    }
    return seen;
  } finally {
    env.RAZORPAY_KEY_ID = before;
    env.LIVE_MODEL = "off";
    vi.unstubAllEnvs();
  }
}
/** What is listed for a page and for its part. */
const listed = (list: Record<string, string[]>, file: string) => [
  ...(list[file] ?? []),
  ...Object.keys(parts).flatMap((part) =>
    parts[part] === file ? (list[part] ?? []) : [],
  ),
];

describe.each([
  ["test", "off"],
  ["test", "on"],
  ["live", "off"],
  ["live", "on"],
] as const)("payments %s, AI %s", (payments, ai) => {
  let seen: Seen[];
  beforeAll(async () => {
    seen = await all(payments, ai);
  });
  const of = (path: string) =>
    seen.filter((s) => s.file.endsWith(path)).map((s) => s.text);

  test("somebody sees every page there is", () => {
    expect(pages.length).toBeGreaterThan(30);
    // A new page that nobody here sees needs a viewer or something to be about.
    expect(pages.filter((file) => !seen.some((s) => s.file === file))).toEqual(
      [],
    );
    for (const { file, who, text } of seen)
      if (!layouts.includes(file))
        expect(text.length, `${file} for ${who}`).toBeGreaterThan(40);
  });

  test("each says what payments are", () => {
    for (const { file, who, text, tagged } of seen)
      for (const said of [text, tagged])
        expect(
          left(
            said,
            A_TEST,
            listed(always, file),
            [SHOPIFYS],
            listed(payments === "test" ? inTest : inLive, file),
          ),
          `${file} for ${who}`,
        ).toEqual([]);
    // Each sentence of the list is said, or it does not belong there.
    for (const [list, when] of [
      [inTest, "test"],
      [inLive, "live"],
    ] as const)
      for (const [file, sentences] of Object.entries(list))
        for (const said of sentences)
          expect(
            of(parts[file] ?? file).some((text) => text.includes(said)),
            `${file}: ${said}`,
          ).toBe(payments === when);
  });

  test("none says that no model is connected where one is", () => {
    for (const { file, who, text, tagged } of seen)
      if (ai === "on")
        for (const said of [text, tagged])
          expect(
            left(said, NO_MODEL, ofCase[file]),
            `${file} for ${who}`,
          ).toEqual([]);
    for (const page of ["pricing", "terms", "about", "privacy", "docs/plans"])
      expect(left(of(`${site}/${page}/page.tsx`)[0], NO_MODEL).length > 0).toBe(
        ai === "off",
      );
  });

  test("before the press the Plan page says what is so", () => {
    const real = [
      `You pay ${rupees(plans.team.paise)} for the first month on Razorpay's own page.`,
      `After that Razorpay charges ${rupees(plans.team.paise)} again every month, until you end Team.`,
      "You can end Team on this page at any time. It stays to the end of the paid month and is not charged again.",
      "By starting Team you agree to the Terms. Refunds says when you get money back.",
      ai === "on"
        ? flat(`${whoGetsAi} ${aiLimit}`)
        : "No AI model is connected on this site yet, so for now a person of your shop works on every ticket.",
    ];
    const plan = (who: string) =>
      seen.find((s) => s.file.endsWith("/plan/page.tsx") && s.who === who)
        ?.text ?? "";
    // Before Team is started, and again before the link that leads to paying.
    for (const [who, press] of [
      ["the admin of a store", "Start Team"],
      ["an admin whose Team is halted", "Start Team"],
      ["an admin whose Team is created", "Pay at Razorpay"],
    ]) {
      const [before] = plan(who).split(` ${press} `);
      expect(before).not.toBe(plan(who));
      for (const said of real)
        expect(before.includes(said), `${who}: ${said}`).toBe(
          payments === "live" || (press === "Start Team" && said === real[3]),
        );
    }
    // Nobody else is told how to pay.
    for (const who of ["a viewer", "an admin whose Team is active"])
      for (const said of real) expect(plan(who)).not.toContain(said);
  });

  test("with real money Team is only for a connected store, and every page says so", () => {
    const plan = (who: string) =>
      seen.find((s) => s.file.endsWith("/plan/page.tsx") && s.who === who)
        ?.text ?? "";
    const live = payments === "live";
    for (const [who, press, still] of [
      ["the admin of a sample shop", "Start Team", ""],
      [
        "an admin who lost the store before paying",
        "Pay at Razorpay",
        "Stay on Sandbox",
      ],
      ["an admin on Team who removed the store", "Start Team", "End Team"],
    ]) {
      expect(plan(who).includes(teamIsFor), who).toBe(live);
      if (live) expect(plan(who)).not.toContain(press);
      expect(plan(who)).toContain(still);
    }
    expect(plan("the admin of a store")).not.toContain(teamIsFor);
    for (const page of ["pricing", "docs/plans", "terms"])
      expect(of(`${site}/${page}/page.tsx`)[0].includes(teamIsFor), page).toBe(
        live,
      );
  });

  test("where a model works, whoever reads what Team costs reads of its limit", () => {
    for (const [page, said] of [
      ["pricing", flat(aiLimit)],
      ["terms", "What the models cost has a limit each month"],
    ])
      expect(of(`${site}/${page}/page.tsx`)[0].includes(said), page).toBe(
        ai === "on",
      );
  });
});

// An error, a picture's text or a file under public/ is on no page above.
const files = globSync([
  "src/**/*.{ts,tsx,txt}",
  "public/**/*.{txt,md,json,svg,html,xml,webmanifest}",
]).map((file) => file.replaceAll("\\", "/"));

test("what stands in the code and could be shown is in one of the lists", () => {
  expect(files.length).toBeGreaterThan(150);
  const texts = new Map(files.map((file) => [file, source(file)]));
  for (const [file, text] of texts)
    for (const said of [text, tagged(code(file))]) {
      expect(
        left(said, A_TEST, always[file], inTest[file], inLive[file]),
        file,
      ).toEqual([]);
      // The pages and the Plan page's part were read above, with a model and without.
      if (!pages.includes(file) && !file.endsWith("/plan/shown.tsx"))
        expect(left(said, NO_MODEL, ofCase[file]), file).toEqual([]);
    }
  for (const list of [always, inTest, inLive])
    for (const [file, sentences] of Object.entries(list))
      for (const said of sentences)
        expect(texts.get(file), `${file}: ${said}`).toContain(said);
});

test("nothing says that no shop was invited or that none has connected a store: that ends with the first", () => {
  for (const file of [
    ...files.filter((f) =>
      /^(src\/(app|site|asks|api|components)|public)\//.test(f),
    ),
    "README.md",
    "SECURITY.md",
    "docs/THREAT-MODEL.md",
  ])
    for (const said of [source(file), tagged(code(file))])
      expect(said.match(NO_SHOP), file).toBeNull();
});
