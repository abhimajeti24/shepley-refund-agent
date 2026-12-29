import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { refresh } from "next/cache";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { askMailAction } from "@/app/(app)/(settings)/account/actions";
import Account from "@/app/(app)/(settings)/account/page";
import { askMail, mailAsk, setAskMail, wanting, wantsMail } from "@/asks/mail";
import { gateRules, reasonWords } from "@/asks/words";
import type { Role } from "@/auth/roles";
import { authDb, withWorkspace } from "@/db/client";
import {
  askMails,
  asks,
  cases,
  decisions,
  proposals,
  shopCustomers,
} from "@/db/schema";
import type { Action } from "@/gate/limits";
import { env } from "@/lib/env";
import { MailRefused, sendMail } from "@/lib/mail";
import { newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

// Each works as it is, until a test makes one call of it fail.
vi.mock("@/lib/mail", async (real) => {
  const it = await real<typeof import("@/lib/mail")>();
  return { ...it, sendMail: vi.fn(it.sendMail) };
});
// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

/** Every reason an ask can be stored with. */
const rules = [...new Set([...gateRules, ...Object.keys(reasonWords)])];
const refund = {
  action: "refund" as const,
  amountCents: 9500,
  currency: "USD" as const,
};
const whyIn = (text: string) => text.match(/^Why: (.+)$/m)?.[1];

describe("what the mail says", () => {
  test("the first mail, word for word", () => {
    expect(
      askMail({ id: "ask_123", rule: "over_limit" }, refund, "first"),
    ).toEqual({
      subject: "A case is waiting for you: refund of $95.00",
      text: `Shepley stopped at a case and needs a person.

Why: it is above what Shepley may do alone.
It would do: a refund of $95.00.

${env.BETTER_AUTH_URL}/asks/ask_123

You decide on that page, where you see the whole case. This mail leaves out the customer and what they wrote.

To stop these mails, open ${env.BETTER_AUTH_URL}/account`,
    });
  });

  test("without a draft it names no action", () => {
    const { subject, text } = askMail(
      { id: "ask_123", rule: "model_unavailable" },
      null,
      "first",
    );
    expect(subject).toBe("A case is waiting for you");
    expect(text).toContain("\n\nWhy: no model is connected here.\n\nhttp");
    expect(text).not.toContain("It would do");
  });

  test("the reminder says that a day has passed", () => {
    const ask = { id: "ask_123", rule: "over_limit" };
    const { subject, text } = askMail(ask, refund, "reminder");
    expect(subject).toBe("Still waiting: refund of $95.00");
    expect(text).toMatch(/^This case has waited for a day\. /);
    // Everything after the opening is the same.
    const rest = (t: string) => t.slice(t.indexOf("\n"));
    expect(rest(text)).toBe(rest(askMail(ask, refund, "first").text));
    expect(askMail(ask, null, "reminder").subject).toBe(
      "Still waiting: a case for you",
    );
  });

  test.each<[Action, number | null, string, string]>([
    ["refund", 9500, "a refund of $95.00", "refund of $95.00"],
    ["store_credit", 2000, "$20.00 in store credit", "$20.00 in store credit"],
    ["replacement", null, "a replacement", "replacement"],
    ["return_label", null, "a return label", "return label"],
    [
      "cancel_order",
      9500,
      "cancelling the order and refunding $95.00",
      "cancelling the order and refunding $95.00",
    ],
    ["reply_only", null, "a reply", "reply"],
    // The shop refuses a draft like these three, and a person is asked about it.
    ["refund", null, "a refund", "refund"],
    ["store_credit", null, "store credit", "store credit"],
    ["cancel_order", null, "cancelling the order", "cancelling the order"],
  ])("%s with %s cents", (action, amountCents, words, short) => {
    const { subject, text } = askMail(
      { id: "ask_123", rule: "refused" },
      { action, amountCents, currency: "USD" },
      "first",
    );
    expect(text).toContain(`\nIt would do: ${words}.\n`);
    expect(subject).toBe(`A case is waiting for you: ${short}`);
  });

  test("what staff do in Shopify themselves is not said to be done by Shepley", () => {
    const { subject, text } = askMail(
      { id: "ask_123", rule: "real_shop" },
      {
        action: "store_credit",
        amountCents: 500,
        currency: "USD",
        inStore: true,
      },
      "first",
    );
    expect(subject).toBe("A case is waiting for you: $5.00 in store credit");
    expect(text).toContain(
      "\nYour staff would do this in Shopify: $5.00 in store credit.\n",
    );
    expect(text).not.toContain("It would do");
    // A refund is made by Shepley there too.
    expect(
      askMail(
        { id: "ask_123", rule: "real_shop" },
        { ...refund, inStore: true },
        "first",
      ).text,
    ).toContain("\nIt would do: a refund of $95.00.\n");
  });

  test("a shop of rupees reads its own money", () => {
    const rupees = {
      ...refund,
      amountCents: 12_345_650,
      currency: "INR" as const,
    };
    const { subject, text } = askMail(
      { id: "ask_123", rule: "over_limit" },
      rupees,
      "first",
    );
    expect(subject).toBe("A case is waiting for you: refund of ₹1,23,456.50");
    expect(text).toContain("\nIt would do: a refund of ₹1,23,456.50.\n");
  });

  test("every reason has a sentence of its own", () => {
    const said = rules.map((rule) =>
      whyIn(askMail({ id: "ask_123", rule }, null, "first").text),
    );
    expect(rules.length).toBeGreaterThan(20);
    expect(new Set(said).size).toBe(rules.length);
    for (const why of said) {
      expect(why).toMatch(/^(it|the|a|no|Shepley)\b[^;!\u2014]*\.$/);
      expect(why).not.toMatch(/\b(I|me|my|you)\b/);
    }
  });

  test.each([
    "nobody_knows",
    "constructor",
    "",
  ])("a reason nobody knows is not repeated: %j", (rule) =>
    expect(whyIn(askMail({ id: "a", rule }, null, "first").text)).toBe(
      "It needs a person's answer.",
    ));
});

type Spec = {
  rule?: string;
  draft?: boolean;
  action?: "refund" | "store_credit";
  words?: string;
  orderNumber?: number;
};
/** Asks that wait, each on a case of its own. */
async function open(ws: string, specs: Spec[]) {
  const made = specs.map(
    ({
      rule = "over_limit",
      draft = true,
      action = "refund",
      words = "x",
      orderNumber = 1,
    }) => {
      const id = `ask_${randomUUID()}`;
      const own = { workspaceId: ws, id };
      return {
        id,
        case: {
          ...own,
          fromEmail: `${words}@example.com`,
          subject: words,
          message: words,
          reply: words,
          state: "waiting" as const,
        },
        proposal: draft && {
          ...own,
          caseId: id,
          action,
          orderNumber,
          lines: [{ lineId: words, quantity: 1 }],
          amountCents: 9500,
          clauses: [words],
          reply: words,
          hash: words,
          author: words,
        },
        ask: {
          ...own,
          caseId: id,
          proposalId: draft ? id : null,
          rule,
          question: words,
          found: [words],
          wouldDo: words,
          facts: { words },
        },
      };
    },
  );
  const drafts = made.flatMap((m) => m.proposal || []);
  await withWorkspace(ws, async (tx) => {
    await tx.insert(cases).values(made.map((m) => m.case));
    if (drafts.length) await tx.insert(proposals).values(drafts);
    await tx.insert(asks).values(made.map((m) => m.ask));
  });
  return made.map((m) => m.id);
}
const ask = async (ws: string, spec: Spec = {}) => (await open(ws, [spec]))[0];

type Line = { to: string; subject: string; text: string; key?: string };
/** What went to these people, oldest first. */
const mailTo = (...people: { email: string }[]): Line[] => {
  const file = env.MAIL_FILE as string;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Line)
    .filter((m) => people.some((p) => p.email === m.to));
};
const rowsIn = async (ws: string) =>
  (
    await owner.query(
      "select ask_id, user_id, kind, created_at, done_at from ask_mails where workspace_id = $1",
      [ws],
    )
  ).rows;
