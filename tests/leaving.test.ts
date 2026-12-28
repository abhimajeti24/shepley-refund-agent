import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { leaveAction } from "@/app/(app)/(settings)/account/actions";
import Account from "@/app/(app)/(settings)/account/page";
import Welcome from "@/app/(auth)/welcome/page";
import type { Role } from "@/auth/roles";
import { authDb } from "@/db/client";
import { leave } from "@/leaving/close";
import { getSession, newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

// It works as it is, until a test makes it fail. What it deletes, and that
// nothing is left behind, is in flows/leaving.flow.test.ts.
vi.mock("@/leaving/close", async (real) => {
  const it = await real<typeof import("@/leaving/close")>();
  return { ...it, leave: vi.fn(it.leave) };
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

const NAME = "Tarn &  Field \u{1f9e2}";
/** Someone signed in, in a shop of this name. */
async function signedIn(
  role: Role = "admin",
  { name = NAME, guest = false } = {},
) {
  const ws = await bareWorkspace();
  await owner.query("update auth.organization set name = $2 where id = $1", [
    ws,
    name,
  ]);
  const one = await person(ws, role);
  asking = await signIn(one.email);
  if (guest) await setGuest(one.userId, true);
  return { ...one, ws };
}
const setGuest = (userId: string, to: boolean) =>
  owner.query(`update auth."user" set guest = $2 where id = $1`, [userId, to]);
/** Someone signed in who has no workspace. */
async function without() {
  asking = await signIn(newEmail());
  const { user } = await (await getSession(asking)).json();
  return user.id as string;
}
const aDayAgo = (userId: string) =>
  owner.query(
    "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
    [userId],
  );
/** Which of these are still there: people, workspaces and sign-ins. */
const there = async (...ids: string[]) =>
  (
    await owner.query<{ id: string }>(
      `select id from auth."user" where id = any($1)
       union all select id from auth.organization where id = any($1)
       union all select user_id from auth.session where user_id = any($1)`,
      [ids],
    )
  ).rows
    .map((r) => r.id)
    .sort();
/** Where a press leads, or what it says. */
const press = (userId: unknown, typed: unknown) =>
  leaveAction(userId, typed).catch((e: { digest?: string }) => {
    const [what, , to] = e.digest?.split(";") ?? [];
    if (what !== "NEXT_REDIRECT") throw e;
    return to;
  });

describe("the button that deletes", () => {
  test.for([
    ["the name", NAME, NAME],
    ["spaces around what was typed", NAME, `  ${NAME}\t`],
    ["spaces around the name itself", ` ${NAME} `, NAME],
  ])("%s: both are gone", async ([, name, typed]) => {
    const { userId, ws } = await signedIn("admin", { name });
    const other = await signedIn();
    asking = await signIn(
      (
        await owner.query(`select email from auth."user" where id = $1`, [
          userId,
        ])
      ).rows[0].email,
    );
    expect(await press(userId, typed)).toBe("left");
    expect(await there(userId, ws)).toEqual([]);
    expect(await there(other.userId, other.ws)).toHaveLength(3);
    // The cookie is still sent, and signs nobody in.
    expect(await (await getSession(asking)).json()).toBeNull();
    // The second press of a double one, or of another tab.
    expect(await press(userId, typed)).toBe("left");
  });

  test("another name, also that of someone else's workspace: nothing is deleted", async () => {
    const other = await signedIn("admin", { name: "Their Shop" });
    const { userId, ws } = await signedIn();
    const all = [userId, ws, other.userId, other.ws];
    const before = await there(...all);
    for (const typed of [
      "",
      "  ",
      "Their Shop",
      NAME.toLowerCase(),
      NAME.replace("  ", " "),
      `${NAME}.`,
      ws,
    ])
      expect(await press(userId, typed)).toEqual({
        why: "name",
        problem:
          "That isn't the workspace's name, so nothing was deleted. Capital letters count.",
      });
    expect(await there(...all)).toEqual(before);
    expect(leave).not.toHaveBeenCalled();
  });

  test("the screen of someone else, left open: nothing is deleted", async () => {
    const other = await signedIn();
    const { userId, ws } = await signedIn();
    // The name is the same in both, so it cannot tell them apart.
    expect(await press(other.userId, NAME)).toEqual({
      problem: "You are signed in as someone else now. Reload the page.",
    });
    expect(await press(other.userId, null)).toHaveProperty("problem");
    expect(await there(userId, ws, other.userId, other.ws)).toHaveLength(6);
    expect(leave).not.toHaveBeenCalled();
  });

  test.for([
    "approver",
    "viewer",
  ] as const)("%s: nothing is deleted", async (role) => {
    const { userId, ws } = await signedIn(role);
    expect(await press(userId, NAME)).toEqual({
      problem: "An admin of this workspace can delete it.",
    });
    expect(await there(userId, ws)).toHaveLength(3);
    expect(leave).not.toHaveBeenCalled();
  });

  test("a sign-in from a day ago: nothing is deleted, whatever was typed", async () => {
    const { userId, ws } = await signedIn();
    await aDayAgo(userId);
    for (const typed of [NAME, "wrong"])
      expect(await press(userId, typed)).toEqual({
        why: "stale",
        problem: expect.any(String),
      });
    expect(await there(userId, ws)).toHaveLength(3);
    expect(leave).not.toHaveBeenCalled();
  });

  test("a guest has another button, which also ends their shop's own run", async () => {
    const { userId, ws } = await signedIn("admin", { guest: true });
    const said = [await press(userId, NAME), await press(userId, null)];
    // Guests are counted, and other tests on this database open their shops.
    await setGuest(userId, false);
    expect(said).toEqual(
      Array(2).fill({ problem: "A guest shop has its own button for this." }),
    );
    expect(await there(userId, ws)).toHaveLength(3);
    expect(leave).not.toHaveBeenCalled();
  });

  test("what is no text is not read", async () => {
    const { userId, ws } = await signedIn();
    for (const [who, typed] of [
      [userId, undefined],
      [userId, [NAME]],
      [undefined, NAME],
      [{ id: userId }, null],
    ])
      expect(await press(who, typed)).toEqual({
        problem: "That could not be read. Reload the page and try again.",
      });
    expect(await there(userId, ws)).toHaveLength(3);
  });

  test("signed out in another tab: to sign-in, since nothing was deleted", async () => {
    const { userId, ws } = await signedIn();
    asking = new Headers();
    expect(await press(userId, NAME)).toBe("/sign-in");
    expect(await press(userId, null)).toBe("/sign-in");
    expect(await there(userId, ws)).toHaveLength(3);
  });

  test("without a workspace, no name and no recent sign-in is asked for", async () => {
    const userId = await without();
    await aDayAgo(userId);
    expect(await press(userId, null)).toBe("left");
    expect(await there(userId)).toEqual([]);
    expect(await press(userId, null)).toBe("left");
  });

  const CHANGED = {
    problem:
      "This changed since you opened the page, so this press deleted nothing. Reload the page.",
  };
  test("they made or lost a workspace since the screen was opened: nothing is deleted", async () => {
    const { userId, ws } = await signedIn();
    expect(await press(userId, null)).toEqual(CHANGED);
    expect(await there(userId, ws)).toHaveLength(3);
    const alone = await without();
    expect(await press(alone, NAME)).toEqual(CHANGED);
    expect(await there(alone)).toHaveLength(2);
  });

  test("moved to another workspace while it was compared: neither is deleted", async () => {
    const { userId, ws } = await signedIn();
    const other = await bareWorkspace();
    const really = vi.mocked(leave).getMockImplementation() as typeof leave;
    vi.mocked(leave).mockImplementationOnce(async (...asked) => {
      await owner.query(
        "update auth.member set organization_id = $2 where user_id = $1",
        [userId, other],
      );
      return really(...asked);
    });
    expect(await press(userId, NAME)).toEqual(CHANGED);
    expect(leave).toHaveBeenCalledWith(userId, ws);
    expect(await there(userId, ws, other)).toHaveLength(4);
  });

  test("it fails: the page says so only when they are still there", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { userId, ws } = await signedIn();
    const lost = () =>
      new Error(`Failed query: ${userId}`, {
        cause: new Error("connection lost"),
      });
    const really = vi.mocked(leave).getMockImplementation() as typeof leave;
    vi.mocked(leave).mockRejectedValueOnce(lost());
    expect(await press(userId, NAME)).toEqual({
      problem: "It wasn't deleted. Try again.",
    });
    expect(await there(userId, ws)).toHaveLength(3);
    vi.mocked(leave).mockImplementationOnce(async (...asked) => {
      await really(...asked);
      throw lost();
    });
    expect(await press(userId, NAME)).toBe("left");
    expect(await there(userId, ws)).toEqual([]);
    expect(log.mock.calls).toEqual(
      Array(2).fill(["deleting an account: connection lost"]),
    );
  });

  test.for([
    ["after it was deleted", true],
    ["before it was", false],
  ] as const)("the database is gone %s, and cannot say which: nor does the page", async ([
    ,
    deleted,
  ]) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { userId, ws } = await signedIn();
    const really = vi.mocked(leave).getMockImplementation() as typeof leave;
    const lost = () => Promise.reject(new Error("connection lost"));
    vi.mocked(leave).mockImplementationOnce(async (...asked) => {
      if (deleted) await really(...asked);
      vi.spyOn(authDb, "select").mockReturnValueOnce({
        from: () => ({ where: lost }),
      } as never);
      return lost();
    });
    expect(await press(userId, NAME)).toEqual({
      problem:
        "No reply came back, so this may or may not have gone through. Reload the page to see.",
    });
    expect(await there(userId, ws)).toHaveLength(deleted ? 0 : 3);
  });
});

describe("the screens", () => {
  const page = async (what: () => Promise<React.ReactNode>) =>
    renderToStaticMarkup(await what())
      .replaceAll("&#x27;", "'")
      .replaceAll("&amp;", "&");
  const HEADING = /<h2[^>]*>Leave<\/h2>/;
  const EXPORT = 'href="/api/export"';
  const WARNING =
    "Its orders, cases, answers, keys and settings are deleted, and so is your sign-in. Anyone else in the workspace loses it too, and keeps their account. This can’t be undone.";
  const ADMIN = "An admin of this workspace can delete it.";
  const LABEL = "Type the workspace’s name to delete it: ";

  test.each([
    ["active", 1],
    ["pending", 1],
    ["created", 0],
    ["cancelled", 0],
  ])("a subscription that is %s: whether Team ends too", async (status, times) => {
    const { ws } = await signedIn();
    await owner.query(
      `insert into auth.subscription (id, organization_id, status, url)
       values ('sub_' || replace(gen_random_uuid()::text, '-', ''), $1, $2, 'https://rzp.io/rzp/x')`,
      [ws, status],
    );
    const said = "and keeps their account. Team ends at once too. This can’t";
    expect((await page(Account)).split(said)).toHaveLength(times + 1);
  });

  test.each([
    ["connected_at = now()", true],
    ["connected_at = now(), lost_at = now()", true],
    // It is gone there, or never was.
    ["connected_at = now(), removed_at = now()", false],
    ["connected_at = null", false],
  ])("a store whose row says %s: whether it speaks of the app in Shopify", async (set, stays) => {
    const { ws } = await signedIn();
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [ws, `example-store-${ws.slice(3)}.myshopify.com`],
    );
    await owner.query(`update stores set ${set} where workspace_id = $1`, [ws]);
    const shown = await page(Account);
    expect(shown).toContain("This can’t be undone.");
    expect(
      shown.includes(
        "This can’t be undone. If the app is still in Shopify, remove it there too.",
      ),
    ).toBe(stays);
  });

  test("an admin finds it last, with the name as it is", async () => {
    await signedIn();
    const shown = await page(Account);
    expect(shown).toMatch(HEADING);
    const part = shown.slice(shown.search(HEADING));
    expect(shown.indexOf("Sign out")).toBeLessThan(shown.search(HEADING));
    expect(part).toContain("Download your data");
    expect(part).toContain(EXPORT);
    expect(part).toContain(
      "Cases, answers, limits, policy and plan, as one JSON file.",
    );
    expect(part).toMatch(/<h3[^>]*>Delete this account and workspace<\/h3>/);
    expect(part).toContain(WARNING);
    expect(part).not.toContain("Team");
    expect(part).not.toContain("Shopify");
    expect(part.split(/<[^>]+>/).join("")).toContain(`${LABEL}${NAME}`);
    // Two spaces look like one otherwise.
    expect(part).toMatch(new RegExp(`whitespace-pre-wrap[^>]*>${NAME}<`));
    expect(part).toContain("Delete everything");
    expect(part).not.toContain(ADMIN);
  });

  test("with a sign-in from a day ago: the download, and the way to sign in again", async () => {
    const { userId } = await signedIn();
    await aDayAgo(userId);
    const shown = await page(Account);
    expect(shown).toContain(EXPORT);
    expect(shown).toContain(WARNING);
    expect(shown).toContain(
      "To delete it, sign in again. It has been more than a day.",
    );
    expect(shown).toContain('href="/sign-in?next=%2Faccount&again=1"');
    expect(shown).not.toContain(LABEL);
    expect(shown).not.toContain("Delete everything");
  });

  test.for([
    "approver",
    "viewer",
  ] as const)("%s reads who can", async (role) => {
    await signedIn(role);
    const shown = await page(Account);
    expect(shown).toMatch(HEADING);
    expect(shown).toContain(ADMIN);
    for (const not of [EXPORT, WARNING, LABEL])
      expect(shown).not.toContain(not);
  });

  test("a guest sees neither part, and closes the shop as before", async () => {
    const { userId } = await signedIn("admin", { guest: true });
    const shown = await page(Account).finally(() => setGuest(userId, false));
    expect(shown).toContain("Close this shop now");
    expect(shown).not.toMatch(HEADING);
    for (const not of [EXPORT, ADMIN, LABEL]) expect(shown).not.toContain(not);
  });

  test("someone without a workspace finds it below the form", async () => {
    await without();
    const shown = await page(Welcome);
    expect(shown.indexOf("Create workspace")).toBeGreaterThan(0);
    expect(shown.indexOf("Create workspace")).toBeLessThan(
      shown.indexOf("Don’t want a workspace?"),
    );
    expect(shown).toContain("Delete this account");
  });
});
