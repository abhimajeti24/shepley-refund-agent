import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { disconnectAction } from "@/app/(app)/(settings)/account/actions";
import Account from "@/app/(app)/(settings)/account/page";
import { pageMember } from "@/auth/page";
import { authTransaction } from "@/db/client";
import { REVIEW } from "@/review/plugin";
import {
  connect,
  decide,
  exchange,
  inside,
  open,
  renew,
  request,
  someApp,
} from "./helpers/ai-app";
import { person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";
import { agree, call } from "./helpers/mcp";

// The list of connected AI apps on the Account page, and the press that ends one.

// What Next.js gives a page and an action.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
// Each works as it is, until a test has one call of it do something else.
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, authTransaction: vi.fn(it.authTransaction) };
});
vi.mock("@/auth/page", async (real) => {
  const it = await real<typeof import("@/auth/page")>();
  return { ...it, pageMember: vi.fn(it.pageMember) };
});

// No test asks the internet: the document of an app comes from here.
const net = vi.hoisted(() => ({ documents: new Map<string, unknown>() }));
vi.mock("@better-auth/cimd/node", () => ({
  fetchClientMetadataResource: async (input: unknown) => {
    const document = net.documents.get(String(input));
    if (!document) throw new Error("no test asks the internet");
    return Response.json(document);
  },
}));
function app(change: Record<string, unknown> = {}) {
  const made = someApp(change);
  net.documents.set(made.client, made.document);
  return made;
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(refresh).mockClear();
});

/** Somebody who is signed in and looks at the page. */
async function somebody(ws?: string, guest = false) {
  const { userId, email } = await person(
    ws ?? (await bareWorkspace()),
    "viewer",
  );
  const headers = await signIn(email);
  if (guest)
    await owner.query(`update auth."user" set guest = true where id = $1`, [
      userId,
    ]);
  asking = headers;
  return { userId, headers };
}
const page = async () =>
  renderToStaticMarkup(await Account())
    .replaceAll("&#x27;", "'")
    .replaceAll("\u2019", "'");
const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1");
/** The part with the apps, or undefined where there is none. */
const section = (html: string) =>
  html.split("<section").find((part) => part.includes(">Connected apps</h2>"));
const host = (address: string) => new URL(address).host;
const change = (set: string, app: string, ...values: unknown[]) =>
  owner.query(`update auth.oauth_consent set ${set} where client_id = $1`, [
    app,
    ...values,
  ]);

describe("the list", () => {
  test("has the name and the host of each, what the person agreed to, since when and the day of its last call", async () => {
    const { userId, headers } = await somebody();
    const one = app({ client_name: "Helper" });
    await connect(headers, one.client, one.redirect, {
      scope: "shepley:read shepley:samples offline_access",
    });
    await change(
      "created_at = '2026-12-30T12:00:00Z', last_used_on = '2026-12-31'",
      one.client,
    );
    const two = await agree(userId, "{shepley:read}");
    await change("created_at = '2026-12-29T12:00:00Z'", two);
    const said = words(section(await page()) ?? "");
    // What the page of agreement says, in its words.
    expect(said).toContain(
      `Helper from ${host(one.client)} ${one.client} Read what waits for an answer, the cases, the policy with its limits and the saved answers Start a sample case, only in a sample shop Stay connected after you sign out Connected on 30 Dec 2026. Last used on 31 Dec 2026. Disconnect`,
    );
    // No name: the host stands in its place. And only what was agreed to.
    expect(said).toContain(
      `${host(two)} from ${host(two)} ${two} Read what waits for an answer, the cases, the policy with its limits and the saved answers Connected on 29 Dec 2026. Not used yet. Disconnect`,
    );
  });

  test("a button says which app it ends, and a name that hides its letters is shown as it is, and cut", async () => {
    const { userId } = await somebody();
    const long = await agree(userId);
    await owner.query("update auth.oauth_client set name = $2 where id = $1", [
      long,
      `Cl\u202eau\u200bde${"W".repeat(200)}`,
    ]);
    const shown = `Claude${"W".repeat(34)}…`;
    const html = (await page()) ?? "";
    expect(html).toContain(
      `aria-label="Disconnect ${shown} from ${host(long)}"`,
    );
    expect(html).not.toContain("W".repeat(35));
  });

  test("two of one name and one host: the address tells them apart, also in the name of the button", async () => {
    const { userId } = await somebody();
    const site = `https://${randomUUID()}.example.com`;
    const named = async (client: string, name: string) => {
      await agree(userId, undefined, client);
      await owner.query(
        "update auth.oauth_client set name = $2 where id = $1",
        [client, name],
      );
      return client;
    };
    const one = await named(`${site}/helper/app.json`, "Helper");
    // The same to whoever looks.
    const two = await named(`${site}/mallory/app.json`, "Hel\u200bper");
    await named(`${site}/other/app.json`, "Another");
    const html = section(await page()) ?? "";
    for (const address of [one, two]) {
      expect(words(html)).toContain(`Helper from ${host(site)} ${address} `);
      expect(html).toContain(`aria-label="Disconnect Helper from ${address}"`);
    }
    // One that stands alone keeps the short name.
    expect(html).toContain(
      `aria-label="Disconnect Another from ${host(site)}"`,
    );
  });

  test("an address says no words of its own, and a row with none takes no other app away", async () => {
    const { userId } = await somebody();
    const site = `https://${randomUUID()}.example.com`;
    await agree(userId, undefined, `${site}/app.json is good`);
    const none = `no-address-${randomUUID()}`;
    await agree(userId, undefined, none);
    const said = words(section(await page()) ?? "");
    expect(said).toContain(` ${site}/app.json%20is%20good `);
    expect(said).toContain(`${none} from ${none} ${none} `);
  });

  test("nothing of a colleague's", async () => {
    const ws = await bareWorkspace();
    const other = await somebody(ws);
    const theirs = await agree(other.userId);
    await somebody(ws);
    expect(await page()).not.toContain(host(theirs));
  });

  test("none: one sentence, and how to connect one", async () => {
    await somebody();
    const html = section(await page()) ?? "";
    expect(words(html)).toContain("No AI app is connected. How to connect one");
    expect(html).toContain('href="/docs/mcp"');
    expect(html).not.toContain("Disconnect");
  });

  test("none of it for a guest or for the reviewers, who cannot connect one", async () => {
    await somebody(undefined, true);
    expect(await page()).not.toContain("Connected apps");
    // Their login is another user in the same place.
    await somebody();
    const workspaceId = await bareWorkspace();
    vi.mocked(pageMember).mockResolvedValueOnce({
      userId: REVIEW,
      workspaceId,
      role: "admin",
    });
    expect(await page()).not.toContain("Connected apps");
  });
});

