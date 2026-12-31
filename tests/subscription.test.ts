import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { BillingDown, billing, Refused, type Remote } from "@/billing/razorpay";
import {
  cancelPlan,
  lockWait,
  planNow,
  standing,
  subscribe,
  sync,
  syncHere,
} from "@/billing/subscription";
import { authDb } from "@/db/client";
import { leave } from "@/leaving/close";
import { person } from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const ENDED = ["cancelled", "completed", "expired"];

/** A promise that is kept when it is told to be. */
const gate = () => {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { passed, open };
};

/**
 * Stands in for Razorpay: what it holds, and every call it got. `before` runs
 * when a call has arrived, `after` when it was done and its answer is under way.
 */
let razorpay: {
  has: Map<string, { status: string; currentEnd: Date | null; ends?: true }>;
  calls: string[];
  paise: number | null;
  before: (call: string) => unknown;
  after: (call: string) => unknown;
};
const down = () => {
  throw new BillingDown("Razorpay did not answer in 8 seconds");
};
/** Answers the calls of this copy of the app. */
function standIn(app: typeof billing) {
  const linkOf = (id: string) => `https://rzp.io/rzp/${id}`;
  const answer = (id: string, paise: number | null): Remote => {
    const it = razorpay.has.get(id);
    if (!it) throw new Refused(400);
    const { status, currentEnd } = it;
    return { id, status, currentEnd, url: linkOf(id), paise };
  };
  const call = async (what: string, does: () => Remote) => {
    razorpay.calls.push(what);
    await razorpay.before(what);
    const said = does();
    await razorpay.after(what);
    return said;
  };
  vi.spyOn(app, "create").mockImplementation(() =>
    call("create", () => {
      const id = `sub_${randomUUID().replaceAll("-", "")}`;
      razorpay.has.set(id, { status: "created", currentEnd: null });
      return answer(id, razorpay.paise);
    }),
  );
  vi.spyOn(app, "read").mockImplementation((id) =>
    call("read", () => answer(id, null)),
  );
  vi.spyOn(app, "cancel").mockImplementation((id, when) =>
    call(`cancel ${when}`, () => {
      const it = razorpay.has.get(id);
      if (!it) throw new Refused(400);
      if (ENDED.includes(it.status)) return answer(id, null);
      if (when === "now") it.status = "cancelled";
      else {
        if (it.status !== "active") throw new Refused(400);
        // A second time gets the same yes: tried on the test account.
        it.ends = true;
      }
      return answer(id, 399_900);
    }),
  );
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  razorpay = {
    has: new Map(),
    calls: [],
    paise: 399_900,
    before: () => {},
    after: () => {},
  };
  standIn(billing);
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** Someone with this role in a workspace of their own. */
async function someone(role: Role = "admin"): Promise<Member> {
  const workspaceId = await bareWorkspace();
  const { userId } = await person(workspaceId, role);
  return { userId, workspaceId, role };
}
type Row = {
  id: string;
  status: string;
  current_end: Date | null;
  cancel_asked_at: Date | null;
  cancel_known_at: Date | null;
  checked_at: Date;
  live: boolean;
};
const rows = async (workspaceId: string) =>
  (
    await owner.query<Row>(
      "select * from auth.subscription where organization_id = $1 order by created_at",
      [workspaceId],
    )
  ).rows;
/** A subscription that we have, and that Razorpay has as `there`. */
async function has(
  workspaceId: string,
  status: string,
  {
    end = null as Date | null,
    checked = ago(0),
    created = ago(0),
    there = status as string | null,
    thereEnd = end as Date | null,
  } = {},
) {
  const id = `sub_${randomUUID().replaceAll("-", "")}`;
  await owner.query(
    `insert into auth.subscription (id, organization_id, status, current_end, url, checked_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      workspaceId,
      status,
      end,
      `https://rzp.io/rzp/${id}`,
      checked,
      created,
    ],
  );
  if (there !== null)
    razorpay.has.set(id, { status: there, currentEnd: thereEnd });
  return id;
}
const nextMonth = () => new Date(Date.now() + 20 * DAY);
/** Its result, unless it waits for a Razorpay that never answers. */
const soon = <T>(what: Promise<T>, ms = 8_000) =>
  Promise.race([what, pause(ms, "still waiting" as const)]);
const until = (what: () => unknown) => vi.waitFor(what, { timeout: 5_000 });
/** Another server with the same database: nothing in memory is shared. */
async function anotherServer() {
  vi.resetModules();
  const app = await import("@/billing/subscription");
  standIn((await import("@/billing/razorpay")).billing);
  return app;
}

describe("which plan a workspace has", () => {
  test.each([
    ["active", "team"],
    ["pending", "team"],
    ["created", "sandbox"],
    ["authenticated", "sandbox"],
    ["halted", "sandbox"],
    ["paused", "sandbox"],
    ["cancelled", "sandbox"],
    ["completed", "sandbox"],
    ["expired", "sandbox"],
    ["a_word_nobody_knows", "sandbox"],
  ])("%s is %s, whatever the date says", async (status, plan) => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    const [end, checked] = [nextMonth(), ago(5 * HOUR)];
    const id = await has(a, status, { end, checked });
    expect(await standing(a)).toEqual({
      plan,
      holds: plan,
      status,
      until: plan === "team" ? end : null,
      ending: false,
      endingKnown: false,
      // Razorpay's page still opens after the end, and nobody should pay there.
      url: ENDED.includes(status) ? null : `https://rzp.io/rzp/${id}`,
      checkedAt: checked,
    });
    expect(await planNow(a, new Date())).toBe(plan);
    expect(await planNow(b, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual([]);
  });

  test("no subscription, also while another workspace has one", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    await has(a, "active", { end: nextMonth() });
    expect(await standing(b)).toEqual({
      plan: "sandbox",
      holds: "sandbox",
      status: null,
      until: null,
      ending: false,
      endingKnown: false,
      url: null,
      checkedAt: null,
    });
  });

  test("the newest counts", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    await has(a, "cancelled", { created: ago(9 * DAY) });
    await has(a, "active", { created: ago(DAY), end: nextMonth() });
    await has(b, "expired", { created: ago(9 * DAY) });
    await has(b, "cancelled", { created: ago(DAY) });
    expect((await standing(a)).status).toBe("active");
    expect((await standing(b)).status).toBe("cancelled");
  });
});

