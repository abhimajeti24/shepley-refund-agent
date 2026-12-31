import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { endAction, startAction } from "@/app/(app)/(settings)/plan/actions";
import PlanPage from "@/app/(app)/(settings)/plan/page";
import { moot } from "@/app/(app)/(settings)/plan/plan-buttons";
import { Shown, type Who } from "@/app/(app)/(settings)/plan/shown";
import type { Role } from "@/auth/roles";
import { BillingDown, billing } from "@/billing/razorpay";
import type { Standing } from "@/billing/subscription";
import { contact } from "@/site/contact";
import { aiLimit, whoGetsAi } from "@/site/docs";
import { person, signIn } from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";

// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.spyOn(billing, "ready", "get").mockReturnValue(true);
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const link = "https://rzp.io/rzp/MadeUp";
const end = new Date("2027-01-26T18:30:00Z");

/** What Razorpay is asked, all of which it answers. */
function razorpay(status = "created") {
  const calls: string[] = [];
  const says = (call: string, id: string, is: string) => {
    calls.push(call);
    const currentEnd = is === "active" ? end : null;
    return { id, status: is, currentEnd, url: link, paise: 399_900 };
  };
  vi.spyOn(billing, "create").mockImplementation(async () =>
    says("create", `sub_${crypto.randomUUID().replaceAll("-", "")}`, status),
  );
  vi.spyOn(billing, "read").mockImplementation(async (id) =>
    says("read", id, status),
  );
  vi.spyOn(billing, "cancel").mockImplementation(async (id, when) =>
    says(`cancel ${when}`, id, when === "now" ? "cancelled" : status),
  );
  return calls;
}
async function signedIn(role: Role = "admin", guest = false) {
  const ws = await bareWorkspace();
  const one = await person(ws, role);
  asking = await signIn(one.email);
  if (guest)
    await owner.query(`update auth."user" set guest = true where id = $1`, [
      one.userId,
    ]);
  return { ...one, ws };
}
const has = (ws: string, status: string) =>
  owner.query(
    `insert into auth.subscription (id, organization_id, status, current_end, url)
     values ('sub_' || replace(gen_random_uuid()::text, '-', ''), $1, $2, $3, $4)`,
    [ws, status, status === "active" ? end : null, link],
  );

describe("the buttons", () => {
  test("start, end and end again, and the link is in no reply", async () => {
    const calls = razorpay();
    const { ws } = await signedIn();
    expect(await startAction(ws)).toBe("ok");
    expect(await endAction(ws)).toBe("ok");
    expect(await endAction(ws)).toBe("none");
    expect(calls).toEqual(["create", "read", "cancel now"]);
  });

  test("Team that was started in another tab is not started again", async () => {
    const calls = razorpay("active");
    const { ws } = await signedIn();
    await has(ws, "active");
    expect(await startAction(ws)).toBe("already");
    expect(calls).toEqual([]);
  });

  test.each([
    "viewer",
    "approver",
  ] as const)("refused to a member who is %s, and Razorpay is not asked", async (role) => {
    const calls = razorpay("active");
    const { ws } = await signedIn(role);
    await has(ws, "active");
    for (const press of [startAction, endAction])
      expect(await press(ws)).toBe("forbidden");
    expect(calls).toEqual([]);
  });

  test("a guest is refused, though they are the admin of their shop", async () => {
    const calls = razorpay();
    const { ws } = await signedIn("admin", true);
    expect(await startAction(ws)).toBe("guest");
    expect(await endAction(ws)).toBe("forbidden");
    expect(calls).toEqual([]);
  });

  test("a sign-in from a day ago, and the screen of another workspace: not asked", async () => {
    const calls = razorpay("active");
    const other = await signedIn();
    const { ws, userId } = await signedIn();
    for (const theirs of [other.ws, undefined, { ws }])
      for (const press of [startAction, endAction])
        expect(await press(theirs)).toBe("elsewhere");
    await owner.query(
      "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
      [userId],
    );
    for (const press of [startAction, endAction])
      expect(await press(ws)).toBe("stale");
    expect(calls).toEqual([]);
  });

  test("no answer is down, and what nobody can tell is lost", async () => {
    razorpay("active");
    const { ws } = await signedIn();
    await has(ws, "active");
    vi.mocked(billing.read).mockRejectedValueOnce(new BillingDown("silence"));
    expect(await endAction(ws)).toBe("down");
    vi.mocked(billing.cancel).mockRejectedValueOnce(
      new Error("Failed query", { cause: new Error("connection lost") }),
    );
    expect(await endAction(ws)).toBe("lost");
    expect(log.mock.calls.flat()).toEqual([
      "cancelling a plan: silence",
      "ending Team: connection lost",
    ]);
  });
});

