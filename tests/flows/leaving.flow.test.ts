import { randomUUID } from "node:crypto";
import { waitForSleep } from "@workflow/vitest";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
  deleteRuns,
  getHookByToken,
  getRun,
  type Run,
  start,
} from "workflow/api";
import { getWorld } from "workflow/runtime";
import { openCase } from "@/agent/cases";
import { makeKey } from "@/api/keys";
import { openTicket } from "@/api/tickets";
import { POST as sendTicket } from "@/app/api/v1/tickets/route";
import { type Member, requireMember } from "@/auth/guard";
import { auth } from "@/auth/server";
import { BillingDown, billing } from "@/billing/razorpay";
import { authTransaction, withWorkspace } from "@/db/client";
import { asks, cases } from "@/db/schema";
import { caseFlow } from "@/flows/case";
import { startCase, startSampleCase } from "@/flows/start";
import { finishClosing, finishFlow, leave, sweep } from "@/leaving/close";
import { env } from "@/lib/env";
import { seedAnswer } from "../../evals/fixture";
import { lateYes } from "../helpers/answers";
import {
  createWorkspace,
  newEmail,
  person,
  requestLink,
  signIn,
} from "../helpers/auth";
import { bareWorkspace, owner } from "../helpers/db";
import { liveKeys } from "../helpers/live-keys";
import { savePolicy } from "../helpers/shop";

// Each works as it is, until a test makes one call of it fail.
vi.mock("workflow/api", async (real) => {
  const it = await real<typeof import("workflow/api")>();
  return { ...it, start: vi.fn(it.start), deleteRuns: vi.fn(it.deleteRuns) };
});
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, authTransaction: vi.fn(it.authTransaction) };
});
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const until = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 100 });
const ended = (run: Run<unknown>) =>
  until(async () => expect(await run.status).toBe("completed"));

/** Someone who signed up with this address, and the workspace they made. */
async function signedUp(email = newEmail()) {
  const { headers } = await createWorkspace(await signIn(email), "Tarn");
  return { email, headers, member: await requireMember(headers) };
}
/** A sample that stops at a person, and its run. */
async function asked(member: Member) {
  const made = await startSampleCase(member, "asks");
  if (made === "full") throw new Error("the shop is full");
  const { caseId } = made;
  const { askId, runId } = await until(async () => {
    const [found] = await withWorkspace(member.workspaceId, (tx) =>
      tx
        .select({ askId: asks.id, runId: cases.runId })
        .from(asks)
        .innerJoin(cases, eq(cases.id, asks.caseId))
        .where(eq(asks.caseId, caseId)),
    );
    expect(found?.runId).toEqual(expect.any(String));
    return found;
  });
  return { caseId, askId, run: getRun<string>(runId as string) };
}

type Column = { name: string; col: string };
/** The tables of the app in which any column holds one of these texts. */
async function holding(...texts: string[]) {
  const { rows: columns } = await owner.query<Column>(
    `select format('%I.%I', table_schema, table_name) as name,
       format('%I', column_name) as col
     from information_schema.columns where table_schema in ('public', 'auth')`,
  );
  const { rows } = await owner.query<{ name: string }>(
    columns
      .map(
        ({ name, col }) =>
          `select '${name}' as name from ${name}, unnest($1::text[]) as t
           where position(lower(t) in lower(${col}::text)) > 0`,
      )
      .join(" union "),
    [texts],
  );
  return rows.map((r) => r.name).sort();
}

/** The last run of a deletion that was started: the one that finishes it. */
async function finishing() {
  const i = vi
    .mocked(start)
    .mock.calls.findLastIndex(([flow]) => (flow as unknown) === finishFlow);
  if (i < 0) throw new Error("nothing was started to finish it");
  const [, [id]] = vi.mocked(start).mock.calls[i] as unknown as [
    unknown,
    [string],
  ];
  return {
    id,
    run: (await vi.mocked(start).mock.results[i].value) as Run<void>,
  };
}
/** The minute is over, and the rest is done. */
async function finished() {
  const { run } = await finishing();
  await run.wakeUp({ correlationIds: [await waitForSleep(run)] });
  await ended(run);
}
const inputOf = async ({ runId }: Run<unknown>) =>
  (await (await getWorld()).runs.get(runId)).input;
