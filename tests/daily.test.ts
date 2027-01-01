import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { inspect } from "node:util";
import {
  CLOUD_EVENT_ID_HEADER,
  CLOUD_EVENT_SOURCE_HEADER,
  CLOUD_EVENT_SPEC_VERSION_HEADER,
  CLOUD_EVENT_TYPE_HEADER,
  SCHEDULE_CLOUD_EVENT_TYPE,
  SCHEDULE_EXPRESSION_HEADER,
  SCHEDULE_ID_HEADER,
  SCHEDULE_NAME_HEADER,
  SCHEDULE_NAMESPACE_HEADER,
  SCHEDULE_SCHEDULED_AT_HEADER,
  SCHEDULE_SOURCE_HEADER,
} from "@vercel/schedules";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { deleteRuns, start } from "workflow/api";
import { maxDuration, POST } from "@/app/api/daily/route";
import { billing } from "@/billing/razorpay";
import { daily } from "@/daily/daily";
import { withWorkspace } from "@/db/client";
import { finishClosing, leave } from "@/leaving/close";
import { env } from "@/lib/env";
import { WORDS } from "../e2e/shopify-stand-in";
import { person } from "./helpers/auth";
import {
  caseOf,
  daysAgo,
  hoursAgo,
  placesOf,
  put,
  rowsIn,
  type Someone,
  someone,
  workspaceWith,
} from "./helpers/customer";
import { bareWorkspace, owner } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";
import { rowOf } from "./helpers/shopify";

// `daily` works on every store there is. So it gets a database of its own, set
// before the app reads where its database is.
const { own, shopify } = await vi.hoisted(async () => {
  const own = await (await import("./helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startShopify } = await import("./helpers/shopify");
  return { own, shopify: await startShopify() };
});
// No workflow runs here. The host starts what it is given, and deletes what it
// is told to.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  start: vi.fn(),
  resumeHook: vi.fn(async () => {}),
  getRun: () => ({ cancel: async () => {} }),
  getHookByToken: async (token: string) => ({ runId: `wrun_of_${token}` }),
  deleteRuns: vi.fn(),
}));
const deletes = async (ids: string[]) => ({
  summary: {} as never,
  results: ids.map((runId) => ({ runId, outcome: "deleted" as const })),
});