describe("the table", () => {
  test("holds one that goes on for each workspace, and any number that ended", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    for (const status of ENDED) await has(a, status);
    await has(a, "halted");
    await has(b, "active");
    await expect(has(a, "created")).rejects.toMatchObject({ code: "23505" });
  });

  // `has` writes what the code before live keys writes: nothing of the mode.
  test("one of the test and a live one go on side by side, and no second of either", async () => {
    const a = await bareWorkspace();
    await has(a, "active");
    expect(await rows(a)).toMatchObject([{ live: false }]);
    const live = () =>
      owner.query(
        `insert into auth.subscription (id, organization_id, status, url, live)
         values ($1, $2, 'created', 'https://rzp.io/rzp/x', true)`,
        [`sub_${randomUUID().replaceAll("-", "")}`, a],
      );
    await live();
    for (const second of [live, () => has(a, "halted")])
      await expect(second()).rejects.toMatchObject({ code: "23505" });
  });

  test("goes with its workspace", async () => {
    const a = await bareWorkspace();
    await has(a, "active");
    await owner.query("delete from auth.organization where id = $1", [a]);
    expect(await rows(a)).toEqual([]);
  });

  test("the sign-in role changes only what Razorpay says, and the shop's role reads nothing", async () => {
    const id = await has(await bareWorkspace(), "active");
    const [signIn, shop] = [
      process.env.AUTH_DATABASE_URL,
      process.env.DATABASE_URL,
    ].map((connectionString) => new pg.Client({ connectionString }));
    await signIn.connect();
    await shop.connect();
    const no = { code: "42501" };
    try {
      for (const change of [
        "update auth.subscription set organization_id = organization_id where id = $1",
        "update auth.subscription set url = url where id = $1",
        "update auth.subscription set live = true where id = $1",
        "delete from auth.subscription where id = $1",
      ])
        await expect(signIn.query(change, [id])).rejects.toMatchObject(no);
      await expect(
        shop.query("select * from auth.subscription"),
      ).rejects.toMatchObject(no);
    } finally {
      await signIn.end();
      await shop.end();
    }
  });
});