const isWaiting = async (blocked: number) => {
  const { rowCount } = await owner.query(
    "select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
    [blocked],
  );
  expect(rowCount).toBeGreaterThan(0);
};
/** A transaction of someone else's, open until it is let go. */
async function holds(query: string, values: unknown[]) {
  const client = await owner.connect();
  await client.query("begin");
  await client.query(query, values);
  const { rows } = await client.query("select pg_backend_pid() as pid");
  let held = true;
  const letGo = async () => {
    if (!held) return;
    held = false;
    await client.query("commit");
    client.release();
  };
  onTestFinished(letGo);
  return { pid: rows[0].pid as number, letGo };
}

const subscriptionId = () => `sub_${randomUUID().replaceAll("-", "")}`;
const SUBSCRIBE = `insert into auth.subscription (id, organization_id, status, url)
  values ($1, $2, $3, 'https://rzp.io/rzp/MadeUp')`;
/** A subscription of this shop, by our own row. */
async function subscribed(workspaceId: string, status: string) {
  const id = subscriptionId();
  await owner.query(SUBSCRIBE, [id, workspaceId, status]);
  return id;
}

/** A shop with something in every table, and more than one person. */
async function lived() {
  const { email, headers, member } = await signedUp();
  const { userId, workspaceId } = member;
  const second = await person(workspaceId, "admin");
  await owner.query(
    `insert into auth.session (id, token, user_id, expires_at, active_organization_id)
     values ($1, $1, $2, now() + interval '1 day', $3)`,
    [randomUUID(), second.userId, workspaceId],
  );
  await withWorkspace(workspaceId, async (tx) => {
    for (const state of [
      "working",
      "waiting",
      "executing",
      "closed",
      "in_doubt",
      "taken_over",
    ] as const) {
      const id = await openCase(tx, {
        fromEmail: "kim@example.com",
        subject: "Torn hat",
        message: "It came torn.",
      });
      await tx.update(cases).set({ state }).where(eq(cases.id, id));
      await tx.insert(asks).values({
        workspaceId,
        id: `ask_${id}`,
        caseId: id,
        rule: "broken",
        question: "What now?",
        found: [],
        wouldDo: "",
      });
      await tx.execute(
        sql`insert into decisions (workspace_id, ask_id, choice, user_id)
            values (${workspaceId}, ${`ask_${id}`}, 'take_over', ${userId})`,
      );
      for (const to of [userId, second.userId])
        await tx.execute(
          sql`insert into ask_mails (workspace_id, ask_id, user_id, kind)
              values (${workspaceId}, ${`ask_${id}`}, ${to}, 'first')`,
        );
    }
    await seedAnswer(tx, lateYes, new Date());
    await tx.execute(
      sql`insert into limits (workspace_id, version, "values", author)
          values (${workspaceId}, 1, '{}', ${userId})`,
    );
    await tx.execute(
      sql`insert into workspace_settings (workspace_id, paused_by)
          values (${workspaceId}, ${userId})`,
    );
    await savePolicy(tx, 2, {});
  });
  await makeKey(member, "Till");
  await subscribed(workspaceId, "cancelled");
  await owner.query(
    `insert into auth.passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up)
     values ($1, 'k', $2, $1, 0, 'singleDevice', false)`,
    [randomUUID(), userId],
  );
  // A link asked for and never opened, typed in capitals the second time.
  await requestLink(email);
  await requestLink(email.toUpperCase()).catch(() => {});
  // A passkey that was begun and never added.
  await auth.api.generatePasskeyRegistrationOptions({ headers });
  return { email, headers, member, second };
}