describe("the page", () => {
  /** All of it, once Razorpay has answered. */
  const open = async () => {
    const stream = await renderToReadableStream(await PlanPage());
    await stream.allReady;
    return (await new Response(stream).text()).replaceAll("<!-- -->", "");
  };
  const START = "Start Team";
  const NO_STORE = "Team is for a shop with a connected Shopify store.";

  test("asks only about one that goes on", async () => {
    const calls = razorpay("active");
    const { ws } = await signedIn();
    expect(await open()).toContain(START);
    await has(ws, "cancelled");
    expect(await open()).toContain(START);
    expect(calls).toEqual([]);
    await has(ws, "created");
    expect(await open()).toContain("0 of 250 cases used");
    expect(calls).toEqual(["read"]);
  });

  test("once payments are real, Team from a test card is Sandbox, and it can be started", async () => {
    const calls = razorpay("active");
    const { ws } = await signedIn();
    await storeIn(ws);
    await has(ws, "active");
    expect(await open()).toContain("Current plan: Team");
    expect(calls.splice(0)).toEqual(["read"]);
    liveKeys();
    const html = await open();
    expect(html).toContain("Current plan: Sandbox");
    expect(html).toContain("0 of 50 cases used");
    expect(html).toContain(START);
    expect(html).not.toContain(link);
    expect(calls).toEqual([]);
  });

  test("once payments are real, only a connected store starts Team or gets the link to pay", async () => {
    const calls = razorpay();
    const { ws } = await signedIn();
    expect(await open()).not.toContain(NO_STORE);
    liveKeys();
    // A sample shop, then a store in each of its states.
    for (const state of [null, "new", "lost", "removed"] as const) {
      if (state) await storeIn(ws, state);
      const html = await open();
      expect(html).toContain(NO_STORE);
      expect(html).not.toContain("<button");
      expect(await startAction(ws)).toBe("no_store");
    }
    expect(calls).toEqual([]);
    await storeIn(ws);
    expect(await open()).toContain(START);
    expect(await startAction(ws)).toBe("ok");
    const paying = await open();
    expect(paying).toContain(link);
    expect(paying).not.toContain(NO_STORE);
    // Its page lost the store meanwhile.
    await storeIn(ws, "lost");
    const lost = await open();
    expect(lost).toContain(NO_STORE);
    expect(lost).not.toContain(link);
    expect(lost).toContain("Stay on Sandbox");
    expect(await endAction(ws)).toBe("ok");
  });

  test("on a copy that has no keys, nothing is asked and nothing can be pressed", async () => {
    const calls = razorpay();
    vi.spyOn(billing, "ready", "get").mockReturnValue(false);
    const { ws } = await signedIn();
    for (const status of [null, "active"]) {
      if (status) await has(ws, status);
      const html = await open();
      expect(html).toContain("be changed on this copy of Shepley.");
      expect(html).not.toContain("<button");
    }
    expect(calls).toEqual([]);
  });
});