/** Resend delivers one mail for each. */
const keysOf = (mails: Line[]) => [...new Set(mails.map((m) => m.key))];
/** The real thing, for a stand-in to pass a mail on to. */
const { sendMail: send } =
  await vi.importActual<typeof import("@/lib/mail")>("@/lib/mail");
const now = new Date("2026-12-25T12:00:00Z");
const at = (iso: string) => new Date(iso);

test("the mail of a store names the amount in the store's currency, and who does it", async () => {
  const ws = await bareWorkspace();
  const sample = await bareWorkspace();
  await owner.query(
    `insert into stores (workspace_id, address, currency)
     values ($1, $2, 'INR')`,
    [ws, `example-store-${ws.slice(3)}.myshopify.com`],
  );
  const approver = await person(ws, "approver");
  await mailAsk(ws, await ask(ws), "first", now);
  const [{ subject, text }] = mailTo(approver);
  expect(subject).toBe("A case is waiting for you: refund of ₹95.00");
  expect(text).not.toContain("$");
  // Shepley makes the refund, and staff give the credit. In a sample shop it does both.
  const credit = { action: "store_credit" } as const;
  await mailAsk(ws, await ask(ws, credit), "first", now);
  expect(mailTo(approver)[1].text).toContain(
    "\nYour staff would do this in Shopify: ₹95.00 in store credit.\n",
  );
  const other = await person(sample, "approver");
  await mailAsk(sample, await ask(sample, credit), "first", now);
  expect(mailTo(other)[0].text).toContain(
    "\nIt would do: $95.00 in store credit.\n",
  );
});

