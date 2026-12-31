import { createHash } from "node:crypto";
import { waitForHook, waitForSleep } from "@workflow/vitest";
import { eq, sql } from "drizzle-orm";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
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
import { closeShopAction } from "@/app/(app)/(settings)/account/actions";
import { runSampleAction } from "@/app/(app)/asks/actions";
import { decide } from "@/asks/asks";
import { type Member, requireMember } from "@/auth/guard";
import { auth } from "@/auth/server";
import { closedPaths } from "@/connect/plugins";
import { authTransaction, withWorkspace } from "@/db/client";
import { asks, cases, proposals, shopOrders } from "@/db/schema";
import { startCase, startSampleCase, stopAll } from "@/flows/start";
import { wake } from "@/flows/wake";
import { closesAt } from "@/guest/limits";
import { closeFlow, closeShop, leave, sweep } from "@/leaving/close";
import { env } from "@/lib/env";
import { seedSampleShop } from "@/shop/seed";
import {
  createWorkspace,
  getSession,
  newAddress,
  newEmail,
  openLink,
  post,
  requestLink,
  signIn,
} from "../helpers/auth";
import { owner } from "../helpers/db";
import { said } from "../helpers/log";
import { shop } from "../helpers/shop";

// What the browser sent with a press of a button.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));

// Each works as it is, until a test makes one call of it fail.
vi.mock("workflow/api", async (real) => {
  const it = await real<typeof import("workflow/api")>();
  return { ...it, start: vi.fn(it.start), deleteRuns: vi.fn(it.deleteRuns) };
});
vi.mock("@/shop/seed", async (real) => {
  const it = await real<typeof import("@/shop/seed")>();
  return { ...it, seedSampleShop: vi.fn(it.seedSampleShop) };
});
vi.mock("@/leaving/close", async (real) => {
  const it = await real<typeof import("@/leaving/close")>();
  return { ...it, sweep: vi.fn(it.sweep) };
});
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, authTransaction: vi.fn(it.authTransaction) };
});
vi.mock("@/flows/wake", async (real) => {
  const it = await real<typeof import("@/flows/wake")>();
  return { ...it, wake: vi.fn(it.wake) };
});
const lost = () => new Error("connection lost");

/** Whoever is a guest now, oldest first. */
const guests = async () => {
  const { rows } = await owner.query<{ id: string }>(
    `select id from auth."user" where guest order by created_at`,
  );
  return rows.map((r) => r.id);
};
const guestShops = async () => {
  const { rows } = await owner.query<{ id: string }>(
    "select id from auth.organization where name = 'Guest shop'",
  );
  return rows.map((r) => r.id);
};
/** The limits count every guest there is, so each test starts from none. */
const removeGuests = async () => {
  await owner.query("delete from auth.organization where name = 'Guest shop'");
  await owner.query(`delete from auth."user" where guest`);
};
beforeAll(removeGuests);
afterEach(async () => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  await removeGuests();
});

/** Guests without a shop, the first of them this many hours old and each next one a minute younger. */
const crowd = (n: number, hours = 0) =>
  owner.query(
    `insert into auth."user" (id, name, email, guest, created_at)
     select 'crowd-' || i, 'Guest', 'crowd-' || i || '@guest.invalid', true,
       now() - make_interval(hours => $2) + make_interval(mins => i - 1)
     from generate_series(1, $1) i`,
    [n, hours],
  );
/** By this machine's clock, as the app does: the database's may be a little off. */
const age = (userId: string, hours: number) =>
  owner.query(`update auth."user" set created_at = $2 where id = $1`, [
    userId,
    new Date(Date.now() - hours * 3_600_000),
  ]);

/** The session the browser is left with: the last cookie of a name wins. */
const sessionOf = (res: Response) => {
  const cookie = res.headers
    .getSetCookie()
    .findLast((c) => c.includes("session_token"))
    ?.split(";")[0];
  return new Headers(cookie ? { cookie } : {});
};
/** One press, and who the visitor then is. */
async function open(headers?: Headers) {
  const res = await post("/guest", {}, headers);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  const session = sessionOf(res);
  return { headers: session, member: await requireMember(session) };
}

/** Every table that holds a row of this workspace, or of this person. */
async function rowsOf({ workspaceId, userId }: Member) {
  const { rows: columns } = await owner.query<{ name: string; col: string }>(
    `select format('%I.%I', table_schema, table_name) as name, column_name as col
     from information_schema.columns
     where table_schema in ('public', 'auth')
       and column_name in ('workspace_id', 'organization_id', 'user_id')`,
  );
  const places = [
    { name: "auth.organization", col: "id" },
    { name: `auth."user"`, col: "id" },
    ...columns,
  ];
  const { rows } = await owner.query<{ name: string }>(
    places
      .map(
        ({ name, col }) =>
          `select '${name}' as name from ${name} where ${col} in ($1, $2) group by 1`,
      )
      .join(" union "),
    [workspaceId, userId],
  );
  return rows.map((r) => r.name).sort();
}

const until = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 200 });
/** The run that waits on this hook, once it does. */
const waitingOn = (token: string) =>
  until(async () => getRun((await getHookByToken(token)).runId));
const ended = (run: Run<unknown>) =>
  until(async () => expect(await run.status).toBe("completed"));
