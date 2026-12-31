import { exec } from "node:child_process";
import pg from "pg";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { book, settle } from "@/agent/allowance";
import { limitsMicros } from "@/agent/cost";
import { authDb } from "@/db/client";
import { broken } from "./helpers/addresses";
import { bareWorkspace, owner } from "./helpers/db";
import { ownDatabase } from "./helpers/own-database";

// One limit is for all shops there are, so this file has a database of its own,
// set before the app reads where its database is.
const own = await vi.hoisted(async () => {
  const own = await (await import("./helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  return own;
});
// The real transactions, but for what a test puts around the next ones.
type Around = (go: () => Promise<unknown>) => Promise<unknown>;
const next = vi.hoisted(() => [] as Around[]);
vi.mock("@/db/client", async (real) => {
  const client = await real<typeof import("@/db/client")>();
  const allowanceTransaction: typeof client.allowanceTransaction = (fn) => {
    const go = () => client.allowanceTransaction(fn);
    return (next.shift()?.(go) as ReturnType<typeof go>) ?? go();
  };
  return { ...client, allowanceTransaction };
});

const JAN = new Date("2027-01-31T23:59:59.999Z");
const FEB = new Date("2027-02-01T00:00:00Z");
const january = { month: "2027-01" };
const { shop, site } = limitsMicros;

const set = (workspaceId: string, micros: number, month = "2027-01") =>
  owner.query("insert into ai_months values ($1, $2, $3)", [
    workspaceId,
    month,
    micros,
  ]);
/** Everything that is booked, as "shop month": micros. */
const booked = async () => {
  const { rows } = await owner.query<{ k: string; v: number }>(
    "select workspace_id || ' ' || month k, booked_micros::float8 v from ai_months",
  );
  return Object.fromEntries(rows.map(({ k, v }) => [k, v]));
};
/**
 * Opens every connection there is for this. The first to open one would be done
 * before the others have theirs, and nothing would happen at the same moment.
 */
const connect = () =>
  Promise.all(
    Array.from({ length: 2 }, () => settle("nobody", "2027-01", 0, 0)),
  );
/** Another server that hangs in the middle of its transaction, with these locks. */
const hung = async (work: () => Promise<unknown>, ...locks: string[]) => {
  const other = await owner.connect();
  try {
    await other.query("begin");
    for (const lock of locks) await other.query(lock);
    await work();
  } finally {
    await other.query("rollback");
    other.release();
  }
};
const theLock = "select pg_advisory_xact_lock(hashtext('ai_months'))";
const theRow =
  "update ai_months set booked_micros = 5 where workspace_id = 'a'";
const stop = () =>
  owner.query("insert into site_stop (stopped_at) values (now())");

afterEach(async () => {
  next.length = 0;
  await owner.query("truncate ai_months, site_stop");
});
afterAll(async () => {
  await owner.end();
  await own.drop();
});

describe("booking", () => {
  test("the limits are $10 for a shop and $50 for the site", () =>
    expect(limitsMicros).toEqual({ shop: 10_000_000, site: 50_000_000 }));

  test("a shop gets its limit to the micro, and nothing over it", async () => {
    await set("a", shop - 300_000);
    expect(await book("a", 300_001, JAN)).toBe("shop_full");
    expect(await booked()).toEqual({ "a 2027-01": shop - 300_000 });
    expect(await book("a", 300_000, JAN)).toEqual(january);
    expect(await booked()).toEqual({ "a 2027-01": shop });
    expect(await book("a", 1, JAN)).toBe("shop_full");
    // Another shop is not held by it.
    expect(await book("b", 1, JAN)).toEqual(january);
  });

  test("a first call that costs more than the limit is refused too", async () => {
    expect(await book("a", shop + 1, JAN)).toBe("shop_full");
    expect(await booked()).toEqual({});
  });

  test("the site gets its limit to the micro, across all shops", async () => {
    for (const other of ["b", "c", "d", "e"]) await set(other, shop);
    await set("f", shop - 5);
    // Last month's does not count.
    await set("g", shop, "2026-12");
    expect(await book("a", 6, JAN)).toBe("site_full");
    expect(await book("a", 5, JAN)).toEqual(january);
    expect(await book("a", 1, JAN)).toBe("site_full");
    expect((await booked())["a 2027-01"]).toBe(5);
  });

  test("a new month begins at nothing, in UTC", async () => {
    await set("a", shop);
    expect(await book("a", 7, JAN)).toBe("shop_full");
    expect(await book("a", 7, FEB)).toEqual({ month: "2027-02" });
    expect(await booked()).toEqual({ "a 2027-01": shop, "a 2027-02": 7 });
  });

  test("twenty at the same moment, and room for one of the shop", async () => {
    await set("a", shop - 100);
    await connect();
    const all = await Promise.all(
      Array.from({ length: 20 }, () => book("a", 100, JAN)),
    );
    expect(all.filter((b) => b === "shop_full")).toHaveLength(19);
    expect(await booked()).toEqual({ "a 2027-01": shop });
  });

  test("twenty shops at the same moment, and room for one on the site", async () => {
    await set("full", site - 100);
    await connect();
    const all = await Promise.all(
      Array.from({ length: 20 }, (_, i) => book(`s${i}`, 100, JAN)),
    );
    expect(all.filter((b) => b === "site_full")).toHaveLength(19);
    const sum = Object.values(await booked()).reduce((n, v) => n + v, 0);
    expect(sum).toBe(site);
  });

  test("it waits for another server that is booking, and not for ever", async () => {
    const other = await owner.connect();
    try {
      await other.query("begin");
      await other.query("select pg_advisory_xact_lock(hashtext('ai_months'))");
      // What the other one books is not to be seen before it ends.
      await other.query("insert into ai_months values ('b', '2027-01', $1)", [
        site,
      ]);
      const waiting = book("a", 1, JAN);
      await vi.waitFor(async () => {
        const { rows } = await owner.query(
          "select from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())",
        );
        expect(rows).toHaveLength(1);
      });
      await other.query("commit");
      expect(await waiting).toBe("site_full");

      await other.query("begin");
      await other.query("select pg_advisory_xact_lock(hashtext('ai_months'))");
      await expect(book("a", 1, FEB)).rejects.toThrow();
    } finally {
      await other.query("rollback");
      other.release();
    }
    expect(await booked()).toEqual({ "b 2027-01": site });
  }, 20_000);

  test("nothing is booked while the site is stopped, whoever asks", async () => {
    await stop();
    await set("full", shop);
    expect(await book("a", 1, JAN)).toBe("stopped");
    expect(await book("full", 1, JAN)).toBe("stopped");
    expect(await booked()).toEqual({ "full 2027-01": shop });
    await owner.query("delete from site_stop");
    expect(await book("a", 1, JAN)).toEqual(january);
  });

  test.each([
    -1,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 53,
  ])("%s is no amount", async (micros) => {
    await set("a", 100);
    await expect(book("a", micros, JAN)).rejects.toThrow("amount");
    expect(await booked()).toEqual({ "a 2027-01": 100 });
  });

  test("a shop that left still counts for the site", async () => {
    const left = await bareWorkspace();
    await set("others", site - shop);
    expect(await book(left, shop, JAN)).toEqual(january);
    await owner.query("delete from auth.organization where id = $1", [left]);
    expect((await booked())[`${left} 2027-01`]).toBe(shop);
    expect(await book("a", 1, JAN)).toBe("site_full");
  });
});

describe("settling", () => {
  test("a cheaper answer gives back the rest, of this shop and month alone", async () => {
    await set("a", 1000);
    await set("a", 1000, "2027-02");
    await set("b", 1000);
    await settle("a", "2027-01", 300, 20);
    expect(await booked()).toEqual({
      "a 2027-01": 720,
      "a 2027-02": 1000,
      "b 2027-01": 1000,
    });
  });

  test("a dearer one is added, above a limit too", async () => {
    await set("a", shop);
    await settle("a", "2027-01", 300, 350);
    expect(await booked()).toEqual({ "a 2027-01": shop + 50 });
    expect(await book("a", 0, JAN)).toBe("shop_full");
  });

  test("it never goes below nothing, whatever it is given", async () => {
    await set("a", 100);
    await settle("a", "2027-01", 300, 0);
    expect(await booked()).toEqual({ "a 2027-01": 0 });
    await settle("a", "2027-01", 0, -5);
    expect(await booked()).toEqual({ "a 2027-01": 0 });
    for (const odd of [Number.NaN, Number.POSITIVE_INFINITY, 0.5])
      await expect(settle("a", "2027-01", 0, odd)).rejects.toThrow();
    expect(await booked()).toEqual({ "a 2027-01": 0 });
    // Nothing is made up for a shop that never booked.
    await settle("b", "2027-01", 0, 5);
    expect(await booked()).toEqual({ "a 2027-01": 0 });
  });

  test("beside bookings of the same shop, nothing is lost", async () => {
    await set("a", 10_000);
    await Promise.all(
      Array.from({ length: 10 }, () => [
        book("a", 100, JAN),
        settle("a", "2027-01", 300, 0),
      ]).flat(),
    );
    expect(await booked()).toEqual({ "a 2027-01": 8000 });
  });

  const away: Around = async () => {
    throw new Error("the database is away");
  };

  test("it is tried once more while the database is away", async () => {
    await set("a", 1000);
    next.push(away);
    await settle("a", "2027-01", 300, 0);
    expect(await booked()).toEqual({ "a 2027-01": 700 });
  });

  test("away twice, and the booking stays", async () => {
    await set("a", 1000);
    next.push(away, away);
    await expect(settle("a", "2027-01", 300, 0)).rejects.toThrow("away");
    expect(await booked()).toEqual({ "a 2027-01": 1000 });
  });

  test("it never gives back twice when the word of the first was lost", async () => {
    await set("a", 1000);
    next.push(async (go) => {
      await go();
      throw new Error("lost after the commit");
    });
    await expect(settle("a", "2027-01", 300, 0)).rejects.toThrow("lost");
    expect(await booked()).toEqual({ "a 2027-01": 700 });
  });
});

describe("while another server hangs", () => {
  test("a settling ends after two tries, and the booking stays", async () => {
    await set("a", 1000);
    const start = Date.now();
    await hung(
      () =>
        expect(settle("a", "2027-01", 300, 0)).rejects.toThrow("lock timeout"),
      theRow,
    );
    const took = Date.now() - start;
    expect(took).toBeGreaterThan(9_000);
    expect(took).toBeLessThan(15_000);
    expect(await booked()).toEqual({ "a 2027-01": 1000 });
  }, 30_000);

  test("people still sign in, however many calls wait", async () => {
    await set("a", 1000);
    let waiting: Promise<unknown> = Promise.resolve();
    await hung(
      async () => {
        waiting = Promise.allSettled(
          Array.from({ length: 10 }, () => [
            settle("a", "2027-01", 0, 0),
            book("a", 1, JAN),
          ]).flat(),
        );
        await vi.waitFor(async () => {
          const { rowCount } = await owner.query(
            "select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
          );
          expect(rowCount).toBeGreaterThan(1);
        });
        const start = Date.now();
        await authDb.execute("select from auth.session");
        expect(Date.now() - start).toBeLessThan(1000);
      },
      theLock,
      theRow,
    );
    await waiting;
  }, 40_000);
});

test("an error says why, and not what was asked of the database", async () => {
  await set("a", 1000);
  await owner.query("revoke update on ai_months from shepley_auth");
  try {
    for (const work of [
      () => book("a", 1, JAN),
      () => settle("a", "2027-01", 5, 0),
    ]) {
      const e = await work().catch((e) => e);
      expect(e.message).toBe("permission denied for table ai_months");
      expect(e.cause).toBeUndefined();
    }
  } finally {
    await owner.query("grant update on ai_months to shepley_auth");
  }
});

describe("who may touch it", () => {
  const refusal = async (url: string | undefined, statement: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(statement);
      return "nothing was refused";
    } catch (e) {
      return (e as Error).message;
    } finally {
      await client.end();
    }
  };
  const denied = "permission denied for table ai_months";

  test("the app role has no right on it", async () => {
    for (const statement of [
      "select from ai_months",
      "insert into ai_months values ('a', '2027-01', 0)",
      "update ai_months set booked_micros = 0",
      "delete from ai_months",
      "truncate ai_months",
    ])
      expect(
        await refusal(process.env.DATABASE_URL, statement),
        statement,
      ).toBe(denied);
  });

  test("the sign-in role deletes nothing, and nobody books less than nothing", async () => {
    const url = process.env.AUTH_DATABASE_URL;
    expect(await refusal(url, "delete from ai_months")).toBe(denied);
    expect(await refusal(url, "truncate ai_months")).toBe(denied);
    expect(
      await refusal(url, "insert into ai_months values ('a', '2027-01', -1)"),
    ).toMatch(/ai_months_booked/);
  });
});

/** Types this in a terminal, with this database. */
const typed = (
  command: string,
  address = own.urls.DATABASE_URL_OWNER,
  more: Record<string, string> = {},
) =>
  new Promise<{ code: number; said: string[] }>((done) => {
    exec(
      command,
      { env: { ...process.env, ...more, DATABASE_URL_OWNER: address } },
      (e, out, err) => {
        // pnpm says first what it runs.
        const lines = (out + err).split(/\r?\n/);
        const said = lines.filter((l) => l && !/^>|ELIFECYCLE/.test(l));
        done({ code: e?.code ?? 0, said });
      },
    );
  });

describe("pnpm spend", () => {
  const { hostname, pathname, password } = new URL(own.urls.DATABASE_URL_OWNER);
  const database = `Database: ${pathname.slice(1)} on ${hostname}`;
  const [now, before, older] = [0, 1, 2].map((back) => {
    const day = new Date();
    return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - back))
      .toISOString()
      .slice(0, 7);
  });

  test("this month and the one before, a line for each shop and a sum", async () => {
    expect(await typed("pnpm spend")).toEqual({
      code: 0,
      said: [
        database,
        `${now} all shops: $0.00 of $50.00`,
        `${before} all shops: $0.00 of $50.00`,
      ],
    });
    await set("ws_a", 1_230_000, now);
    // Part of a cent is a cent.
    await set("ws_b", 9_990_001, now);
    await set("ws_a", 4_000_000, before);
    await set("ws_a", 5_000_000, older);
    const { code, said } = await typed("pnpm spend");
    expect(code).toBe(0);
    expect(said).toEqual([
      database,
      `${now} ws_b: $10.00 of $10.00`,
      `${now} ws_a: $1.23 of $10.00`,
      `${now} all shops: $11.23 of $50.00`,
      `${before} ws_a: $4.00 of $10.00`,
      `${before} all shops: $4.00 of $50.00`,
    ]);
    expect(said.join("\n")).not.toContain(password);
  }, 60_000);

  test("--give-back corrects one shop's row of this month, and shows it", async () => {
    await set("ws_a", 9_900_000, now);
    await set("ws_a", 4_000_000, before);
    await set("ws_b", 3_000_000, now);
    const give = (words: string) => typed(`pnpm spend --give-back ${words}`);
    expect(await give("ws_a 2.25")).toEqual({
      code: 0,
      said: [
        database,
        `${now} ws_a before: $9.90 of $10.00`,
        `${now} ws_a after: $7.65 of $10.00`,
      ],
    });
    const others = {
      [`ws_a ${before}`]: 4_000_000,
      [`ws_b ${now}`]: 3_000_000,
    };
    expect(await booked()).toEqual({ ...others, [`ws_a ${now}`]: 7_650_000 });
    // All of it, and then there is nothing left to give.
    expect((await give("ws_a 7.65")).said[2]).toBe(
      `${now} ws_a after: $0.00 of $10.00`,
    );
    const nothing = { ...others, [`ws_a ${now}`]: 0 };
    expect(await booked()).toEqual(nothing);
    expect(await give("ws_c 1")).toEqual({
      code: 1,
      said: [
        database,
        `spend: ws_c has no row for ${now}. Nothing was changed.`,
      ],
    });
    expect(await booked()).toEqual(nothing);
  }, 60_000);

  test("more than is booked is refused, and all that is shown is not", async () => {
    // Shown as $1.01, as part of a cent is a cent.
    await set("ws_a", 1_000_001, now);
    const { scripts } = (await import("../package.json")).default;
    const give = (dollars: string) =>
      typed(`${scripts.spend} --give-back ws_a ${dollars}`);
    // A typing error, such as 15 for 1.5, would empty the row.
    expect(await give("1.02")).toEqual({
      code: 1,
      said: [
        database,
        `spend: ws_a has $1.01 booked for ${now}, and that is less. Nothing was changed.`,
      ],
    });
    expect(await booked()).toEqual({ [`ws_a ${now}`]: 1_000_001 });
    expect((await give("1.01")).code).toBe(0);
    expect(await booked()).toEqual({ [`ws_a ${now}`]: 0 });
  }, 60_000);

  test("the month before can be corrected too, and no other", async () => {
    await set("ws_a", 9_000_000, now);
    await set("ws_a", 4_000_000, before);
    await set("ws_a", 5_000_000, older);
    const { scripts } = (await import("../package.json")).default;
    const give = (month: string) =>
      typed(`${scripts.spend} --give-back ws_a 1.50 ${month}`);
    // An outage on the last evening of a month is seen on the next day.
    expect(await give(before)).toEqual({
      code: 0,
      said: [
        database,
        `${before} ws_a before: $4.00 of $10.00`,
        `${before} ws_a after: $2.50 of $10.00`,
      ],
    });
    expect((await give(now)).code).toBe(0);
    for (const month of [older, "2999-01", "2027-1", "x"])
      expect(await give(month), month).toEqual({
        code: 1,
        said: [
          `spend: The month can be ${now} or ${before}. Nothing was changed.`,
        ],
      });
    expect(await booked()).toEqual({
      [`ws_a ${now}`]: 7_500_000,
      [`ws_a ${before}`]: 2_500_000,
      [`ws_a ${older}`]: 5_000_000,
    });
  }, 60_000);

  test("in January the month before is December of the year before", async () => {
    await set("ws_a", 4_000_000, "2026-12");
    const { scripts } = (await import("../package.json")).default;
    // The script asks the clock, so it is given another one.
    const clock = `const Real = Date;
      globalThis.Date = class extends Real {
        constructor(...a) { super(...(a.length ? a : ["2027-01-01T00:30:00Z"])); }
      };`;
    const give = (month: string) =>
      typed(`${scripts.spend} --give-back ws_a 1.50 ${month}`, undefined, {
        NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(clock)}`,
      });
    expect(await give("2026-12")).toEqual({
      code: 0,
      said: [
        database,
        "2026-12 ws_a before: $4.00 of $10.00",
        "2026-12 ws_a after: $2.50 of $10.00",
      ],
    });
    expect((await give("2026-11")).said).toEqual([
      "spend: The month can be 2027-01 or 2026-12. Nothing was changed.",
    ]);
    expect(await booked()).toEqual({ "ws_a 2026-12": 2_500_000 });
  }, 60_000);

  test("two corrections at once: the second starts from what the first left", async () => {
    await set("ws_a", 9_000_000, now);
    const { scripts } = (await import("../package.json")).default;
    const give = () => typed(`${scripts.spend} --give-back ws_a 2`);
    let both: ReturnType<typeof give>[] = [];
    // Both wait for the row before either has read it.
    await hung(async () => {
      both = [give(), give()];
      await vi.waitFor(
        async () => {
          const { rowCount } = await owner.query(
            "select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
          );
          expect(rowCount).toBe(2);
        },
        { timeout: 10_000 },
      );
    }, "select from ai_months for update");
    const said = (await Promise.all(both)).map((r) => r.said.slice(1));
    expect(said.sort()).toEqual([
      [
        `${now} ws_a before: $7.00 of $10.00`,
        `${now} ws_a after: $5.00 of $10.00`,
      ],
      [
        `${now} ws_a before: $9.00 of $10.00`,
        `${now} ws_a after: $7.00 of $10.00`,
      ],
    ]);
    expect(await booked()).toEqual({ [`ws_a ${now}`]: 5_000_000 });
  }, 60_000);

  test("a command that is not whole says how it goes, with the month, and when", async () => {
    const { scripts } = (await import("../package.json")).default;
    expect((await typed(`${scripts.spend} --give-back`)).said).toEqual([
      "spend: Type pnpm spend, or pnpm spend --give-back SHOP DOLLARS, such as ws_1 2.50. For the month before, put it behind that, such as 2026-12. Do this when no case is being worked on. Nothing was changed.",
    ]);
  }, 30_000);

  test("it does not wait for ever for a server that hangs", async () => {
    await set("a", 1_000_000, now);
    const { scripts } = (await import("../package.json")).default;
    const start = Date.now();
    await hung(async () => {
      expect(await typed(`${scripts.spend} --give-back a 1`)).toEqual({
        code: 1,
        said: [
          database,
          "spend: The row is in use. Try again in a minute. Nothing was changed.",
        ],
      });
    }, theRow);
    expect(Date.now() - start).toBeLessThan(15_000);
    expect(await booked()).toEqual({ [`a ${now}`]: 1_000_000 });
  }, 30_000);

  test("what it does not know changes nothing", async () => {
    await set("ws_a", 9_000_000, now);
    const { scripts } = (await import("../package.json")).default;
    const amounts = ["0", "0.00", "-1", "1.234", "1e3", "1,5", ".5", "1.", "x"];
    await Promise.all(
      [
        "ws_a 1",
        "--give-back",
        "--give-back ws_a",
        `--give-back ws_a 1 ${now} ws_a`,
        ...amounts.map((dollars) => `--give-back ws_a ${dollars}`),
      ].map(async (words) =>
        expect(await typed(`${scripts.spend} ${words}`), words).toEqual({
          code: 1,
          said: [expect.stringMatching(/^spend: .+/)],
        }),
      ),
    );
    expect(await booked()).toEqual({ [`ws_a ${now}`]: 9_000_000 });
  }, 60_000);

  test("it takes no words, and says nothing of an address it cannot use", async () => {
    const words = await typed("pnpm spend all");
    expect(words).toEqual({
      code: 1,
      said: [expect.stringMatching(/^spend: .+/)],
    });
    const { scripts } = (await import("../package.json")).default;
    await Promise.all(
      broken.map(async (address) =>
        expect(await typed(scripts.spend, address)).toEqual({
          code: 1,
          said: [
            "spend: DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
          ],
        }),
      ),
    );
  }, 60_000);

  test("an owner of the tables who may not pass over row security still reads and corrects it", async () => {
    const weak = await ownDatabase({ weakOwner: true });
    const client = new pg.Client({
      connectionString: weak.urls.DATABASE_URL_OWNER,
    });
    try {
      await client.connect();
      await client.query("insert into ai_months values ('a', '2027-01', 1)");
      await client.query(`set role ${weak.role}`);
      for (const statement of [
        "select from ai_months for update",
        "update ai_months set booked_micros = 0",
      ])
        expect((await client.query(statement)).rowCount, statement).toBe(1);
    } finally {
      await client.end();
      await weak.drop();
    }
  }, 60_000);
});