describe("who gets it", () => {
  test("approvers and admins who want it, of this shop, and no guest", async () => {
    const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const admin = await person(ws, "admin");
    const approver = await person(ws, "approver");
    await person(ws, "viewer");
    await person(ws, "approver", { off: true });
    await person(ws, "admin", { guest: true });
    await person(other, "admin");
    const found = await wanting(ws);
    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining([admin, approver]));
  });

  test("two people get one each, and not again", async () => {
    const ws = await bareWorkspace();
    const people = [
      await person(ws, "admin"),
      await person(ws, "approver"),
      await person(ws, "viewer"),
      await person(ws, "approver", { off: true }),
    ];
    const id = await ask(ws);
    await mailAsk(ws, id, "first", now);
    const sent = mailTo(...people);
    expect(sent.map((m) => m.to).sort()).toEqual(
      [people[0].email, people[1].email].sort(),
    );
    for (const { userId, email } of people.slice(0, 2))
      expect(mailTo({ email })).toEqual([
        {
          to: email,
          ...askMail({ id, rule: "over_limit" }, refund, "first"),
          key: `ask-mail/${id}/${userId}/first`,
        },
      ]);
    expect(await rowsIn(ws)).toHaveLength(2);
    expect((await rowsIn(ws))[0].created_at).toEqual(now);
    expect((await rowsIn(ws)).every((r) => r.done_at)).toBe(true);

    await mailAsk(ws, id, "first", now);
    expect(mailTo(...people)).toHaveLength(2);
    // The reminder is a mail of its own, once too.
    await mailAsk(ws, id, "reminder", now);
    await mailAsk(ws, id, "reminder", now);
    expect(mailTo(...people)).toHaveLength(4);
  });

  test("the customer of the case gets none", async () => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const customer = { email: newEmail("customer") };
    const id = await ask(ws);
    await withWorkspace(ws, async (tx) => {
      await tx.insert(shopCustomers).values({
        workspaceId: ws,
        id: "c1",
        name: "C",
        email: customer.email,
        createdAt: now,
      });
      await tx
        .update(cases)
        .set({ customerId: "c1", fromEmail: customer.email });
    });
    await mailAsk(ws, id, "first", now);
    expect(mailTo(admin)).toHaveLength(1);
    expect(mailTo(customer)).toEqual([]);
  });

  test("a guest's shop gives none and writes no row", async () => {
    const ws = await bareWorkspace();
    const guest = await person(ws, "admin", { guest: true });
    await mailAsk(ws, await ask(ws), "first", now);
    expect(mailTo(guest)).toEqual([]);
    expect(await rowsIn(ws)).toEqual([]);
  });

  test("another shop's ask gives none", async () => {
    const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const admin = await person(ws, "admin");
    await mailAsk(ws, await ask(other), "first", now);
    expect(mailTo(admin)).toEqual([]);
  });
});