describe("Disconnect", () => {
  const ask = async (token: string) =>
    (await call("tools/call", { name: "get_policy", arguments: {} }, { token }))
      .status;
  /** Connects an app, and has it ask for a code that it has not used yet. */
  async function connected(
    headers: Headers,
    { client, redirect }: ReturnType<typeof app>,
    scope = "shepley:read offline_access",
  ) {
    const tokens = await connect(headers, client, redirect, { scope });
    const page = await open(request(client, redirect, { scope }), headers);
    const again = new URL((await (await decide(page, headers)).json()).url);
    return {
      client,
      redirect,
      access: tokens.access_token,
      refresh: tokens.refresh_token as string,
      code: again.searchParams.get("code") as string,
    };
  }
  const left = async (userId: string) =>
    (
      await owner.query(
        `select 'agreement' what from auth.oauth_consent where user_id = $1
         union all select 'token' from auth.oauth_refresh_token where user_id = $1
         union all select 'code' from auth.verification
           where position($1 in value) > 0`,
        [userId],
      )
    ).rows
      .map((r) => r.what)
      .sort();

  test("ends this person's connection with this app from the next call on, and no other", async () => {
    const ws = await bareWorkspace();
    const [shared, another] = [app(), app()];
    const colleague = await somebody(ws);
    const theirs = await connected(colleague.headers, shared);
    const me = await somebody(ws);
    const mine = await connected(me.headers, shared);
    const kept = await connected(me.headers, another);
    for (const { access } of [theirs, mine, kept])
      expect(await ask(access)).toBe(200);

    expect(await disconnectAction(me.userId, shared.client)).toBeUndefined();
    // Next.js sends the page again with the reply, and that shows the list.
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(await ask(mine.access)).toBe(401);
    expect((await renew(mine.client, mine.refresh)).ok).toBe(false);
    // No token comes out of the code either, not even one that opens nothing.
    expect((await exchange(mine.client, mine.redirect, mine.code)).status).toBe(
      400,
    );
    expect(await left(me.userId)).toEqual(["agreement", "code", "token"]);
    expect(section(await page())).not.toContain(host(shared.client));

    // The other app of this person, and this app of another one.
    expect(await left(colleague.userId)).toEqual([
      "agreement",
      "code",
      "token",
    ]);
    for (const other of [theirs, kept]) {
      expect(await ask(other.access)).toBe(200);
      expect((await renew(other.client, other.refresh)).ok).toBe(true);
      expect(
        (await exchange(other.client, other.redirect, other.code)).ok,
      ).toBe(true);
    }
  });

  test("an access from before it stays refused once the same app is connected again", async () => {
    const me = await somebody();
    const one = app();
    const old = await connected(me.headers, one);
    expect(await ask(old.access)).toBe(200);
    await disconnectAction(me.userId, one.client);
    expect(await ask(old.access)).toBe(401);
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + 2_000 });
    const next = await connected(me.headers, one);
    expect(await ask(old.access)).toBe(401);
    expect(await ask(next.access)).toBe(200);
    // A second yes on the agreement that stands ends nothing, also one to more.
    vi.setSystemTime(now + 60_000);
    const more = await connected(
      me.headers,
      one,
      "shepley:read shepley:samples offline_access",
    );
    for (const access of [next.access, more.access])
      expect(await ask(access)).toBe(200);
    // And what is renewed is as new as the renewing.
    const renewed = await (await renew(one.client, next.refresh)).json();
    expect(await ask(renewed.access_token)).toBe(200);
    expect(inside(renewed.access_token).claims.iat).toBe(
      Math.floor((now + 60_000) / 1000),
    );
    expect(await ask(old.access)).toBe(401);
  });

  test("a token to renew with that is used twice ends the renewing, and what was given before reads on until the press", async () => {
    const me = await somebody();
    const mine = await connected(me.headers, app());
    const next = await (await renew(mine.client, mine.refresh)).json();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 12_000 });
    expect((await renew(mine.client, mine.refresh)).ok).toBe(false);
    expect((await renew(mine.client, next.refresh_token)).ok).toBe(false);
    for (const access of [mine.access, next.access_token])
      expect(await ask(access)).toBe(200);
    await disconnectAction(me.userId, mine.client);
    for (const access of [mine.access, next.access_token])
      expect(await ask(access)).toBe(401);
  });

  test("a code for an hour alone, which names no agreement, gives nothing either", async () => {
    const me = await somebody();
    const mine = await connected(me.headers, app(), "shepley:read");
    await disconnectAction(me.userId, mine.client);
    expect((await exchange(mine.client, mine.redirect, mine.code)).status).toBe(
      400,
    );
    expect(await left(me.userId)).toEqual([]);
  });

  test("the app that the form names is only looked for among one's own", async () => {
    const other = await somebody();
    const theirs = await connected(other.headers, app());
    const me = await somebody();
    expect(await disconnectAction(me.userId, theirs.client)).toBeUndefined();
    expect(await left(other.userId)).toEqual(["agreement", "code", "token"]);
    expect(await ask(theirs.access)).toBe(200);
  });

  test("a screen of somebody else ends nothing, neither theirs nor one's own", async () => {
    const shared = app();
    const other = await somebody();
    const theirs = await connected(other.headers, shared);
    const me = await somebody();
    const mine = await connected(me.headers, shared);
    expect(await disconnectAction(other.userId, shared.client)).toEqual({
      problem: "You are signed in as someone else now. Reload the page.",
    });
    for (const { access } of [theirs, mine])
      expect(await ask(access)).toBe(200);
    expect(refresh).not.toHaveBeenCalled();
  });

  test("pressed twice, also at the same moment: no error", async () => {
    const me = await somebody();
    const { client } = await connected(me.headers, app());
    expect(
      await Promise.all([
        disconnectAction(me.userId, client),
        disconnectAction(me.userId, client),
      ]),
    ).toEqual([undefined, undefined]);
    expect(await disconnectAction(me.userId, client)).toBeUndefined();
    expect(await left(me.userId)).toEqual([]);
  });

  test("takes no new sign-in, and no workspace", async () => {
    const me = await somebody();
    const { client } = await connected(me.headers, app());
    await owner.query(
      "update auth.session set created_at = now() - interval '3 days' where user_id = $1",
      [me.userId],
    );
    await owner.query("delete from auth.member where user_id = $1", [
      me.userId,
    ]);
    expect(await disconnectAction(me.userId, client)).toBeUndefined();
    expect(await left(me.userId)).toEqual([]);
  });

  test("signed out: to the sign-in, and nothing is ended", async () => {
    const me = await somebody();
    const { client } = await connected(me.headers, app());
    asking = new Headers();
    await expect(disconnectAction(me.userId, client)).rejects.toMatchObject({
      digest: expect.stringContaining("/sign-in"),
    });
    expect(await left(me.userId)).toEqual(["agreement", "code", "token"]);
  });

  test("what is no address of an app is not read", async () => {
    const me = await somebody();
    for (const wrong of [undefined, null, 7, { client: "x" }, ["x"]])
      expect(await disconnectAction(me.userId, wrong)).toEqual({
        problem: "That could not be read. Reload the page and try again.",
      });
    expect(await disconnectAction(me.userId, randomUUID())).toBeUndefined();
  });

  test("the database does not answer: said, logged without the app, and the connection stays", async () => {
    const me = await somebody();
    const { client, access } = await connected(me.headers, app());
    vi.mocked(authTransaction).mockImplementationOnce(async () => {
      throw new Error("connection lost");
    });
    expect(await disconnectAction(me.userId, client)).toEqual({
      problem: "It wasn't disconnected. Try again.",
    });
    expect(log.mock.calls).toEqual([["ending a connection: connection lost"]]);
    expect(refresh).not.toHaveBeenCalled();
    expect(await ask(access)).toBe(200);
  });
});