describe("starting Team", () => {
  test.each(["viewer", "approver"] as const)("a %s may not", async (role) => {
    const who = await someone(role);
    expect(await subscribe(who)).toBe("forbidden");
    expect(razorpay.calls).toEqual([]);
  });

  test("a guest may not, though they are the admin of their shop", async () => {
    const who = await someone();
    expect(await subscribe({ ...who, guest: true })).toBe("guest");
    expect(razorpay.calls).toEqual([]);
  });

  test("gives the link, and the same one until it is paid", async () => {
    const [who, other] = [await someone(), await someone()];
    const first = await subscribe(who);
    const [row, ...more] = await rows(who.workspaceId);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ status: "created", current_end: null });
    expect(first).toEqual({ url: `https://rzp.io/rzp/${row.id}` });
    expect(await subscribe(who)).toEqual(first);
    expect(razorpay.calls).toEqual(["create"]);
    expect(await rows(other.workspaceId)).toEqual([]);
    expect(await subscribe(other)).not.toEqual(first);
  });

  test("two presses at the same moment: one subscription, one link", async () => {
    const who = await someone();
    razorpay.before = () => pause(200);
    const [a, b] = await Promise.all([subscribe(who), subscribe(who)]);
    expect(a).toEqual({ url: expect.any(String) });
    expect(b).toEqual(a);
    expect(razorpay.calls).toEqual(["create"]);
    expect(await rows(who.workspaceId)).toHaveLength(1);
  });

  test("two presses that reach two servers: the same", async () => {
    const who = await someone();
    const there = await anotherServer();
    // It has its connections, so that only the lock can hold it up.
    await there.standing(who.workspaceId);
    razorpay.before = () => pause(1_500);
    const [a, b] = await Promise.all([subscribe(who), there.subscribe(who)]);
    expect(a).toEqual({ url: expect.any(String) });
    expect(b).toEqual(a);
    expect(razorpay.calls).toEqual(["create"]);
  });

  test.each([
    "active",
    "pending",
    "authenticated",
    "a_word_nobody_knows",
  ])("while it is %s: there already", async (status) => {
    const who = await someone();
    await has(who.workspaceId, status);
    expect(await subscribe(who)).toBe("already");
    expect(razorpay.calls).toEqual([]);
  });

  test.each(ENDED)("after one that is %s: a new one", async (status) => {
    const who = await someone();
    await has(who.workspaceId, status, { end: nextMonth(), created: ago(DAY) });
    expect(await subscribe(who)).toEqual({ url: expect.any(String) });
    expect(razorpay.calls).toEqual(["create"]);
    expect((await standing(who.workspaceId)).status).toBe("created");
  });

  test.each([
    "halted",
    "paused",
  ])("one that is %s is cancelled first", async (status) => {
    const who = await someone();
    const old = await has(who.workspaceId, status, { created: ago(DAY) });
    const got = await subscribe(who);
    expect(razorpay.calls).toEqual(["read", "cancel now", "create"]);
    expect(razorpay.has.get(old)?.status).toBe("cancelled");
    const [first, second] = await rows(who.workspaceId);
    expect(first).toMatchObject({ id: old, status: "cancelled" });
    expect(got).toEqual({ url: `https://rzp.io/rzp/${second.id}` });
  });

  test("halted here, but paid at Razorpay meanwhile: it is not cancelled", async () => {
    const who = await someone();
    const end = nextMonth();
    await has(who.workspaceId, "halted", { there: "active", thereEnd: end });
    expect(await subscribe(who)).toBe("already");
    expect(razorpay.calls).toEqual(["read"]);
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "team",
      until: end,
    });
  });

  test("halted, and Razorpay does not answer: nothing is started", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "halted");
    for (const silent of ["read", "cancel now"]) {
      razorpay.before = (call) => call === silent && down();
      expect(await subscribe(who)).toBe("down");
    }
    expect(razorpay.calls).not.toContain("create");
    expect(await rows(who.workspaceId)).toMatchObject([
      { id, status: "halted" },
    ]);
  });

  test.each([
    100,
    null,
  ])("a price of %s and not the plan's: cancelled at once", async (paise) => {
    const who = await someone();
    razorpay.paise = paise;
    expect(await subscribe(who)).toBe("down");
    expect(razorpay.calls).toEqual(["create", "cancel now"]);
    expect([...razorpay.has.values()].map((s) => s.status)).toEqual([
      "cancelled",
    ]);
    expect(await rows(who.workspaceId)).toEqual([]);
  });

  test("Razorpay does not answer, or says no: down, and the next press works", async () => {
    const who = await someone();
    razorpay.before = down;
    expect(await subscribe(who)).toBe("down");
    razorpay.before = () => {
      throw new Refused(400);
    };
    expect(await subscribe(who)).toBe("down");
    razorpay.before = () => {};
    // It was made, and the answer was lost.
    razorpay.after = down;
    expect(await subscribe(who)).toBe("down");
    expect(await rows(who.workspaceId)).toEqual([]);
    razorpay.after = () => {};
    expect(await subscribe(who)).toEqual({ url: expect.any(String) });
    expect(await rows(who.workspaceId)).toHaveLength(1);
    expect(log.mock.calls.flat()).toEqual([
      "starting a plan: Razorpay did not answer in 8 seconds",
      "starting a plan: Razorpay refused: 400",
      "starting a plan: Razorpay did not answer in 8 seconds",
    ]);
  });

  test("a mistake of ours is not told as Razorpay's silence", async () => {
    const who = await someone();
    razorpay.before = () => {
      throw new Error("Razorpay is not set up");
    };
    await expect(subscribe(who)).rejects.toThrow("Razorpay is not set up");
  });

  test("it could not be stored: no link, and the next press leaves one", async () => {
    const who = await someone();
    const lost = async () => {
      throw new Error("Failed query: secret", { cause: new Error("lost") });
    };
    vi.spyOn(authDb, "insert").mockReturnValueOnce({
      values: () => ({ onConflictDoNothing: () => ({ returning: lost }) }),
    } as never);
    expect(await subscribe(who)).toBe("down");
    expect(log.mock.calls.flat()).toEqual(["storing a subscription: lost"]);
    const second = await subscribe(who);
    const stored = await rows(who.workspaceId);
    expect(stored).toHaveLength(1);
    expect(second).toEqual({ url: `https://rzp.io/rzp/${stored[0].id}` });
  });

  test("it was stored, and only that answer was lost: the next press gives its link", async () => {
    const who = await someone();
    const insert = authDb.insert.bind(authDb);
    vi.spyOn(authDb, "insert").mockImplementationOnce(((table: never) => ({
      values: (v: never) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            await insert(table).values(v);
            throw new Error("connection lost");
          },
        }),
      }),
    })) as never);
    expect(await subscribe(who)).toBe("down");
    const [{ id }] = await rows(who.workspaceId);
    expect(await subscribe(who)).toEqual({ url: `https://rzp.io/rzp/${id}` });
    expect(razorpay.calls).toEqual(["create"]);
  });

  test("the lock was lost and another press stored one: this one's link is not given", async () => {
    const who = await someone();
    let theirs = "";
    razorpay.after = async () => {
      theirs = await has(who.workspaceId, "created");
    };
    expect(await subscribe(who)).toBe("down");
    expect(await rows(who.workspaceId)).toMatchObject([{ id: theirs }]);
  });

  test("the workspace is deleted meanwhile: that does not wait, and no link is given", async () => {
    const [who, other] = [await someone(), await someone()];
    const thinking = gate();
    razorpay.before = () => thinking.passed;
    const pressed = subscribe(who);
    await until(() => expect(razorpay.calls).toEqual(["create"]));
    expect(await soon(leave(who.userId, who.workspaceId))).toBe("left");
    thinking.open();
    expect(await pressed).toBe("down");
    expect(await rows(who.workspaceId)).toEqual([]);
    expect(await subscribe(other)).toEqual({ url: expect.any(String) });
  });
});