async function letItGo(run: Run<unknown>) {
  const sleep = await waitForSleep(run);
  await run.wakeUp({ correlationIds: [sleep] });
}
/** A sample case in a shop that has room for one. */
async function sample(member: Member, which: "asks" | "acts" = "asks") {
  const made = await startSampleCase(member, which);
  if (made === "full") throw new Error("the shop is full");
  return made;
}
/** A sample that stops at a person, and its run. */
async function asked(member: Member) {
  const { caseId } = await sample(member);
  const [ask] = await until(async () => {
    const found = await withWorkspace(member.workspaceId, (tx) =>
      tx.select().from(asks).where(eq(asks.caseId, caseId)),
    );
    expect(found).toHaveLength(1);
    return found;
  });
  return { caseId, askId: ask.id, run: await waitingOn(`ask:${ask.id}`) };
}
/** A sample that acts alone, in its five seconds. */
async function acting(member: Member) {
  const { caseId } = await sample(member, "acts");
  const [p] = await until(async () => {
    const found = await withWorkspace(member.workspaceId, (tx) =>
      tx.select().from(proposals).where(eq(proposals.caseId, caseId)),
    );
    expect(found).toHaveLength(1);
    return found;
  });
  return { proposalId: p.id, run: await waitingOn(`undo:${p.id}`) };
}

describe("opening a guest shop", () => {
  test("one press makes a guest, their shop with its orders, and a session", async () => {
    const { member } = await open();
    expect(member).toEqual({
      userId: expect.any(String),
      workspaceId: expect.any(String),
      role: "admin",
      guest: true,
    });
    const orders = await withWorkspace(member.workspaceId, (tx) =>
      tx.$count(shopOrders),
    );
    expect(orders).toBe(1200);
    const { rows } = await owner.query(
      `select u.name, u.email, u.guest, u.created_at, o.name as shop
       from auth."user" u, auth.organization o where u.id = $1 and o.id = $2`,
      [member.userId, member.workspaceId],
    );
    expect(rows).toEqual([
      {
        name: "Guest",
        email: expect.stringMatching(/^guest-[0-9a-f-]{36}@guest\.invalid$/),
        guest: true,
        created_at: expect.any(Date),
        shop: "Guest shop",
      },
    ]);
    // The run that deletes it all is told to, 24 hours after it was made.
    const made: Date = rows[0].created_at;
    expect(start).toHaveBeenCalledWith(
      closeFlow,
      [member.userId, closesAt(made)],
      expect.anything(),
    );
    expect(closesAt(made).getTime() - made.getTime()).toBe(86_400_000);
  });

  test("someone signed in keeps their session and nothing is made", async () => {
    const { workspaceId, headers } = await createWorkspace(
      await signIn(newEmail()),
      "Tarn",
    );
    const before = await requireMember(headers);
    const res = await post("/guest", {}, headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await guests()).toEqual([]);
    // And they are no guest: the field is not even there.
    expect(before).toEqual({
      userId: expect.any(String),
      workspaceId,
      role: "admin",
    });
    expect(await requireMember(headers)).toEqual(before);
  });

  test("someone whose guest shop is gone gets a new one, whatever cookie they still have", async () => {
    const first = await open();
    await closeShop(first.member.userId);
    const { member } = await open(first.headers);
    expect(member.guest).toBe(true);
    expect(await guests()).toEqual([member.userId]);
  });

  test("a reviewer whose login is gone can open one, though their cookie is still there", async () => {
    // Made up, for this test alone.
    env.REVIEW_LOGIN = createHash("sha256")
      .update("shepley-review:x")
      .digest("hex");
    onTestFinished(async () => {
      env.REVIEW_LOGIN = undefined;
      await owner.query("delete from auth.organization where id = 'review'");
      await owner.query(`delete from auth."user" where id = 'review'`);
    });
    const res = await post("/sign-in/review", {
      username: "shepley-review",
      password: "x",
    });
    const reviewer = sessionOf(res);
    // While it is there they are someone signed in, like any other.
    await post("/guest", {}, reviewer);
    expect(await guests()).toEqual([]);
    env.REVIEW_LOGIN = undefined;
    const { member } = await open(reviewer);
    expect(member.guest).toBe(true);
    expect(await guests()).toEqual([member.userId]);
  });

  test("the sixth from one address is refused with 429, another address is not", async () => {
    const address = newAddress();
    const from = (headers?: Headers) => {
      const h = new Headers(headers);
      h.set("x-forwarded-for", address);
      return h;
    };
    // The first opens a shop. The next four come from inside it, so they count
    // but open nothing.
    const { headers } = await open(from());
    for (let i = 0; i < 4; i++)
      expect((await post("/guest", {}, from(headers))).status).toBe(200);
    expect((await post("/guest", {}, from())).status).toBe(429);
    expect(await guests()).toHaveLength(1);
    expect((await post("/guest", {}, headers)).status).toBe(200);

    // It holds for a day, not for a minute.
    const later = (hours: number) =>
      owner.query(
        `update auth.rate_limit set last_request = last_request - $2::int * 3600000::bigint
         where key like $1 || '%guest'`,
        [address, hours],
      );
    expect((await later(23)).rowCount).toBe(1);
    expect((await post("/guest", {}, from(headers))).status).toBe(429);
    await later(1);
    expect((await post("/guest", {}, from(headers))).status).toBe(200);
  });

  test("with 100 open the next is refused with FULL, and leaves no user behind", async () => {
    await crowd(100);
    const res = await post("/guest", {});
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "FULL" });
    expect(sessionOf(res).has("cookie")).toBe(false);
    expect(await guests()).toHaveLength(100);
    expect(await guestShops()).toEqual([]);
  });

  test("with 99 open, two at once make one", async () => {
    await crowd(99);
    // With two connections ready the two really run side by side, not one while
    // the other still connects.
    await Promise.all(
      [1, 2].map(() => authTransaction((tx) => tx.execute(sql`select 1`))),
    );
    const both = await Promise.all([post("/guest", {}), post("/guest", {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 503]);
    expect(await guests()).toHaveLength(100);
    expect(await guestShops()).toHaveLength(1);
  });

  test("a request from another site is refused", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const from = (headers: Record<string, string>) =>
      auth.handler(
        new Request(`${env.BETTER_AUTH_URL}/api/auth/guest`, {
          method: "POST",
          headers: { "x-forwarded-for": newAddress(), ...headers },
        }),
      );
    const evil = { origin: "https://evil.example" };
    expect((await from(evil)).status).toBe(403);
    expect(
      (
        await from({
          ...evil,
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        })
      ).status,
    ).toBe(403);
    expect(await guests()).toEqual([]);
  });

  test("a press while the session cannot be looked up opens nothing and keeps the cookie", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const { internalAdapter } = await auth.$context;
    vi.spyOn(internalAdapter, "findSession").mockRejectedValueOnce(lost());
    const res = await post("/guest", {}, headers);
    expect(res.status).toBe(500);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await guests()).toEqual([]);
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
  });

  test("someone whose session ran out gets a shop of their own", async () => {
    const first = await open();
    await owner.query(
      "update auth.session set expires_at = $2 where user_id = $1",
      [first.member.userId, new Date(Date.now() - 1000)],
    );
    const { member } = await open(first.headers);
    expect(member.userId).not.toBe(first.member.userId);
  });

  test("nobody can make themselves or anyone else a guest", async () => {
    const email = newEmail();
    const link = await requestLink(email);
    const asked = await post("/sign-in/magic-link", {
      email,
      guest: true,
      callbackURL: "/shop",
    });
    expect(asked.status).toBe(200);
    expect((await openLink(link)).status).toBe(302);
    const headers = await signIn(email);
    for (const body of [{ guest: true }, { name: "Me", guest: true }])
      await post("/update-user", body, headers);
    expect(await guests()).toEqual([]);

    // Nor can a guest stop being one, which would keep the shop for ever.
    const guest = await open();
    await post("/update-user", { name: "Me", guest: false }, guest.headers);
    expect(await guests()).toEqual([guest.member.userId]);
  });
});

