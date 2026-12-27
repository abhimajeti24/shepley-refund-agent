import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { openStoreAction } from "@/app/(auth)/welcome/actions";
import Welcome, { generateMetadata } from "@/app/(auth)/welcome/page";
import type { Role } from "@/auth/roles";
import { invitedFor, openStore } from "@/auth/store-invite";
import { authTransaction, withWorkspace } from "@/db/client";
import { cases, shopOrders } from "@/db/schema";
import { comesNext, startSampleCase } from "@/flows/start";
import { leave } from "@/leaving/close";
import { seedSampleShop } from "@/shop/seed";
import { storeOf } from "@/shop/store";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { newEmail, person, post, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
// Works as it is, until a test makes one call of it fail.
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, authTransaction: vi.fn(it.authTransaction) };
});
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

/** One that no other test uses: a store has one workspace. */
const newStore = () => `example-store-${randomUUID()}.myshopify.com`;
const invite = (email: string, store: string | null, role: string | null) =>
  owner.query(
    "insert into auth.invite (email, store, role) values ($1, $2, $3)",
    [email, store, role],
  );
/** Someone with an account and no workspace, invited for this store or for none. */
async function someone(store: string | null, role: Role = "admin") {
  const user = { id: randomUUID(), email: newEmail("mara") };
  await owner.query(
    `insert into auth."user" (id, name, email) values ($1, '', $2)`,
    [user.id, user.email],
  );
  await invite(user.email, store, store && role);
  return user;
}
/** The workspaces of this store, with who is in them. */
const workspacesOf = async (store: string) =>
  (
    await owner.query<{ id: string; name: string; people: object }>(
      `select o.id, o.name,
         (select json_object_agg(m.user_id, m.role) from auth.member m
          where m.organization_id = o.id) people
       from stores s join auth.organization o on o.id = s.workspace_id
       where s.address = $1`,
      [store],
    )
  ).rows;
const memberships = async ({ id }: { id: string }) =>
  (await owner.query("select from auth.member where user_id = $1", [id]))
    .rowCount;
/** A workspace of a store, with one person of this role in it. */
async function storeWorkspace(role: Role = "admin") {
  const store = newStore();
  const user = await someone(store, role);
  expect(await openStore(user)).toBe("opened");
  const [{ id }] = await workspacesOf(store);
  return { ...user, store, ws: id };
}