describe("once payments are real", () => {
  /** An admin of a connected store whose workspace got Team with a test card. */
  const tester = async (
    status = "active",
    more: Parameters<typeof has>[2] = { end: nextMonth() },
  ) => {
    const who = await someone();
    await storeIn(who.workspaceId);
    const id = await has(who.workspaceId, status, more);
    const [before] = await rows(who.workspaceId);
    return { who, id, before };
  };

  test.each([
    // The paid month goes on, or is over and Razorpay would be asked about it.
    ["active", { end: nextMonth() }],
    ["active", { end: ago(HOUR), checked: ago(2 * HOUR) }],
    ["pending", { end: ago(HOUR), checked: ago(2 * HOUR) }],
    ["created", { checked: ago(2 * HOUR) }],
    ["halted", { checked: ago(2 * HOUR) }],
  ])("one of the test that is %s gives Sandbox at once, and Razorpay is asked nothing about it", async (status, more) => {
    const { who, id, before } = await tester(status, more);
    liveKeys();
    expect(await planNow(who.workspaceId, new Date())).toBe("sandbox");
    expect(await standing(who.workspaceId)).toEqual({
      plan: "sandbox",
      holds: "sandbox",
      status: null,
      until: null,
      ending: false,
      endingKnown: false,
      url: null,
      checkedAt: null,
    });
    expect(await syncHere(who.workspaceId)).toBe(true);
    await sync(id);
    expect(await cancelPlan(who)).toBe("none");
    expect(razorpay.calls).toEqual([]);
    expect(await rows(who.workspaceId)).toEqual([before]);
    expect(log).not.toHaveBeenCalled();
  });

  test("a new one starts beside it, is paid, holds and ends, and the old one is left alone", async () => {
    const { who, before } = await tester();
    liveKeys();
    const started = await subscribe(who);
    const [, made] = await rows(who.workspaceId);
    expect(made).toMatchObject({ status: "created", live: true });
    expect(started).toEqual({ url: `https://rzp.io/rzp/${made.id}` });
    expect(await subscribe(who)).toEqual(started);
    expect(await planNow(who.workspaceId, new Date())).toBe("sandbox");

    razorpay.has.set(made.id, { status: "active", currentEnd: nextMonth() });
    await sync(made.id);
    expect(await planNow(who.workspaceId, new Date())).toBe("team");
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "team",
      ending: false,
    });
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.has.get(made.id)?.ends).toBe(true);
    expect(razorpay.has.get(before.id)?.ends).toBeUndefined();
    expect(razorpay.calls).toEqual(["create", "read", "read", "cancel at_end"]);
    expect((await rows(who.workspaceId))[0]).toEqual(before);
  });

  test("two presses that reach two servers, beside one of the test: one new one, one link", async () => {
    const { who, before } = await tester();
    liveKeys();
    const there = await anotherServer();
    // It has read its own settings, of the test, while it was loaded.
    liveKeys((await import("@/lib/env")).env);
    // It has its connections, so that only the lock can hold it up.
    await there.standing(who.workspaceId);
    razorpay.before = () => pause(1_500);
    const [a, b] = await Promise.all([subscribe(who), there.subscribe(who)]);
    expect(razorpay.calls).toEqual(["create"]);
    const [old, made, ...rest] = await rows(who.workspaceId);
    expect(rest).toEqual([]);
    expect(old).toEqual(before);
    expect(made).toMatchObject({ status: "created", live: true });
    expect(a).toEqual({ url: `https://rzp.io/rzp/${made.id}` });
    expect(b).toEqual(a);
  });

  test("one that Razorpay gave up on in the test is not cancelled for the new one", async () => {
    const { who } = await tester("halted");
    liveKeys();
    expect(await subscribe(who)).toEqual({ url: expect.any(String) });
    expect(razorpay.calls).toEqual(["create"]);
  });

  const NO_STORE = [
    ["a sample shop", null],
    ["a store that was never connected", "new"],
    ["a store whose access was lost", "lost"],
    ["a store that was removed", "removed"],
  ] as const;
  const live = async (ws: string, status: string) => {
    const id = await has(ws, status, {
      end: status === "active" ? nextMonth() : null,
    });
    await owner.query(
      "update auth.subscription set live = true where id = $1",
      [id],
    );
    return id;
  };

  test.each(
    NO_STORE,
  )("%s starts none, takes up none, and Razorpay is asked nothing", async (_, state) => {
    for (const status of [null, "created", "halted", "paused"]) {
      const who = await someone();
      if (state) await storeIn(who.workspaceId, state);
      if (status) await live(who.workspaceId, status);
      const before = await rows(who.workspaceId);
      liveKeys();
      expect(await subscribe(who), `${status}`).toBe("no_store");
      expect(await rows(who.workspaceId)).toEqual(before);
    }
    expect(razorpay.calls).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  test.each(NO_STORE)("%s ends what it has", async (_, state) => {
    liveKeys();
    for (const [status, how] of [
      ["active", "cancel at_end"],
      ["pending", "cancel now"],
      ["created", "cancel now"],
      ["halted", "cancel now"],
    ]) {
      const who = await someone();
      if (state) await storeIn(who.workspaceId, state);
      await live(who.workspaceId, status);
      expect(await cancelPlan(who)).toBe("ok");
      expect(razorpay.calls.splice(0)).toEqual(["read", how]);
    }
  });

  test("the store is removed between the start and the payment: Team is paid and holds, and ends as ever", async () => {
    const who = await someone();
    const ws = who.workspaceId;
    await storeIn(ws);
    liveKeys();
    expect(await subscribe(who)).toEqual({ url: expect.any(String) });
    await storeIn(ws, "removed");
    // The link is not given again, but Razorpay's page may still be open.
    expect(await subscribe(who)).toBe("no_store");
    const [made] = await rows(ws);
    razorpay.has.set(made.id, { status: "active", currentEnd: nextMonth() });
    await sync(made.id);
    expect(await planNow(ws, new Date())).toBe("team");
    expect(await cancelPlan(who)).toBe("ok");
    expect(await standing(ws)).toMatchObject({
      plan: "team",
      ending: true,
      endingKnown: true,
    });
    expect(razorpay.calls).toEqual(["create", "read", "read", "cancel at_end"]);
  });

  test("a live one counts for nothing where payments are a test", async () => {
    const who = await someone();
    await has(who.workspaceId, "active", { end: nextMonth() });
    await owner.query(
      "update auth.subscription set live = true where organization_id = $1",
      [who.workspaceId],
    );
    expect(await planNow(who.workspaceId, new Date())).toBe("sandbox");
    expect(await cancelPlan(who)).toBe("none");
    expect(razorpay.calls).toEqual([]);
  });
});

