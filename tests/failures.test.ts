import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type AddressInfo, createServer } from "node:net";
import { inspect } from "node:util";
import { count, sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { requireMember } from "@/auth/guard";
import { currentUser, currentWorkspace, pageMember } from "@/auth/page";
import { authTransaction, withWorkspace } from "@/db/client";
import { shopCustomers } from "@/db/schema";
import { runMigrations } from "@/db/setup";
import { getSession, newEmail, post, signIn } from "./helpers/auth";
import { bareWorkspace } from "./helpers/db";

let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
afterEach(() => vi.restoreAllMocks());

const countCustomers = (workspaceId: string) =>
  withWorkspace(workspaceId, async (tx) => {
    const [row] = await tx.select({ n: count() }).from(shopCustomers);
    return row.n;
  });

// The pool holds 5 connections, so 6 failures would use it up.
describe("lost database connections", () => {
  test("dying halfway through a request leaves the next ones working", async () => {
    const ws = await bareWorkspace();
    const killer = new pg.Client({
      connectionString: process.env.DATABASE_URL,
    });
    await killer.connect();
    for (let i = 0; i < 6; i++) {
      const run = withWorkspace(ws, async (tx) => {
        const { rows } = await tx.execute(sql`select pg_backend_pid() pid`);
        await killer.query("select pg_terminate_backend($1)", [rows[0].pid]);
        await tx.execute(sql`select 1`);
      });
      await expect(run).rejects.toThrow();
    }
    await killer.end();
    expect(await countCustomers(ws)).toBe(0);
  });

  test.for([
    { name: "a shop", use: (ws: string) => countCustomers(ws) },
    {
      name: "the sign-in tables",
      use: () =>
        authTransaction(async (tx) => {
          await tx.execute(sql`select 1`);
          return 0;
        }),
    },
  ])("failing at the very start leaves the next ones working: $name", async (c) => {
    const ws = await bareWorkspace();
    const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(pg.Client.prototype, "query");
    spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const first = args[0] as string | { text?: string };
      const text = typeof first === "string" ? first : first?.text;
      return text?.startsWith("begin")
        ? Promise.reject(new Error("connection lost"))
        : query.apply(this, args);
    } as never);
    for (let i = 0; i < 6; i++) await expect(c.use(ws)).rejects.toThrow();
    spy.mockRestore();
    expect(await c.use(ws)).toBe(0);
  });

  // `pg` tells of it as an event too, and one that nobody hears ends the program.
  // Drizzle then tries to roll back, and that fails for a reason of its own.
  test("halfway through the migrations, and the error says so", async () => {
    // Lets anyone in, says yes to everything up to `begin`, and then hangs up.
    const server = createServer((socket) => {
      const ready = "Z\0\0\0\x05I";
      let begun = false;
      socket.on("error", () => {});
      socket.once("data", () => {
        socket.write(`R\0\0\0\x08\0\0\0\0${ready}`);
        socket.on("data", (query) => {
          if (begun) return socket.end();
          begun = query.includes("begin");
          socket.write(`C\0\0\0\x07OK\0${ready}`);
        });
      });
    });
    onTestFinished(() => {
      server.close();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    await expect(
      runMigrations(`postgres://u:p@127.0.0.1:${port}/db`),
    ).rejects.toThrow(/^Connection terminated unexpectedly$/);
  });
});

describe("what a failure prints", () => {
  /** Everything written to the console while `run` runs. */
  async function printed(run: () => Promise<unknown>) {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation((...args) => {
        lines.push(args.map((a) => inspect(a, { depth: 9 })).join(" "));
      });
    await run();
    return lines.join("\n");
  }
  const breakSignInDatabase = () =>
    vi
      .spyOn(pg.Pool.prototype, "query")
      .mockImplementation((() =>
        Promise.reject(new Error("connection lost"))) as never);

  test("the sign-in service says why, without the session or the email", async () => {
    const headers = await signIn(newEmail());
    const token = decodeURIComponent(
      headers.get("cookie")?.match(/session_token=([^;.]+)/)?.[1] as string,
    );
    expect(token.length).toBeGreaterThan(20);
    const email = newEmail("private");
    breakSignInDatabase();
    const statuses: number[] = [];
    const log = await printed(async () => {
      statuses.push((await getSession(headers)).status);
      statuses.push((await post("/sign-in/magic-link", { email })).status);
    });
    expect(statuses).toEqual([500, 500]);
    expect(log).toContain("connection lost");
    expect(log).not.toContain(token);
    expect(log).not.toContain(email);
  });

  // Next.js prints whatever a page throws, causes included.
  test("errors that reach a page carry no session", async () => {
    const headers = await signIn(newEmail());
    const token = headers
      .get("cookie")
      ?.match(/session_token=([^;.]+)/)?.[1] as string;
    asking = headers;
    breakSignInDatabase();
    const log = await printed(async () => {
      for (const ask of [
        () => requireMember(headers),
        currentUser,
        currentWorkspace,
        () => pageMember("/shop"),
      ]) {
        const error = await ask().then(
          () => "nothing failed",
          (e) => e,
        );
        expect(error).toBeInstanceOf(Error);
        console.error(error);
      }
    });
    expect(log).toContain("connection lost");
    expect(log).not.toContain(token);
  });

  test("errors from shop data carry no customer details", async () => {
    const [a, b] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const email = newEmail("customer");
    const error = await withWorkspace(a, (tx) =>
      tx.insert(shopCustomers).values({
        workspaceId: b,
        id: randomUUID(),
        name: "Test Person",
        email,
        createdAt: new Date(),
      }),
    ).catch((e) => e);
    const shown = inspect(error, { depth: 9 });
    expect(shown).toMatch(/row-level security/);
    expect(shown).not.toContain(email);
    expect(shown).not.toContain("Test Person");
  });
});

test("db:migrate refuses addresses of two different databases", () => {
  const { status, stderr } = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "scripts/db-migrate.ts"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgres://app:p1@ep-a-pooler.db.invalid/shop",
        AUTH_DATABASE_URL: "postgres://auth:p2@ep-b-pooler.db.invalid/shop",
        DATABASE_URL_OWNER: "postgres://owner:p3@ep-a.db.invalid/shop",
      },
    },
  );
  expect(status).toBe(1);
  expect(stderr).toMatch(/different databases/);
  expect(stderr).not.toMatch(/p1|p2|p3/);
});