describe("the switch", () => {
  /** Everyone in these shops, and whether they want mail. */
  const allIn = async (...shops: string[]) =>
    Object.fromEntries(
      (
        await owner.query(
          "select user_id, ask_mail from auth.member where organization_id = any($1)",
          [shops],
        )
      ).rows.map((r) => [r.user_id, r.ask_mail]),
    );
  /** As the session says it, which may be behind the row. */
  const as = (
    { userId }: { userId: string },
    workspaceId: string,
    role: Role,
  ) => ({
    userId,
    workspaceId,
    role,
  });

  test.each([
    "approver",
    "admin",
  ] as const)("an %s turns their own off and on, and nobody else's", async (role) => {
    const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const one = await person(ws, role);
    await person(ws, role);
    await person(ws, "approver", { off: true });
    await person(other, role);
    const me = as(one, ws, role);
    const before = await allIn(ws, other);
    expect(await wantsMail(me)).toBe(true);

    expect(await setAskMail(me, false)).toBe("ok");
    expect(await allIn(ws, other)).toEqual({ ...before, [one.userId]: false });
    expect(await wantsMail(me)).toBe(false);
    expect((await wanting(ws)).map((p) => p.userId)).not.toContain(one.userId);
    // Pressed in a second tab too.
    expect(await setAskMail(me, false)).toBe("ok");

    expect(await setAskMail(me, true)).toBe("ok");
    expect(await allIn(ws, other)).toEqual(before);
    expect((await wanting(ws)).map((p) => p.userId)).toContain(one.userId);
  });

  test("a viewer and a guest have none, whatever the session still says", async () => {
    const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const viewer = await person(ws, "viewer");
    const guest = await person(ws, "admin", { guest: true });
    const elsewhere = await person(other, "admin");
    const before = await allIn(ws, other);
    for (const who of [
      as(viewer, ws, "viewer"),
      as(viewer, ws, "admin"),
      { ...as(guest, ws, "admin"), guest: true as const },
      as(elsewhere, ws, "admin"),
      as({ userId: randomUUID() }, ws, "admin"),
    ]) {
      expect(await setAskMail(who, false)).toBe("forbidden");
      expect(await wantsMail(who)).toBeNull();
    }
    expect(await allIn(ws, other)).toEqual(before);
  });

  /** Signed in, and the person the action and the page then see. */
  async function signedIn(role: Role, options?: { off: boolean }) {
    const ws = await bareWorkspace();
    const one = await person(ws, role, options);
    asking = await signIn(one.email);
    return { ...one, ws };
  }
  const page = async () =>
    renderToStaticMarkup(await Account()).replaceAll("&#x27;", "'");
  const LABEL = "Mail me when a case waits";
  const NOTE =
    "After five minutes, and once more after a day. At most 20 a day.";

  test.each([
    "approver",
    "admin",
  ] as const)("an %s sees it, as it is", async (role) => {
    const { userId } = await signedIn(role);
    const on = await page();
    expect(on).toMatch(/<h2[^>]*>Email<\/h2>/);
    expect(on).toContain(LABEL);
    expect(on).toContain(`${NOTE}</p>`);
    expect(on).toMatch(/<input[^>]* checked=""/);
    await owner.query(
      "update auth.member set ask_mail = false where user_id = $1",
      [userId],
    );
    expect(await page()).not.toMatch(/<input[^>]* checked=""/);
  });

  test("a viewer does not see it", async () => {
    await signedIn("viewer");
    const shown = await page();
    expect(shown).toContain("Passkeys");
    expect(shown).not.toMatch(/<h2[^>]*>Email<\/h2>|Mail me|<input/);
  });

  test("a press is saved for whoever is signed in, and for nobody else", async () => {
    const { userId, ws } = await signedIn("admin");
    expect(await askMailAction(userId, false)).toBeUndefined();
    expect(await allIn(ws)).toEqual({ [userId]: false });
    // Next.js sends the page again with the reply, and that shows the state.
    expect(refresh).toHaveBeenCalledTimes(1);

    // The screen of someone who has signed out since, in the same browser.
    expect(await askMailAction(randomUUID(), true)).toEqual({
      problem: "You are signed in as someone else now. Reload the page.",
    });
    expect(await askMailAction(userId, "yes")).toEqual({
      problem: "That could not be read. Reload the page and try again.",
    });
    expect(await allIn(ws)).toEqual({ [userId]: false });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("a save that is refused or fails says why", async () => {
    const { userId, ws } = await signedIn("admin");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(authDb, "update").mockImplementationOnce(() => {
      throw new Error("connection lost");
    });
    expect(await askMailAction(userId, false)).toEqual({
      problem: "Something went wrong. Try again.",
    });
    expect(log.mock.calls).toEqual([["ask mail switch: connection lost"]]);

    await owner.query(
      "update auth.member set role = 'viewer' where user_id = $1",
      [userId],
    );
    expect(await askMailAction(userId, false)).toEqual({
      problem: "Only approvers and admins get these mails.",
    });
    expect(await allIn(ws)).toEqual({ [userId]: true });
    expect(refresh).not.toHaveBeenCalled();
  });
});

test("nothing planted in a case gets into its mail, whatever the reason", async () => {
  // The reason itself too: one that nobody knows is not repeated.
  const planted = [...rules, "canary"];
  const sent = await Promise.all(
    planted.map(async (rule) => {
      const ws = await bareWorkspace();
      await owner.query(
        "update auth.organization set name = 'canary' where id = $1",
        [ws],
      );
      const admin = await person(ws, "admin");
      const id = await ask(ws, { rule, words: "canary", orderNumber: 987654 });
      await withWorkspace(ws, async (tx) => {
        await tx.insert(shopCustomers).values({
          workspaceId: ws,
          id: "canary",
          name: "Canary Canary",
          email: "canary@example.com",
          createdAt: now,
        });
        await tx.update(cases).set({ customerId: "canary" });
      });
      await mailAsk(ws, id, "first", now);
      await mailAsk(ws, id, "reminder", now);
      return mailTo(admin);
    }),
  );
  for (const mails of sent) {
    expect(mails).toHaveLength(2);
    expect(JSON.stringify(mails)).not.toMatch(/canary|987654/i);
  }
});

describe("when it is not sent", () => {
  const answered = (ws: string, askId: string) =>
    withWorkspace(ws, (tx) =>
      tx.insert(decisions).values({
        workspaceId: ws,
        askId,
        choice: "decline",
        reason: "No.",
        userId: "u1",
      }),
    );

  test.each([
    { name: "it was answered", change: answered },
    {
      name: "its case no longer waits",
      change: (ws: string) =>
        withWorkspace(ws, (tx) =>
          tx.update(cases).set({ state: "taken_over" }),
        ),
    },
    {
      name: "it was put again",
      change: (ws: string, id: string) =>
        withWorkspace(ws, (tx) =>
          tx.insert(asks).values({
            workspaceId: ws,
            id: `${id}-again`,
            caseId: id,
            rule: "facts_changed",
            question: "?",
            found: [],
            wouldDo: "",
          }),
        ),
    },
    {
      name: "its shop is gone",
      change: (ws: string) =>
        owner.query("delete from auth.organization where id = $1", [ws]),
    },
  ])("$name", async ({ change }) => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const id = await ask(ws);
    await change(ws, id);
    await mailAsk(ws, id, "first", now);
    expect(mailTo(admin)).toEqual([]);
    expect(await rowsIn(ws)).toEqual([]);
  });

  test("it was answered while the mail to the one before went out", async () => {
    const ws = await bareWorkspace();
    const people = [await person(ws, "admin"), await person(ws, "admin")];
    const id = await ask(ws);
    vi.mocked(sendMail).mockImplementationOnce(async (mail) => {
      await answered(ws, id);
      return send(mail);
    });
    await mailAsk(ws, id, "first", now);
    expect(mailTo(...people)).toHaveLength(1);
  });

  test("a person gets 20 in a UTC day, of both kinds together", async () => {
    const ws = await bareWorkspace();
    const [admin, approver] = [
      await person(ws, "admin"),
      await person(ws, "approver"),
    ];
    const ids = await open(ws, Array(12).fill({}));
    const { userId } = admin;
    // 19 of this day, and one of the day before that does not count.
    const before = [
      ...ids.slice(0, 10).map((askId) => ({ askId, kind: "first" as const })),
      ...ids.slice(0, 9).map((askId) => ({ askId, kind: "reminder" as const })),
    ].map((m) => ({ ...m, createdAt: at("2026-12-25T00:00:00Z") }));
    await withWorkspace(ws, (tx) =>
      tx.insert(askMails).values(
        [
          ...before,
          {
            askId: ids[9],
            kind: "reminder" as const,
            createdAt: at("2026-12-24T23:59:59.999Z"),
          },
        ].map((m) => ({ ...m, workspaceId: ws, userId })),
      ),
    );
    const late = at("2026-12-25T23:59:59.999Z");
    await mailAsk(ws, ids[10], "first", late);
    expect(mailTo(admin)).toHaveLength(1);
    await mailAsk(ws, ids[11], "first", late);
    expect(mailTo(admin)).toHaveLength(1);
    // Each person has a count of their own.
    expect(mailTo(approver)).toHaveLength(2);
    await mailAsk(ws, ids[11], "first", at("2026-12-26T00:00:00Z"));
    expect(mailTo(admin)).toHaveLength(2);
    expect(mailTo(approver)).toHaveLength(2);
  });

  test("25 asks at once give a person 20 mails, however slow the sending is", async () => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const [one, two, ...ids] = await open(ws, Array(27).fill({}));
    // The pool runs five at a time, so from none they would meet the limit
    // exactly even if they did not wait for each other.
    await mailAsk(ws, one, "first", now);
    await mailAsk(ws, two, "first", now);
    vi.mocked(sendMail).mockImplementation(async (mail) => {
      await wait(2000);
      return send(mail);
    });
    await Promise.all(ids.map((id) => mailAsk(ws, id, "first", now)));
    expect(keysOf(mailTo(admin))).toHaveLength(20);
    expect(await rowsIn(ws)).toHaveLength(20);
  });

  test("a mail that got no answer in time counts among the 20", async () => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const ids = await open(ws, Array(21).fill({}));
    await withWorkspace(ws, (tx) =>
      tx.insert(askMails).values(
        ids.slice(0, 19).map((askId) => ({
          workspaceId: ws,
          askId,
          userId: admin.userId,
          kind: "first" as const,
          createdAt: now,
        })),
      ),
    );
    vi.mocked(sendMail).mockRejectedValueOnce(new Error("no answer"));
    await expect(mailAsk(ws, ids[19], "first", now)).rejects.toThrow();
    await mailAsk(ws, ids[20], "first", now);
    expect(mailTo(admin)).toEqual([]);
    // Its own place is kept: a repeat needs no other.
    await mailAsk(ws, ids[19], "first", now);
    expect(mailTo(admin)).toHaveLength(1);
  });
});