describe("opening the workspace of a store", () => {
  test("the first person gets a new one, with no order and no case", async () => {
    const store = newStore();
    const user = await someone(store, "approver");
    expect(await openStore(user)).toBe("opened");
    const [made, ...more] = await workspacesOf(store);
    expect(more).toEqual([]);
    expect(made).toMatchObject({
      name: store.replace(".myshopify.com", ""),
      people: { [user.id]: "approver" },
    });
    expect(
      await withWorkspace(made.id, async (tx) => ({
        store: await storeOf(tx),
        orders: await tx.$count(shopOrders),
        cases: await tx.$count(cases),
      })),
    ).toEqual({
      store: {
        address: store,
        state: "new",
        currency: null,
        policyConfirmedAt: null,
      },
      orders: 0,
      cases: 0,
    });
  });

  test("the second joins it with the role of their own invitation", async () => {
    const first = await storeWorkspace();
    const second = await someone(first.store, "viewer");
    expect(await openStore(second)).toBe("opened");
    expect(await workspacesOf(first.store)).toMatchObject([
      { id: first.ws, people: { [first.id]: "admin", [second.id]: "viewer" } },
    ]);
  });

  test("two at the same moment end in one workspace", async () => {
    const store = newStore();
    const [a, b] = await Promise.all([
      someone(store),
      someone(store, "viewer"),
    ]);
    // Until it is let go, neither gets past the lock of this store.
    const door = await owner.connect();
    const letGo = () => door.query("rollback");
    onTestFinished(() => letGo().then(() => door.release()));
    await door.query("begin");
    const { rows } = await door.query(
      `select pg_backend_pid() pid,
         pg_advisory_xact_lock(hashtext('store:' || $1::text))`,
      [store],
    );
    const both = Promise.all([openStore(a), openStore(b)]);
    await vi.waitFor(async () => {
      const { rowCount } = await owner.query(
        "select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
        [rows[0].pid],
      );
      expect(rowCount).toBe(2);
    }, 10_000);
    await letGo();
    expect(await both).toEqual(["opened", "opened"]);
    const found = await workspacesOf(store);
    expect(found).toHaveLength(1);
    expect(found[0].people).toEqual({ [a.id]: "admin", [b.id]: "viewer" });
  });

  test("one person who presses twice is in it once", async () => {
    const store = newStore();
    const user = await someone(store);
    const came = await Promise.all([openStore(user), openStore(user)]);
    expect(came.sort()).toEqual(["has_workspace", "opened"]);
    expect(await workspacesOf(store)).toHaveLength(1);
  });

  test("two stores have two workspaces", async () => {
    const [a, b] = [await storeWorkspace(), await storeWorkspace()];
    expect(a.ws).not.toBe(b.ws);
  });

  test("without an invitation for a store nothing is made", async () => {
    const [plain, none] = await Promise.all([someone(null), someone(null)]);
    await owner.query("delete from auth.invite where email = $1", [none.email]);
    for (const user of [plain, none]) {
      expect(await openStore(user)).toBe("not_invited");
      expect(await invitedFor(user.email)).toBeNull();
      expect(await memberships(user)).toBe(0);
    }
  });

  test("someone who has a workspace stays in it, and the store gets none", async () => {
    const { userId: id, email } = await person(await bareWorkspace(), "viewer");
    const store = newStore();
    await invite(email, store, "admin");
    expect(await openStore({ id, email })).toBe("has_workspace");
    expect(await workspacesOf(store)).toEqual([]);
    expect(await memberships({ id })).toBe(1);
  });

  test("once its workspace is deleted, the next one invited opens a new one", async () => {
    const first = await storeWorkspace();
    const second = await someone(first.store);
    expect(await leave(first.id, first.ws)).toBe("left");
    expect(await workspacesOf(first.store)).toEqual([]);
    expect(await openStore(second)).toBe("opened");
    expect(await workspacesOf(first.store)).toMatchObject([
      { people: { [second.id]: "admin" } },
    ]);
  });

  test("capitals in the address of the person do not matter", async () => {
    const store = newStore();
    const { email } = await someone(store, "approver");
    expect(await invitedFor(email.replace("mara", "Mara"))).toEqual({
      store,
      role: "approver",
    });
  });
});

test("an invitation has a store and a role, or neither", async () => {
  for (const [store, role, why] of [
    [newStore(), null, /invite_whole/],
    [null, "admin", /invite_whole/],
    [newStore(), "owner", /invite_role/],
    [`E${newStore()}`, "admin", /invite_store/],
    ["example.com", "admin", /invite_store/],
  ] as const)
    await expect(invite(newEmail(), store, role)).rejects.toThrow(why);
});

test("the state of a store, by what happened last", async () => {
  const { ws } = await storeWorkspace();
  const state = () =>
    withWorkspace(ws, async (tx) => (await storeOf(tx))?.state);
  expect(await state()).toBe("new");
  for (const [column, then] of [
    ["connected_at", "connected"],
    ["lost_at", "lost"],
    ["removed_at", "removed"],
  ]) {
    await owner.query(
      `update stores set ${column} = now() where workspace_id = $1`,
      [ws],
    );
    expect(await state()).toBe(then);
  }
});