describe("when opening fails halfway", () => {
  test.for([
    {
      name: "the run that closes the shop does not start",
      fail: async () => {
        vi.mocked(start).mockRejectedValueOnce(lost());
      },
    },
    {
      name: "the session cannot be made",
      fail: async () => {
        const { internalAdapter } = await auth.$context;
        vi.spyOn(internalAdapter, "createSession").mockRejectedValueOnce(
          lost(),
        );
      },
    },
  ])("$name: an error, and nothing is left", async ({ fail }) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await fail();
    const res = await post("/guest", {});
    expect(res.status).toBe(500);
    expect(sessionOf(res).has("cookie")).toBe(false);
    expect(await guests()).toEqual([]);
    expect(await guestShops()).toEqual([]);
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
  });

  test("the shop cannot be filled: it opens empty", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(seedSampleShop).mockRejectedValueOnce(lost());
    const { member } = await open();
    expect(said(log)).toEqual([["sample shop: connection lost"]]);
    const orders = await withWorkspace(member.workspaceId, (tx) =>
      tx.$count(shopOrders),
    );
    expect(orders).toBe(0);
  });

  test("the sweep fails: the next guest gets a shop all the same", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(sweep).mockRejectedValueOnce(lost());
    const { member } = await open();
    expect(member.guest).toBe(true);
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
  });
});