const MINUTE = 1 / 60;
let errors: ReturnType<typeof vi.spyOn>;
let lines: ReturnType<typeof vi.spyOn>;
/** Whoever a test made up. None of them may be in a log. */
let people: Someone[] = [];
const anyone = () => {
  people.push(someone());
  return people[people.length - 1];
};
beforeEach(async () => {
  people = [];
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  lines = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(start).mockImplementation((async () => ({
    runId: `wrun_${randomUUID()}`,
  })) as never);
  vi.mocked(deleteRuns).mockImplementation(deletes as never);
  await owner.query(
    `truncate auth.organization, auth."user", auth.closing, auth.rate_limit cascade`,
  );
});
afterEach(async () => {
  const text = inspect([errors.mock.calls, lines.mock.calls], { depth: 9 });
  const { rows } = await owner.query<{ id: string }>(
    `select id from auth.organization union all select address from stores
     union all select id from cases`,
  );
  for (const secret of [
    WORDS,
    "shpat_",
    "shprt_",
    "myshopify",
    ...people.flatMap((who) => Object.values(who)),
    // A letter alone, as some tests call a case, is in every line.
    ...rows.map((r) => r.id).filter((id) => id.length > 1),
  ])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
afterAll(async () => {
  shopify.close();
  await owner.end();
  await own.drop();
});

/** What it does on another day than the last one. */
async function aDay(seconds?: number) {
  await owner.query("delete from auth.rate_limit where key = 'daily'");
  await owner.query(
    "update auth.closing set tried_at = tried_at - interval '1 day'",
  );
  return daily(new Date(), seconds);
}
const nothing = {
  finished: 0,
  blanked: 0,
  started: 0,
  asked: 0,
  frozen: 0,
  failed: 0,
};
const caseIn = async (ws: string, id = "case1") =>
  (
    await owner.query(
      `select state, run_id, subject, blanked_at is not null as blank
       from cases where workspace_id = $1 and id = $2`,
      [ws, id],
    )
  ).rows[0];
const isLeft = async (id: string) =>
  (await owner.query("select from auth.closing where id = $1", [id])).rowCount;
/** The runs the host was told to delete, once each. */
const deletedRuns = () => [
  ...new Set(
    vi.mocked(deleteRuns).mock.calls.flatMap(([ids]) => ids as string[]),
  ),
];
/** Does this to the database until the test has ended. */
async function broken(how: string, repair: string) {
  onTestFinished(async () => {
    await owner.query(repair);
  });
  await owner.query(how);
}
/** From here on the database refuses this of every row where that holds. */
const refuses = (what: string, table: string, where: string) =>
  broken(
    `create function refuse() returns trigger language plpgsql as $$
       begin raise exception 'refused'; end $$;
     create trigger refuse before ${what} on ${table}
       for each row when (${where}) execute function refuse()`,
    "drop function if exists refuse cascade",
  );

test("a day on which there is nothing to do: one line says so", async () => {
  expect(await aDay()).toEqual(nothing);
  expect(lines.mock.calls).toEqual([
    ["daily: 0 finished, 0 blanked, 0 started, 0 asked, 0 frozen, 0 failed"],
  ]);
  expect(errors).not.toHaveBeenCalled();
});

describe("what is left of deletions", () => {
  /** A deletion of two hours ago, or later, that has this one run left. */
  const unfinished = async (run: string, minutes = 120) => {
    const id = randomUUID();
    await put(owner, "auth.closing", {
      id,
      hooks: "[]",
      run_ids: JSON.stringify([run]),
      tried_at: hoursAgo(minutes * MINUTE),
    });
    return id;
  };

  test("one whose run failed is finished, one of ten minutes ago is left to its own run", async () => {
    const [old, young] = [
      await unfinished("wrun_old"),
      await unfinished("wrun_young", 10),
    ];
    expect(await daily(new Date())).toEqual({ ...nothing, finished: 1 });
    expect([await isLeft(old), await isLeft(young)]).toEqual([0, 1]);
    expect(deletedRuns()).toEqual(["wrun_old"]);
  });

  test("it goes on until nothing is left, and what can never be finished holds up no other", async () => {
    // Longer ago than the others, and more than one sweep takes.
    for (let n = 0; n < 6; n++) await unfinished(`wrun_stuck_${n}`, 200 - n);
    for (let n = 0; n < 12; n++) await unfinished(`wrun_${n}`, 120);
    vi.mocked(deleteRuns).mockImplementation((async (ids: string[]) => ({
      results: ids.map((runId) => ({
        runId,
        outcome: runId.startsWith("wrun_stuck") ? "failed" : "deleted",
      })),
    })) as never);
    expect(await daily(new Date())).toEqual({
      ...nothing,
      finished: 12,
      failed: 6,
    });
  });

  test("a live subscription that is deleted under test keys waits for the live ones, holds up no other, and is then cancelled once", async () => {
    const cancel = vi
      .spyOn(billing, "cancel")
      .mockImplementation(async (id) => ({
        id,
        status: "cancelled",
        currentEnd: null,
        url: "",
        paise: null,
      }));
    const ws = await bareWorkspace();
    const { userId } = await person(ws, "admin");
    await caseOf(owner, ws, anyone(), {
      id: "case1",
      state: "closed",
      at: hoursAgo(1),
    });
    await put(owner, "auth.subscription", {
      id: "sub_Paid",
      organization_id: ws,
      status: "active",
      url: "https://rzp.io/rzp/MadeUp",
      live: true,
    });
    const notes = async () =>
      (
        await owner.query(
          `select id, subscription_id, subscription_live from auth.closing
           where subscription_id is not null order by subscription_id`,
        )
      ).rows;

    // Deleted while test keys are in: all is done but the cancelling.
    expect(await leave(userId, ws)).toBe("left");
    const [note, ...others] = await notes();
    expect(others).toEqual([]);
    expect(note).toMatchObject({
      subscription_id: "sub_Paid",
      subscription_live: true,
    });
    expect(
      (await owner.query("select from auth.organization where id = $1", [ws]))
        .rowCount,
    ).toBe(0);
    const WAITS = "a live subscription waits for the live keys to be cancelled";
    await expect(finishClosing(note.id)).rejects.toThrow(WAITS);
    expect(deletedRuns()).toEqual(["wrun_case1"]);
    expect(await notes()).toEqual([note]);

    // Each day it counts as failed. More than one sweep takes, longer ago than
    // one that can be finished.
    for (let n = 0; n < 5; n++)
      await put(owner, "auth.closing", {
        id: randomUUID(),
        hooks: "[]",
        run_ids: "[]",
        subscription_id: `sub_Paid${n}`,
        subscription_live: true,
        tried_at: hoursAgo(9),
      });
    const other = await unfinished("wrun_other");
    expect(await aDay()).toEqual({ ...nothing, finished: 1, failed: 6 });
    expect(await isLeft(other)).toBe(0);
    expect(await aDay()).toEqual({ ...nothing, failed: 6 });
    expect(await notes()).toHaveLength(6);
    expect(cancel).not.toHaveBeenCalled();
    expect(errors.mock.calls).toEqual(
      Array(12).fill([`finishing a deletion: ${WAITS}`]),
    );

    // The live keys are back.
    liveKeys();
    expect(await aDay()).toEqual({ ...nothing, finished: 6 });
    expect(await notes()).toEqual([]);
    expect(await aDay()).toEqual(nothing);
    expect(cancel.mock.calls.toSorted()).toEqual(
      ["", 0, 1, 2, 3, 4].map((n) => [`sub_Paid${n}`, "now"]),
    );
  });

  test("late guest shops are closed, also behind six that will not close", async () => {
    const guest = async (id: string, hours: number) => {
      await put(owner, `auth."user"`, {
        id,
        name: "Guest",
        email: `${id}@example.com`,
        guest: true,
        created_at: hoursAgo(hours),
      });
      await put(owner, "auth.organization", {
        id,
        name: id,
        slug: id,
        created_at: new Date(),
      });
    };
    for (let n = 0; n < 6; n++) await guest(`stuck-${n}`, 40);
    for (let n = 0; n < 7; n++) await guest(`late-${n}`, 30);
    await guest("still-open", 24);
    await refuses("delete", `auth."user"`, "old.id like 'stuck-%'");
    expect(await aDay()).toEqual({ ...nothing, finished: 7, failed: 6 });
    const { rows } = await owner.query(
      `select id from auth.organization order by id`,
    );
    expect(rows.map((r) => r.id)).toEqual([
      "still-open",
      ...[0, 1, 2, 3, 4, 5].map((n) => `stuck-${n}`),
    ]);
  });
});

describe("a store that left", () => {
  const open = ["working", "waiting", "in_doubt"] as const;

  test.for([
    [
      "removed 48 hours and a minute ago",
      { removed_at: hoursAgo(48 + MINUTE) },
    ],
    ["lost 30 days and a minute ago", { lost_at: hoursAgo(720 + MINUTE) }],
  ])("%s: every case is taken over, blanked, and its run deleted", async ([
    ,
    store,
  ]) => {
    const who = anyone();
    const ws = await workspaceWith(owner, store as { removed_at: Date });
    for (const state of [...open, "closed", "taken_over"] as const)
      await caseOf(owner, ws, who, { id: state, state, at: hoursAgo(1) });
    // One whose run was never written down.
    await owner.query("update cases set run_id = null where id = 'waiting'");
    expect(await placesOf(owner, who)).not.toEqual([]);

    expect(await aDay()).toEqual({ ...nothing, blanked: 5 });
    expect(await placesOf(owner, who)).toEqual([]);
    for (const state of open)
      expect(await caseIn(ws, state)).toMatchObject({
        state: "taken_over",
        blank: true,
      });
    // What a case came to stays as it was.
    expect(await caseIn(ws, "closed")).toMatchObject({ state: "closed" });
    expect(deletedRuns().sort()).toEqual([
      "wrun_closed",
      "wrun_in_doubt",
      "wrun_of_case:waiting",
      "wrun_taken_over",
      "wrun_working",
    ]);
    expect((await owner.query("select from auth.closing")).rowCount).toBe(0);
    // Nothing is left for the next day.
    vi.mocked(deleteRuns).mockClear();
    expect(await aDay()).toEqual(nothing);
    expect(deleteRuns).not.toHaveBeenCalled();
  });

  test.for([
    [
      "removed a minute less than 48 hours ago",
      { removed_at: hoursAgo(48 - MINUTE) },
    ],
    [
      "lost a minute less than 30 days ago",
      { lost_at: hoursAgo(720 - MINUTE) },
    ],
  ])("%s: nothing is touched", async ([, store]) => {
    const ws = await workspaceWith(owner, store as { removed_at: Date });
    for (const state of [...open, "closed"] as const)
      await caseOf(owner, ws, anyone(), { id: state, state, at: hoursAgo(1) });
    const before = await rowsIn(owner, ws);
    expect(await aDay()).toEqual(nothing);
    expect(await rowsIn(owner, ws)).toEqual(before);
    expect(deleteRuns).not.toHaveBeenCalled();
  });

  test("the host hangs: the words are deleted all the same, the other parts are done, and the next day ends the runs", async () => {
    vi.mocked(deleteRuns).mockReturnValue(new Promise(() => {}) as never);
    const who = anyone();
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    await caseOf(owner, ws, who, { state: "waiting", at: hoursAgo(50) });
    const shop = await shopify.connected();
    shop.it.calls = [];
    const late = await caseOf(owner, shop.workspaceId, anyone(), {
      id: "late",
      state: "working",
      at: hoursAgo(1),
    });
    await owner.query("update cases set run_id = null where id = $1", [late]);
    expect(await aDay(4)).toEqual({
      ...nothing,
      blanked: 1,
      started: 1,
      asked: 1,
      failed: 1,
    });
    expect(await placesOf(owner, who)).toEqual([]);
    expect(errors.mock.calls).toEqual([
      ["daily: deleting runs ran out of time"],
    ]);
    expect((await owner.query("select from auth.closing")).rowCount).toBe(1);

    vi.mocked(deleteRuns).mockClear();
    vi.mocked(deleteRuns).mockImplementation(deletes as never);
    expect(await aDay()).toMatchObject({ finished: 1, failed: 0 });
    expect(deletedRuns()).toEqual(["wrun_case1"]);
  });

  test.for([
    ["wrun_b", "wrun_b"],
    [null, "wrun_of_case:b"],
  ])("a case that is still being blanked when the runs are deleted: its run (%s) is not forgotten", async ([
    written,
    run,
  ]) => {
    const who = anyone();
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    await caseOf(owner, ws, who, { id: "a", state: "waiting", at: daysAgo(9) });
    await caseOf(owner, ws, who, { id: "b", state: "waiting", at: daysAgo(8) });
    await owner.query("update cases set run_id = $1 where id = 'b'", [written]);
    // Somebody has the second one until the time for blanking is over, and the
    // host does not answer before that one is blanked too.
    const holder = await owner.connect();
    onTestFinished(() => holder.release());
    await holder.query("begin");
    await holder.query("select from cases where id = 'b' for update");
    vi.mocked(deleteRuns).mockImplementationOnce((async (ids: string[]) => {
      await holder.query("rollback");
      await vi.waitFor(
        async () =>
          expect(await caseIn(ws, "b")).toMatchObject({ blank: true }),
        10_000,
      );
      return deletes(ids);
    }) as never);
    // The time for blanking has to be over before the wait for a lock is, so the
    // whole day has 8 seconds. That leaves the three parts between blanking and
    // the asking of the stores 0.8, 1.2 and 0.4 seconds, which can run out as well
    // on a busy computer. Then nobody waits for a part any more, but it goes
    // on. The first part and the last have 2 and 1.6 seconds, and little to do.
    const { failed } = await aDay(8);
    const slow = errors.mock.calls.map(([line]: string[]) => line);
    expect(slow).toHaveLength(failed);
    expect(new Set(slow).size).toBe(failed);
    expect(slow).toContain("daily: blanking ran out of time");
    expect([
      "daily: blanking ran out of time",
      "daily: deleting runs ran out of time",
      "daily: starting cases ran out of time",
      "daily: telling of lost access ran out of time",
    ]).toEqual(expect.arrayContaining(slow));
    await vi.waitFor(
      () => expect(vi.mocked(deleteRuns)).toHaveResolvedTimes(1),
      10_000,
    );
    expect(await placesOf(owner, who)).toEqual([]);
    expect(deletedRuns()).toEqual(["wrun_a"]);

    expect(await aDay()).toEqual({ ...nothing, finished: 1 });
    expect(deletedRuns()).toContain(run);
    expect((await owner.query("select from auth.closing")).rowCount).toBe(0);
  });

  test("a run that cannot be deleted: it stays written down, and counts", async () => {
    vi.mocked(deleteRuns).mockRejectedValue(new Error("the host is away"));
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    await caseOf(owner, ws, anyone());
    expect(await aDay()).toEqual({ ...nothing, blanked: 1, failed: 1 });
    expect((await owner.query("select from auth.closing")).rowCount).toBe(1);
  });
});

describe("a case that ended", () => {
  test("91 days ago it is blanked, and its run is gone; 89 days ago, or while it waits, nothing is touched", async () => {
    const who = anyone();
    const ws = await workspaceWith(owner, {});
    await caseOf(owner, ws, who, { id: "old", customer: "c1" });
    const kept = await workspaceWith(owner, {});
    await caseOf(owner, kept, anyone(), { id: "young", at: daysAgo(89) });
    await caseOf(owner, kept, anyone(), { id: "open", state: "waiting" });
    const before = await rowsIn(owner, kept);
    expect(await aDay()).toEqual({ ...nothing, blanked: 1 });
    expect(await placesOf(owner, who)).toEqual([]);
    expect(await caseIn(ws, "old")).toMatchObject({ state: "closed" });
    expect(await rowsIn(owner, kept)).toEqual(before);
    expect(deletedRuns()).toEqual(["wrun_old"]);
  });

  test("a sample shop and a guest's are never touched, however old", async () => {
    const shops = [
      await workspaceWith(owner, null),
      await workspaceWith(owner, null),
    ];
    // The second is a guest's, an hour old.
    await put(owner, `auth."user"`, {
      id: shops[1],
      name: "Guest",
      email: "guest@example.com",
      guest: true,
      created_at: hoursAgo(1),
    });
    for (const ws of shops) {
      await caseOf(owner, ws, anyone(), { id: "old" });
      await caseOf(owner, ws, anyone(), { id: "left", state: "working" });
      await owner.query("update cases set run_id = null where id = 'left'");
    }
    const before = await Promise.all(shops.map((ws) => rowsIn(owner, ws)));
    expect(await aDay()).toEqual(nothing);
    const after = await Promise.all(shops.map((ws) => rowsIn(owner, ws)));
    expect(after).toEqual(before);
    expect(start).not.toHaveBeenCalled();
  });

  test("it tries just those that the database lets go", async () => {
    const ws = await workspaceWith(owner, {});
    // The last thing in each is one of these, a minute to either side.
    const last = {
      cases: "update cases set created_at = $2 where id = $1",
      case_events:
        "update case_events set created_at = $2 where case_id = $1 and seq = 3",
      asks: "update asks set created_at = $2 where case_id = $1",
      decisions:
        "update decisions set created_at = $2 where ask_id = $1 || '-a1'",
      executions:
        "update executions set updated_at = $2 where id = $1 || '-x1'",
      begun: "update executions set created_at = $2 where id = $1 || '-x1'",
    };
    const wanted: string[] = [];
    for (const [i, [what, sql]] of Object.entries(last).entries())
      for (const [when, minutes] of [
        ["over", 1],
        ["under", -1],
      ] as const) {
        const id = `${what}-${when}`;
        await caseOf(owner, ws, anyone(), {
          id,
          at: daysAgo(120),
          customer: id,
          orders: [2000 + i * 10 + (minutes > 0 ? 1 : 2)],
        });
        await owner.query(sql, [id, hoursAgo(90 * 24 + minutes * MINUTE)]);
        if (minutes > 0) wanted.push(id);
      }
    expect(await aDay()).toEqual({ ...nothing, blanked: wanted.length });
    const { rows } = await owner.query(
      "select id from cases where blanked_at is not null order by id",
    );
    expect(rows.map((r) => r.id)).toEqual(wanted.sort());
  });

  test("one that the database refuses stops no other, of its store or of the next", async () => {
    const [first, second] = [
      await workspaceWith(owner, { removed_at: daysAgo(9) }),
      await workspaceWith(owner, {}),
    ];
    for (const id of ["a", "stuck", "z"])
      await caseOf(owner, first, anyone(), { id, state: "waiting" });
    await caseOf(owner, second, anyone(), { id: "b" });
    await refuses("update", "cases", "old.id = 'stuck'");
    expect(await aDay()).toEqual({ ...nothing, blanked: 3, failed: 1 });
    // All of it, or nothing.
    expect(await caseIn(first, "stuck")).toMatchObject({
      state: "waiting",
      blank: false,
    });
    expect(deletedRuns().sort()).toEqual(["wrun_a", "wrun_b", "wrun_z"]);
  });

  test("a function that finds nothing does not look like one that worked", async () => {
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    await caseOf(owner, ws, anyone(), { state: "waiting" });
    const before = await rowsIn(owner, ws);
    await broken(
      `alter function blank_case(text) rename to real_blank_case;
       create function blank_case(which text) returns boolean language sql
         as 'select false'`,
      `drop function blank_case(text);
       alter function real_blank_case(text) rename to blank_case`,
    );
    expect(await aDay()).toEqual({ ...nothing, failed: 1 });
    expect(await rowsIn(owner, ws)).toEqual(before);
    expect(deleteRuns).not.toHaveBeenCalled();
    expect((await owner.query("select from auth.closing")).rowCount).toBe(0);
  });

  test("someone holds a case and does not let go: the others are blanked, and the next day takes it", async () => {
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    for (const id of ["held", "free"])
      await caseOf(owner, ws, anyone(), { id, at: daysAgo(100) });
    const client = await owner.connect();
    try {
      await client.query("begin");
      await client.query("select from cases where id = 'held' for update");
      expect(await aDay()).toEqual({ ...nothing, blanked: 1, failed: 1 });
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect(await aDay()).toEqual({ ...nothing, blanked: 1 });
  });
});

describe("a case whose run never started", () => {
  /** A working case that came this many minutes ago, with no run written down. */
  const stuck = async (ws: string, id: string, minutes: number) => {
    await caseOf(owner, ws, anyone(), {
      id,
      state: "working",
      at: hoursAgo(minutes * MINUTE),
      customer: null,
      orders: [],
    });
    await owner.query("update cases set run_id = null where id = $1", [id]);
  };

  test("after ten minutes it is started, once, and the host keeps nothing of it", async () => {
    const ws = await workspaceWith(owner, {});
    await stuck(ws, "eleven", 11);
    await stuck(ws, "nine", 9);
    await caseOf(owner, ws, anyone(), {
      id: "has-one",
      state: "working",
      at: hoursAgo(5),
    });
    expect(await aDay()).toEqual({ ...nothing, started: 1 });
    expect(vi.mocked(start).mock.calls).toEqual([
      [
        expect.any(Function),
        [ws, "eleven"],
        expect.objectContaining({ experimental_retention: 0 }),
      ],
    ]);
    expect((await caseIn(ws, "eleven")).run_id).toMatch(/^wrun_/);
    expect((await caseIn(ws, "nine")).run_id).toBeNull();
    expect(await aDay()).toEqual(nothing);
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("one that cannot be started stops no other, and counts", async () => {
    const [one, two] = [
      await workspaceWith(owner, {}),
      await workspaceWith(owner, {}),
    ];
    await stuck(one, "first", 60);
    await stuck(one, "second", 50);
    await stuck(two, "third", 40);
    vi.mocked(start).mockRejectedValueOnce(new Error("the host is away"));
    expect(await aDay()).toEqual({ ...nothing, started: 2, failed: 1 });
    expect(await aDay()).toEqual({ ...nothing, started: 1 });
  });

  // Each can cost seconds, and the part has an end.
  test("ones that can never be started do not come first every day, nor does their store", async () => {
    vi.mocked(start).mockRejectedValue(new Error("the host is away"));
    const shops = [
      await workspaceWith(owner, {}),
      await workspaceWith(owner, {}),
    ];
    for (const [i, ws] of shops.entries())
      for (const n of [1, 2, 3]) await stuck(ws, `case-${i}-${n}`, 60 + n);
    // By chance alone this fails less than once in a million runs.
    const first = { shops: new Set(), cases: new Set() };
    for (let day = 0; day < 22; day++) {
      vi.mocked(start).mockClear();
      expect(await aDay()).toEqual({ ...nothing, failed: 6 });
      const [ws, id] = vi.mocked(start).mock.calls[0][1] as unknown as string[];
      first.shops.add(ws);
      first.cases.add(id);
    }
    expect(first.shops.size).toBe(2);
    // Not always the same one of each store either.
    expect(first.cases.size).toBeGreaterThan(2);
    const cases = vi.mocked(start).mock.calls.map((c) => c[1]);
    expect(new Set(cases.map(String)).size).toBe(6);
  });

  test("of a store removed long ago it is taken over, not started", async () => {
    const ws = await workspaceWith(owner, { removed_at: hoursAgo(49) });
    await stuck(ws, "late", 60);
    expect(await aDay()).toEqual({ ...nothing, blanked: 1 });
    expect(start).not.toHaveBeenCalled();
    expect(await caseIn(ws, "late")).toMatchObject({ state: "taken_over" });
  });
});

describe("the question to each store", () => {
  test("each that is connected gets one, whoever left gets none", async () => {
    const shops = [
      await shopify.connected(),
      await shopify.connected(),
      await shopify.connected(),
    ];
    const gone = await shopify.connected();
    const never = await shopify.shop();
    const { removed } = await import("@/shopify/access");
    Object.assign(gone.it, { access: [], refresh: [] });
    await removed(gone.address, new Date());
    for (const { it } of [...shops, gone, never]) it.calls = [];
    expect(await aDay()).toEqual({ ...nothing, asked: 3 });
    for (const { it } of shops) expect(it.calls).toEqual(["Still"]);
    for (const { it } of [gone, never]) expect(it.calls).toEqual([]);
  });

  test("the app was removed and nobody said so: it is written down, and 30 days later the words go", async () => {
    const shop = await shopify.connected();
    const who = anyone();
    await caseOf(owner, shop.workspaceId, who, { at: hoursAgo(1) });
    Object.assign(shop.it, { access: [], refresh: [] });
    // An answer, though not a good one.
    expect(await aDay()).toEqual({ ...nothing, asked: 1 });
    const row = await rowOf(shop.workspaceId);
    expect(row).toMatchObject({ access_token: null, refresh_token: null });
    expect(Date.now() - +row.lost_at).toBeLessThan(60_000);
    await owner.query("update stores set lost_at = $1", [daysAgo(31)]);
    expect(await aDay()).toEqual({ ...nothing, blanked: 1 });
    expect(await placesOf(owner, who)).toEqual([]);
  });

  test("one that is frozen has answered: it is counted beside the asked, and nothing failed", async () => {
    const shops = [];
    for (const status of [402, 403, 423, 404, 500, 200]) {
      const shop = await shopify.connected();
      if (status !== 200) shop.it.next = [status];
      shops.push(shop);
    }
    // And one that is only frozen when its access is renewed.
    const old = await shopify.connected();
    await owner.query(
      "update stores set access_until = now() where workspace_id = $1",
      [old.workspaceId],
    );
    old.it.next = [423];
    expect(await aDay()).toEqual({
      ...nothing,
      asked: 5,
      frozen: 4,
      failed: 2,
    });
    expect(lines).toHaveBeenLastCalledWith(
      "daily: 0 finished, 0 blanked, 0 started, 5 asked, 4 frozen, 2 failed",
    );
    const { rowCount } = await owner.query(
      "select from stores where lost_at is null and access_token is not null",
    );
    expect(rowCount).toBe(7);
  });

  test("one that hangs takes eight seconds, and the others are asked", async () => {
    const [slow, ...rest] = [
      await shopify.connected(),
      await shopify.connected(),
      await shopify.connected(),
    ];
    // Asked longest ago, so it comes first.
    await owner.query(
      "update stores set access_until = now() + interval '5 minutes' where workspace_id = $1",
      [slow.workspaceId],
    );
    slow.it.waits = true;
    for (const { it } of rest) it.calls = [];
    const began = Date.now();
    expect(await aDay()).toEqual({ ...nothing, asked: 2, failed: 1 });
    expect(Date.now() - began).toBeLessThan(12_000);
    for (const { it } of rest) expect(it.calls).toEqual(["Still"]);
    slow.it.waits = false;
  });

  test("while it is asked, nothing is held in the database", async () => {
    const shop = await shopify.connected();
    shop.it.calls = [];
    shop.it.waits = true;
    const day = aDay();
    await vi.waitFor(() => expect(shop.it.calls).toEqual(["Still"]), 10_000);
    const { rows } = await owner.query(
      `select usename from pg_stat_activity
       where datname = current_database() and state like 'idle in transaction%'`,
    );
    expect(rows).toEqual([]);
    shop.it.waits = false;
    expect(await day).toEqual({ ...nothing, asked: 1 });
  });
});

describe("a store that lost its access", () => {
  const mails = async () => {
    const all = await readFile(env.MAIL_FILE as string, "utf8").catch(() => "");
    return all.split("\n").filter((line) => line.includes("lost its access"));
  };
  const lost = async (set: string) => {
    const shop = await shopify.connected();
    await owner.query(
      `update stores set access_token = null, refresh_token = null, ${set}
       where workspace_id = $1`,
      [shop.workspaceId],
    );
    return shop;
  };

  test("whose admins were not told is told once, and one that is new or was told is not", async () => {
    const untold = [
      await lost("lost_at = now()"),
      await lost("removed_at = now()"),
      await lost("lost_at = now(), lost_told_to = '{}'"),
    ];
    const others = [
      await lost("lost_at = now(), lost_told_at = now() - interval '1 day'"),
      await shopify.shop(),
      await shopify.connected(),
    ];
    const before = (await mails()).length;
    expect(await aDay()).toEqual({ ...nothing, asked: 1 });
    expect(await aDay()).toEqual({ ...nothing, asked: 1 });
    const sent = (await mails()).slice(before).join();
    expect((await mails()).length - before).toBe(3);
    for (const { address } of untold) expect(sent).toContain(address);
    for (const { address } of others) expect(sent).not.toContain(address);
  });

  test("a mail that fails is counted, stops no other, and is tried the next day", async () => {
    const [shop, next] = [
      await lost("lost_at = now()"),
      await lost("lost_at = now()"),
    ];
    await refuses(
      "update",
      "stores",
      `new.lost_told_to is not null and new.workspace_id = '${shop.workspaceId}'`,
    );
    const before = (await mails()).length;
    expect(await aDay()).toEqual({ ...nothing, failed: 1 });
    await owner.query("drop function refuse cascade");
    const sent = (await mails()).slice(before).join();
    expect(sent).toContain(next.address);
    expect(sent).not.toContain(shop.address);
    expect(await aDay()).toEqual(nothing);
    expect((await mails()).length - before).toBe(2);
  });
});

describe("what AI apps leave behind", () => {
  const MCP = `${new URL(env.BETTER_AUTH_URL).origin}/mcp`;
  const anApp = async (id: string, stored: Date, read = stored) =>
    put(owner, "auth.oauth_client", {
      id,
      client_id: id,
      redirect_uris: "{https://app.example.com/back}",
      created_at: stored,
      updated_at: read,
    });
  const agreed = async (app: string, resource = MCP) => {
    const { userId } = await person(await bareWorkspace(), "viewer");
    await put(owner, "auth.oauth_consent", {
      id: `${app}-${userId}`,
      client_id: app,
      user_id: userId,
      resources: `{${resource}}`,
      scopes: "{shepley:read}",
      created_at: daysAgo(400),
      updated_at: daysAgo(400),
    });
    return userId;
  };
  const token = (app: string, userId: string, id: string, until: Date) =>
    put(owner, "auth.oauth_refresh_token", {
      id,
      token: id,
      client_id: app,
      user_id: userId,
      scopes: "{offline_access}",
      created_at: daysAgo(31),
      expires_at: until,
    });
  const ids = async (table: string) =>
    (
      await owner.query<{ id: string }>(
        `select id from auth.${table} order by id`,
      )
    ).rows.map((r) => r.id);
  beforeEach(async () => {
    await owner.query(
      `truncate auth.oauth_client, auth.oauth_resource,
         auth.oauth_client_assertion cascade`,
    );
  });

  test("tokens and signatures past their end go, and those that hold stay", async () => {
    await anApp("app", daysAgo(400));
    const who = await agreed("app");
    await token("app", who, "over", hoursAgo(1));
    await token("app", who, "good", hoursAgo(-1));
    for (const [id, until] of [
      ["over", hoursAgo(1)],
      ["good", hoursAgo(-1)],
    ] as const) {
      await put(owner, "auth.oauth_client_assertion", {
        id,
        expires_at: until,
      });
      await put(owner, "auth.oauth_access_token", {
        id,
        token: id,
        client_id: "app",
        user_id: who,
        scopes: "{}",
        created_at: daysAgo(1),
        expires_at: until,
      });
    }
    expect(await aDay()).toEqual(nothing);
    for (const table of [
      "oauth_refresh_token",
      "oauth_access_token",
      "oauth_client_assertion",
    ])
      expect(await ids(table), table).toEqual(["good"]);
    // However long ago it was last heard of.
    expect(await ids("oauth_client")).toEqual(["app"]);
  });

  // Or whoever names theirs again each day would keep them all.
  test("an app that nobody agreed to goes a day after it was stored, however often it is named", async () => {
    await anApp("new", hoursAgo(23));
    await anApp("named once", hoursAgo(25));
    await anApp("named again", hoursAgo(25), hoursAgo(0));
    await anApp("agreed", hoursAgo(25));
    await anApp("agreed and named again", hoursAgo(25), hoursAgo(0));
    for (const app of ["agreed", "agreed and named again"]) await agreed(app);
    expect(await aDay()).toEqual(nothing);
    expect(await ids("oauth_client")).toEqual([
      "agreed",
      "agreed and named again",
      "new",
    ]);
  });

  test("the site has another address: what was agreed for the old one ends", async () => {
    for (const identifier of [MCP, "https://old.example.com/mcp"])
      await put(owner, "auth.oauth_resource", {
        id: identifier,
        identifier,
        name: identifier,
      });
    await anApp("app", daysAgo(3));
    const old = await agreed("app", "https://old.example.com/mcp");
    await token("app", old, "old", hoursAgo(-1));
    const now = await agreed("app");
    expect(await aDay()).toEqual(nothing);
    expect(await ids("oauth_resource")).toEqual([MCP]);
    expect(await ids("oauth_consent")).toEqual([`app-${now}`]);
    expect(await ids("oauth_refresh_token")).toEqual([]);
  });

  test("a server that is not the live site ends no agreement for its address", async () => {
    onTestFinished(() => {
      env.VERCEL_ENV = undefined;
    });
    const other = "https://live.example.com/mcp";
    await put(owner, "auth.oauth_resource", {
      id: other,
      identifier: other,
      name: other,
    });
    await anApp("app", daysAgo(3));
    await anApp("asked once", hoursAgo(25));
    const who = await agreed("app", other);
    for (const where of ["preview", "development"]) {
      env.VERCEL_ENV = where;
      expect(await aDay()).toEqual(nothing);
      expect(await ids("oauth_resource"), where).toEqual([other]);
      expect(await ids("oauth_consent"), where).toEqual([`app-${who}`]);
      // What does not hang on the address goes there too.
      expect(await ids("oauth_client"), where).toEqual(["app"]);
    }
    env.VERCEL_ENV = "production";
    expect(await aDay()).toEqual(nothing);
    expect(await ids("oauth_resource")).toEqual([]);
    expect(await ids("oauth_consent")).toEqual([]);
  });

  test("they cannot be deleted: it counts, and the rest is done", async () => {
    const ws = await workspaceWith(owner, {});
    await caseOf(owner, ws, anyone());
    await broken(
      "revoke delete on auth.oauth_refresh_token from shepley_auth",
      "grant delete on auth.oauth_refresh_token to shepley_auth",
    );
    expect(await aDay()).toEqual({ ...nothing, blanked: 1, failed: 1 });
    expect(errors.mock.calls.flat().join()).toContain("oauth_refresh_token");
  });
});

describe("one part fails", () => {
  test("the stores cannot be listed: what needs none of them is done", async () => {
    await put(owner, "auth.closing", {
      id: "left",
      hooks: "[]",
      run_ids: "[]",
      tried_at: hoursAgo(2),
    });
    await broken(
      "revoke select on stores from shepley_auth",
      "grant select on stores to shepley_auth",
    );
    expect(await aDay()).toEqual({ ...nothing, finished: 1, failed: 4 });
  });

  test("what is left of deletions cannot be read: the rest is done", async () => {
    const ws = await workspaceWith(owner, {});
    await caseOf(owner, ws, anyone());
    const shop = await shopify.connected();
    shop.it.calls = [];
    await broken(
      `revoke select on auth."user" from shepley_auth`,
      `grant select on auth."user" to shepley_auth`,
    );
    expect(await aDay()).toEqual({
      ...nothing,
      blanked: 1,
      asked: 1,
      failed: 1,
    });
  });
});

describe("how often", () => {
  const aCase = async () => {
    const ws = await workspaceWith(owner, {});
    await caseOf(owner, ws, anyone(), {
      state: "working",
      at: hoursAgo(1),
    });
    await owner.query("update cases set run_id = null");
  };

  test("ten at once do the work once", async () => {
    await aCase();
    const now = new Date();
    const all = await Promise.all(Array.from({ length: 10 }, () => daily(now)));
    expect(all.filter((did) => did.started)).toEqual([
      { ...nothing, started: 1 },
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(
      lines.mock.calls.filter(
        (line: unknown[]) => line[0] === "daily: ran in the last hour",
      ),
    ).toHaveLength(9);
  });

  test("again within the hour it does nothing, after it it does", async () => {
    const now = new Date();
    const after = (minutes: number) => new Date(+now + minutes * 60_000);
    await daily(now);
    await aCase();
    expect(await daily(after(59))).toEqual(nothing);
    // The one that did nothing does not put the next one off.
    expect(await daily(after(60))).toEqual({ ...nothing, started: 1 });
  });

  test("one that broke off is carried on by the next day", async () => {
    const ws = await workspaceWith(owner, { removed_at: daysAgo(3) });
    const who = anyone();
    for (const id of ["a", "b", "c"])
      await caseOf(owner, ws, who, { id, state: "waiting", at: daysAgo(4) });
    // As if the function was stopped in the second: the first is blanked and
    // its run written down.
    await refuses("update", "cases", "old.id <> 'a'");
    vi.mocked(deleteRuns).mockRejectedValue(new Error("stopped"));
    expect(await aDay()).toMatchObject({ blanked: 1 });
    await owner.query("drop function refuse cascade");
    vi.mocked(deleteRuns).mockReset();
    vi.mocked(deleteRuns).mockImplementation(deletes as never);
    expect(await aDay()).toEqual({ ...nothing, finished: 1, blanked: 2 });
    expect(deletedRuns().sort()).toEqual(["wrun_a", "wrun_b", "wrun_c"]);
    expect(await placesOf(owner, who)).toEqual([]);
  });
});

test("what the plan counts stays as it is", async () => {
  const { usage } = await import("@/billing/usage");
  const ws = await workspaceWith(owner, {});
  await caseOf(owner, ws, anyone());
  // A ticket, and not a sample, which counts nowhere.
  await owner.query("update cases set replay = null");
  const count = () => withWorkspace(ws, (tx) => usage(tx, daysAgo(91)));
  const before = await count();
  expect(before).toEqual({ closed: 1, open: 0 });
  expect(await aDay()).toMatchObject({ blanked: 1 });
  expect(await count()).toEqual(before);
});

describe("the route", () => {
  // Vercel is told by two names what to call. A wrong one is no error here.
  test("the host is told to call this file, once a day", () => {
    const { functions, schedules } = JSON.parse(
      readFileSync("vercel.json", "utf8"),
    );
    const [[file, { experimentalTriggers }], ...more] =
      Object.entries<Record<string, unknown>>(functions);
    expect(more).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(experimentalTriggers).toEqual([{ type: "schedule/v1beta" }]);
    expect(schedules).toEqual({
      daily: {
        schedule: "20 3 * * *",
        function: file.replace(/^src\/app\/(.+)\/route\.ts$/, "$1"),
      },
    });
  });

  const asked = (headers: Record<string, string> = {}) =>
    POST(
      new Request("http://localhost/api/daily", { method: "POST", headers }),
    );
  const scheduled = {
    [CLOUD_EVENT_SPEC_VERSION_HEADER]: "1.0",
    [CLOUD_EVENT_TYPE_HEADER]: SCHEDULE_CLOUD_EVENT_TYPE,
    [CLOUD_EVENT_SOURCE_HEADER]: "vercel",
    [CLOUD_EVENT_ID_HEADER]: "exec_1",
    [SCHEDULE_SCHEDULED_AT_HEADER]: new Date().toISOString(),
    [SCHEDULE_ID_HEADER]: "sched_1",
    [SCHEDULE_NAME_HEADER]: "daily",
    [SCHEDULE_NAMESPACE_HEADER]: "default",
    [SCHEDULE_SOURCE_HEADER]: "static",
    [SCHEDULE_EXPRESSION_HEADER]: "cron(20 3 * * *)",
  };
  const due = async () => {
    const ws = await workspaceWith(owner, {});
    await caseOf(owner, ws, anyone());
    return ws;
  };

  test("a call of the schedule does the day's work", async () => {
    const ws = await due();
    expect((await asked(scheduled)).ok).toBe(true);
    expect(await caseIn(ws)).toMatchObject({ blank: true });
    expect(maxDuration).toBe(300);
  });

  test("any other call does nothing", async () => {
    const ws = await due();
    expect((await asked()).status).toBe(400);
    expect(await caseIn(ws)).toMatchObject({ blank: false });
  });

  test("whoever makes the headers up gets no more than the schedule does, and learns nothing", async () => {
    await due();
    await asked(scheduled);
    const second = await due();
    const answer = await asked(scheduled);
    expect(await answer.text()).toBe(await (await asked(scheduled)).text());
    expect(await caseIn(second)).toMatchObject({ blank: false });
  });
});
