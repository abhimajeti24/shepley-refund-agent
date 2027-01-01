import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import Connect from "@/app/(auth)/connect/page";
import { mcpLimits } from "@/mcp/facts";
import { open, request, send, someApp } from "./helpers/ai-app";
import { newAddress } from "./helpers/auth";
import { owner } from "./helpers/db";

// Anybody can have the server read the document of an AI app and keep it, without
// a sign-in. So only so many new ones come in on a day.

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// No test asks the internet: the document of an app comes from here.
const net = vi.hoisted(() => ({
  documents: new Map<string, () => Response>(),
  asked: [] as string[],
}));
vi.mock("@better-auth/cimd/node", () => ({
  fetchClientMetadataResource: async (input: unknown) => {
    net.asked.push(String(input));
    const answer = net.documents.get(String(input));
    if (!answer) throw new Error("no test asks the internet");
    return answer();
  },
}));
/** One that nobody here knows yet. */
function app(site = `https://${randomUUID()}.example.com`, headers = {}) {
  const client = `${site}/${randomUUID()}.json`;
  const redirect = `${site}/back`;
  const { document } = someApp({
    client_id: client,
    redirect_uris: [redirect],
  });
  net.documents.set(client, () => Response.json(document, { headers }));
  return { client, redirect };
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  net.asked = [];
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const DAY = 24 * 3_600_000;
/** Opens the page for it from this address, whose minute is never used up. */
async function from(
  address: string,
  { client, redirect }: ReturnType<typeof app>,
) {
  await owner.query("delete from auth.rate_limit where key like $1", [
    `${address}|%`,
  ]);
  const page = await open(
    request(client, redirect),
    new Headers({ "x-forwarded-for": address }),
  );
  expect(page.pathname).toBe("/connect");
  return page.searchParams.has("sig") ? "in" : page.searchParams.get("error");
}
const isStored = async ({ client }: { client: string }) =>
  (
    await owner.query("select from auth.oauth_client where client_id = $1", [
      client,
    ])
  ).rowCount === 1;
/** As if so many had come in under this name today. */
const used = (name: string, count: number, now = Date.now()) =>
  owner.query(
    "insert into auth.rate_limit (id, key, count, last_request) values ($1, $2, $3, $4)",
    [randomUUID(), `${name}:${Math.floor(now / DAY)}`, count, now],
  );
const FULL = "no_room_today";
const { newAppsFromOneAddress: MOST, newAppsPerDay: ALL } = mcpLimits;

describe("from one address", () => {
  test("twenty a day, and the next is neither asked for nor stored", async () => {
    const address = newAddress();
    const known = app();
    expect(await from(address, known)).toBe("in");
    for (let i = 1; i < 20; i++) expect(await from(address, app())).toBe("in");
    const next = app();
    net.asked = [];
    expect(await from(address, next)).toBe(FULL);
    expect(net.asked).toEqual([]);
    expect(await isStored(next)).toBe(false);
    // One that is known comes in, whoever had it read.
    expect(await from(address, known)).toBe("in");
    const another = app();
    expect(await from(newAddress(), another)).toBe("in");
    expect(await from(address, another)).toBe("in");
    // Of somebody else it is the first.
    expect(await from(newAddress(), next)).toBe("in");
    // Nobody is told of one address that is full.
    expect(log.mock.calls).toEqual([]);
  }, 30_000);

  test("the next day there is room again", async () => {
    const address = newAddress();
    await used(`app:${address}`, MOST);
    expect(await from(address, app())).toBe(FULL);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + DAY });
    expect(await from(address, app())).toBe("in");
  });

  test("one whose document cannot be read counts like any other", async () => {
    const address = newAddress();
    await used(`app:${address}`, MOST - 1);
    const none = app();
    net.documents.set(none.client, () => new Response("", { status: 404 }));
    expect(await from(address, none)).toBe("app");
    expect(await from(address, app())).toBe(FULL);
  });

  test("one that is read, and whose row is gone, comes in as a new one", async () => {
    const address = newAddress();
    await used(`app:${address}`, MOST - 1);
    const one = app();
    expect(await from(address, one)).toBe("in");
    await owner.query("delete from auth.oauth_client where client_id = $1", [
      one.client,
    ]);
    expect(await from(address, one)).toBe(FULL);
    expect(await isStored(one)).toBe(false);
  });

  test("the addresses that an app's own server asks count too", async () => {
    const address = newAddress();
    await used(`app:${address}`, MOST - 2);
    const sent = async (path: string, more: Record<string, string>) => {
      const one = app();
      const res = await send(path, { client_id: one.client, ...more }, address);
      return [res.status, (await res.json()).error, await isStored(one)];
    };
    const code = {
      grant_type: "authorization_code",
      code: "x",
      code_verifier: "x",
      redirect_uri: "https://x.example.com/back",
    };
    const renewing = { grant_type: "refresh_token", refresh_token: "x" };
    const first = await sent("/oauth2/token", renewing);
    expect(first).toEqual([400, expect.any(String), true]);
    await sent("/oauth2/revoke", { token: "x" });
    net.asked = [];
    const full = [429, "temporarily_unavailable", false];
    expect(await sent("/oauth2/token", renewing)).toEqual(full);
    expect(await sent("/oauth2/token", code)).toEqual(full);
    expect(await sent("/oauth2/revoke", { token: "x" })).toEqual(full);
    expect(net.asked).toEqual([]);
  });

  // The library counts what it asks of one host in a minute, and would refuse the
  // apps that are really there.
  test("who has no room left cannot use up the minute of somebody's host", async () => {
    const site = `https://${randomUUID()}.example.com`;
    // Its document is asked for each time.
    const known = app(site, { "cache-control": "no-store" });
    expect(await from(newAddress(), known)).toBe("in");
    const address = newAddress();
    await used(`app:${address}`, MOST);
    for (let i = 0; i < 35; i++)
      expect(await from(address, app(site))).toBe(FULL);
    // Each app is asked for once a second at most.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2_000 });
    expect(await from(newAddress(), known)).toBe("in");
    expect(net.asked).toEqual([known.client, known.client]);
  }, 30_000);
});