describe("closing a guest shop", () => {
  test("after the wait it is all gone", async () => {
    const { member } = await open();
    const closing = await waitingOn(`close:${member.userId}`);
    const waiting = await asked(member);
    const refund = await acting(member);
    await makeKey(member, "Till");
    expect(await rowsOf(member)).toEqual(
      expect.arrayContaining([
        "auth.api_key",
        "auth.member",
        "auth.organization",
        "auth.session",
        'auth."user"',
        "public.asks",
        "public.case_events",
        "public.proposals",
        "public.shop_orders",
      ]),
    );

    await letItGo(closing);
    for (const run of [closing, waiting.run, refund.run]) await ended(run);
    expect(await rowsOf(member)).toEqual([]);
    // What the runs were told is gone with them.
    const world = await getWorld();
    for (const { runId } of [closing, waiting.run, refund.run]) {
      const { input } = await world.runs.get(runId);
      expect(input).toBeUndefined();
    }
  });

  test("a case in a real shop keeps its run's history", async () => {
    const ws = await shop();
    // Its own id: an earlier run on this machine may still hold a fixed one.
    const caseId = await withWorkspace(ws, (tx) =>
      openCase(tx, {
        fromEmail: "kim@example.com",
        subject: "Torn hat",
        message: "It came torn.",
      }),
    );
    const { runId } = await startCase(ws, caseId);
    const { attributes } = await (await getWorld()).runs.get(runId);
    expect(attributes ?? {}).not.toHaveProperty("$retention");
  });

  test("closed early, its own run ends too", async () => {
    const { member } = await open();
    const closing = await waitingOn(`close:${member.userId}`);
    await closeShop(member.userId);
    await ended(closing);
    expect(await rowsOf(member)).toEqual([]);
  });

  test("a run held by Stop all runs ends", async () => {
    const { member } = await open();
    await stopAll(member, true);
    const { run, proposalId } = await acting(member);
    await letItGo(run);
    await waitForHook(run, { token: `resume:${proposalId}` });
    await closeShop(member.userId);
    await ended(run);
  });

  test("a run whose person answered but was never woken ends", async () => {
    const { member } = await open();
    const [declined, taken] = [await asked(member), await asked(member)];
    // What answerAsk leaves when the wake after it is lost.
    await withWorkspace(member.workspaceId, async (tx) => {
      const no = { choice: "decline", reason: "No." } as const;
      expect(await decide(tx, member, declined.askId, no)).toEqual({
        ok: true,
      });
      const mine = { choice: "take_over" } as const;
      expect(await decide(tx, member, taken.askId, mine)).toEqual({ ok: true });
    });
    await closeShop(member.userId);
    await ended(declined.run);
    await ended(taken.run);
  });

  test("closing a guest deletes only the shop made for them", async () => {
    const { member } = await open();
    const real = await createWorkspace(await signIn(newEmail()), "Tarn");
    const theirs = await requireMember(real.headers);
    const before = await rowsOf(theirs);
    await owner.query(
      "update auth.member set organization_id = $2 where user_id = $1",
      [member.userId, real.workspaceId],
    );
    await closeShop(member.userId);
    expect(await rowsOf(theirs)).toEqual(before);
    expect(await rowsOf(member)).toEqual([]);
  });

  test("a case whose shop is deleted before its run starts still ends", async () => {
    const { member } = await open();
    const caseId = await withWorkspace(member.workspaceId, (tx) =>
      openCase(tx, {
        fromEmail: "kim@example.com",
        subject: "Torn hat",
        message: "It came torn.",
      }),
    );
    await closeShop(member.userId);
    const { runId } = await startCase(member.workspaceId, caseId, true);
    await ended(getRun(runId));
  });

  test("closeShop never touches a real account", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const member = await requireMember(headers);
    const before = await rowsOf(member);
    expect(before).toContain("public.shop_orders");
    await closeShop(member.userId);
    expect(await rowsOf(member)).toEqual(before);
    expect(await requireMember(headers)).toEqual(member);
  });

  test("closing twice at once is quiet", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { member } = await open();
    await waitingOn(`close:${member.userId}`);
    await Promise.all([closeShop(member.userId), closeShop(member.userId)]);
    await closeShop(member.userId);
    expect(await rowsOf(member)).toEqual([]);
    expect(said(log)).toEqual([]);
  });

  // Postgres looks for a deadlock once, a second after a wait began. On a busy
  // computer the pause below can last longer than that. Then the closing has
  // looked too early and the person is the one stopped, which shows nothing
  // here, so the scene is set again.
  test(
    "someone is answering at that moment: Postgres stops one of the two, and the shop still closes",
    {
      retry: 2,
    },
    async () => {
      const { member } = await open();
      const { caseId } = await asked(member);
      // The person's transaction holds the case, as decide does. Once the closing
      // waits for it, it needs the shop's row, which the closing holds. The
      // closing has waited longer, so it is the one that is stopped.
      const answering = owner
        .query(
          `do $$ begin
         perform 1 from cases where id = '${caseId}' for update;
         for i in 1..500 loop
           exit when exists (select 1 from pg_locks where not granted
             and pg_backend_pid() = any(pg_blocking_pids(pid)));
           perform pg_sleep(0.02);
         end loop;
         perform pg_sleep(0.3);
         insert into limits (workspace_id, version, "values", author)
           values ('${member.workspaceId}', 9, '{}', 'test');
       end $$`,
        )
        .then(
          () => "went through",
          (e) => e.code,
        );
      await until(async () => {
        const { rows: free } = await owner.query(
          "select 1 from cases where id = $1 for update skip locked",
          [caseId],
        );
        expect(free).toEqual([]);
      });
      vi.mocked(authTransaction).mockClear();
      await closeShop(member.userId);
      expect(await answering).toBe("went through");
      expect(authTransaction).toHaveBeenCalledTimes(2);
      expect(await rowsOf(member)).toEqual([]);
    },
  );
});

/** What is written down as left to do for this id. */
const noteOf = async (id: string) => {
  const { rows } = await owner.query<{ hooks: string[]; run_ids: string[] }>(
    "select hooks, run_ids from auth.closing where id = $1",
    [id],
  );
  return rows[0];
};
/** The shop is deleted, and then the process dies: no run is woken. */
async function diedAfterDeleting(userId: string) {
  vi.mocked(wake).mockRejectedValue(lost());
  await expect(closeShop(userId)).rejects.toThrow("connection lost");
  vi.mocked(wake).mockReset();
}