describe("leaving", () => {
  test("an admin's workspace: nothing holds them, it or their address", async () => {
    const { email, headers, member, second } = await lived();
    // The same address with something before it, and another shop's people.
    const near = `a${email}`;
    await requestLink(near);
    const other = await signedUp();
    const invited = (to: string) =>
      owner.query(
        `insert into auth.invitation (id, organization_id, email, role, expires_at, inviter_id)
         values ($1, $2, $3, 'viewer', now(), $4)`,
        [randomUUID(), other.member.workspaceId, to, other.member.userId],
      );
    await invited(email.toUpperCase());
    await invited(near);
    // Whom the site itself lets in.
    await owner.query("insert into auth.invite (email) values ($1), ($2)", [
      email,
      near,
    ]);
    const theirs = [member.userId, member.workspaceId, email];
    expect(await holding(...theirs)).toEqual(
      expect.arrayContaining([
        "auth.api_key",
        "auth.invitation",
        "auth.invite",
        "auth.member",
        "auth.organization",
        "auth.passkey",
        "auth.session",
        "auth.subscription",
        'auth."user"',
        "auth.verification",
        "public.answers",
        "public.ask_mails",
        "public.asks",
        "public.cases",
        "public.decisions",
        "public.limits",
        "public.policy_versions",
        "public.shop_orders",
        "public.workspace_settings",
      ]),
    );
    const before = await holding(
      other.member.userId,
      other.member.workspaceId,
      other.email,
    );

    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    await finished();
    expect(
      await holding(other.member.userId, other.member.workspaceId, other.email),
    ).toEqual(before);
    // The address after another letter is somebody else's.
    for (const [table, column] of [
      ["invitation", "email"],
      ["invite", "email"],
      ["verification", "value"],
    ]) {
      const { rowCount } = await owner.query(
        `delete from auth.${table} where position($1 in ${column}) > 0`,
        [near],
      );
      expect(rowCount).toBe(1);
    }
    expect(await holding(...theirs)).toEqual([]);
    await expect(requireMember(headers)).rejects.toThrow("signed_out");

    // The second admin keeps their account, and has no workspace.
    expect(await holding(second.userId)).toEqual([
      'auth."user"',
      "auth.session",
    ]);
    expect(await requireMember(other.headers)).toEqual(other.member);
  });

  test.for([
    "approver",
    "viewer",
  ] as const)("%s: forbidden, and nothing is deleted", async (role) => {
    const { member } = await signedUp();
    const { userId, email } = await person(member.workspaceId, role);
    await requestLink(email);
    const all = [userId, email, member.workspaceId, member.userId];
    const before = await holding(...all);
    expect(await leave(userId, member.workspaceId)).toBe("forbidden");
    expect(await holding(...all)).toEqual(before);
    expect(start).not.toHaveBeenCalled();
    const { rows } = await owner.query(
      "select role from auth.member where user_id = $1",
      [userId],
    );
    expect(rows).toEqual([{ role }]);
  });

  test("someone without a workspace is deleted alone, and nothing is left to do", async () => {
    const email = newEmail();
    const headers = await signIn(email);
    const session = await auth.api.getSession({ headers });
    const userId = session?.user.id as string;
    await requestLink(email);
    expect(await leave(userId, null)).toBe("left");
    expect(await holding(userId, email)).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    // And nobody at all is gone already, whatever they were shown.
    expect(await leave(userId, null)).toBe("left");
    expect(await leave(userId, "ws_once")).toBe("left");
  });

  test("not the workspace they were shown: changed, and nothing is deleted", async () => {
    const { member } = await signedUp();
    const other = await signedUp();
    const { userId, email } = await person(other.member.workspaceId, "viewer");
    const alone = await signIn(newEmail());
    const session = await auth.api.getSession({ headers: alone });
    const without = session?.user.id as string;
    const all = [
      ...[member.userId, member.workspaceId, userId, email, without],
      ...[other.member.userId, other.member.workspaceId],
    ];
    const rows = async () =>
      (
        await owner.query(
          `select (select count(*) from auth."user" where id = any($1)) as people,
             (select count(*) from auth.organization where id = any($1)) as shops,
             (select count(*) from auth.member where user_id = any($1)) as members,
             (select count(*) from auth.session where user_id = any($1)) as sessions`,
          [all],
        )
      ).rows[0];
    const before = await rows();
    expect(before).toEqual({
      people: "4",
      shops: "2",
      members: "3",
      sessions: "3",
    });
    for (const [who, shown] of [
      // They were in another one by then, as an admin and as a viewer.
      [member.userId, other.member.workspaceId],
      [userId, member.workspaceId],
      // They had none when they were asked, and have one now.
      [member.userId, null],
      // It was there, and is not any more.
      [without, member.workspaceId],
    ] as const)
      expect(await leave(who, shown)).toBe("changed");
    expect(await rows()).toEqual(before);
    expect(start).not.toHaveBeenCalled();
  });

  test("two calls at once: they left, both times", async () => {
    const { member, email } = await signedUp();
    await openIn(member);
    expect(
      await Promise.all([
        leave(member.userId, member.workspaceId),
        leave(member.userId, member.workspaceId),
      ]),
    ).toEqual(["left", "left"]);
    // One of them wrote down what is left, and one run does it.
    expect(vi.mocked(start)).toHaveBeenCalledTimes(1);
    await finished();
    expect(await holding(member.userId, member.workspaceId, email)).toEqual([]);
  });

  test("two admins at once: one left with the workspace, and the other is told", async () => {
    const { member, email } = await signedUp();
    const second = await person(member.workspaceId, "admin");
    await openIn(member);
    const both = await Promise.all([
      leave(member.userId, member.workspaceId),
      leave(second.userId, member.workspaceId),
    ]);
    expect(both.toSorted()).toEqual(["changed", "left"]);
    expect(vi.mocked(start)).toHaveBeenCalledTimes(1);
    await finished();
    // The other keeps their account, until they say so once more.
    const still = both[0] === "changed" ? member.userId : second.userId;
    expect(await holding(member.workspaceId)).toEqual([]);
    expect(await holding(still)).toContain('auth."user"');
    expect(await leave(still, null)).toBe("left");
    expect(
      await holding(
        member.userId,
        member.workspaceId,
        email,
        second.userId,
        second.email,
      ),
    ).toEqual([]);
  });

  test("made a workspace at that very moment: they never saw it go, so both stay", async () => {
    const headers = await signIn(newEmail());
    const session = await auth.api.getSession({ headers });
    const userId = session?.user.id as string;
    const shop = await bareWorkspace();
    const joining = await holds(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       values ($2, $1, $2, 'admin', now())`,
      [shop, userId],
    );
    const leaving = leave(userId, null);
    await until(() => isWaiting(joining.pid)).finally(joining.letGo);
    expect(await leaving).toBe("changed");
    expect(await holding(userId, shop)).toEqual(
      expect.arrayContaining([
        'auth."user"',
        "auth.member",
        "auth.organization",
      ]),
    );
  });

  test("made a viewer while the workspace was waited for: forbidden", async () => {
    const { member } = await signedUp();
    const demoting = await holds(
      "update auth.member set role = 'viewer' where user_id = $1",
      [member.userId],
    );
    const leaving = leave(member.userId, member.workspaceId);
    await until(() => isWaiting(demoting.pid)).finally(demoting.letGo);
    expect(await leaving).toBe("forbidden");
    expect(await holding(member.workspaceId)).toContain("auth.organization");
  });

  test("Postgres stops it for a deadlock: it is tried once more", async () => {
    const { member, email } = await signedUp();
    const deadlock = () =>
      Object.assign(new Error("Failed query"), {
        cause: Object.assign(new Error("deadlock detected"), { code: "40P01" }),
      });
    vi.mocked(authTransaction).mockRejectedValueOnce(deadlock());
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(await holding(member.userId, member.workspaceId, email)).toEqual([]);

    // Once, and no other failure at all.
    const other = await signedUp();
    vi.mocked(authTransaction).mockClear();
    vi.mocked(authTransaction)
      .mockRejectedValueOnce(deadlock())
      .mockRejectedValueOnce(deadlock());
    await expect(
      leave(other.member.userId, other.member.workspaceId),
    ).rejects.toThrow("deadlock");
    vi.mocked(authTransaction).mockRejectedValueOnce(new Error("lost"));
    await expect(
      leave(other.member.userId, other.member.workspaceId),
    ).rejects.toThrow("lost");
    expect(authTransaction).toHaveBeenCalledTimes(3);
    expect(await requireMember(other.headers)).toEqual(other.member);
  });

  test("a ticket sent at that moment ends as an error, and never as a case without a shop", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, email } = await signedUp();
    const { workspaceId } = member;
    const made = await makeKey(member, "Till");
    if (typeof made === "string") throw new Error(made);
    // Deleting the shop waits for this row, with the shop's own already held.
    const answering = await holds(
      "select 1 from shop_orders where workspace_id = $1 limit 1 for update",
      [workspaceId],
    );
    const leaving = leave(member.userId, member.workspaceId);
    const ticket = {
      from: "kim@example.com",
      subject: "Hat",
      message: "Torn.",
    };
    const sent = () =>
      sendTicket(
        new Request(`${env.BETTER_AUTH_URL}/api/v1/tickets`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${made.key}`,
            "content-type": "application/json",
            "idempotency-key": "k1",
          },
          body: JSON.stringify(ticket),
        }),
        { params: Promise.resolve({}) },
      );
    let during: Promise<Response>;
    // Past its key already when the deleting began.
    let past: Promise<unknown>;
    try {
      await until(() => isWaiting(answering.pid));
      during = sent();
      past = openTicket({ workspaceId, guest: false }, ticket, "k2").catch(
        (e) => e,
      );
      await new Promise((later) => setTimeout(later, 500));
    } finally {
      await answering.letGo();
    }
    expect(await leaving).toBe("left");
    expect(["bad_key", "internal"]).toContain(
      (await (await during).json()).error,
    );
    expect(await past).toBeInstanceOf(Error);
    expect((await (await sent()).json()).error).toBe("bad_key");
    expect(await holding(workspaceId, member.userId, email)).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });
});