describe("asking what holds now", () => {
  test("keeps the answer, for this one alone", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    const end = nextMonth();
    const checked = ago(DAY);
    const id = await has(a, "created", {
      checked,
      there: "active",
      thereEnd: end,
    });
    const other = await has(b, "created", { checked, there: "active" });
    await sync(id);
    const [row] = await rows(a);
    expect(row).toMatchObject({ status: "active", current_end: end });
    expect(+row.checked_at).toBeGreaterThan(+ago(HOUR));
    expect(await rows(b)).toMatchObject([
      { id: other, status: "created", checked_at: checked },
    ]);
  });

  test("one we do not know: nothing is asked", async () => {
    await sync("sub_Unknown");
    expect(razorpay.calls).toEqual([]);
  });

  test.each([
    ["does not answer", "active", down],
    ["does not know it any more", null, () => {}],
  ] as const)("Razorpay %s: the row stays as it was", async (_, there, before) => {
    const a = await bareWorkspace();
    const id = await has(a, "active", {
      end: nextMonth(),
      checked: ago(DAY),
      there,
    });
    razorpay.before = before;
    const was = await rows(a);
    await expect(sync(id)).rejects.toBeInstanceOf(BillingDown);
    expect(await rows(a)).toEqual(was);
  });

  // Paying makes three events in a second, and the person comes back to the tab.
  test.each([
    ["first", [0, 1]],
    ["last", [1, 0]],
  ] as const)("two at once: what was asked later stays, though it is answered %s", async (_, order) => {
    const a = await bareWorkspace();
    const id = await has(a, "created");
    const answers = [gate(), gate()];
    let reads = 0;
    razorpay.after = () => answers[reads++].passed;
    const earlier = sync(id);
    await until(() => expect(reads).toBe(1));
    razorpay.has.set(id, { status: "active", currentEnd: nextMonth() });
    // Neither waits for the other: it would miss what came between.
    const later = sync(id);
    await until(() => expect(reads).toBe(2));
    const asks = [later, earlier];
    for (const i of order) {
      answers[i === 0 ? 1 : 0].open();
      await asks[i];
    }
    expect((await standing(a)).plan).toBe("team");
  });

  test("one that has ended stays ended, also for an older answer", async () => {
    const a = await bareWorkspace();
    const id = await has(a, "active", { end: nextMonth() });
    const answer = gate();
    razorpay.after = () => answer.passed;
    const asking = sync(id);
    await until(() => expect(razorpay.calls).toHaveLength(1));
    await owner.query(
      "update auth.subscription set status = 'cancelled', checked_at = $2 where id = $1",
      [id, ago(HOUR)],
    );
    // A new one goes on by now, and there is room for one.
    await has(a, "created");
    answer.open();
    await asking;
    expect((await rows(a)).map((r) => r.status).sort()).toEqual([
      "cancelled",
      "created",
    ]);
  });

  test("the end is kept also when something was asked later and answered before", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "halted");
    const answer = gate();
    razorpay.after = (call) => call === "cancel now" && answer.passed;
    const cancelling = cancelPlan(who);
    await until(() => expect(razorpay.calls).toContain("cancel now"));
    // An answer from before the cancelling, stored with a later time.
    await owner.query(
      "update auth.subscription set checked_at = now() + interval '5 seconds' where id = $1",
      [id],
    );
    answer.open();
    expect(await cancelling).toBe("ok");
    expect((await standing(who.workspaceId)).status).toBe("cancelled");
  });

  test("the workspace is deleted meanwhile: that does not wait, and nothing comes back", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "active");
    const thinking = gate();
    razorpay.before = () => thinking.passed;
    const asking = sync(id);
    await until(() => expect(razorpay.calls).toEqual(["read"]));
    expect(await soon(leave(who.userId, who.workspaceId))).toBe("left");
    thinking.open();
    await asking;
    expect(await rows(who.workspaceId)).toEqual([]);
    // Nor is anybody asked about it again.
    await sync(id);
    expect(razorpay.calls).toEqual(["read"]);
  });
});

describe("asking for the Plan page", () => {
  test("keeps the answer about the one that goes on here, and says that it came", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    const end = nextMonth();
    await has(a, "cancelled", { created: ago(DAY) });
    await has(a, "created", { there: "active", thereEnd: end });
    await has(b, "created", { there: "active", thereEnd: end });
    expect(await syncHere(a)).toBe(true);
    expect(razorpay.calls).toEqual(["read"]);
    expect(await standing(a)).toMatchObject({ holds: "team", until: end });
    expect(await standing(b)).toMatchObject({ holds: "sandbox" });
  });

  test("nothing goes on: nothing is asked", async () => {
    const [a, b] = [await bareWorkspace(), await bareWorkspace()];
    await has(a, "cancelled", { end: nextMonth() });
    for (const ws of [a, b]) expect(await syncHere(ws)).toBe(true);
    expect(razorpay.calls).toEqual([]);
  });

  test("no answer: it says so, asks each time, and the row stays as it was", async () => {
    const a = await bareWorkspace();
    const checked = ago(HOUR);
    await has(a, "active", { end: nextMonth(), checked });
    razorpay.before = down;
    for (let i = 0; i < 2; i++) expect(await syncHere(a)).toBe(false);
    expect(razorpay.calls).toHaveLength(2);
    expect((await standing(a)).checkedAt).toEqual(checked);
  });

  test("a mistake of ours is not told as Razorpay's silence", async () => {
    const a = await bareWorkspace();
    await has(a, "active", { end: nextMonth() });
    razorpay.before = () => {
      throw new Error("Razorpay is not set up");
    };
    await expect(syncHere(a)).rejects.toThrow("not set up");
  });
});