describe("when sending goes wrong", () => {
  test("sending that hangs for five people holds nobody else up", async () => {
    let answer = () => {};
    const answered = new Promise<void>((done) => {
      answer = done;
    });
    vi.mocked(sendMail).mockImplementation(() => answered);
    const ws = await bareWorkspace();
    const mails = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const ws = await bareWorkspace();
        await person(ws, "admin");
        return { ws, id: await ask(ws) };
      }),
    );
    const sending = Promise.allSettled(
      mails.map(({ ws, id }) => mailAsk(ws, id, "first", now)),
    );
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(5), 10_000);
    const other = withWorkspace(ws, (tx) => tx.$count(cases));
    const first = await Promise.race([
      other,
      wait(3000).then(() => "still waiting"),
    ]);
    answer();
    await Promise.allSettled([sending, other]);
    expect(first).toBe(0);
  });

  test("two calls at once use one key, and Resend delivers that once", async () => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const id = await ask(ws);
    await Promise.all([1, 2, 3].map(() => mailAsk(ws, id, "first", now)));
    expect(keysOf(mailTo(admin))).toHaveLength(1);
    expect(await rowsIn(ws)).toHaveLength(1);
  });

  /** A place that was taken for a mail, by a call that got no further. */
  const taken = (ws: string, askId: string, userId: string, createdAt = now) =>
    withWorkspace(ws, (tx) =>
      tx
        .insert(askMails)
        .values({ workspaceId: ws, askId, userId, kind: "first", createdAt }),
    );

  test("after a crash before the sending, the next call sends", async () => {
    const ws = await bareWorkspace();
    const { userId, email } = await person(ws, "admin");
    const id = await ask(ws);
    await taken(ws, id, userId);
    await mailAsk(ws, id, "first", now);
    await mailAsk(ws, id, "first", now);
    expect(mailTo({ email })).toHaveLength(1);
    expect((await rowsIn(ws))[0].done_at).not.toBeNull();
  });

  test("after a crash behind the sending, the repeat has the same key and body", async () => {
    const ws = await bareWorkspace();
    const admin = await person(ws, "admin");
    const id = await ask(ws);
    await mailAsk(ws, id, "first", now);
    await owner.query(
      "update ask_mails set done_at = null where workspace_id = $1",
      [ws],
    );
    await mailAsk(ws, id, "first", new Date(+now + 60_000));
    const [one, two, ...more] = mailTo(admin);
    expect(more).toEqual([]);
    expect(one.key).toBe(`ask-mail/${id}/${admin.userId}/first`);
    expect(two).toEqual(one);
  });

  test("a repeat stops an hour before Resend forgets the key", async () => {
    const ws = await bareWorkspace();
    const { userId, email } = await person(ws, "admin");
    const [old, recent] = await open(ws, [{}, {}]);
    const ago = (minutes: number) => new Date(+now - minutes * 60_000);
    await taken(ws, old, userId, ago(23 * 60 + 1));
    await taken(ws, recent, userId, ago(23 * 60 - 1));
    await mailAsk(ws, old, "first", now);
    await mailAsk(ws, recent, "first", now);
    expect(mailTo({ email }).map((m) => m.key)).toEqual([
      `ask-mail/${recent}/${userId}/first`,
    ]);
  });

  test("one person's mail fails: the other's goes out, and only the first is tried again", async () => {
    const ws = await bareWorkspace();
    const people = [await person(ws, "admin"), await person(ws, "admin")];
    const id = await ask(ws);
    vi.mocked(sendMail).mockRejectedValueOnce(new Error("no answer"));
    await expect(mailAsk(ws, id, "first", now)).rejects.toThrow("no answer");
    expect(mailTo(...people)).toHaveLength(1);
    expect((await rowsIn(ws)).filter((r) => r.done_at)).toHaveLength(1);
    await mailAsk(ws, id, "first", now);
    expect(
      mailTo(...people)
        .map((m) => m.to)
        .sort(),
    ).toEqual(people.map((p) => p.email).sort());
  });

  test("a refused mail is logged without its address, and is not asked for again", async () => {
    const ws = await bareWorkspace();
    const people = [await person(ws, "admin"), await person(ws, "admin")];
    const id = await ask(ws);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(sendMail).mockRejectedValueOnce(
      new MailRefused("validation_error"),
    );
    await mailAsk(ws, id, "first", now);
    await mailAsk(ws, id, "first", now);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(mailTo(...people)).toHaveLength(1);
    expect(log.mock.calls).toEqual([
      ["ask mail: mail was not accepted: validation_error"],
    ]);
  });
});