/** A case as a row alone. */
const openIn = (member: Member) =>
  withWorkspace(member.workspaceId, (tx) =>
    openCase(tx, {
      fromEmail: "kim@example.com",
      subject: "Torn hat",
      message: "It came torn.",
    }),
  );

/** What a deletion left to do, as it is written down. */
async function note(hooks: string[], runIds: string[], subscription?: string) {
  const id = randomUUID();
  await owner.query(
    "insert into auth.closing (id, hooks, run_ids, subscription_id) values ($1, $2, $3, $4)",
    [id, JSON.stringify(hooks), JSON.stringify(runIds), subscription],
  );
  return id;
}
const unknown = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `wrun_01ARZ3NDEKTSV4RRFF${String(i).padStart(8, "0")}`,
  );

describe("the subscription of a deleted workspace", () => {
  /** Razorpay, which cancels whatever it is asked to, unless it is down. */
  function razorpay() {
    const it = {
      down: false,
      says: "cancelled",
      cancelled: [] as string[],
    };
    vi.spyOn(billing, "cancel").mockImplementation(async (id, when) => {
      if (it.down) throw new BillingDown("Razorpay did not answer");
      it.cancelled.push(`${id} ${when}`);
      return {
        id,
        status: it.says,
        currentEnd: null,
        url: "",
        paise: null,
      };
    });
    return it;
  }
  const noted = async (id: string) =>
    (
      await owner.query(
        "select subscription_id from auth.closing where id = $1",
        [id],
      )
    ).rows.map((r) => r.subscription_id);

  test("Razorpay does not answer: the workspace is gone, the note stays, and the next try cancels it", async () => {
    const { member, email } = await signedUp();
    // There is no case, so this is all that is left to do.
    const subscription = await subscribed(member.workspaceId, "active");
    const it = razorpay();
    it.down = true;
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(await holding(member.userId, member.workspaceId, email)).toEqual([]);
    expect(it.cancelled).toEqual([]);
    const { id } = await finishing();
    for (let tries = 0; tries < 2; tries++) {
      await expect(finishClosing(id)).rejects.toThrow("did not answer");
      expect(await noted(id)).toEqual([subscription]);
    }
    it.down = false;
    await finishClosing(id);
    expect(it.cancelled).toEqual([`${subscription} now`]);
    expect(await holding(id, subscription)).toEqual([]);
    // Safe to repeat.
    await finishClosing(id);
    expect(it.cancelled).toHaveLength(1);
  });

  test.each([
    ["created", true],
    ["authenticated", true],
    ["active", true],
    ["pending", true],
    ["halted", true],
    ["paused", true],
    ["a word we do not know", true],
    ["cancelled", false],
    ["completed", false],
    ["expired", false],
  ])("one that is %s: written down is %s", async (status, written) => {
    const { member } = await signedUp();
    const other = await signedUp();
    const theirs = await subscribed(other.member.workspaceId, "active");
    // An earlier one that ended never hides the one that goes on.
    await subscribed(member.workspaceId, "cancelled");
    const subscription = await subscribed(member.workspaceId, status);
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    if (written)
      expect(await noted((await finishing()).id)).toEqual([subscription]);
    else expect(start).not.toHaveBeenCalled();
    expect(await holding(theirs)).toEqual(["auth.subscription"]);
  });

  test("a link that was given at that very moment is not missed", async () => {
    const { member } = await signedUp();
    const subscription = subscriptionId();
    const giving = await holds(SUBSCRIBE, [
      subscription,
      member.workspaceId,
      "created",
    ]);
    const leaving = leave(member.userId, member.workspaceId);
    await until(() => isWaiting(giving.pid)).finally(giving.letGo);
    expect(await leaving).toBe("left");
    expect(await noted((await finishing()).id)).toEqual([subscription]);
  });

  test("Razorpay answers, and it goes on: the note stays until it has ended", async () => {
    const it = razorpay();
    const subscription = subscriptionId();
    const id = await note([], [], subscription);
    for (const says of ["halted", "active", "a word we do not know"]) {
      it.says = says;
      await expect(finishClosing(id)).rejects.toThrow("did not end");
      expect(await noted(id)).toEqual([subscription]);
    }
    it.says = "completed";
    await finishClosing(id);
    expect(await holding(id)).toEqual([]);
  });

  test("Razorpay is down: the runs are erased all the same", async () => {
    razorpay().down = true;
    const id = await note([], unknown(1), subscriptionId());
    await expect(finishClosing(id)).rejects.toThrow("did not answer");
    expect(deleteRuns).toHaveBeenCalledWith(unknown(1));
    expect(await holding(id)).toEqual(["auth.closing"]);
  });

  test("the runs cannot be erased: it is cancelled all the same", async () => {
    const it = razorpay();
    const subscription = subscriptionId();
    const id = await note([], unknown(1), subscription);
    vi.mocked(deleteRuns).mockRejectedValue(new Error("the host is down"));
    await expect(finishClosing(id)).rejects.toThrow("the host is down");
    expect(it.cancelled).toEqual([`${subscription} now`]);
    expect(await holding(id)).toEqual(["auth.closing"]);
  });

  test("two at once: both are done, and nothing is left", async () => {
    const it = razorpay();
    const subscription = subscriptionId();
    const id = await note([], [], subscription);
    await Promise.all([finishClosing(id), finishClosing(id)]);
    expect(new Set(it.cancelled)).toEqual(new Set([`${subscription} now`]));
    expect(await holding(id)).toEqual([]);
  });

  test("a note from before subscriptions were written down asks nobody", async () => {
    const it = razorpay();
    it.down = true;
    const id = randomUUID();
    // As the code before this one writes it, for a minute after the migration.
    await owner.query(
      "insert into auth.closing (id, hooks, run_ids) values ($1, '[]', '[]')",
      [id],
    );
    await finishClosing(id);
    expect(await holding(id)).toEqual([]);
  });
});