describe("what is left is written down first", () => {
  test("a crash right after the deletion: the next try wakes every run, also one whose ask opened a moment before", async () => {
    const { member } = await open();
    const closing = await waitingOn(`close:${member.userId}`);
    const [first, second] = [await asked(member), await asked(member)];
    // An ask that is stored while the closing already waits for the shop's row.
    const late = `ask_${crypto.randomUUID()}`;
    const client = await owner.connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into asks (workspace_id, id, case_id, rule, question, found, would_do)
         values ($1, $2, $3, 'broken', 'What now?', '[]', '')`,
        [member.workspaceId, late, first.caseId],
      );
      const died = diedAfterDeleting(member.userId);
      const {
        rows: [{ pid }],
      } = await client.query("select pg_backend_pid() as pid");
      await until(async () => {
        const { rowCount } = await owner.query(
          "select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
          [pid],
        );
        expect(rowCount).toBe(1);
      });
      await client.query("commit");
      await died;
    } finally {
      client.release();
    }
    expect(await rowsOf(member)).toEqual([]);
    const hooks = [
      `close:${member.userId}`,
      `ask:${first.askId}`,
      `ask:${second.askId}`,
      `ask:${late}`,
    ];
    expect((await noteOf(member.userId)).hooks).toEqual(
      expect.arrayContaining(hooks),
    );
    expect(await first.run.status).toBe("running");

    await closeShop(member.userId);
    const woken = vi.mocked(wake).mock.calls.map(([token]) => token);
    expect(woken).toEqual(expect.arrayContaining(hooks));
    for (const run of [closing, first.run, second.run]) await ended(run);
    expect(await noteOf(member.userId)).toBeUndefined();
  });

  test.for([
    {
      name: "the connection is lost at the very end",
      fail: async () => {
        const { authTransaction: really } =
          await vi.importActual<typeof import("@/db/client")>("@/db/client");
        vi.mocked(authTransaction).mockImplementationOnce((fn) =>
          really(async (tx) => {
            await fn(tx);
            throw lost();
          }),
        );
        return "connection lost";
      },
    },
    {
      name: "it cannot be written down",
      fail: async (userId: string) => {
        await owner.query("insert into auth.closing values ($1, '[]', '[]')", [
          userId,
        ]);
        return "duplicate key";
      },
    },
  ])("a deletion that fails deletes nothing, and leaves nothing to do: $name", async ({
    fail,
  }) => {
    const { member } = await open();
    const { run } = await asked(member);
    const before = await rowsOf(member);
    const why = await fail(member.userId);
    await expect(closeShop(member.userId)).rejects.toThrow(why);
    expect(await rowsOf(member)).toEqual(before);
    expect((await noteOf(member.userId))?.hooks ?? []).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(await run.status).toBe("running");
    await owner.query("delete from auth.closing where id = $1", [
      member.userId,
    ]);
  });

  test("a crash in its own run: the next try of that step finishes it", async () => {
    const { member } = await open();
    const closing = await waitingOn(`close:${member.userId}`);
    const { run } = await asked(member);
    await diedAfterDeleting(member.userId);
    await letItGo(closing);
    for (const r of [closing, run]) await ended(r);
    expect(await noteOf(member.userId)).toBeUndefined();
  });
});

describe("sweeping", () => {
  const aged = (id: string, minutes: number) =>
    owner.query("update auth.closing set tried_at = $2 where id = $1", [
      id,
      new Date(Date.now() - minutes * 60_000),
    ]);

  test("what is left of two hours ago is finished, what is left of five minutes ago is not touched", async () => {
    const [old, young] = [await open(), await open()];
    const runs = [
      (await asked(old.member)).run,
      (await asked(young.member)).run,
    ];
    for (const [{ member }, minutes] of [
      [old, 120],
      [young, 5],
    ] as const) {
      await diedAfterDeleting(member.userId);
      await aged(member.userId, minutes);
    }
    await sweep(new Date());
    expect(await noteOf(old.member.userId)).toBeUndefined();
    await until(async () => expect(await runs[0].status).not.toBe("running"));
    expect(await noteOf(young.member.userId)).toBeDefined();
    expect(await runs[1].status).toBe("running");
    await closeShop(young.member.userId);
    await ended(runs[1]);
  });

  /** A deletion that has this one run left to delete, last tried this long ago. */
  const unfinished = async (runId: string, minutes: number) => {
    const id = crypto.randomUUID();
    await owner.query(
      "insert into auth.closing (id, hooks, run_ids) values ($1, '[]', $2)",
      [id, JSON.stringify([runId])],
    );
    await aged(id, minutes);
    return id;
  };
  const runId = (n: number) => `wrun_01ARZ3NDEKTSV4RRFFQ69G5FA${n}`;
  const forgetAll = (ids: string[]) =>
    owner.query("delete from auth.closing where id = any($1)", [ids]);

  test("five that can never be finished hold up no newer one, and are tried once an hour", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ids: string[] = [];
    for (let n = 0; n < 6; n++) ids.push(await unfinished(runId(n), 120 - n));
    vi.mocked(deleteRuns).mockImplementation(async (asked) => ({
      summary: {} as never,
      results: asked.map((id) =>
        id === runId(5)
          ? { runId: id, outcome: "deleted" }
          : { runId: id, outcome: "failed", code: "no", retryable: false },
      ),
    }));
    const now = new Date();
    try {
      await sweep(now);
      expect(said(log)).toHaveLength(5);
      expect(await noteOf(ids[5])).toBeDefined();
      await sweep(now);
      expect(await noteOf(ids[5])).toBeUndefined();
      // Each has had its try for this hour.
      vi.mocked(deleteRuns).mockClear();
      await sweep(now);
      expect(deleteRuns).not.toHaveBeenCalled();
      // An hour later. A sweep ahead of time would take what other tests have
      // just written down.
      for (const id of ids) await aged(id, 61);
      await sweep(now);
      const tried = vi
        .mocked(deleteRuns)
        .mock.calls.flatMap(([asked]) => asked);
      expect([...new Set(tried)].sort()).toEqual([0, 1, 2, 3, 4].map(runId));
      for (const id of ids.slice(0, 5)) expect(await noteOf(id)).toBeDefined();
    } finally {
      await forgetAll(ids);
    }
  });

  test("two sweeps at once: one of them takes it", async () => {
    const id = await unfinished(runId(6), 120);
    // Both have found it, and both want it, before either has it.
    const client = await owner.connect();
    try {
      await client.query("begin");
      await client.query(
        "select 1 from auth.closing where id = $1 for update",
        [id],
      );
      const both = [sweep(new Date()), sweep(new Date())];
      await until(async () => {
        const { rowCount } = await owner.query(
          `select 1 from pg_stat_activity
           where cardinality(pg_blocking_pids(pid)) > 0 and query like '%"closing"%'`,
        );
        expect(rowCount).toBe(2);
      }).finally(() => client.query("commit"));
      await Promise.all(both);
    } finally {
      client.release();
      await forgetAll([id]);
    }
    expect(deleteRuns).toHaveBeenCalledTimes(1);
  });

  test("a real workspace whose last run did not start: it is deleted all the same, and the sweep does the rest", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const member = await requireMember(headers);
    const { run } = await asked(member);
    vi.mocked(start).mockRejectedValueOnce(lost());
    expect(await leave(member.userId, member.workspaceId)).toBe("left");
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
    expect(await rowsOf(member)).toEqual([]);
    const { rows } = await owner.query<{ id: string }>(
      "select id from auth.closing where run_ids ? $1",
      [run.runId],
    );
    expect(rows).toHaveLength(1);
    // Too early for the sweep, then not.
    await sweep(new Date());
    expect(await noteOf(rows[0].id)).toBeDefined();
    await aged(rows[0].id, 61);
    await sweep(new Date());
    expect(await noteOf(rows[0].id)).toBeUndefined();
    const { input } = await (await getWorld()).runs.get(run.runId);
    expect(input).toBeUndefined();
  });

  test("a shop 25 hours old is swept by the next guest, one 24 hours old is not", async () => {
    const [old, young] = [await open(), await open()];
    await age(old.member.userId, 25);
    await age(young.member.userId, 24);
    const next = await open();
    expect(await guests()).toEqual([young.member.userId, next.member.userId]);
    expect(await rowsOf(old.member)).toEqual([]);
  });

  test("it closes five at most, oldest first, and one that will not close stops no other", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await crowd(7, 30);
    vi.mocked(authTransaction).mockRejectedValueOnce(lost());
    await sweep(new Date());
    expect(await guests()).toEqual(["crowd-1", "crowd-6", "crowd-7"]);
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
  });
});

/** Calls a sign-in endpoint over the web, as anyone with this cookie can. */
const web = (
  method: string,
  path: string,
  headers: Headers,
  body: unknown = {},
) => {
  const h = new Headers(headers);
  h.set("origin", env.BETTER_AUTH_URL);
  h.set("x-forwarded-for", newAddress());
  // These two take a form and refuse anything else, before any rule of ours.
  const form = ["/oauth2/token", "/oauth2/revoke"].includes(path);
  if (method !== "GET")
    h.set(
      "content-type",
      form ? "application/x-www-form-urlencoded" : "application/json",
    );
  return auth.handler(
    new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, {
      method,
      headers: h,
      body: method === "GET" ? undefined : form ? "" : JSON.stringify(body),
    }),
  );
};
const codeOf = async (res: Response) =>
  (await res.json().catch(() => null))?.code;

/** Everything a sign-in call could have changed. */
const signInRows = async ({ workspaceId, userId }: Member) => {
  const { rows } = await owner.query(
    `select
       (select name from auth.organization where id = $1) as shop,
       (select count(*) from auth.invitation where organization_id = $1) as invited,
       (select count(*) from auth.member where organization_id = $1) as members,
       (select count(*) from auth.passkey where user_id = $2) as passkeys,
       (select name from auth."user" where id = $2) as name`,
    [workspaceId, userId],
  );
  return rows[0];
};

describe("what a guest may not do", () => {
  const anyones = [
    "/get-session",
    "/sign-out",
    "/guest",
    "/magic-link/verify",
    "/passkey/generate-authenticate-options",
    "/passkey/verify-authentication",
    // Gives a guest no code, only a page. See tests/mcp-auth.test.ts.
    "/oauth2/authorize",
  ];

  test("a guest is refused every sign-in endpoint that is not on the list", async () => {
    // What the library says when a call gets as far as its own checks.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const guest = await open();
    const real = await createWorkspace(await signIn(newEmail()), "Tarn");
    const endpoints = Object.values(auth.api) as unknown as {
      path?: string;
      options: { method: string | string[] };
      (input: unknown): Promise<unknown>;
    }[];
    const listed = endpoints.filter(
      ({ path }) =>
        path && !anyones.includes(path) && !path.startsWith("/sign-in/"),
    );
    // Those that end the session go last, or the admin would be nobody after.
    listed.sort(
      (a, b) =>
        Number(a.path?.startsWith("/revoke")) -
        Number(b.path?.startsWith("/revoke")),
    );
    expect(await auth.api.listPasskeys({ headers: real.headers })).toEqual([]);
    // These are off for everyone, admins too. See tests/invite.test.ts, and
    // tests/mcp-auth.test.ts for those that came with the AI apps.
    const off: string[] = auth.options.disabledPaths;
    expect(off.filter((path) => !closedPaths.includes(path))).toHaveLength(5);
    const refused: string[] = [];
    let revoking = false;
    for (const endpoint of listed) {
      const { path, options } = endpoint;
      const method = [options.method].flat()[0];
      const url = (path as string).replace(/:\w+/g, "x");
      const res = await web(method, url, guest.headers);
      if (off.includes(path as string)) {
        expect([path, res.status]).toEqual([path, 404]);
        // Behind that the rule for guests holds as well.
        await expect(
          endpoint({ headers: guest.headers, body: {} }),
        ).rejects.toMatchObject({ body: { code: "GUEST" } });
      } else
        expect([path, res.status, await codeOf(res)]).toEqual([
          path,
          403,
          "GUEST",
        ]);
      refused.push(`${method} ${path}`);
      // A session that had ended would not be told GUEST either.
      if (path?.startsWith("/revoke") && !revoking) {
        revoking = true;
        expect((await requireMember(real.headers)).workspaceId).toBe(
          real.workspaceId,
        );
      }
      const admins = await web(method, url, real.headers);
      expect([path, await codeOf(admins)]).not.toEqual([path, "GUEST"]);
    }
    expect(revoking).toBe(true);
    expect(refused.length).toBeGreaterThan(30);
    expect(refused).toEqual(
      expect.arrayContaining([
        "GET /passkey/generate-register-options",
        "POST /organization/invite-member",
        "POST /organization/leave",
        "POST /organization/remove-member",
        "POST /organization/update",
        "POST /organization/delete",
        "POST /update-user",
      ]),
    );

    // The server's own calls run the same hook, those without a path too.
    const pathless = endpoints.filter(({ path }) => !path);
    expect(pathless.length).toBeGreaterThan(0);
    for (const call of pathless)
      await expect(
        call({ headers: guest.headers, body: {} }),
      ).rejects.toMatchObject({ body: { code: "GUEST" } });
    await expect(
      auth.api.listPasskeys({ headers: guest.headers }),
    ).rejects.toMatchObject({ body: { code: "GUEST" } });
    // And the guard still reads who is asking.
    expect(await requireMember(guest.headers)).toEqual(guest.member);
  });

  test.for([
    {
      name: "add a passkey",
      method: "GET",
      path: "/passkey/generate-register-options",
      body: () => ({}),
    },
    {
      name: "invite",
      method: "POST",
      path: "/organization/invite-member",
      body: () => ({ email: newEmail(), role: "viewer" }),
      // Off for everyone.
      answer: [404, undefined],
    },
    {
      name: "rename the shop",
      method: "POST",
      path: "/organization/update",
      body: () => ({ data: { name: "Mine now" } }),
    },
    {
      name: "delete the shop",
      method: "POST",
      path: "/organization/delete",
      body: (m: Member) => ({ organizationId: m.workspaceId }),
      // Off for everyone.
      answer: [404, undefined],
    },
  ])("$name", async ({ method, path, body, answer = [403, "GUEST"] }) => {
    const { member, headers } = await open();
    const before = await signInRows(member);
    const res = await web(method, path, headers, body(member));
    expect([res.status, await codeOf(res)]).toEqual(answer);
    expect(await signInRows(member)).toEqual(before);
  });

  test("a session that cannot be looked up lets nothing through", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, headers } = await open();
    const before = await signInRows(member);
    const { internalAdapter } = await auth.$context;
    vi.spyOn(internalAdapter, "findSession").mockRejectedValueOnce(lost());
    await expect(
      web("POST", "/organization/update", headers, {
        data: { name: "Mine now" },
      }),
    ).rejects.toThrow("connection lost");
    expect(await signInRows(member)).toEqual(before);
  });

  test.for([
    "/organization/update/",
    "//organization/update",
    "/Organization/Update",
    "/organization%2Fupdate",
    "/sign-in/../organization/update",
    "/sign-in/%2e%2e/organization/update",
    "/sign-in/..%2Forganization/update",
  ])("%s gets no further", async (path) => {
    const { member, headers } = await open();
    const before = await signInRows(member);
    const res = await web("POST", path, headers, {
      data: { name: "Mine now" },
    });
    expect([403, 404]).toContain(res.status);
    expect(await signInRows(member)).toEqual(before);
  });
});

/** Sample cases a shop already has, as rows alone. */
const fill = (member: Member, n: number) =>
  withWorkspace(member.workspaceId, async (tx) => {
    for (let i = 0; i < n; i++)
      await openCase(tx, {
        fromEmail: "kim@example.com",
        subject: "Torn hat",
        message: "It came torn.",
      });
  });
const count = (member: Member) =>
  withWorkspace(member.workspaceId, async (tx) => ({
    cases: await tx.$count(cases),
    orders: await tx.$count(shopOrders),
  }));

describe("what a guest has only so much of", () => {
  test("the 11th sample case is refused, also when two are pressed at once", async () => {
    const { member, headers } = await open();
    await fill(member, 9);
    // With two connections ready the two really run side by side.
    await Promise.all([count(member), count(member)]);
    const both = await Promise.all([
      startSampleCase(member, "asks"),
      startSampleCase(member, "asks"),
    ]);
    expect(both.filter((made) => made === "full")).toHaveLength(1);
    // Nothing was ordered for the one refused.
    expect(await count(member)).toEqual({ cases: 10, orders: 1201 });
    expect(await startSampleCase(member, "acts")).toBe("full");
    asking = headers;
    expect(await runSampleAction()).toEqual({
      problem:
        "A guest shop opens 10 cases, sample cases and tickets together, and this one has them. The cases on the front page still work.",
    });
    expect(await count(member)).toEqual({ cases: 10, orders: 1201 });
  });

  test("a real shop has no such cap", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const member = await requireMember(headers);
    await fill(member, 10);
    await sample(member);
    expect((await count(member)).cases).toBe(11);
  });

  test("a sample whose run does not start says so, and is not left working", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, headers } = await open();
    asking = headers;
    vi.mocked(start).mockRejectedValueOnce(lost());
    expect(await runSampleAction()).toEqual({
      problem: "The sample case didn't start. Try again in a minute.",
    });
    // Runs of the tests before may still say that their shop is gone.
    expect(log).toHaveBeenCalledWith("sample: connection lost");
    // It stays, since the app may not delete a case, and counts as one.
    const left = await withWorkspace(member.workspaceId, (tx) =>
      tx.select({ state: cases.state }).from(cases),
    );
    expect(left).toEqual([{ state: "taken_over" }]);
  });
});

describe("closing now", () => {
  test("closing now deletes the shop and the session", async () => {
    const { member, headers } = await open();
    const closing = await waitingOn(`close:${member.userId}`);
    asking = headers;
    expect(await closeShopAction()).toBe("left");
    await ended(closing);
    expect(await rowsOf(member)).toEqual([]);
    // The cookie the browser still has is nobody's: the sign-in screen shows
    // its form, and the next call for a session takes the cookie away.
    await expect(requireMember(headers)).rejects.toThrow("signed_out");
    const res = await getSession(headers);
    expect(await res.json()).toBeNull();
    expect(res.headers.getSetCookie().join()).toMatch(
      /session_token=;[^,]*Max-Age=0/,
    );
    // And a second press, from a tab left open, goes to the same place.
    expect(await closeShopAction()).toBe("left");
  });

  test("closing now refuses a real account", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const member = await requireMember(headers);
    const before = await rowsOf(member);
    asking = headers;
    expect(await closeShopAction()).toEqual({
      problem: "Only a guest shop can be closed.",
    });
    expect(await rowsOf(member)).toEqual(before);
  });

  test("its runs cannot be told yet: it is closed, and nobody hears otherwise", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, headers } = await open();
    asking = headers;
    vi.mocked(wake).mockRejectedValue(lost());
    expect(await closeShopAction()).toBe("left");
    expect(await rowsOf(member)).toEqual([]);
    vi.mocked(wake).mockReset();
    await closeShop(member.userId);
    expect(await noteOf(member.userId)).toBeUndefined();
  });

  test.for([
    ["after it was closed", true],
    ["before it was", false],
  ] as const)("the sign-in cannot be looked at again %s: it says neither", async ([
    ,
    closed,
  ]) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, headers } = await open();
    asking = headers;
    const really = auth.api.getSession;
    vi.spyOn(auth.api, "getSession")
      .mockImplementationOnce(really)
      .mockRejectedValueOnce(lost());
    if (closed) vi.mocked(wake).mockRejectedValue(lost());
    else vi.mocked(authTransaction).mockRejectedValueOnce(lost());
    expect(await closeShopAction()).toEqual({
      problem:
        "No reply came back, so this may or may not have gone through. Reload the page to see.",
    });
    expect((await rowsOf(member)).length === 0).toBe(closed);
    vi.mocked(wake).mockReset();
    await closeShop(member.userId);
  });

  test("closing that fails says so, and the shop stays", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, headers } = await open();
    const before = await rowsOf(member);
    asking = headers;
    vi.mocked(authTransaction).mockRejectedValueOnce(lost());
    expect(await closeShopAction()).toEqual({
      problem: "The shop didn't close. Try again.",
    });
    expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
    expect(await rowsOf(member)).toEqual(before);
  });
});
