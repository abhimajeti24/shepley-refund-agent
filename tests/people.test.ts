import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { listKeys, makeKey } from "@/api/keys";
import {
  leaveAction,
  leaveAloneAction,
} from "@/app/(app)/(settings)/account/actions";
import Account from "@/app/(app)/(settings)/account/page";
import KeysPage from "@/app/(app)/(settings)/keys/page";
import SettingsLayout from "@/app/(app)/(settings)/layout";
import { removeAction } from "@/app/(app)/(settings)/people/actions";
import People from "@/app/(app)/(settings)/people/page";
import { decideAction, undoAction } from "@/app/(app)/asks/actions";
import Asks from "@/app/(app)/asks/page";
import { GET as signInCall } from "@/app/api/auth/[...all]/route";
import { GET as exportAll } from "@/app/api/export/route";
import { GET as orders } from "@/app/api/shop/orders/route";
import type { Choice } from "@/asks/asks";
import { hasLeft, type Member, requireMember } from "@/auth/guard";
import { mayGetLink } from "@/auth/link-mail";
import { nameOf, namesOf } from "@/auth/names";
import type { Role } from "@/auth/roles";
import { auth } from "@/auth/server";
import { billing } from "@/billing/razorpay";
import { authTransaction } from "@/db/client";
import { leave, leaveAlone, removeMember } from "@/leaving/close";
import { exportOf } from "@/leaving/export";
import { env } from "@/lib/env";
import {
  getSession,
  openLink,
  person,
  requestLink,
  signIn,
} from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";

// Who works in a store's workspace comes and goes. Two at the same moment are
// two real transactions here: both are seen to wait before either goes on.

// Other files use the same database beside this one. So the connections of this
// file have a name, and only its own count among those that wait.
vi.hoisted(() => {
  process.env.PGAPPNAME = crypto.randomUUID();
});

// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
  usePathname: () => "/account",
}));
// Also what a button asks after the first press.
vi.mock("@/app/(app)/(settings)/account/ask-once-more", async (real) =>
  (await import("./helpers/second-question")).withSecondQuestion(await real()),
);
// It works as it is, until a test makes one call of it fail.
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, authTransaction: vi.fn(it.authTransaction) };
});
// Loads the app after its mocks: a stand-in for Shopify, and runs that are
// plain functions.
const { refundHat, store } = await vi.hoisted(
  () => import("./helpers/in-store"),
);
vi.mock("@/auth/guard", async (real) => {
  const it = await real<typeof import("@/auth/guard")>();
  return { ...it, hasLeft: vi.fn(it.hasLeft) };
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type One = Awaited<ReturnType<typeof person>> & { member: Member };
/** A workspace with a store, and these people in it. */
async function team<const R extends Role[]>(...roles: R) {
  const ws = await bareWorkspace();
  await storeIn(ws);
  const all: One[] = [];
  for (const role of roles) all.push(await joins(ws, role));
  return [ws, ...all] as [string, ...{ [K in keyof R]: One }];
}
async function joins(ws: string, role: Role): Promise<One> {
  const one = await person(ws, role);
  return { ...one, member: { userId: one.userId, workspaceId: ws, role } };
}
/** Who is in a workspace, and as what. */
const left = async (ws: string) =>
  Object.fromEntries(
    (
      await owner.query(
        "select user_id, role from auth.member where organization_id = $1",
        [ws],
      )
    ).rows.map((r) => [r.user_id, r.role]),
  );
const accounts = async (...ids: string[]) =>
  (
    await owner.query(
      `select id from auth."user" where id = any($1) order by id`,
      [ids],
    )
  ).rows.map((r) => r.id);
const formerOf = async (ws: string) =>
  (
    await owner.query(
      "select user_id, name, email from auth.former where organization_id = $1",
      [ws],
    )
  ).rows;

/** Holds a row until it is let go. */
async function hold(query: string, ...ids: string[]) {
  const door = await owner.connect();
  let held = true;
  const letGo = async () => {
    if (!held) return;
    held = false;
    await door.query("rollback");
    door.release();
  };
  onTestFinished(letGo);
  await door.query("begin");
  await door.query(query, ids);
  const { rows } = await door.query("select pg_backend_pid() pid");
  /** Until this many of ours wait: for the row, or one behind another. */
  const waiting = (count: number) =>
    vi.waitFor(
      async () => {
        const { rowCount } = await owner.query(
          `with recursive waits(pid) as (
             select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))
             union select a.pid from pg_stat_activity a
               join waits w on w.pid = any(pg_blocking_pids(a.pid)))
           select from waits join pg_stat_activity using (pid)
             where application_name = current_setting('application_name')`,
          [rows[0].pid],
        );
        expect(rowCount).toBe(count);
      },
      { timeout: 10_000, interval: 50 },
    );
  return { letGo, waiting };
}
/** Begins these while a row is held, and lets it go once all of them wait. */
async function heldBack<T>(
  held: [query: string, ...ids: string[]],
  begin: () => Promise<T>[],
  meanwhile: () => Promise<unknown> = async () => {},
): Promise<T[]> {
  const door = await hold(...held);
  const begun = begin();
  const all = Promise.all(begun);
  await door.waiting(begun.length);
  await meanwhile();
  await door.letGo();
  return all;
}
const SHOP = "select from auth.organization where id = $1 for update";

describe("taking somebody out", () => {
  test.for([
    "viewer",
    "approver",
    "admin",
  ] as const)("an admin takes out one who is %s: the account goes, and all that led in", async (role) => {
    const [ws, admin, gone, stays] = await team("admin", role, "viewer");
    const headers = await signIn(gone.email);
    await signIn(gone.email);
    await requestLink(gone.email);
    await requestLink(stays.email);
    await auth.api.generatePasskeyRegistrationOptions({ headers });
    await owner.query(
      `insert into auth.passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up)
       values ($1, 'k', $2, $1, 0, 'singleDevice', false)`,
      [randomUUID(), gone.userId],
    );
    await owner.query(
      `insert into auth.invite (email, store, role)
       select $2, address, 'admin' from stores where workspace_id = $1`,
      [ws, gone.email],
    );
    await owner.query(
      `insert into auth.invitation (id, organization_id, email, role, expires_at, inviter_id)
       values ($1, $2, $3, 'admin', now() + interval '1 day', $4)`,
      [randomUUID(), ws, gone.email.toUpperCase(), admin.userId],
    );

    expect(await removeMember(admin.member, gone.userId)).toBe("ok");
    expect(await left(ws)).toEqual({
      [admin.userId]: "admin",
      [stays.userId]: "viewer",
    });
    const { rows } = await owner.query(
      `select 'user' at from auth."user" where id = $1
       union all select 'session' from auth.session where user_id = $1
       union all select 'passkey' from auth.passkey where user_id = $1
       union all select 'invite' from auth.invite where email = $2
       union all select 'invitation' from auth.invitation where lower(email) = $2
       union all select 'verification' from auth.verification
         where position($1 in value) > 0 or position($2 in value) > 0`,
      [gone.userId, gone.email],
    );
    expect(rows).toEqual([]);
    // Who they were is what the shop keeps.
    expect(await formerOf(ws)).toEqual([
      { user_id: gone.userId, name: "P", email: gone.email },
    ]);
    // The link of somebody else still waits.
    const { rowCount } = await owner.query(
      "select from auth.verification where position($1 in value) > 0",
      [stays.email],
    );
    expect(rowCount).toBe(1);
    expect(await removeMember(admin.member, gone.userId)).toBe("gone");
  });

  test.for([
    "viewer",
    "approver",
  ] as const)("one who is %s takes out nobody", async (role) => {
    const [ws, admin, me, other] = await team("admin", role, "viewer");
    const before = await left(ws);
    // Also when the role that was read before has been lowered since.
    for (const by of [me.member, { ...me.member, role: "admin" as const }])
      for (const { userId } of [admin, other, me])
        expect(await removeMember(by, userId)).toBe("forbidden");
    expect(await left(ws)).toEqual(before);
    expect(await formerOf(ws)).toEqual([]);
  });

  test("nobody of another shop is touched, and nobody waits for them", async () => {
    const [ws, admin] = await team("admin");
    const [other, theirs, viewer] = await team("admin", "viewer");
    const before = [await left(ws), await left(other)];
    // Their row is held, so whoever wanted to lock it would wait here.
    const door = await hold(
      `select from auth."user" where id = $1 for update`,
      viewer.userId,
    );
    expect(
      await Promise.race([
        removeMember(admin.member, viewer.userId),
        new Promise((later) => setTimeout(later, 3_000, "waits")),
      ]),
    ).toBe("gone");
    await door.letGo();
    for (const id of [theirs.userId, viewer.userId, randomUUID(), ""])
      expect(await removeMember(admin.member, id)).toBe("gone");
    expect([await left(ws), await left(other)]).toEqual(before);
    // Nor does an admin of one workspace count in another one.
    const claimed = { ...admin.member, workspaceId: other };
    expect(await removeMember(claimed, viewer.userId)).toBe("forbidden");
    expect([await left(ws), await left(other)]).toEqual(before);
  });

  test("a sample shop and a guest's are left as they are", async () => {
    const ws = await bareWorkspace();
    const [admin, second] = [
      await joins(ws, "admin"),
      await joins(ws, "admin"),
    ];
    expect(await removeMember(admin.member, second.userId)).toBe("forbidden");
    const guest = { ...admin.member, guest: true as const };
    expect(await removeMember(guest, second.userId)).toBe("forbidden");
    await expect(leaveAlone(second.userId)).rejects.toThrow("no store");
    expect(Object.keys(await left(ws))).toHaveLength(2);
  });

  test("the last admin cannot take out themselves, and one of two can", async () => {
    const [ws, admin, second] = await team("admin", "admin", "approver");
    expect(await removeMember(second.member, second.userId)).toBe("ok");
    expect(await removeMember(admin.member, admin.userId)).toBe("last_admin");
    expect((await left(ws))[admin.userId]).toBe("admin");
  });
});

describe("leaving alone", () => {
  test("the account goes, and the shop, its cases, its keys and its plan stay", async () => {
    const s = await store();
    const ws = s.workspaceId;
    const [admin, gone] = [await joins(ws, "admin"), await joins(ws, "admin")];
    await makeKey(gone.member, "Till");
    await owner.query(
      `insert into auth.subscription (id, organization_id, status, url)
       values ('sub_' || replace(gen_random_uuid()::text, '-', ''), $1, 'active', 'https://rzp.io/rzp/x')`,
      [ws],
    );
    const all = async () =>
      (
        await owner.query(
          `select (select count(*) from cases where workspace_id = $1) cases,
             (select count(*) from shop_orders where workspace_id = $1) orders,
             (select count(*) from stores where workspace_id = $1) stores,
             (select count(*) from auth.api_key where organization_id = $1 and revoked_at is null) keys,
             (select status from auth.subscription where organization_id = $1) plan`,
          [ws],
        )
      ).rows[0];
    const before = await all();
    expect(before).toEqual({
      ...{ cases: "1", orders: "1", stores: "1", keys: "1" },
      plan: "active",
    });
    const { rows: closing } = await owner.query("select id from auth.closing");
    expect(await leaveAlone(gone.userId)).toBe("ok");
    expect(await all()).toEqual(before);
    expect(await accounts(admin.userId, gone.userId)).toEqual([admin.userId]);
    expect(await formerOf(ws)).toMatchObject([{ user_id: gone.userId }]);
    // Nothing was written down to be ended or cancelled.
    const { rows: later } = await owner.query("select id from auth.closing");
    expect(later.length).toBeLessThanOrEqual(closing.length);
    // Again, as from a second tab.
    expect(await leaveAlone(gone.userId)).toBe("ok");
  });

  // The name stays from the moment the workspace is opened, see SECURITY.md.
  test.for([
    "new",
    "connected",
    "lost",
    "removed",
  ] as const)("in a workspace whose store is %s, whoever is taken out or leaves keeps their name there", async (state) => {
    const [ws, admin, out, alone] = await team("admin", "viewer", "approver");
    await storeIn(ws, state);
    expect(await removeMember(admin.member, out.userId)).toBe("ok");
    expect(await leaveAlone(alone.userId)).toBe("ok");
    const kept = await formerOf(ws);
    expect(kept).toHaveLength(2);
    for (const { userId, email } of [out, alone])
      expect(kept).toContainEqual({ user_id: userId, name: "P", email });
  });

  test("the last admin does not, whoever else is there", async () => {
    const [ws, admin, other] = await team("admin", "approver", "viewer");
    expect(await leaveAlone(admin.userId)).toBe("last_admin");
    expect(await accounts(admin.userId)).toEqual([admin.userId]);
    expect(await leaveAlone(other.userId)).toBe("ok");
    expect(Object.keys(await left(ws))).toHaveLength(2);
  });

  test("deleting the workspace takes along who left it before", async () => {
    const [ws, admin, gone] = await team("admin", "viewer");
    await leaveAlone(gone.userId);
    expect(await formerOf(ws)).toHaveLength(1);
    expect(await leave(admin.userId, ws)).toBe("left");
    const { rowCount } = await owner.query(
      "select from auth.former where email = $1",
      [gone.email],
    );
    expect(rowCount).toBe(0);
  });
});

describe("two at the same moment", () => {
  /** Runs both at once a few times, as either may come first. */
  const both = async (
    begin: (a: One, b: One) => Promise<string>[],
    check: (said: string[], left: string[], one: One) => void,
  ) => {
    for (let i = 0; i < 4; i++) {
      const [ws, a, b] = await team("admin", "admin", "approver");
      const [one, other] = i % 2 ? [b, a] : [a, b];
      const said = await heldBack([SHOP, ws], () => begin(one, other));
      const now = await left(ws);
      const admins = Object.keys(now).filter((id) => now[id] === "admin");
      expect(admins, said.join()).toHaveLength(1);
      expect(await accounts(a.userId, b.userId)).toEqual(admins);
      check(said.toSorted(), admins, one);
    }
  };

  test("two admins take out each other: one is left, and the other was refused", async () => {
    await both(
      (a, b) => [
        removeMember(a.member, b.userId),
        removeMember(b.member, a.userId),
      ],
      (said) => expect(said).toEqual(["forbidden", "ok"]),
    );
  });

  test("two admins leave alone: one goes, and the other is the last", async () => {
    await both(
      (a, b) => [leaveAlone(a.userId), leaveAlone(b.userId)],
      (said) => expect(said).toEqual(["last_admin", "ok"]),
    );
  });

  test("one leaves alone while they take out the other", async () => {
    await both(
      (a, b) => [leaveAlone(a.userId), removeMember(a.member, b.userId)],
      (said) =>
        expect([
          ["forbidden", "ok"],
          ["last_admin", "ok"],
        ]).toContainEqual(said),
    );
  });

  test("one leaves alone while the other takes them out: gone either way", async () => {
    await both(
      (a, b) => [leaveAlone(b.userId), removeMember(a.member, b.userId)],
      (said, admins, a) => {
        expect([
          ["gone", "ok"],
          ["ok", "ok"],
        ]).toContainEqual(said);
        expect(admins).toEqual([a.userId]);
      },
    );
  });

  test("one deletes the workspace while the other leaves it alone", async () => {
    for (let i = 0; i < 4; i++) {
      const [ws, a, b] = await team("admin", "admin");
      const said = await heldBack([SHOP, ws], () => {
        const two = [() => leave(a.userId, ws), () => leaveAlone(b.userId)];
        return (i % 2 ? two.toReversed() : two).map((go) => go());
      });
      expect(said.toSorted()).toEqual(["left", "ok"]);
      expect(await accounts(a.userId, b.userId)).toEqual([]);
      expect(await left(ws)).toEqual({});
    }
  });

  test("a role that is lowered during the wait counts as it is after it", async () => {
    const [ws, a, b, c] = await team("admin", "admin", "viewer");
    const [said] = await heldBack(
      ["select from auth.member where user_id = $1 for update", a.userId],
      () => [removeMember(a.member, c.userId)],
    );
    expect(said).toBe("ok");
    const lowering = await owner.connect();
    onTestFinished(() => lowering.release());
    await lowering.query("begin");
    await lowering.query(
      "update auth.member set role = 'viewer' where user_id = $1",
      [b.userId],
    );
    const leaving = leaveAlone(a.userId);
    await new Promise((later) => setTimeout(later, 300));
    await lowering.query("commit");
    // The other one is no admin any more.
    expect(await leaving).toBe("last_admin");
    expect(await left(ws)).toEqual({
      [a.userId]: "admin",
      [b.userId]: "viewer",
    });
  });

  test("Postgres stops it for a deadlock: it is tried once more", async () => {
    const [ws, admin, one, two] = await team("admin", "viewer", "viewer");
    const deadlock = Object.assign(new Error("Failed query"), {
      cause: Object.assign(new Error("deadlock detected"), { code: "40P01" }),
    });
    vi.mocked(authTransaction).mockRejectedValueOnce(deadlock);
    expect(await removeMember(admin.member, one.userId)).toBe("ok");
    vi.mocked(authTransaction).mockRejectedValueOnce(deadlock);
    expect(await leaveAlone(two.userId)).toBe("ok");
    expect(await left(ws)).toEqual({ [admin.userId]: "admin" });
    // Another error is not tried again.
    vi.mocked(authTransaction).mockRejectedValueOnce(new Error("lost"));
    await expect(leaveAlone(admin.userId)).rejects.toThrow("lost");
  });
});

/** Where this leads, or what it gives. */
const leads = <T>(to: Promise<T>) =>
  to.catch((e: { digest?: string }) => {
    const [what, how, where] = e.digest?.split(";") ?? [];
    if (what === "NEXT_REDIRECT") return `to ${where}`;
    if (what === "NEXT_HTTP_ERROR_FALLBACK") return how;
    throw e;
  });

describe("somebody who was taken out", () => {
  /** A store with a refund that waits, and its approver with the page open. */
  async function opened() {
    const s = await store();
    const ask = await s.ask(refundHat);
    const gone = await joins(s.workspaceId, "approver");
    const headers = await signIn(gone.email);
    s.it.calls = [];
    return { s, ask, gone, headers };
  }
  const approve = (hash: string): Choice => ({
    choice: "approve",
    proposalHash: hash,
  });
  const decided = async (ws: string) =>
    (await owner.query("select from decisions where workspace_id = $1", [ws]))
      .rowCount;

  test("presses Approve on a page that is still open: refused, and nothing is sent", async () => {
    const { s, ask, gone, headers } = await opened();
    asking = headers;
    expect(String(await leads(Asks()))).not.toMatch(/^to/);
    expect(await removeMember(s.admin, gone.userId)).toBe("ok");
    expect(await leads(decideAction(ask.id, approve(ask.hash)))).toBe(
      "to /sign-in",
    );
    expect(await leads(undoAction(ask.id))).toBe("to /sign-in");
    expect(await decided(s.workspaceId)).toBe(0);
    expect(s.it.calls).toEqual([]);
    expect(await s.look()).toMatchObject({ state: "waiting", asked: 0 });
  });

  test("gets nothing on any way in", async () => {
    const { s, gone, headers } = await opened();
    const link = await requestLink(gone.email);
    await removeMember(s.admin, gone.userId);
    asking = headers;
    await expect(requireMember(headers)).rejects.toThrow("signed_out");
    expect(await (await getSession(headers)).json()).toBeNull();
    for (const page of [Asks, People, Account])
      expect(await leads(page())).toMatch(/^to \/sign-in\?next=/);
    for (const route of [exportAll, orders]) {
      const res = await route(
        new Request("http://localhost/api/shop/orders", { headers }),
        { params: Promise.resolve({}) },
      );
      expect(res.status).toBe(401);
    }
    // A link that was mailed before, and a passkey that was begun.
    const tried = await openLink(link);
    expect(tried.headers.getSetCookie().join()).not.toMatch(/session_token=\w/);
    const began = await signInCall(
      new Request(
        `${env.BETTER_AUTH_URL}/api/auth/passkey/generate-register-options`,
        { headers },
      ),
    );
    expect(began.status).toBe(401);
    // And no new one is mailed to them.
    expect(await mayGetLink(gone.email)).toBe(false);
    expect(await mayGetLink(gone.email.toUpperCase())).toBe(false);
  });

  test("an admin is taken out while they download: the file breaks off", async () => {
    const [ws, admin, gone] = await team("admin", "admin");
    await owner.query(
      `insert into cases (workspace_id, id, from_email, subject, message, state)
       select $1, gen_random_uuid(), 'kim@example.com', 'Hat', 'Torn.', 'closed'
       from generate_series(1, 250)`,
      [ws],
    );
    const headers = await signIn(gone.email);
    const res = await exportAll(
      new Request("http://localhost/api/export", { headers }),
    );
    const reader = res.body?.getReader();
    await reader?.read();
    await removeMember(admin.member, gone.userId);
    await expect(
      (async () => {
        while (!(await reader?.read())?.done);
      })(),
    ).rejects.toThrow("The export broke off");
  });

  test("their answer waits for the case while they are taken out: it does not count", async () => {
    const { s, ask, gone, headers } = await opened();
    asking = headers;
    const [said] = await heldBack(
      ["select from cases where workspace_id = $1 for update", s.workspaceId],
      () => [decideAction(ask.id, { choice: "take_over" })],
      async () => expect(await removeMember(s.admin, gone.userId)).toBe("ok"),
    );
    expect(said).toBe("forbidden");
    expect(await decided(s.workspaceId)).toBe(0);
    expect((await s.look()).state).toBe("waiting");
  });

  test("their answer comes while they are being taken out: it waits, and does not count", async () => {
    const { s, ask, gone, headers } = await opened();
    asking = headers;
    // The removal has the shop's row, and is held at the last it deletes.
    const door = await hold(
      "select from auth.session where user_id = $1 for update",
      gone.userId,
    );
    const removing = removeMember(s.admin, gone.userId);
    await door.waiting(1);
    const answering = decideAction(ask.id, { choice: "take_over" });
    await door.waiting(2);
    await door.letGo();
    expect(await Promise.all([removing, answering])).toEqual([
      "ok",
      "forbidden",
    ]);
    expect(await decided(s.workspaceId)).toBe(0);
  });

  test("their undo waits for the case while they are taken out: it does not count", async () => {
    const { s, ask, gone, headers } = await opened();
    asking = headers;
    expect(await decideAction(ask.id, approve(ask.hash))).toMatchObject({
      ok: true,
    });
    const [said] = await heldBack(
      ["select from cases where workspace_id = $1 for update", s.workspaceId],
      () => [undoAction(ask.id)],
      async () => expect(await removeMember(s.admin, gone.userId)).toBe("ok"),
    );
    expect(said).toBe("forbidden");
    // The yes was before that, and stands.
    expect(await decided(s.workspaceId)).toBe(1);
    const { rowCount } = await owner.query(
      "select from case_events where workspace_id = $1 and kind = 'undo'",
      [s.workspaceId],
    );
    expect(rowCount).toBe(0);
  });

  test("an answer that was stored first stands, and says whose it was", async () => {
    const { s, ask, gone, headers } = await opened();
    asking = headers;
    expect(await decideAction(ask.id, { choice: "take_over" })).toMatchObject({
      ok: true,
    });
    expect(await hasLeft(gone.member)).toBe(false);
    await owner.query(`update auth."user" set name = '' where id = $1`, [
      gone.userId,
    ]);
    expect(await removeMember(s.admin, gone.userId)).toBe("ok");
    expect(await hasLeft(gone.member)).toBe(true);
    expect(await decided(s.workspaceId)).toBe(1);
    expect(await nameOf(gone.userId, s.admin)).toBe(gone.email);
  });
});

describe("a key that somebody made who is gone", () => {
  test("the keys page says whose it is, after a removal and after leaving alone", async () => {
    const [ws, admin, removed, left] = await team("admin", "admin", "admin");
    await owner.query(
      `update auth."user" set name = case id when $1 then 'Mara' else '' end
       where id in ($1, $2)`,
      [removed.userId, left.userId],
    );
    await makeKey(removed.member, "Till");
    await makeKey(left.member, "Shelf");
    await removeMember(admin.member, removed.userId);
    await leaveAlone(left.userId);
    asking = await signIn(admin.email);
    const page = words(await html(KeysPage()));
    expect(page).toMatch(/Shelf .*Made by .*Till .*Made by Mara,/);
    // Without a name, by their address.
    expect(page).toContain(`Made by ${left.email},`);
    // It stays with the shop, and goes with it.
    expect(await leave(admin.userId, ws)).toBe("left");
    const { rowCount } = await owner.query(
      "select from auth.api_key where created_by = any($1)",
      [[removed.userId, left.userId]],
    );
    expect(rowCount).toBe(0);
  });

  test("they press while they are being taken out: no key is made", async () => {
    const [ws, admin, gone] = await team("admin", "admin");
    // The removal has the shop's row, and is held at the last it deletes.
    await signIn(gone.email);
    const door = await hold(
      "select from auth.session where user_id = $1 for update",
      gone.userId,
    );
    const removing = removeMember(admin.member, gone.userId);
    await door.waiting(1);
    const making = makeKey(gone.member, "Till");
    await door.waiting(2);
    await door.letGo();
    // Only yes or no: a failing assertion would print the key.
    expect([await removing, (await making) === "forbidden"]).toEqual([
      "ok",
      true,
    ]);
    expect(await listKeys({ ...admin.member, workspaceId: ws })).toEqual([]);
  });

  test("they press, wait for another key, and are taken out meanwhile: no key is made", async () => {
    const [ws, admin, gone] = await team("admin", "admin");
    const [refused] = await heldBack(
      ["select pg_advisory_xact_lock(hashtext($1))", `keys:${ws}`],
      () => [makeKey(gone.member, "Till").then((r) => r === "forbidden")],
      async () =>
        expect(await removeMember(admin.member, gone.userId)).toBe("ok"),
    );
    expect(refused).toBe(true);
    expect(await listKeys(admin.member)).toEqual([]);
  });

  test("the key is stored first: the removal waits, and the key stays with its maker's id", async () => {
    const [, admin, gone] = await team("admin", "admin");
    // Held where it looks whether they have left, with the key in the table.
    const door = await hold("lock table auth.former in access exclusive mode");
    const making = makeKey(gone.member, "Till");
    await door.waiting(1);
    const removing = removeMember(admin.member, gone.userId);
    await door.waiting(2);
    await door.letGo();
    expect([typeof (await making), await removing]).toEqual(["object", "ok"]);
    expect(await listKeys(admin.member)).toMatchObject([{ by: gone.userId }]);
    expect(await nameOf(gone.userId, admin.member)).toBe("P");
  });
});

describe("the name that stays", () => {
  test("only the workspace they worked in still knows it", async () => {
    const [ws, admin, gone] = await team("admin", "approver");
    const [, stranger] = await team("admin");
    await owner.query(`update auth."user" set name = 'Mara' where id = $1`, [
      gone.userId,
    ]);
    await removeMember(admin.member, gone.userId);
    expect(await nameOf(gone.userId, admin.member)).toBe("Mara");
    expect(await namesOf([gone.userId], admin.member)).toEqual(
      new Map([[gone.userId, "Mara"]]),
    );
    expect(await nameOf(gone.userId, stranger.member)).toBe("Someone");
    expect(await formerOf(ws)).toHaveLength(1);
  });

  test("the download names them as it did, and never by their address", async () => {
    const s = await store();
    const ask = await s.ask(refundHat);
    const [named, unnamed] = [
      await joins(s.workspaceId, "approver"),
      await joins(s.workspaceId, "approver"),
    ];
    await owner.query(
      `update auth."user" set name = case id when $1 then 'Mara' else '' end where id in ($1, $2)`,
      [named.userId, unnamed.userId],
    );
    const again = await s.askAgain(ask);
    for (const [id, { userId }] of [
      [ask.id, named],
      [again.id, unnamed],
    ] as const)
      await owner.query(
        "insert into decisions (workspace_id, ask_id, choice, user_id) values ($1, $2, 'take_over', $3)",
        [s.workspaceId, id, userId],
      );
    const file = async () => {
      let text = "";
      for await (const part of exportOf(s.admin, new Date(0))) text += part;
      return text;
    };
    const before = await file();
    expect(before).toContain('"by":"Mara"');
    expect(before).toContain('"by":"Someone"');
    for (const { userId } of [named, unnamed]) await leaveAlone(userId);
    expect(await file()).toBe(before);
    expect(before).not.toContain(unnamed.email);
  });

  test("a new account for the same address is somebody else, and gets in only by a new invitation", async () => {
    const [, admin, gone] = await team("admin", "approver");
    await removeMember(admin.member, gone.userId);
    const headers = await signIn(gone.email);
    await expect(requireMember(headers)).rejects.toThrow("no_workspace");
  });
});

const html = async (what: Promise<React.ReactNode>) =>
  renderToStaticMarkup(await what)
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
const words = (page: string) =>
  page
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1");
const aDayAgo = (userId: string) =>
  owner.query(
    "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
    [userId],
  );

describe("the People page", () => {
  test("every member sees who else is in, and only an admin the buttons", async () => {
    const [ws, admin, approver, viewer] = await team(
      "admin",
      "approver",
      "viewer",
    );
    await owner.query(
      "update auth.member set created_at = '2026-12-05' where organization_id = $1",
      [ws],
    );
    const [, , stranger] = await team("admin", "viewer");
    for (const me of [admin, approver, viewer]) {
      asking = await signIn(me.email);
      const page = await html(People());
      for (const { email } of [admin, approver, viewer])
        expect(page.split(`>${email}<`).length).toBeGreaterThan(1);
      expect(page).not.toContain(stranger.email);
      for (const said of ["Admin", "Approver", "Viewer"])
        expect(words(page)).toContain(`${said}, since 5 December 2026`);
      // Their own row leads to where they can leave.
      expect(page.match(/href="\/account"/g)).toHaveLength(1);
      expect(page.match(/<button/g) ?? []).toHaveLength(me === admin ? 2 : 0);
      expect(page.includes("Only an admin can remove somebody.")).toBe(
        me !== admin,
      );
    }
    asking = await signIn(admin.email);
    await aDayAgo(admin.userId);
    const old = await html(People());
    expect(old).not.toContain("<button");
    expect(old).toContain("To remove somebody, sign in again.");
    expect(old).toContain('href="/sign-in?next=%2Fpeople&again=1"');
  });

  test("a sample shop has neither the page nor the link, and a store has both", async () => {
    const menu = async () => html(SettingsLayout({ children: null } as never));
    const ws = await bareWorkspace();
    asking = await signIn((await joins(ws, "admin")).email);
    expect(await leads(People())).toBe("404");
    const sample = await menu();
    expect(sample).not.toContain("/people");
    await storeIn(ws, "new");
    expect(await menu()).toBe(
      sample.replace(
        /(<a[^>]*href="\/)limits("[^>]*>)Limits(<\/a>)/,
        (link, a, b, c) => `${a}people${b}People${c}${link}`,
      ),
    );
    expect(await leads(People())).not.toBe("404");
    asking = new Headers();
    expect(await leads(People())).toBe("to /sign-in?next=%2Fpeople");
    expect(await menu()).toBe(sample);
  });

  test("the button: who it was drawn for, how old the sign-in is, and what is sent", async () => {
    const [ws, admin, approver, viewer] = await team(
      "admin",
      "approver",
      "viewer",
    );
    const before = await left(ws);
    asking = await signIn(approver.email);
    expect(await removeAction(ws, viewer.userId)).toBe("forbidden");
    asking = await signIn(admin.email);
    expect(await removeAction("ws_other", viewer.userId)).toBe("elsewhere");
    for (const what of [undefined, null, [viewer.userId], { id: 1 }])
      expect(await removeAction(ws, what)).toBe("gone");
    await aDayAgo(admin.userId);
    expect(await removeAction(ws, viewer.userId)).toBe("stale");
    expect(await left(ws)).toEqual(before);
    asking = await signIn(admin.email);
    vi.mocked(authTransaction).mockRejectedValueOnce(new Error("lost"));
    expect(await removeAction(ws, viewer.userId)).toBe("failed");
    expect(await left(ws)).toEqual(before);
    // The connection is lost once it is done: they are gone, and that is said.
    const really = vi.mocked(authTransaction).getMockImplementation();
    const doneAndLost = async (fn: Parameters<typeof authTransaction>[0]) => {
      await really?.(fn);
      throw new Error("lost");
    };
    vi.mocked(authTransaction).mockImplementationOnce(doneAndLost);
    expect(await removeAction(ws, viewer.userId)).toBe("ok");
    expect(await left(ws)).not.toHaveProperty(viewer.userId);
    // Nor does it say what nobody knows, when it cannot look.
    vi.mocked(authTransaction).mockRejectedValueOnce(new Error("lost"));
    vi.mocked(hasLeft).mockRejectedValueOnce(new Error("lost"));
    expect(await removeAction(ws, approver.userId)).toBe("lost");
    expect(await removeAction(ws, viewer.userId)).toBe("gone");
    asking = new Headers();
    expect(await leads(removeAction(ws, approver.userId))).toBe("to /sign-in");
  });
});

describe("the Account page of a store", () => {
  const ALONE = "Delete my account";
  const ALL = "Delete this account and workspace";
  const SAID =
    "Only your account and your sign-in are deleted. The workspace stays with all that is in it. Until somebody deletes it, it keeps your name and email address, to show what you decided. This can’t be undone.";

  test("an admin who is not the last one finds both, and the last one why not", async () => {
    const [, admin, second] = await team("admin", "admin");
    asking = await signIn(admin.email);
    const page = await html(Account());
    expect(page.indexOf(ALONE)).toBeGreaterThan(0);
    expect(page.indexOf(ALONE)).toBeLessThan(page.indexOf(ALL));
    expect(words(page)).toContain(SAID);
    expect(page).toContain("Delete everything");
    await removeMember(admin.member, second.userId);
    const last = await html(Account());
    expect(last).not.toContain(`${ALONE}</button>`);
    expect(words(last)).toContain(
      "You are the only admin here, so your account can only go together with the workspace. If the workspace should stay, ask us to invite another admin first.",
    );
    expect(last).toContain('href="/contact"');
    expect(last).toContain("Delete everything");
  });

  test.for([
    "approver",
    "viewer",
  ] as const)("one who is %s finds only their own", async (role) => {
    const [, , me] = await team("admin", role);
    asking = await signIn(me.email);
    const page = await html(Account());
    expect(words(page)).toContain(SAID);
    for (const not of [ALL, "Delete everything", "/api/export", "An admin of"])
      expect(page).not.toContain(not);
    await aDayAgo(me.userId);
    const old = await html(Account());
    expect(old).toContain("To delete it, sign in again.");
    expect(old).not.toContain(`${ALONE}</button>`);
  });

  test("the press deletes whoever is signed in, and nobody else", async () => {
    const [ws, admin, me, other] = await team("admin", "viewer", "viewer");
    asking = await signIn(me.email);
    expect(await leaveAloneAction(other.userId)).toEqual({
      problem: "You are signed in as someone else now. Reload the page.",
    });
    expect(await leaveAloneAction({ id: me.userId })).toHaveProperty("problem");
    await aDayAgo(me.userId);
    expect(await leaveAloneAction(me.userId)).toEqual({
      why: "stale",
      problem: "To delete it, sign in again.",
    });
    expect(Object.keys(await left(ws))).toHaveLength(3);
    asking = await signIn(me.email);
    vi.mocked(authTransaction).mockRejectedValueOnce(new Error("lost"));
    expect(await leaveAloneAction(me.userId)).toEqual({
      problem: "It wasn't deleted. Try again.",
    });
    expect(await leaveAloneAction(me.userId)).toBe("left");
    // A second press, as from another tab.
    expect(await leaveAloneAction(me.userId)).toBe("left");
    expect(await left(ws)).toEqual({
      [admin.userId]: "admin",
      [other.userId]: "viewer",
    });
    // The button for everything is still the admin's.
    asking = await signIn(other.email);
    expect(await leaveAction(other.userId, ws)).toEqual({
      problem: "An admin of this workspace can delete it.",
    });
    asking = await signIn(admin.email);
    expect(await leaveAloneAction(admin.userId)).toEqual({
      problem:
        "You are the only admin now, so nothing was deleted. Reload the page.",
    });
    expect(Object.keys(await left(ws))).toHaveLength(2);
  });

  test("in a sample shop a viewer still asks an admin", async () => {
    const ws = await bareWorkspace();
    const me = await joins(ws, "viewer");
    asking = await signIn(me.email);
    expect(await html(Account())).toContain(
      "An admin of this workspace can delete it.",
    );
    expect(await leaveAloneAction(me.userId)).toEqual({
      problem: "An admin of this workspace can delete it.",
    });
    expect(await left(ws)).toEqual({ [me.userId]: "viewer" });
  });

  test("with real payments, that deleting gives no money back is said before the press", async () => {
    const [ws, admin] = await team("admin");
    await owner.query(
      `insert into auth.subscription (id, organization_id, status, url, live)
       values ('sub_' || replace(gen_random_uuid()::text, '-', ''), $1, 'active', 'https://rzp.io/rzp/x', true)`,
      [ws],
    );
    asking = await signIn(admin.email);
    const said =
      "Team ends at once too. Deleting gives no money back by itself, and the cases on Refunds still count.";
    expect(words(await html(Account()))).not.toContain("no money back");
    liveKeys();
    const page = await html(Account());
    expect(words(page)).toContain(said);
    expect(page).toContain('href="/refunds"');
  });
});

describe("whoever pays for Team and goes", () => {
  /** A subscription of this workspace, made with live keys or with test ones. */
  const subscribed = (ws: string, status: string, set = "", live = true) =>
    owner.query(
      `insert into auth.subscription (id, organization_id, status, url, live, current_end, checked_at${set && `, ${set.split("=")[0]}`})
       values ('sub_' || replace(gen_random_uuid()::text, '-', ''), $1, $2, 'https://rzp.io/rzp/x', $3,
         ${status === "silent" ? "now() - interval '4 days', now() - interval '4 days'" : "now() + interval '20 days', now()"}${set && `, ${set.split("=")[1]}`})`,
      [ws, status === "silent" ? "active" : status, live],
    );
  /** What each reads: an admin about themselves and about others, a viewer about themselves. */
  async function read(ws: string, admin: One, viewer: One) {
    asking = await signIn(admin.email);
    const people = await html(People());
    const account = await html(Account());
    asking = await signIn(viewer.email);
    const theirs = await html(Account());
    // Whoever cannot remove anybody is told nothing of what removing does.
    expect(words(await html(People()))).not.toContain("Removing them");
    expect(words(people)).toContain("Their account and sign-in are deleted");
    for (const page of [account, theirs])
      expect(words(page)).toContain("Only your account and your sign-in");
    expect(await left(ws)).toHaveProperty(viewer.userId);
    return { people, account, theirs };
  }
  const MINE =
    "This can’t be undone. Deleting your account does not end Team, and whoever pays for it can still be charged. If that is you,";
  const THEIRS =
    "This can’t be undone. Removing them does not end Team. If they pay for it, they can still be charged.";
  const AGAIN =
    "Once Team is over, it can be started again with another way to pay.";

  test.for([
    ["active", ""],
    // Asked for, and Razorpay did not confirm.
    ["active", "cancel_asked_at=now()"],
    ["pending", ""],
    ["authenticated", ""],
    // A word that Razorpay does not have yet.
    ["resting", ""],
  ] as const)("a subscription that is %s %s: both pages say that it goes on, and to end it first", async ([
    status,
    set,
  ]) => {
    liveKeys();
    const [ws, admin, , viewer] = await team("admin", "admin", "viewer");
    await subscribed(ws, status, set);
    const { people, account, theirs } = await read(ws, admin, viewer);
    expect(words(account)).toContain(
      `${MINE} end Team on the Plan page first.`,
    );
    expect(words(theirs)).toContain(`${MINE} ask an admin to end Team first.`);
    expect(words(people)).toContain(
      `${THEIRS} End Team on the Plan page first. ${AGAIN}`,
    );
    for (const page of [account, people])
      expect(page).toMatch(/href="\/plan"[^>]*>Plan page<\/a>/);
    expect(theirs).not.toContain('href="/plan"');
  });

  // The Plan page has no button to end it then.
  test.for([
    "halted",
    "paused",
    "silent",
  ])("one that is %s: both pages say that we end it", async (status) => {
    liveKeys();
    const [ws, admin, , viewer] = await team("admin", "admin", "viewer");
    await subscribed(ws, status);
    const { people, account, theirs } = await read(ws, admin, viewer);
    for (const page of [account, theirs])
      expect(words(page)).toContain(`${MINE} ask us to end Team first.`);
    expect(words(people)).toContain(
      `${THEIRS} Ask us to end Team first. ${AGAIN}`,
    );
    for (const page of [account, theirs, people])
      expect(page).toMatch(/href="\/contact"[^>]*>(A|a)sk us<\/a>/);
  });

  test("a shop whose store is lost is not told that it can start Team again", async () => {
    liveKeys();
    const [ws, admin, viewer] = await team("admin", "viewer");
    await storeIn(ws, "lost");
    await subscribed(ws, "active");
    asking = await signIn(admin.email);
    const people = words(await html(People()));
    expect(people).toContain(`${THEIRS} End Team on the Plan page first.`);
    expect(people).not.toContain(AGAIN);
    expect(await left(ws)).toHaveProperty(viewer.userId);
  });

  test("nobody reads of it where nobody can be charged", async () => {
    const none: [
      string,
      [status: string, set?: string, live?: boolean] | null,
    ][] = [
      ["no subscription", null],
      ["not paid", ["created"]],
      ["known to end", ["active", "cancel_known_at=now()"]],
      ["known to end, and silent", ["silent", "cancel_known_at=now()"]],
      ["over", ["cancelled"]],
      ["over too", ["expired"]],
      ["of the test", ["active", "", false]],
    ];
    liveKeys();
    for (const [what, made] of none) {
      const [ws, admin, , viewer] = await team("admin", "admin", "viewer");
      if (made) await subscribed(ws, ...made);
      const pages = await read(ws, admin, viewer);
      for (const page of Object.values(pages))
        expect(words(page), what).not.toMatch(/does not end Team|charged/);
    }
  });

  test("nor while payments are a test, whatever stands there", async () => {
    for (const live of [true, false]) {
      const [ws, admin, , viewer] = await team("admin", "admin", "viewer");
      await subscribed(ws, "active", "", live);
      const pages = await read(ws, admin, viewer);
      for (const page of Object.values(pages))
        expect(words(page)).not.toMatch(/does not end Team|charged/);
    }
  });

  test("with a sign-in from a day ago it stands there too, and neither page asks Razorpay", async () => {
    liveKeys();
    const asked = vi.spyOn(billing, "read");
    onTestFinished(() => asked.mockRestore());
    const [ws, admin, second] = await team("admin", "admin");
    await subscribed(ws, "silent");
    asking = await signIn(admin.email);
    await aDayAgo(admin.userId);
    const page = await html(Account());
    expect(page).toContain("To delete it, sign in again.");
    expect(words(page)).toContain(`${MINE} ask us to end Team first.`);
    await html(People());
    expect(asked).not.toHaveBeenCalled();
    // The last admin has no such button, and what they have ends Team.
    asking = await signIn(admin.email);
    await removeMember(admin.member, second.userId);
    expect(words(await html(Account()))).not.toContain("does not end Team");
  });
});