describe("the subscription of a deleted workspace, made with the other kind of keys", () => {
  /** Whoever asks Razorpay about one is told no, for ever. */
  function razorpay() {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cancel = vi
      .spyOn(billing, "cancel")
      .mockImplementation(async (id) => ({
        id,
        status: "cancelled",
        currentEnd: null,
        url: "",
        paise: null,
      }));
    return { cancel, logged: () => log.mock.calls.flat() };
  }
  /** Made with live keys. The code before them writes nothing of it. */
  const subscribedLive = async (workspaceId: string) => {
    const id = subscriptionId();
    await owner.query(
      `insert into auth.subscription (id, organization_id, status, url, live)
       values ($1, $2, 'active', 'https://rzp.io/rzp/MadeUp', true)`,
      [id, workspaceId],
    );
    return id;
  };
  const noted = async (id: string) =>
    (
      await owner.query(
        "select subscription_id, subscription_live from auth.closing where id = $1",
        [id],
      )
    ).rows;
  const OF_TEST =
    "finishing a deletion: a subscription of the test was not cancelled, and nobody pays for it";

  test("one of each: the live one is cancelled, and the one of the test is left with a line in the log", async () => {
    const it = razorpay();
    const { member } = await signedUp();
    const ofTest = await subscribed(member.workspaceId, "active");
    const paid = await subscribedLive(member.workspaceId);
    liveKeys();
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    const { id } = await finishing();
    expect(await noted(id)).toEqual([
      { subscription_id: paid, subscription_live: true },
    ]);
    expect(it.logged()).toEqual([OF_TEST]);
    await finishClosing(id);
    expect(it.cancel.mock.calls).toEqual([[paid, "now"]]);
    expect(await holding(id, paid, ofTest, member.workspaceId)).toEqual([]);
    expect(it.logged()).toEqual([OF_TEST]);
  });

  test("one of the test alone: nothing is left to do, and Razorpay is not asked", async () => {
    const it = razorpay();
    const { member } = await signedUp();
    const ofTest = await subscribed(member.workspaceId, "active");
    liveKeys();
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(start).not.toHaveBeenCalled();
    expect(await holding(ofTest, member.workspaceId)).toEqual([]);
    expect(it.cancel).not.toHaveBeenCalled();
    expect(it.logged()).toEqual([OF_TEST]);
  });

  test("one that has ended is not spoken of", async () => {
    const it = razorpay();
    const { member } = await signedUp();
    await subscribed(member.workspaceId, "cancelled");
    liveKeys();
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(it.logged()).toEqual([]);
  });

  test("a deletion from before the change is finished after it: its runs go, and the subscription is dropped with one line", async () => {
    const it = razorpay();
    // As the code before live keys writes it.
    const id = await note([], unknown(1), subscriptionId());
    liveKeys();
    // The host is away once: all of it stays, and nothing is said yet.
    vi.mocked(deleteRuns).mockRejectedValueOnce(new Error("the host is down"));
    await expect(finishClosing(id)).rejects.toThrow("the host is down");
    expect(await noted(id)).toHaveLength(1);
    expect(it.logged()).toEqual([]);
    await finishClosing(id);
    await finishClosing(id);
    expect(deleteRuns).toHaveBeenCalledWith(unknown(1));
    expect(await noted(id)).toEqual([]);
    expect(it.cancel).not.toHaveBeenCalled();
    expect(it.logged()).toEqual([OF_TEST]);
  });

  test("the sweep, which the daily run calls too, finishes one as well", async () => {
    const it = razorpay();
    const id = await note([], [], subscriptionId());
    await owner.query(
      "update auth.closing set tried_at = '2020-01-01' where id = $1",
      [id],
    );
    liveKeys();
    const failed = new Set<string>();
    await sweep(new Date(), failed);
    expect(failed).not.toContain(id);
    expect(await noted(id)).toEqual([]);
    expect(it.cancel).not.toHaveBeenCalled();
  });

  test("one of each where payments are a test again: the live one is written down and kept, and the other is left", async () => {
    const it = razorpay();
    const { member } = await signedUp();
    const ofTest = await subscribed(member.workspaceId, "active");
    const paid = await subscribedLive(member.workspaceId);
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(it.logged()).toEqual([OF_TEST]);
    const { id } = await finishing();
    const note = [{ subscription_id: paid, subscription_live: true }];
    expect(await noted(id)).toEqual(note);
    await expect(finishClosing(id)).rejects.toThrow(
      /^a live subscription waits for the live keys to be cancelled$/,
    );
    expect(await noted(id)).toEqual(note);
    expect(it.cancel).not.toHaveBeenCalled();
    liveKeys();
    await finishClosing(id);
    expect(it.cancel.mock.calls).toEqual([[paid, "now"]]);
    expect(await holding(id, paid, ofTest, member.workspaceId)).toEqual([]);
  });
});