describe("cancelling", () => {
  test("only an admin, and no guest", async () => {
    const who = await someone();
    await has(who.workspaceId, "active");
    for (const other of [
      { ...who, role: "viewer" as const },
      { ...who, role: "approver" as const },
      { ...who, guest: true as const },
    ])
      expect(await cancelPlan(other)).toBe("forbidden");
    expect(razorpay.calls).toEqual([]);
  });

  test("nothing to cancel, also while another workspace has one", async () => {
    const [who, other] = [await someone(), await someone()];
    await has(other.workspaceId, "active");
    await has(who.workspaceId, "cancelled", { end: nextMonth() });
    expect(await cancelPlan(who)).toBe("none");
    expect(razorpay.calls).toEqual([]);
  });

  test("an active one ends with the paid month, and a second press gets the same yes", async () => {
    const [who, other] = [await someone(), await someone()];
    const end = nextMonth();
    const id = await has(who.workspaceId, "active", { end });
    await has(other.workspaceId, "active", { end });
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls).toEqual(["read", "cancel at_end"]);
    const ending = {
      plan: "team",
      status: "active",
      until: end,
      ending: true,
      endingKnown: true,
    };
    expect(await standing(who.workspaceId)).toMatchObject(ending);
    expect(await standing(other.workspaceId)).toMatchObject({ ending: false });
    // Always asked: what we have written down cannot keep anyone from cancelling.
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls).toEqual([
      ...["read", "cancel at_end"],
      ...["read", "cancel at_end"],
    ]);
    expect(await standing(who.workspaceId)).toMatchObject(ending);
    expect(await subscribe(who)).toBe("already");
    expect(razorpay.calls).toHaveLength(4);
    // Razorpay never says that it will end, and that does not undo it.
    await sync(id);
    expect(await standing(who.workspaceId)).toMatchObject(ending);
    razorpay.has.set(id, { status: "cancelled", currentEnd: end });
    await sync(id);
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "sandbox",
      ending: false,
      endingKnown: false,
    });
  });

  test.each([
    "created",
    "authenticated",
    "pending",
    "halted",
    "paused",
    "a_word_nobody_knows",
  ])("one that is %s ends now", async (status) => {
    const who = await someone();
    const id = await has(who.workspaceId, status);
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls).toEqual(["read", "cancel now"]);
    expect(await rows(who.workspaceId)).toMatchObject([
      { id, status: "cancelled", cancel_asked_at: null },
    ]);
  });

  test("not paid as far as we know, but paid at Razorpay: the month is not taken away", async () => {
    const who = await someone();
    const end = nextMonth();
    await has(who.workspaceId, "created", { there: "active", thereEnd: end });
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls).toEqual(["read", "cancel at_end"]);
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "team",
      until: end,
      ending: true,
    });
  });

  test("ended at Razorpay already: that is kept, and nothing is cancelled", async () => {
    const who = await someone();
    await has(who.workspaceId, "active", { there: "completed" });
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls).toEqual(["read"]);
    expect((await standing(who.workspaceId)).status).toBe("completed");
  });

  test("ended between the look and the cancelling: that is kept", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "active");
    razorpay.before = (call) =>
      call === "cancel at_end" &&
      razorpay.has.set(id, { status: "cancelled", currentEnd: null });
    expect(await cancelPlan(who)).toBe("ok");
    expect((await standing(who.workspaceId)).status).toBe("cancelled");
  });

  test("no answer to the look: nothing was asked, and nothing says so", async () => {
    const who = await someone();
    await has(who.workspaceId, "active");
    razorpay.before = down;
    expect(await cancelPlan(who)).toBe("down");
    expect(await standing(who.workspaceId)).toMatchObject({ ending: false });
  });

  test("the answer is lost: it says that it was asked, and the next press asks again", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "active", { end: nextMonth() });
    razorpay.after = (call) => call === "cancel at_end" && down();
    expect(await cancelPlan(who)).toBe("down");
    const asked = { plan: "team", ending: true, endingKnown: false };
    expect(await standing(who.workspaceId)).toMatchObject(asked);
    await sync(id);
    expect(await standing(who.workspaceId)).toMatchObject(asked);
    const [{ cancel_asked_at }] = await rows(who.workspaceId);

    razorpay.after = () => {};
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.calls.filter((c) => c === "cancel at_end")).toHaveLength(2);
    expect(razorpay.calls).not.toContain("cancel now");
    expect(razorpay.has.get(id)?.status).toBe("active");
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "team",
      ending: true,
      endingKnown: true,
    });
    expect((await rows(who.workspaceId))[0]).toMatchObject({ cancel_asked_at });
  });

  test.each([
    ["asked", null],
    ["asked, with a yes", ago(DAY)],
  ])("%s before, and now a clear no: nothing is promised any more", async (_, known) => {
    const [who, other] = [await someone(), await someone()];
    for (const { workspaceId } of [who, other]) {
      await has(workspaceId, "active", { end: nextMonth() });
      await owner.query(
        "update auth.subscription set cancel_asked_at = $2, cancel_known_at = $3 where organization_id = $1",
        [workspaceId, ago(DAY), known],
      );
    }
    razorpay.before = (call) => {
      if (call === "cancel at_end") throw new Refused(400);
    };
    expect(await cancelPlan(who)).toBe("down");
    expect(razorpay.calls).toEqual(["read", "cancel at_end"]);
    expect(await standing(who.workspaceId)).toMatchObject({
      plan: "team",
      ending: false,
      endingKnown: false,
    });
    expect((await standing(other.workspaceId)).ending).toBe(true);
  });

  test("a clear no the first time: nothing is promised, and nothing is taken away", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "active", { end: nextMonth() });
    razorpay.before = (call) => {
      if (call === "cancel at_end") throw new Refused(400);
    };
    for (let press = 0; press < 2; press++) {
      expect(await cancelPlan(who)).toBe("down");
      expect(await standing(who.workspaceId)).toMatchObject({
        plan: "team",
        ending: false,
        endingKnown: false,
      });
    }
    expect(razorpay.calls).not.toContain("cancel now");
    expect(razorpay.has.get(id)?.status).toBe("active");
  });

  test("a crash before Razorpay was asked: it is not told as sure, and the next press asks", async () => {
    const who = await someone();
    const id = await has(who.workspaceId, "active", { end: nextMonth() });
    razorpay.before = (call) => {
      if (call === "cancel at_end") throw new Error("the server went away");
    };
    await expect(cancelPlan(who)).rejects.toThrow("the server went away");
    expect(await standing(who.workspaceId)).toMatchObject({
      ending: true,
      endingKnown: false,
    });
    razorpay.before = () => {};
    expect(await cancelPlan(who)).toBe("ok");
    expect(razorpay.has.get(id)?.ends).toBe(true);
    expect(await standing(who.workspaceId)).toMatchObject({
      endingKnown: true,
    });
  });

  test("two presses that reach two servers: one after the other, and both are told yes", async () => {
    const who = await someone();
    await has(who.workspaceId, "active");
    const there = await anotherServer();
    // It has its connections, so that only the lock can hold it up.
    await there.standing(who.workspaceId);
    razorpay.before = () => pause(200);
    expect(await Promise.all([cancelPlan(who), there.cancelPlan(who)])).toEqual(
      ["ok", "ok"],
    );
    expect(razorpay.calls).toEqual([
      ...["read", "cancel at_end"],
      ...["read", "cancel at_end"],
    ]);
  });

  test("while Team is being started: one after the other", async () => {
    const who = await someone();
    const thinking = gate();
    razorpay.before = (call) => call === "create" && thinking.passed;
    const starting = subscribe(who);
    await until(() => expect(razorpay.calls).toEqual(["create"]));
    const cancelling = cancelPlan(who);
    expect(await soon(cancelling, 500)).toBe("still waiting");
    thinking.open();
    expect(await starting).toEqual({ url: expect.any(String) });
    expect(await cancelling).toBe("ok");
    expect([...razorpay.has.values()].map((s) => s.status)).toEqual([
      "cancelled",
    ]);
    expect((await standing(who.workspaceId)).status).toBe("cancelled");
  });
});

