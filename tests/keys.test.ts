import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { keyLimits } from "@/api/facts";
import { checkKey, listKeys, makeKey, revokeKey } from "@/api/keys";
import KeysPage from "@/app/(app)/(settings)/keys/page";
import type { Member } from "@/auth/guard";
import { person as signedUp, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

// It works as it is, until a test lets something happen right after it.
vi.mock("@/api/keys", async (real) => {
  const it = await real<typeof import("@/api/keys")>();
  return { ...it, listKeys: vi.fn(it.listKeys) };
});
// What Next.js gives a page.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));

// A failing assertion prints what it was given, so a key is only ever asked
// about as yes or no.

async function person(id: string = randomUUID(), guest = false) {
  await owner.query(
    `insert into auth."user" (id, name, email, guest) values ($1, 'Test', $2, $3)`,
    [id, `${id}@example.com`, guest],
  );
  return id;
}

/** An admin of a shop of their own. A guest's shop has its guest's id. */
async function admin({ guest = false } = {}): Promise<Member> {
  const workspaceId = await bareWorkspace();
  const userId = await person(guest ? workspaceId : randomUUID(), guest);
  return { userId, workspaceId, role: "admin", ...(guest && { guest }) };
}

async function made(member: Member, name = "Till") {
  const result = await makeKey(member, name);
  if (typeof result === "string") throw new Error(result);
  return result;
}

const bearer = (key: string) => new Headers({ authorization: `Bearer ${key}` });

const rows = async (workspaceId: string) =>
  (
    await owner.query("select * from auth.api_key where organization_id = $1", [
      workspaceId,
    ])
  ).rows;

describe("making a key", () => {
  test("has its form, and only its hash is stored", async () => {
    const who = await admin();
    const { key, id } = await made(who, "  Till  ");
    expect(/^shp_[A-Za-z0-9_-]{43}$/.test(key)).toBe(true);
    const [row, ...more] = await rows(who.workspaceId);
    expect(more.length).toBe(0);
    expect(row).toMatchObject({
      id,
      name: "Till",
      created_by: who.userId,
      last_used_at: null,
      revoked_at: null,
      window_count: 0,
    });
    expect(row.hash === createHash("sha256").update(key).digest("hex")).toBe(
      true,
    );
    expect(row.prefix === key.slice(0, 12)).toBe(true);
    expect(JSON.stringify(row).includes(key)).toBe(false);
    const listed = await listKeys(who);
    expect(JSON.stringify(listed).includes(key)).toBe(false);
    expect(JSON.stringify(listed).includes(row.hash)).toBe(false);
  });

  test.each([
    "viewer",
    "approver",
  ] as const)("a %s may not make, see or revoke one", async (role) => {
    const who = await admin();
    const { id } = await made(who);
    const other = { ...who, role };
    expect((await makeKey(other, "Till")) === "forbidden").toBe(true);
    expect(await revokeKey(other, id)).toBe("forbidden");
    expect(await listKeys(other)).toEqual([]);
    expect((await rows(who.workspaceId)).length).toBe(1);
  });

  test("a name is 1 to 60 characters", async () => {
    const who = await admin();
    for (const name of ["", "   ", "a".repeat(61), "a\0b"])
      expect((await makeKey(who, name)) === "bad_name").toBe(true);
    expect((await rows(who.workspaceId)).length).toBe(0);
    await made(who, "a");
    await made(who, "a".repeat(60));
  });

  test("a shop has 10 active keys at most", async () => {
    const who = await admin();
    const first = await made(who);
    for (let i = 1; i < keyLimits.active; i++) await made(who);
    expect((await makeKey(who, "One more")) === "too_many").toBe(true);
    expect(await revokeKey(who, first.id)).toBe("ok");
    await made(who);
    expect((await makeKey(who, "One more")) === "too_many").toBe(true);
  });

  test("a guest has one, also when two are asked for at once", async () => {
    const who = await admin({ guest: true });
    const both = await Promise.all([makeKey(who, "a"), makeKey(who, "b")]);
    expect(both.filter((r) => r === "too_many").length).toBe(1);
    expect((await rows(who.workspaceId)).length).toBe(1);
    expect((await makeKey(who, "c")) === "too_many").toBe(true);
  });

  test("a guest makes 20 in all, revoked ones too", async () => {
    const who = await admin({ guest: true });
    for (let i = 0; i < keyLimits.guestEver; i++)
      expect(await revokeKey(who, (await made(who)).id)).toBe("ok");
    expect((await makeKey(who, "One more")) === "too_many").toBe(true);
  });
});

describe("the list and revoking", () => {
  test("newest first, active before revoked", async () => {
    const who = await admin();
    const [a, b, c] = [
      await made(who, "a"),
      await made(who, "b"),
      await made(who, "c"),
    ];
    await revokeKey(who, c.id);
    const listed = await listKeys(who);
    expect(listed.map((k) => k.id)).toEqual([b.id, a.id, c.id]);
    expect(listed[0]).toEqual({
      id: b.id,
      name: "b",
      prefix: b.key.slice(0, 12),
      by: who.userId,
      createdAt: expect.any(Date),
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(listed[2].revokedAt).toBeInstanceOf(Date);
  });

  test("a key stays, and works, when the person who made it is gone", async () => {
    const who = await admin();
    const { key, id } = await made(who);
    await owner.query(`delete from auth."user" where id = $1`, [who.userId]);
    expect((await listKeys(who)).map((k) => k.by)).toEqual([who.userId]);
    expect(await checkKey(bearer(key))).toMatchObject({ keyId: id });
  });

  test("the page names who made it as the sentence needs it, also when they go while it loads", async () => {
    const workspaceId = await bareWorkspace();
    const { userId, email } = await signedUp(workspaceId, "admin");
    const colleague = await signedUp(workspaceId, "admin");
    asking = await signIn(email);
    const shown = async () =>
      renderToStaticMarkup(await KeysPage())
        .replaceAll("<!-- -->", "")
        .match(/Made by \S+/g);
    await made({ userId, workspaceId, role: "admin" });
    expect(await shown()).toEqual(["Made by you,"]);
    await made({ userId: colleague.userId, workspaceId, role: "admin" });
    expect((await shown())?.sort()).toEqual(["Made by P,", "Made by you,"]);

    const really = vi.mocked(listKeys).getMockImplementation();
    vi.mocked(listKeys).mockImplementationOnce(async (member) => {
      const keys = await really?.(member);
      await owner.query(`delete from auth."user" where id = $1`, [
        colleague.userId,
      ]);
      return keys ?? [];
    });
    const without = ["Made by someone,", "Made by you,"];
    expect((await shown())?.sort()).toEqual(without);
    expect((await shown())?.sort()).toEqual(without);
  });

  test("a long list is cut at 100, and the active ones stay on it", async () => {
    const who = await admin();
    const { id } = await made(who);
    await owner.query(
      `insert into auth.api_key (id, organization_id, name, prefix, hash, revoked_at)
       select gen_random_uuid()::text, $1, 'old', 'shp_', gen_random_uuid()::text, now()
       from generate_series(1, 120)`,
      [who.workspaceId],
    );
    const listed = await listKeys(who);
    expect(listed.length).toBe(100);
    expect(listed[0].id).toBe(id);
  });

  test("another shop's key is not there", async () => {
    const [a, b] = [await admin(), await admin()];
    const { id, key } = await made(a);
    expect(await listKeys(b)).toEqual([]);
    expect(await revokeKey(b, id)).toBe("not_found");
    expect(await revokeKey(b, randomUUID())).toBe("not_found");
    expect(await checkKey(bearer(key))).toMatchObject({ keyId: id });
  });

  test("a revoked key is revoked once", async () => {
    const who = await admin();
    const { id } = await made(who);
    expect(await revokeKey(who, id)).toBe("ok");
    const [{ revoked_at }] = await rows(who.workspaceId);
    expect(await revokeKey(who, id)).toBe("not_found");
    expect((await rows(who.workspaceId))[0].revoked_at).toEqual(revoked_at);
  });

  test("keys go with their shop", async () => {
    const who = await admin();
    await made(who);
    await owner.query("delete from auth.organization where id = $1", [
      who.workspaceId,
    ]);
    expect(await rows(who.workspaceId)).toEqual([]);
  });

  test("the shop's database role cannot read them", async () => {
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      await expect(
        app.query("select * from auth.api_key"),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await app.end();
    }
  });
});

describe("using a key", () => {
  test("gives its shop, and says whether it is a guest's", async () => {
    for (const guest of [false, true]) {
      const who = await admin({ guest });
      const { key, id } = await made(who);
      const at = new Date("2026-12-25T09:00:00Z");
      expect(await checkKey(bearer(key), at)).toEqual({
        workspaceId: who.workspaceId,
        keyId: id,
        guest,
      });
      expect((await listKeys(who))[0].lastUsedAt).toEqual(at);
    }
  });

  test("anything but the key is refused", async () => {
    const who = await admin();
    const { key } = await made(who);
    const last = key.endsWith("A") ? "B" : "A";
    for (const authorization of [
      `Bearer ${key.slice(0, -1)}${last}`,
      `Bearer ${key.toLowerCase()}`,
      `Basic ${key}`,
      `Bearer  ${key}`,
      `Bearer ${key}a`,
      `Bearer ${key.slice(0, -1)}`,
      key,
      "",
    ])
      expect(await checkKey(new Headers({ authorization }))).toBe("bad_key");
    expect(await checkKey(new Headers())).toBe("bad_key");
    expect((await rows(who.workspaceId))[0].window_count).toBe(0);
  });

  test("a revoked key is refused", async () => {
    const who = await admin();
    const { key, id } = await made(who);
    await revokeKey(who, id);
    expect(await checkKey(bearer(key))).toBe("bad_key");
  });

  test("revoked while it is over its 60 requests, it hears so until the minute is over", async () => {
    const who = await admin();
    const { key, id } = await made(who);
    const start = Date.now() + 30_000;
    const at = (ms: number) => checkKey(bearer(key), new Date(start + ms));
    for (let i = 0; i < keyLimits.perMinute; i++) await at(0);
    expect(await at(40_000)).toEqual({ retryAfter: 20 });
    expect(await revokeKey(who, id)).toBe("ok");
    expect(await at(50_000)).toEqual({ retryAfter: 10 });
    expect(await at(60_000)).toBe("bad_key");
  });

  test("60 requests a minute, counted from the first one", async () => {
    const who = await admin();
    const { key } = await made(who);
    // Past the minute the key was made in: the window starts with a request.
    const start = Date.now() + 30_000;
    const at = (ms: number) => checkKey(bearer(key), new Date(start + ms));
    for (let i = 0; i < keyLimits.perMinute; i++)
      expect(await at(i === 0 ? 0 : 40_000)).toHaveProperty("keyId");
    expect(await at(40_000)).toEqual({ retryAfter: 20 });
    expect(await at(59_999)).toEqual({ retryAfter: 1 });
    expect((await listKeys(who))[0].lastUsedAt).toEqual(
      new Date(start + 40_000),
    );
    expect(await at(60_000)).toHaveProperty("keyId");
  });

  test("once refused, the database is not asked until the minute is over", async () => {
    const who = await admin();
    const { key } = await made(who);
    const start = Date.now() + 30_000;
    const at = (ms: number) => checkKey(bearer(key), new Date(start + ms));
    for (let i = 0; i < keyLimits.perMinute; i++) await at(0);
    expect(await at(40_000)).toEqual({ retryAfter: 20 });
    // Asked now, the database would let it through.
    await owner.query(
      "update auth.api_key set window_count = 0 where organization_id = $1",
      [who.workspaceId],
    );
    expect(await at(50_500)).toEqual({ retryAfter: 10 });
    expect((await rows(who.workspaceId))[0].window_count).toBe(0);
    expect(await at(60_000)).toHaveProperty("keyId");
  });

  test("refused in the last second, it is let through as the next minute starts", async () => {
    const who = await admin();
    const { key } = await made(who);
    const start = Date.now() + 30_000;
    const at = (ms: number) => checkKey(bearer(key), new Date(start + ms));
    for (let i = 0; i < keyLimits.perMinute; i++) await at(0);
    expect(await at(59_900)).toEqual({ retryAfter: 1 });
    expect(await at(60_000)).toHaveProperty("keyId");
  });

  test("of 70 at the same moment, 60 get through", async () => {
    const who = await admin();
    const { key } = await made(who);
    const now = new Date();
    const all = await Promise.all(
      Array.from({ length: 70 }, () => checkKey(bearer(key), now)),
    );
    const through = all.filter((r) => typeof r === "object" && "keyId" in r);
    expect(through.length).toBe(60);
    expect(
      all.filter((r) => typeof r === "object" && "retryAfter" in r),
    ).toEqual(Array(10).fill({ retryAfter: 60 }));
  });
});