describe("the runs of a deleted workspace", () => {
  test("they end as gone, and a minute later what they stored is deleted", async () => {
    const { member } = await signedUp();
    const { workspaceId: ws } = member;
    const other = await asked((await signedUp()).member);
    const waiting = [await asked(member), await asked(member)];
    // From before runs were written down: only its ask names it.
    const oldCase = await openIn(member);
    const old = await start(caseFlow, [ws, oldCase]);
    // Just started, and not written down yet.
    const newCase = await openIn(member);
    const { runId } = await startCase(ws, newCase);
    const unwritten = getRun<string>(runId);
    await until(async () =>
      expect(await withWorkspace(ws, (tx) => tx.$count(asks))).toBe(4),
    );
    await owner.query("update cases set run_id = null where id = $1", [
      newCase,
    ]);
    // Its row says it is over, so nothing wakes it.
    const stuck = await asked(member);
    await owner.query("update cases set state = 'closed' where id = $1", [
      stuck.caseId,
    ]);

    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    const runs = [...waiting.map((w) => w.run), unwritten];
    for (const run of [...runs, old])
      expect(await run.returnValue).toBe("gone");
    expect(await stuck.run.status).toBe("running");
    for (const run of runs) expect(await inputOf(run)).toBeDefined();

    const { id, run: finish } = await finishing();
    await finished();
    for (const run of runs) expect(await inputOf(run)).toBeUndefined();
    expect(await stuck.run.status).toBe("cancelled");
    expect(await inputOf(stuck.run)).toBeUndefined();
    // Its own data goes too, and nothing is left written down.
    expect(await inputOf(finish)).toBeUndefined();
    expect(await holding(id)).toEqual([]);
    // Another shop's run was not touched.
    expect(await other.run.status).toBe("running");
    expect(await inputOf(other.run)).toBeDefined();
    // The host keeps the token, which is the case's id and nothing else.
    const kept = await getHookByToken(`case:${newCase}`);
    expect(kept.runId).toBe(runId);
    expect(await kept.metadata).toBeUndefined();
  });

  test("they are deleted 100 at a time", async () => {
    const id = await note([], unknown(250));
    await finishClosing(id);
    expect(vi.mocked(deleteRuns).mock.calls.map(([ids]) => ids.length)).toEqual(
      [100, 100, 50],
    );
    expect(await holding(id)).toEqual([]);
    // Safe to repeat.
    await finishClosing(id);
    expect(deleteRuns).toHaveBeenCalledTimes(3);
  });

  test("some cannot be deleted now: the others are, and it stays written down", async () => {
    const id = await note([], unknown(150));
    vi.mocked(deleteRuns).mockImplementation(async (ids) => ({
      summary: {} as never,
      results: ids.map((runId) =>
        runId === unknown(1)[0]
          ? { runId, outcome: "failed", code: "busy", retryable: true }
          : { runId, outcome: "deleted" },
      ),
    }));
    await expect(finishClosing(id)).rejects.toThrow("1 run");
    // Asked once more for the one alone, and for the second hundred all the same.
    expect(vi.mocked(deleteRuns).mock.calls.map(([ids]) => ids.length)).toEqual(
      [100, 1, 50],
    );
    expect(await holding(id)).toEqual(["auth.closing"]);
    vi.mocked(deleteRuns).mockReset();
    await finishClosing(id);
    expect(await holding(id)).toEqual([]);
  });

  test("in the durable run, too, one run and one lookup that fail hold up no other, and the host's wait counts", async () => {
    const all = unknown(250);
    const world = await getWorld();
    // The steps have their own copy of the SDK's calls, but the same host.
    const really = world.runs.deleteDataMany?.bind(world.runs);
    if (!really) throw new Error("this host deletes nothing");
    let stuck = true;
    const asked: { first: string; size: number; at: number }[] = [];
    vi.spyOn(world.runs, "deleteDataMany").mockImplementation(async (r) => {
      asked.push({ first: r.runIds[0], size: r.runIds.length, at: Date.now() });
      const { summary, results } = await really(r);
      return {
        summary,
        results: results.map((one) =>
          stuck && one.runId === all[0]
            ? {
                runId: all[0],
                outcome: "failed",
                code: "busy",
                retryable: true,
              }
            : one,
        ),
      };
    });
    const lookUp = world.hooks.getByToken.bind(world.hooks);
    vi.spyOn(world.hooks, "getByToken").mockImplementation(async (token) => {
      if (stuck && token === "case:lost") throw new Error("connection lost");
      return lookUp(token);
    });
    const id = await note(["case:lost"], all);
    const run = await start(finishFlow, [id]);
    await run.wakeUp({ correlationIds: [await waitForSleep(run)] });
    // The first try asks for all of them, and for the one in trouble again.
    const last = await until(async () => {
      const found = asked.find(({ first }) => first === all[200]);
      expect(found).toBeDefined();
      return found as (typeof asked)[number];
    });
    expect(asked.map(({ size }) => size)).toEqual([100, 1, 100, 50]);
    expect(await holding(id)).toEqual(["auth.closing"]);
    stuck = false;
    await ended(run);
    expect(await holding(id)).toEqual([]);
    // Ten seconds from the failure in the first hundred, not one.
    const again = asked[4];
    expect(again).toMatchObject({ first: all[0], size: 100 });
    expect(again.at - last.at).toBeGreaterThan(8000);
  });
});