describe("the plan for a new ticket", () => {
  /** Team whose paid time was over so long ago, last looked at so long ago. */
  const late = async (over: number, checked: number, more = {}) => {
    const ws = await bareWorkspace();
    const id = await has(ws, "active", {
      end: ago(over),
      checked: ago(checked),
      ...more,
    });
    return { ws, id };
  };

  test("the paid time is over and the row is old: it asks once", async () => {
    const [a, b] = [
      await late(2 * HOUR, 3 * HOUR, { thereEnd: nextMonth() }),
      await late(2 * HOUR, 3 * HOUR, { there: "halted" }),
    ];
    for (let i = 0; i < 2; i++) {
      expect(await planNow(a.ws, new Date())).toBe("team");
      expect(razorpay.calls).toHaveLength(1);
    }
    expect(await planNow(b.ws, new Date())).toBe("sandbox");
    expect(razorpay.calls).toHaveLength(2);
  });

  test("twenty tickets at once: asked once, and all get the answer", async () => {
    const { ws } = await late(9 * DAY, 9 * DAY, { thereEnd: nextMonth() });
    razorpay.before = () => pause(200);
    const plans = await Promise.all(
      Array.from({ length: 20 }, () => planNow(ws, new Date())),
    );
    expect(plans).toEqual(Array(20).fill("team"));
    expect(razorpay.calls).toEqual(["read"]);
  });

  test("not over, or looked at within the hour: nothing is asked", async () => {
    const paid = await bareWorkspace();
    await has(paid, "active", { end: nextMonth(), checked: ago(9 * DAY) });
    const recent = await late(2 * HOUR, HOUR / 2);
    expect(await planNow(paid, new Date())).toBe("team");
    expect(await planNow(recent.ws, new Date())).toBe("team");
    expect(razorpay.calls).toEqual([]);
  });

  test("one that has ended is not asked about again", async () => {
    const ws = await bareWorkspace();
    await has(ws, "cancelled", { end: ago(DAY), checked: ago(DAY) });
    expect(await planNow(ws, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual([]);
  });

  test.each([
    ["does not answer", "active", down],
    ["does not know it any more", null, () => {}],
  ] as const)("Razorpay %s: Team for three days, then Sandbox", async (_, there, before) => {
    razorpay.before = before;
    const now = new Date();
    const plan = async (over: number) => {
      const ws = await bareWorkspace();
      const end = new Date(+now - over);
      await has(ws, "active", { end, checked: end, there });
      const { plan, holds } = await standing(ws, now);
      const given = await planNow(ws, now);
      // The Plan page says the same without asking, and what the row says too.
      expect([plan, holds]).toEqual(["team", given]);
      return given;
    };
    expect(await plan(2 * HOUR)).toBe("team");
    expect(await plan(3 * DAY)).toBe("team");
    expect(await plan(3 * DAY + 1)).toBe("sandbox");
    expect(razorpay.calls).toHaveLength(3);
  });

  test("Razorpay says itself that it is trying again: Team, however long", async () => {
    const { ws } = await late(5 * DAY, 5 * DAY, { there: "pending" });
    expect(await planNow(ws, new Date())).toBe("team");
  });

  test.each([
    "active",
    "pending",
  ])("%s without a date is asked about like the others", async (status) => {
    const ws = await bareWorkspace();
    await has(ws, status, { checked: ago(HOUR / 2) });
    expect(await planNow(ws, new Date())).toBe("team");
    expect(razorpay.calls).toEqual([]);
    const old = await bareWorkspace();
    await has(old, status, { checked: ago(2 * HOUR), there: "halted" });
    expect(await planNow(old, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual(["read"]);
  });

  test("without a date and without an answer: Team for three days after the last one", async () => {
    razorpay.before = down;
    const now = new Date();
    const plan = async (since: number) => {
      const ws = await bareWorkspace();
      await has(ws, "active", { checked: new Date(+now - since) });
      return planNow(ws, now);
    };
    expect(await plan(3 * DAY)).toBe("team");
    expect(await plan(3 * DAY + 1)).toBe("sandbox");
  });

  test.each([
    "created",
    "authenticated",
  ])("%s, and paid since, with no knock and no look at the page: it is asked, and Team holds", async (status) => {
    const ws = await bareWorkspace();
    await has(ws, status, {
      checked: ago(2 * HOUR),
      there: "active",
      thereEnd: nextMonth(),
    });
    expect((await standing(ws)).holds).toBe("sandbox");
    expect(await planNow(ws, new Date())).toBe("team");
    expect((await standing(ws)).holds).toBe("team");
    expect(razorpay.calls).toEqual(["read"]);
  });

  test("one that is not paid is asked about once an hour, and is Sandbox also in an outage", async () => {
    const ws = await bareWorkspace();
    await has(ws, "created", { checked: ago(HOUR / 2) });
    expect(await planNow(ws, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual([]);
    const old = await bareWorkspace();
    await has(old, "created", { checked: ago(9 * DAY) });
    for (let i = 0; i < 2; i++)
      expect(await planNow(old, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual(["read"]);
    razorpay.before = down;
    const silent = await bareWorkspace();
    await has(silent, "created", { checked: ago(2 * HOUR) });
    expect(await planNow(silent, new Date())).toBe("sandbox");
    expect(razorpay.calls).toEqual(["read", "read"]);
  });

  test("during an outage a ticket waits for it once a minute, not each time", async () => {
    const { ws } = await late(2 * HOUR, 2 * HOUR);
    razorpay.before = down;
    const now = Date.now();
    for (const later of [0, 30_000, 59_999])
      expect(await planNow(ws, new Date(now + later))).toBe("team");
    expect(razorpay.calls).toHaveLength(1);
    await planNow(ws, new Date(now + 60_000));
    expect(razorpay.calls).toHaveLength(2);
  });

  test("a mistake of ours does not stop a ticket either", async () => {
    const { ws } = await late(2 * HOUR, 2 * HOUR);
    razorpay.before = () => {
      throw new Error("Razorpay is not set up");
    };
    expect(await planNow(ws, new Date())).toBe("team");
    expect(log.mock.calls.flat()).toEqual([
      "asking about a plan: Razorpay is not set up",
    ]);
  });
});

describe("while Razorpay takes its time", () => {
  test("another server is gone and still has the lock: the presses end, and later ones work", async () => {
    const who = await someone();
    const gone = await owner.connect();
    const usual = lockWait.ms;
    lockWait.ms = 300;
    try {
      await gone.query("begin");
      await gone.query(
        "select pg_advisory_xact_lock(hashtext('billing'), hashtext($1))",
        [who.workspaceId],
      );
      const pressed = [subscribe(who), subscribe(who), cancelPlan(who)];
      expect(await soon(Promise.all(pressed), 6_000)).toEqual([
        "down",
        "down",
        "down",
      ]);
      expect(log.mock.calls.flat().sort()).toEqual([
        "cancelling a plan: canceling statement due to lock timeout",
        "starting a plan: canceling statement due to lock timeout",
      ]);
    } finally {
      lockWait.ms = usual;
      await gone.query("rollback");
      gone.release();
    }
    expect(usual).toBeGreaterThan(32_000);
    expect(razorpay.calls).toEqual([]);
    expect(await subscribe(who)).toEqual({ url: expect.any(String) });
  });

  test("ten presses of one workspace, and ten looks: nobody else waits", async () => {
    const [who, other] = [await someone(), await someone()];
    const looked = await Promise.all(
      Array.from({ length: 10 }, async () =>
        has(await bareWorkspace(), "active"),
      ),
    );
    await has(other.workspaceId, "active", { end: nextMonth() });
    const thinking = gate();
    razorpay.before = () => thinking.passed;
    const starting = Array.from({ length: 10 }, () => subscribe(who));
    await until(() => expect(razorpay.calls).toEqual(["create"]));
    const cancelling = Array.from({ length: 10 }, () => cancelPlan(who));
    const looking = looked.map(sync);
    await until(() => expect(razorpay.calls).toHaveLength(11));
    expect(await soon(standing(other.workspaceId))).toMatchObject({
      plan: "team",
    });
    expect(await soon(planNow(other.workspaceId, new Date()))).toBe("team");
    // A case is stored with a key to this row.
    expect(
      await soon(
        owner.query(
          "select 1 from auth.organization where id = $1 for key share",
          [who.workspaceId],
        ),
      ),
    ).toMatchObject({ rowCount: 1 });
    thinking.open();
    const links = await Promise.all(starting);
    expect(new Set(links.map((l) => JSON.stringify(l))).size).toBe(1);
    expect(await Promise.all(cancelling)).toEqual(Array(10).fill("ok"));
    await Promise.all(looking);
  });

  test("many workspaces press at once: the rest are told no, and pages do not wait", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => someone()));
    const thinking = gate();
    razorpay.before = () => thinking.passed;
    const pressed = all.map((who) => subscribe(who));
    await until(() => expect(razorpay.calls).toHaveLength(3));
    expect(await soon(standing(all[5].workspaceId))).toMatchObject({
      plan: "sandbox",
    });
    thinking.open();
    const said = await Promise.all(pressed);
    expect(said.filter((s) => s === "down")).toHaveLength(3);
    // Their next press works.
    for (const who of all)
      expect(await subscribe(who)).toEqual({ url: expect.any(String) });
  });
});