describe("whether a press that failed is still told", () => {
  const all = ["start", "drop", "end", "end again", "end now", null] as const;
  test.each([
    // Team is there, or waits to be paid: it was started after all.
    ["start", ["start"]],
    ["drop", ["drop"]],
    // Nothing is there to end, it ends, or the page itself says what is known.
    ["end", ["drop", "end", "end now"]],
    ["end now", ["drop", "end", "end now"]],
    ["end again", ["drop", "end", "end again", "end now"]],
  ] as const)("after %s", (pressed, told) => {
    expect(all.filter((now) => !moot(pressed, now))).toEqual(told);
  });
});

describe("what the page says", () => {
  const none: Standing = {
    plan: "sandbox",
    holds: "sandbox",
    status: null,
    until: null,
    ending: false,
    endingKnown: false,
    url: null,
    checkedAt: null,
  };
  const checkedAt = new Date("2026-12-24T13:05:00Z");
  const team = (more: Partial<Standing> = {}): Standing => ({
    ...none,
    plan: "team",
    holds: "team",
    status: "active",
    until: end,
    url: link,
    checkedAt,
    ...more,
  });
  const other = (status: string): Standing => ({
    ...none,
    status,
    url: link,
    checkedAt,
  });
  const render = (
    standing: Standing,
    {
      who = "admin" as Who,
      asked = "answered" as "asking" | "answered" | "silent",
      used = { closed: 9, open: 3 },
      samples = true,
      noStore = false,
      payments = "test" as "test" | "live",
      model = false,
    } = {},
  ) => {
    const html = renderToStaticMarkup(
      createElement(Shown, {
        workspace: "ws_1",
        who,
        standing,
        used,
        samples,
        noStore,
        now: new Date("2026-12-26T12:00:00Z"),
        payments,
        model,
        asked,
      }),
    );
    const text = (part: string) =>
      part
        .replace(/<[^>]*>/g, " ")
        .replaceAll("&#x27;", "'")
        .replace(/\s+/g, " ")
        .trim();
    return {
      html,
      text: text(html),
      said: text(html.match(/<output.*?<\/output>/)?.[0] ?? ""),
      buttons: [...html.matchAll(/<button.*?<\/button>/g)].map(([b]) =>
        text(b),
      ),
    };
  };
  const about = "Team can be started again.";

  test.each([
    ["none", none, "", ["Start Team"]],
    [
      "not paid",
      other("created"),
      "Team isn't paid yet, so the plan is Sandbox.",
      ["Ask again", "Stay on Sandbox"],
    ],
    [
      "on",
      team(),
      "Paid until 26 Jan 2027 (UTC), then charged again each month.",
      ["End Team"],
    ],
    [
      "on, and the end is not known",
      team({ until: null }),
      "Paid for this month, then charged again each month.",
      ["End Team"],
    ],
    [
      "ending",
      team({ ending: true, endingKnown: true }),
      `Paid until 26 Jan 2027 (UTC), and not charged again. After that the plan is Sandbox, and ${about}`,
      [],
    ],
    [
      "ending, as far as anyone knows",
      team({ ending: true }),
      "Paid until 26 Jan 2027 (UTC). We asked Razorpay to end Team, but it didn't confirm. Until it does, Team can be charged again, so ask again to end it.",
      ["Ask again to end Team"],
    ],
    [
      "a charge that is tried again",
      team({ status: "pending" }),
      "Razorpay couldn't take this month's payment and is trying again. Team stays on meanwhile.",
      ["End Team"],
    ],
    [
      "a charge given up",
      other("halted"),
      "Razorpay gave up on this month's payment, so the plan is Sandbox.",
      ["Start Team"],
    ],
    [
      "paused",
      other("paused"),
      "Razorpay paused Team, so the plan is Sandbox.",
      ["Start Team"],
    ],
    [
      "the way to pay is given, and the first payment not taken",
      other("authenticated"),
      "The way to pay is set up at Razorpay, but the first payment isn't taken yet. The plan is Sandbox until it is.",
      ["Ask again", "Stay on Sandbox"],
    ],
    [
      "a word nobody knows",
      other("on_hold"),
      "Razorpay calls Team “on_hold” now. The plan is Sandbox until it says “active”.",
      ["Ask again", "Stay on Sandbox"],
    ],
  ])("%s", (_, standing, said, buttons) => {
    const page = render(standing);
    expect(page.said).toBe(said);
    expect(page.buttons).toEqual(buttons);
    expect(page.text).toContain(
      standing.holds === "team"
        ? "Current plan: Team"
        : "Current plan: Sandbox",
    );
    expect(page.text).toContain("₹3,999 a month for 250 cases a month.");

    // Only an admin who signed in lately gets a button that changes it, or the link.
    for (const who of [
      "member",
      "off",
      "guest",
      "reviewer",
      "stale",
    ] as const) {
      const theirs = render(standing, { who });
      expect(theirs.said).toBe(said);
      expect(theirs.html).not.toContain(link);
      expect(theirs.buttons).toEqual(
        who === "stale" ? buttons.filter((b) => b === "Ask again") : [],
      );
      expect(theirs.text.includes("To change the plan, sign in again.")).toBe(
        who === "stale" && buttons.length > 0,
      );
    }
    // Nothing to press before Razorpay has answered, and nothing it would change.
    const early = render(standing, { asked: "asking" });
    expect(early.said).toBe("Asking Razorpay…");
    expect(early.buttons).toEqual([]);
    expect(early.html).not.toContain(link);
  });

  test("the way to pay", () => {
    const { html, text } = render(other("created"));
    expect(html).toMatch(
      new RegExp(
        `<a [^>]*href="${link}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`,
      ),
    );
    for (const said of [
      "4718 6091 0820 4366",
      "Pay at Razorpay (opens in a new tab)",
      "When Razorpay says the payment went through, come back here.",
    ])
      expect(text).toContain(said);
    // Nobody pays for one that is not waiting for it.
    expect(render(other("halted")).html).not.toContain(link);
    expect(render(other("authenticated")).html).not.toContain(link);
  });

  const teamIsFor = "Team is for a shop with a connected Shopify store.";
  test.each([
    ["none", none, []],
    ["not paid", other("created"), ["Ask again", "Stay on Sandbox"]],
    // Start Team would have put an end to it, and is not there now.
    ["given up", other("halted"), ["Ask again", "Stay on Sandbox"]],
    ["on", team(), ["End Team"]],
    ["not paid this month", team({ status: "pending" }), ["End Team"]],
    [
      "ending, not confirmed",
      team({ ending: true }),
      ["Ask again to end Team"],
    ],
    ["ending", team({ ending: true, endingKnown: true }), []],
  ])("a shop that Team is not for: %s", (_, standing, buttons) => {
    const page = render(standing, { payments: "live", noStore: true });
    expect(page.said).toContain(teamIsFor);
    expect(page.buttons).toEqual(buttons);
    expect(page.html).not.toContain(link);
    expect(page.text).not.toContain("on Razorpay's own page");
    // Not before that, so nothing says less.
    expect(page.text).not.toContain("Team can be started again.");
    for (const who of ["stale", "member"] as const) {
      const theirs = render(standing, { payments: "live", noStore: true, who });
      expect(theirs.said).toContain(teamIsFor);
      // Signing in again would give them nothing to press.
      expect(theirs.text.includes("To change the plan, sign in again.")).toBe(
        who === "stale" && buttons.length > 0,
      );
    }
    // These have a sentence of their own.
    for (const who of ["guest", "reviewer", "off"] as const)
      expect(
        render(standing, { payments: "live", noStore: true, who }).text,
      ).not.toContain(teamIsFor);
  });

  test("without the store Team starts again only once one is connected", () => {
    const later = "Team can be started again once a store is connected.";
    for (const standing of [
      team(),
      team({ status: "pending" }),
      team({ ending: true, endingKnown: true }),
    ])
      expect(
        render(standing, { payments: "live", noStore: true }).text,
      ).toContain(later);
  });

  test("whom Team is not for is not sent to a larger plan", () => {
    const used = { closed: 50, open: 0 };
    expect(render(none, { used }).text).toContain("or on a larger plan");
    expect(render(none, { used, noStore: true }).text).not.toContain(
      "larger plan",
    );
  });

  test.each([
    ["Start Team", none],
    ["Pay at Razorpay", other("created")],
  ])("before %s with real money: who works the tickets", (press, standing) => {
    const before = (model: boolean, payments: "test" | "live") => {
      const { text } = render(standing, { payments, model });
      expect(text).toContain(` ${press}`);
      return text.split(` ${press}`)[0];
    };
    const off =
      "No AI model is connected on this site yet, so for now a person of your shop works on every ticket.";
    const on = `${whoGetsAi} ${aiLimit}`;
    expect(before(false, "live")).toContain(off);
    expect(before(false, "live")).not.toContain(on);
    expect(before(true, "live")).toContain(on);
    expect(before(true, "live")).not.toContain(off);
    for (const model of [true, false])
      for (const said of [off, on])
        expect(before(model, "test")).not.toContain(said);
  });

  test("what ending does", () => {
    expect(render(team()).text).toContain(
      `Ending it keeps Team to the end of the paid month. After that the plan is Sandbox, and ${about}`,
    );
    expect(render(team({ status: "pending" })).text).toContain(
      `This month isn't paid, so ending it takes Team away at once. ${about}`,
    );
  });

  test("Razorpay is silent: when it last answered, and the state as it was then", () => {
    const { said, buttons } = render(team(), { asked: "silent" });
    expect(said).toBe(
      "Razorpay didn't answer. This is what it said on 24 December, 13:05 (UTC). Paid until 26 Jan 2027 (UTC), then charged again each month.",
    );
    expect(buttons).toEqual(["Ask again", "End Team"]);
  });

  const yesterday = new Date("2026-12-25T18:30:00Z");
  test.each([
    [
      "",
      {},
      "The paid month ended on 25 Dec 2026 (UTC). Razorpay hasn't said yet what came after.",
      ["End Team"],
    ],
    [
      ", and its end is confirmed",
      { ending: true, endingKnown: true },
      "The paid month ended on 25 Dec 2026 (UTC), and Team isn't charged again. Razorpay hasn't said yet that it is over.",
      [],
    ],
    [
      ", and its end is not confirmed",
      { ending: true },
      "The paid month ended on 25 Dec 2026 (UTC). Razorpay hasn't said yet what came after. We asked it to end Team, but it didn't confirm. Until it does, Team can be charged again, so ask again to end it.",
      ["Ask again to end Team"],
    ],
  ])("the paid month is over%s", (_, more, said, buttons) => {
    const past = team({ until: yesterday, ...more });
    const page = render(past);
    expect(page.said).toBe(`${said} Team stays on meanwhile.`);
    expect(page.buttons).toEqual(buttons);
    expect(page.text).toContain("Current plan: Team");
    expect(page.text).not.toContain("to the end of the paid month");
    if (buttons.length)
      expect(page.text).toContain(
        `If Razorpay charged another month, ending it keeps Team to the end of that one. After that the plan is Sandbox, and ${about}`,
      );
    // What it said before the end is not what is written here.
    const silent = render(past, { asked: "silent" });
    expect(silent.said).toBe(
      `Razorpay didn't answer. It last did on 24 December, 13:05 (UTC). ${said} Team stays on until it answers, for three days at most.`,
    );
  });

  test("silent since a charge that is tried again: those words are Razorpay's old ones", () => {
    const { said } = render(team({ status: "pending", until: yesterday }), {
      asked: "silent",
    });
    expect(said).toBe(
      "Razorpay didn't answer. This is what it said on 24 December, 13:05 (UTC). Razorpay couldn't take this month's payment and is trying again. Team stays on meanwhile.",
    );
  });

  test("silent for too long: Sandbox, why, and nothing to start or to end", () => {
    const fallen = team({ holds: "sandbox" });
    const { said, text, buttons } = render(fallen, { asked: "silent" });
    expect(said).toBe(
      "Razorpay last answered on 24 December, 13:05 (UTC). Team was on then, but nobody can tell whether it still is. So the plan is Sandbox until Razorpay answers.",
    );
    expect(text).toContain("12 of 50 cases used");
    expect(buttons).toEqual(["Ask again"]);
    // There is no button to end it, and the paying may go on.
    const write = `Razorpay may still charge for Team. To end it before Razorpay answers, write to ${contact.email}`;
    expect(text).toContain(write);
    for (const other of [
      render(fallen, { asked: "asking" }),
      render(team(), { asked: "silent" }),
    ])
      expect(other.text).not.toContain("may still charge");
    const stale = render(fallen, { asked: "silent", who: "stale" });
    expect(stale.text).not.toContain("sign in again");
  });

  test.each([
    ["guest", "A guest shop stays on Sandbox."],
    ["reviewer", "The reviewers' shop stays on Sandbox."],
    ["member", "Only an admin can change the plan."],
    ["off", "Plans can't be changed on this copy of Shepley."],
  ] as const)("%s: why there is no button", (who, said) => {
    expect(render(none, { who }).text).toContain(said);
    expect(render(none).text).not.toContain(said);
  });

  test("what starting Team agrees to stands before its button, and nowhere else", () => {
    const { html, text } = render(none);
    expect(text).toMatch(
      /By starting Team you agree to the Terms \. Refunds says when you get money back\. Start Team/,
    );
    for (const [name, href] of [
      ["Terms", "/terms"],
      ["Refunds", "/refunds"],
    ])
      expect(html).toMatch(
        new RegExp(`<a [^>]*href="${href}"[^>]*>${name}</a>`),
      );
    for (const other of [
      render(team()),
      render(none, { who: "member" }),
      render(none, { who: "guest" }),
    ])
      expect(other.text).not.toContain("agree");
  });

  test("what is used, as words and as the meter that has them for its label", () => {
    const { html, text } = render(none);
    expect(text).toContain("12 of 50 cases used in December (UTC)");
    expect(text).toContain(
      "A case counts when it closes without a person taking it over. Samples don't count. Cases open now count too, whenever they came.",
    );
    const [, id] = html.match(/<p id="([^"]+)"[^>]*>12 of 50/) ?? [];
    expect(html).toMatch(new RegExp(`<meter [^>]*aria-labelledby="${id}"`));
    expect(html).toMatch(/<meter [^>]*max="50" value="12"/);
    expect(text).not.toContain("New tickets");
    // A store has no samples.
    expect(render(none, { samples: false }).text).toContain(
      "A case counts when it closes without a person taking it over. Cases open now count too, whenever they came.",
    );
  });

  test("all of it used, and more", () => {
    const full = render(none, { used: { closed: 49, open: 1 } });
    expect(full.text).toContain("50 of 50 cases used");
    expect(full.text).toContain(
      "This workspace has used the 50 cases of its plan for December. New tickets are taken again from 1 January (UTC), or on a larger plan.",
    );
    const over = render(none, { used: { closed: 120, open: 0 } });
    expect(over.text).toContain("120 of 50 cases used");
    expect(over.html).toMatch(/<meter [^>]*max="50" value="50"/);
    expect(render(team(), { used: { closed: 120, open: 0 } }).text).toMatch(
      /120 of 250 cases used(?!.*New tickets)/,
    );
  });
});