describe("the sample shop stays out", () => {
  test("the library makes no workspace for someone invited for a store", async () => {
    const [store, email] = [newStore(), newEmail()];
    await invite(email, store, "admin");
    const headers = await signIn(email);
    const res = await post(
      "/organization/create",
      { name: "Tarn", slug: randomUUID() },
      headers,
    );
    expect(res.status).toBe(403);
    const { rows } = await owner.query(
      `select m.id from auth.member m join auth."user" u on u.id = m.user_id
       where u.email = $1`,
      [email],
    );
    expect(rows).toEqual([]);
  });

  test("neither its orders nor its cases get into a store", async () => {
    const { ws, id: userId } = await storeWorkspace();
    await expect(seedSampleShop(ws)).rejects.toThrow("has a store");
    await expect(
      startSampleCase({ userId, workspaceId: ws, role: "admin" }, "asks"),
    ).rejects.toThrow("has a store");
    expect(
      await withWorkspace(ws, async (tx) => [
        await tx.$count(shopOrders),
        await tx.$count(cases),
      ]),
    ).toEqual([0, 0]);
  });

  test("a saved answer is not offered a sample to try it on", async () => {
    const { ws: store } = await storeWorkspace();
    const coming = (workspaceId: string) =>
      withWorkspace(workspaceId, async (tx) => {
        const id = await seedAnswer(tx, lateYes, new Date());
        const member = { userId: "u1", workspaceId, role: "admin" } as const;
        return { id, closedBy: (await comesNext(tx, member)).closedBy };
      });
    // As in a sample shop, or the next line would show nothing.
    const sample = await coming(await bareWorkspace());
    expect(sample.closedBy).toEqual([sample.id]);
    expect((await coming(store)).closedBy).toEqual([]);
  });
});

describe("the welcome page of someone invited for a store", () => {
  const shown = async () => renderToStaticMarkup(await Welcome());
  /** Where a press leads, or what it says. */
  const press = () =>
    openStoreAction().catch((e: { digest?: string }) => {
      const [what, , to] = e.digest?.split(";") ?? [];
      if (what !== "NEXT_REDIRECT") throw e;
      return `to ${to}`;
    });
  async function invited() {
    const [store, email] = [newStore(), newEmail()];
    await invite(email, store, "admin");
    asking = await signIn(email);
    return { store, email };
  }

  test("one button in place of the form, and the parts below it", async () => {
    const { store, email } = await invited();
    const page = await shown();
    expect(page).toMatch(/<h1[^>]*>Open your workspace<\/h1>/);
    expect(page.replaceAll("<!-- -->", "")).toContain(
      `You are invited to work on the tickets of ${store}.`,
    );
    expect(page).toContain(">Open workspace</button>");
    for (const said of [`Signed in as`, email, "Delete this account"])
      expect(page).toContain(said);
    for (const none of ["Workspace name", "sample", "Tarn"])
      expect(page).not.toContain(none);
    expect(await generateMetadata()).toEqual({ title: "Open your workspace" });
  });

  test("everyone else names a workspace as before", async () => {
    asking = await signIn(newEmail());
    const page = await shown();
    expect(page).toContain("Name your workspace");
    expect(page).toContain("Create workspace");
    expect(await generateMetadata()).toEqual({ title: "Name your workspace" });
  });

  test("a press opens it, and a second one only leads there", async () => {
    const { store } = await invited();
    expect(await press()).toBe("to /asks");
    expect(await press()).toBe("to /asks");
    expect(await workspacesOf(store)).toHaveLength(1);
  });

  test("signed out since the page loaded: to sign-in", async () => {
    asking = new Headers();
    expect(await press()).toBe("to /sign-in?next=%2Fwelcome");
  });

  test("an invitation that was taken back opens nothing", async () => {
    const { store, email } = await invited();
    await owner.query("delete from auth.invite where email = $1", [email]);
    expect(await press()).toBe("");
    expect(await workspacesOf(store)).toEqual([]);
    expect(await shown()).toContain("Name your workspace");
  });

  test("a failure says so, and logs neither the person nor the store", async () => {
    const { store, email } = await invited();
    vi.mocked(authTransaction).mockRejectedValueOnce(
      new Error(`Failed query: insert\nparams: ${email},${store}`, {
        cause: new Error("connection lost"),
      }),
    );
    expect(await press()).toBe("The workspace wasn't opened. Try again.");
    expect(log.mock.calls).toEqual([["open store: connection lost"]]);
    expect(await press()).toBe("to /asks");
  });
});