// The daily run deletes by it.
test("a document that is read again leaves the time at which the app was stored", async () => {
  const one = app(undefined, { "cache-control": "no-store" });
  expect(await from(newAddress(), one)).toBe("in");
  const times = async () =>
    (
      await owner.query(
        "select created_at stored, updated_at read from auth.oauth_client where client_id = $1",
        [one.client],
      )
    ).rows[0];
  const first = await times();
  const later = Date.now() + 2 * DAY;
  vi.useFakeTimers({ toFake: ["Date"], now: later });
  expect(await from(newAddress(), one)).toBe("in");
  expect(net.asked).toEqual([one.client, one.client]);
  const { stored, read } = await times();
  expect(stored).toEqual(first.stored);
  expect(+read).toBeGreaterThan(later - 2_000);
});

// On a day of its own, as all tests share the count of the site.
describe("for the whole site", () => {
  test("five hundred a day, then a line in the log, and those that are known go on", async () => {
    const day = Date.now() + 400 * DAY;
    vi.useFakeTimers({ toFake: ["Date"], now: day });
    await used("app", ALL - 2, day);
    const known = app();
    expect(await from(newAddress(), known)).toBe("in");
    expect(await from(newAddress(), app())).toBe("in");
    expect(log.mock.calls).toEqual([]);
    net.asked = [];
    for (let i = 0; i < 3; i++) {
      const next = app();
      expect(await from(newAddress(), next)).toBe(FULL);
      expect(await isStored(next)).toBe(false);
    }
    expect(net.asked).toEqual([]);
    expect(await from(newAddress(), known)).toBe("in");
    // Once, and without who asked or for what.
    expect(log.mock.calls).toEqual([
      ["AI apps: no room for another new one today, after 500"],
    ]);
  });
});

test("the person reads that it works again tomorrow", async () => {
  const read = async (page: URL) =>
    renderToStaticMarkup(
      await Connect({
        params: Promise.resolve({}),
        searchParams: Promise.resolve(
          Object.fromEntries(
            [...page.searchParams.keys()].map((key) => [
              key,
              page.searchParams.getAll(key),
            ]),
          ),
        ),
      }),
    )
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const why =
    "This app is not connected Too many new apps asked to be connected today. Start again from your app tomorrow. Apps that are connected already go on working.";
  expect(
    await read(new URL(`https://x.example.com/connect?error=${FULL}`)),
  ).toBe(why);
  // Its row went while the page was on its way.
  const { client, redirect } = app();
  const page = await open(request(client, redirect));
  await owner.query("delete from auth.oauth_client where client_id = $1", [
    client,
  ]);
  // The page is not told the address, and a test then counts as this one.
  await used("app:127.0.0.1", MOST);
  expect(await read(page)).toBe(why);
});
