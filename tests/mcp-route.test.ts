import { createHmac, randomUUID } from "node:crypto";
import {
  Client,
  DpopSession,
  type OAuthClientProvider,
  type OAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { signJWT } from "better-auth/plugins";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { makeKey } from "@/api/keys";
import { GET as serverSays } from "@/app/.well-known/oauth-authorization-server/[[...path]]/route";
import { GET as resourceSays } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { POST as signInPost } from "@/app/api/auth/[...all]/route";
import { DELETE, GET, OPTIONS, PATCH, POST, PUT } from "@/app/mcp/route";
import { requireMember } from "@/auth/guard";
import { auth } from "@/auth/server";
import { env } from "@/lib/env";
import { answerCall } from "@/mcp/server";
import { tools } from "@/mcp/tools";
import { REVIEW } from "@/review/plugin";
import { newestBook } from "@/shop/book";
import { builtIn } from "@/shop/policy";
import {
  connect,
  decide,
  exchange,
  MCP,
  open,
  request,
  someApp,
  type Tokens,
} from "./helpers/ai-app";
import { createWorkspace, newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";

vi.mock("@/shop/book", { spy: true });
vi.mock("@/mcp/server", { spy: true });

// No test asks the internet: the document of an app comes from here.
const net = vi.hoisted(() => ({ documents: new Map<string, unknown>() }));
vi.mock("@better-auth/cimd/node", () => ({
  fetchClientMetadataResource: async (input: unknown) => {
    const document = net.documents.get(String(input));
    if (!document) throw new Error("no test asks the internet");
    return Response.json(document);
  },
}));
function app() {
  const made = someApp();
  net.documents.set(made.client, made.document);
  return made;
}

const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;
const SITE = new URL(MCP);
const NEW = "2026-07-28";

let logs: ReturnType<typeof vi.spyOn>[];
/** All that was written to the log since the test began. */
const said = () => JSON.stringify(logs.map((log) => log.mock.calls));
beforeEach(() => {
  logs = (["log", "info", "warn", "error", "debug"] as const).map((to) =>
    vi.spyOn(console, to).mockImplementation(() => {}),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A token as the sign-in makes one, but for what a test changes in it. */
async function tokenFor(
  sub: string,
  azp: string,
  change: Record<string, unknown> = {},
  typ: string | null = "at+jwt",
) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub,
    azp,
    client_id: azp,
    aud: MCP,
    iss: ISSUER,
    iat: now,
    exp: now + 3600,
    scope: "shepley:read offline_access",
    ...change,
  };
  const ctx = { context: await auth.$context } as never;
  return signJWT(ctx, {
    payload,
    header: typ === null ? {} : { typ },
  } as never);
}

/** An agreement between this person and an app, as the sign-in stores one. */
async function agree(userId: string, scopes = "{shepley:read,offline_access}") {
  const client = `https://${randomUUID()}.example.com/app.json`;
  await owner.query(
    `insert into auth.oauth_client (id, client_id, redirect_uris, updated_at)
     values ($1, $1, '{https://app.example.com/back}', now())`,
    [client],
  );
  await owner.query(
    `insert into auth.oauth_consent
       (id, client_id, user_id, resources, scopes, created_at, updated_at)
     values ($1, $1, $2, $3, $4, now(), now())`,
    [client, userId, [MCP], scopes],
  );
  return client;
}

/** Somebody in a workspace, with an app that they connected. */
async function someone(workspaceId?: string) {
  const ws = workspaceId ?? (await bareWorkspace());
  const { userId } = await person(ws, "viewer");
  const client = await agree(userId);
  return { ws, userId, client, token: await tokenFor(userId, client) };
}

type Sent = {
  token?: string;
  headers?: Record<string, string | null>;
  signal?: AbortSignal;
};
/** One request, as an app's own server would send it. */
function send(body: unknown, { token, headers = {}, signal }: Sent = {}) {
  const h = new Headers({
    host: SITE.host,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });
  if (token) h.set("authorization", `Bearer ${token}`);
  for (const [name, value] of Object.entries(headers))
    value === null ? h.delete(name) : h.set(name, value);
  return POST(
    new Request(MCP, {
      method: "POST",
      headers: h,
      signal,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** A call the way apps of today make it: what it is stands in the headers too. */
function call(
  method: string,
  params: Record<string, unknown> = {},
  { token, headers, signal }: Sent = {},
) {
  const name = params.name as string | undefined;
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": NEW,
    "io.modelcontextprotocol/clientInfo": { name: "Test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  return send(
    { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } },
    {
      token,
      signal,
      headers: {
        "mcp-protocol-version": NEW,
        "mcp-method": method,
        ...(name && { "mcp-name": name }),
        ...headers,
      },
    },
  );
}
const policy = (token?: string, headers?: Sent["headers"]) =>
  call("tools/call", { name: "get_policy", arguments: {} }, { token, headers });

const result = async (res: Response) => (await res.json()).result;
const challenge = (res: Response) => res.headers.get("www-authenticate");
const METADATA = `resource_metadata="${SITE.origin}/.well-known/oauth-protected-resource/mcp"`;
const ASK = `Bearer ${METADATA}, scope="shepley:read shepley:samples"`;
const BAD = `Bearer error="invalid_token", ${METADATA}, scope="shepley:read shepley:samples"`;

/** A short sentence of ours and nothing else. */
async function sentence(res: Response) {
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("set-cookie")).toBeNull();
  expect([...res.headers.keys()].join()).not.toContain("access-control");
  const { error, ...rest } = await res.json();
  expect(Object.keys(rest).sort()).toEqual(["id", "jsonrpc"]);
  return error.message as string;
}

describe("an app that the person connected", () => {
  test.each([
    ["of today", "auto", NEW],
    ["from before", "legacy", "2025-11-25"],
  ] as const)("%s lists the tools and reads the policy", async (_, mode, version) => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const { client, redirect } = app();
    const tokens = await connect(headers, client, redirect);
    const methods: string[] = [];
    const it = new Client(
      { name: "Test", version: "1" },
      { versionNegotiation: { mode } },
    );
    await it.connect(
      new StreamableHTTPClientTransport(SITE, {
        authProvider: { token: async () => tokens.access_token },
        fetch: async (url, init) => {
          const req = new Request(url, init);
          req.headers.set("host", SITE.host);
          if (init?.body) methods.push(JSON.parse(String(init.body)).method);
          return req.method === "POST" ? POST(req) : GET(req);
        },
      }),
    );
    expect(methods[0]).toBe(mode === "auto" ? "server/discover" : "initialize");
    expect(it.getNegotiatedProtocolVersion()).toBe(version);
    expect(it.getServerVersion()).toMatchObject({
      name: "Shepley",
      websiteUrl: SITE.origin,
    });
    expect(it.getInstructions()).toContain("customer_wrote");
    const { tools: listed } = await it.listTools();
    expect(listed.map((t) => t.name)).toEqual(Object.keys(tools));
    for (const tool of listed)
      expect(tool).toMatchObject({
        title: expect.any(String),
        description: expect.any(String),
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        annotations: { readOnlyHint: true, openWorldHint: false },
      });
    const got = await it.callTool({ name: "get_policy", arguments: {} });
    expect(got.isError).toBeFalsy();
    const [text] = got.content as { type: string; text: string }[];
    expect(JSON.parse(text.text)).toEqual(got.structuredContent);
    // A name that it does not know ends that call alone.
    await expect(it.callTool({ name: "nope" })).rejects.toThrow(
      "Shepley has no such tool.",
    );
    expect(await it.callTool({ name: "get_policy" })).toEqual(got);
    expect(got.structuredContent).toEqual({
      policy_version: builtIn.policyVersion,
      policy: builtIn.policy,
      policy_page: `${SITE.origin}/policy`,
      limits: [
        { name: "Refund", value: "Up to $100" },
        { name: "Store credit", value: expect.stringContaining("Up to $") },
        { name: "Replacement", value: expect.stringContaining("Up to $") },
        {
          name: "Cancelling an order",
          value: expect.stringContaining("Up to $"),
        },
        { name: "Return labels", value: "Allowed" },
        { name: "One customer in 90 days", value: "3 actions" },
        {
          name: "The whole shop in a day",
          value: "$500",
          note: expect.any(String),
        },
      ],
      limits_page: `${SITE.origin}/limits`,
    });
    await it.close();
    const line = expect.stringMatching(/^mcp: get_policy, \d+ ms, worked$/);
    // And nothing else, also no warning of the library.
    expect(logs.flatMap((log) => log.mock.calls)).toEqual([[line], [line]]);
  });

  test("an answer to an app from before ends by itself", async () => {
    const { token } = await someone();
    const res = await send(
      { jsonrpc: "2.0", id: 7, method: "tools/list" },
      { token, headers: { "mcp-protocol-version": "2025-06-18" } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // Waits for the end.
    expect((await res.text()).match(/^data: /gm)).toHaveLength(1);
  });

  test("letters that some take for the end of a line arrive as they are", async () => {
    const { token } = await someone();
    const odd = "one\u2028two\u2029three\u0085four\r\ndata: five";
    const params = { name: "get_policy", arguments: {} };
    const old = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
    for (const answer of [() => policy(token), () => send(old, { token })]) {
      vi.mocked(newestBook).mockResolvedValueOnce({ ...builtIn, policy: odd });
      const res = await answer();
      expect(res.status).toBe(200);
      const message = (await res.text())
        .split("\n")
        .find((line) => line.includes("jsonrpc"));
      const { result: got } = JSON.parse(
        message?.replace(/^data: /, "") as string,
      );
      expect(got.structuredContent.policy).toBe(odd);
    }
  });

  test("a shop's own policy and limits, and no amount where none is set", async () => {
    const { ws, token } = await someone();
    await storeIn(ws);
    const read = async () =>
      (await result(await policy(token))).structuredContent;
    const values = (p: { limits: { value: string }[] }) =>
      p.limits.map(({ value }) => value);
    // What the page says before the store's currency is known, and no list.
    expect(await read()).toMatchObject({
      policy_confirmed: false,
      limits: [],
      limits_note:
        "Connect Shopify first. Limits are in your store's currency.",
    });
    await owner.query(
      "update stores set currency = 'INR' where workspace_id = $1",
      [ws],
    );
    // Until somebody sets them.
    const unset = await read();
    expect(unset).not.toHaveProperty("limits_note");
    expect(values(unset)).toEqual([
      ...Array(4).fill("Not set yet."),
      "Allowed",
      "3 actions",
      "Not set yet.",
    ]);
    await owner.query(
      "update stores set policy_confirmed_at = now() where workspace_id = $1",
      [ws],
    );
    await owner.query(
      `insert into limits (workspace_id, version, author, values)
       values ($1, 1, 'x', '{"refund": {"maxCents": 250000, "alwaysAsk": false},
         "store_credit": {"maxCents": 0, "alwaysAsk": true}}')`,
      [ws],
    );
    await owner.query(
      `insert into policy_versions (workspace_id, version, days, clauses, author)
       values ($1, 2, $2, '["Mugs are never taken back."]', 'x')`,
      [ws, JSON.stringify(builtIn.days)],
    );
    const own = await read();
    expect(own).toMatchObject({ policy_version: 2, policy_confirmed: true });
    expect(own.policy).toContain("8.1 Mugs are never taken back.");
    expect(values(own).slice(0, 2)).toEqual(["Up to ₹2,500", "Always ask"]);
  });

  test("one that has no token yet asks the person for both permissions", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const { client, redirect } = app();
    let sentTo: URL | undefined;
    let tokens: OAuthTokens | undefined;
    let verifier = "";
    const provider: OAuthClientProvider = {
      redirectUrl: redirect,
      clientMetadataUrl: client,
      clientMetadata: {
        client_name: "Some App",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      },
      clientInformation: () => ({ client_id: client }),
      tokens: () => tokens,
      saveTokens: (got) => {
        tokens = got;
      },
      redirectToAuthorization: (url) => {
        sentTo = url;
      },
      saveCodeVerifier: (it) => {
        verifier = it;
      },
      codeVerifier: () => verifier,
    };
    const transport = () =>
      new StreamableHTTPClientTransport(SITE, {
        authProvider: provider,
        fetch: async (url, init) => {
          const req = new Request(url, init);
          const { pathname } = new URL(req.url);
          if (pathname === "/mcp") {
            req.headers.set("host", SITE.host);
            return req.method === "POST" ? POST(req) : GET(req);
          }
          if (req.method === "POST") return signInPost(req);
          return pathname.startsWith("/.well-known/oauth-protected-resource")
            ? resourceSays(req)
            : serverSays(req);
        },
      });
    const first = transport();
    const it = new Client({ name: "Test", version: "1" });
    await expect(it.connect(first)).rejects.toThrow(UnauthorizedError);
    expect(sentTo?.searchParams.get("scope")).toBe(
      "shepley:read shepley:samples offline_access",
    );
    const page = await open(sentTo?.searchParams as URLSearchParams, headers);
    expect(page.pathname).toBe("/connect");
    expect(page.searchParams.get("scope")).toContain(
      "shepley:read shepley:samples",
    );
    const { url } = await (await decide(page, headers)).json();
    await first.finishAuth(new URL(url).searchParams);
    expect(tokens?.scope).toBe("shepley:read shepley:samples offline_access");
    const again = new Client({ name: "Test", version: "1" });
    await again.connect(transport());
    expect((await again.listTools()).tools.length).toBeGreaterThan(0);
    await again.close();
  });

  test("a token bound to a key works with a proof, and with each proof once", async () => {
    const { userId, client } = await someone();
    const keys = await DpopSession.create();
    const token = await tokenFor(userId, client, {
      cnf: { jkt: keys.thumbprint },
    });
    const proof = () =>
      keys.buildProof({ htm: "POST", htu: SITE, accessToken: token });
    const bound = async (dpop: string) =>
      (await policy(undefined, { authorization: `DPoP ${token}`, dpop }))
        .status;
    const one = await proof();
    expect(await bound(one)).toBe(200);
    expect(await bound(one)).toBe(401);
    expect(await bound(await proof())).toBe(200);
    // And without one, or with another's key.
    expect((await policy(token)).status).toBe(401);
    const other = await DpopSession.create();
    expect(
      await bound(
        await other.buildProof({ htm: "POST", htu: SITE, accessToken: token }),
      ),
    ).toBe(401);
  });

  test("the day of its last call is kept, and written once", async () => {
    const { token, client } = await someone();
    const row = async () =>
      (
        await owner.query(
          `select last_used_on::text as day, xmin::text as written
           from auth.oauth_consent where client_id = $1`,
          [client],
        )
      ).rows[0];
    expect((await row()).day).toBeNull();
    await Promise.all([policy(token), policy(token)]);
    const first = await row();
    expect(first.day).toBe(new Date().toISOString().slice(0, 10));
    await policy(token);
    expect(await row()).toEqual(first);
    await owner.query(
      `update auth.oauth_consent set last_used_on = '2026-01-01' where client_id = $1`,
      [client],
    );
    await policy(token);
    expect((await row()).day).toBe(first.day);
  });
});

describe("without a good token", () => {
  test("none at all: where to get one, whatever else is sent along", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const cookie = headers.get("cookie") as string;
    // The cookie is good.
    expect(await requireMember(headers)).toMatchObject({ role: "admin" });
    for (const sent of [{}, { cookie }, { "x-api-key": "zebra" }]) {
      const res = await policy(undefined, sent as Record<string, string>);
      expect([res.status, challenge(res)]).toEqual([401, ASK]);
      expect(await sentence(res)).toBe("Connect this app to Shepley first.");
    }
  });

  test("an API key of the workspace opens nothing here", async () => {
    const { ws, userId } = await someone();
    const made = await makeKey(
      { userId, workspaceId: ws, role: "admin" },
      "Till",
    );
    if (typeof made === "string") throw new Error(made);
    const res = await policy(made.key);
    expect([res.status, challenge(res)]).toEqual([401, BAD]);
  });

  test("a token that is not one for this address", async () => {
    const { userId, client, token } = await someone();
    const now = Math.floor(Date.now() / 1000);
    const [head, claims, signature] = token.split(".");
    const part = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const kid = JSON.parse(Buffer.from(head, "base64url").toString()).kid;
    const byHand = (alg: string) => {
      const text = `${part({ alg, typ: "at+jwt", kid })}.${claims}`;
      return `${text}.${alg === "none" ? "" : createHmac("sha256", "x").update(text).digest("base64url")}`;
    };
    const bad = {
      "of a session, made with the same key": await tokenFor(
        userId,
        client,
        {},
        "JWT",
      ),
      "without a type": await tokenFor(userId, client, {}, null),
      "for the site": await tokenFor(userId, client, { aud: SITE.origin }),
      "for another address": await tokenFor(userId, client, { aud: `${MCP}x` }),
      "of another sign-in": await tokenFor(userId, client, {
        iss: SITE.origin,
      }),
      "that has ended": await tokenFor(userId, client, { exp: now - 1 }),
      "of no app": await tokenFor(userId, client, { azp: undefined }),
      "of nobody": await tokenFor(userId, client, { sub: undefined }),
      "bound to a key, without its proof": await tokenFor(userId, client, {
        cnf: { jkt: "x" },
      }),
      changed: [head, part({ sub: userId, azp: client }), signature].join("."),
      "signed with nothing": byHand("none"),
      "signed with a secret": byHand("HS256"),
      "of an unknown key": [
        part({ alg: "EdDSA", kid: "x" }),
        claims,
        signature,
      ].join("."),
      "that is none": "zebra",
      "of three words": "zebra.zebra.zebra",
    };
    for (const [what, it] of Object.entries(bad)) {
      const res = await policy(it);
      expect([res.status, challenge(res)], what).toEqual([401, BAD]);
      expect(await sentence(res), what).toBe(
        "Connect this app to Shepley again.",
      );
    }
    expect((await policy(token)).status).toBe(200);
    expect(said()).not.toMatch(/zebra|example\.com/);
  });

  test("in the address it counts for nothing", async () => {
    const { token } = await someone();
    const res = await POST(
      new Request(`${MCP}?access_token=${token}`, {
        method: "POST",
        headers: { host: SITE.host, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe("the agreement and the person, at every call", () => {
  test("an agreement that ended ends a token that is still good", async () => {
    const { client, token } = await someone();
    expect((await policy(token)).status).toBe(200);
    await owner.query("delete from auth.oauth_consent where client_id = $1", [
      client,
    ]);
    const res = await policy(token);
    expect([res.status, challenge(res)]).toEqual([401, BAD]);
  });

  test("a token that came out after the end is refused", async () => {
    const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
    const { client, redirect } = app();
    const page = await open(
      request(client, redirect, { scope: "shepley:read" }),
      headers,
    );
    const { url } = await (await decide(page, headers)).json();
    await owner.query("delete from auth.oauth_consent where client_id = $1", [
      client,
    ]);
    const code = new URL(url).searchParams.get("code") as string;
    const tokens: Tokens = await (
      await exchange(client, redirect, code)
    ).json();
    const res = await policy(tokens.access_token);
    expect([res.status, challenge(res)]).toEqual([401, BAD]);
  });

  test("an agreement for another address, or of another person, is none", async () => {
    const [one, two] = [await someone(), await someone()];
    const crossed = await policy(await tokenFor(one.userId, two.client));
    expect(crossed.status).toBe(401);
    await owner.query(
      "update auth.oauth_consent set resources = $2 where client_id = $1",
      [one.client, [`${SITE.origin}/other`]],
    );
    expect((await policy(one.token)).status).toBe(401);
    await owner.query(
      "update auth.oauth_consent set resources = null where client_id = $1",
      [one.client],
    );
    expect((await policy(one.token)).status).toBe(401);
  });

  test("a permission counts that stands in the token and in the agreement", async () => {
    const { userId } = await person(await bareWorkspace(), "viewer");
    const both = "shepley:read shepley:samples";
    for (const [agreed, scope, status] of [
      ["{shepley:samples}", both, 403],
      ["{shepley:read,shepley:samples}", "shepley:samples", 403],
      ["{shepley:read,shepley:samples}", undefined, 403],
      ["{shepley:read}", both, 200],
    ] as const) {
      const client = await agree(userId, agreed);
      const res = await policy(await tokenFor(userId, client, { scope }));
      expect(res.status).toBe(status);
      if (status === 403)
        expect(challenge(res)).toBe(
          `Bearer error="insufficient_scope", ${METADATA}, scope="shepley:read"`,
        );
    }
  });

  test("somebody who was taken out is refused, and somebody who moved reads the new workspace", async () => {
    const { ws, userId, token } = await someone();
    const save = (workspace: string, clause: string) =>
      owner.query(
        `insert into policy_versions (workspace_id, version, days, clauses, author)
         values ($1, 2, $2, $3, 'x')`,
        [workspace, JSON.stringify(builtIn.days), JSON.stringify([clause])],
      );
    await save(ws, "Of the old one.");
    const read = async () =>
      (await result(await policy(token))).structuredContent.policy;
    expect(await read()).toContain("Of the old one.");
    await owner.query("delete from auth.member where user_id = $1", [userId]);
    const res = await policy(token);
    // To connect again would not help, so nothing asks for it.
    expect([res.status, challenge(res)]).toEqual([403, null]);
    expect(await sentence(res)).toBe(
      "You are in no workspace. Open one in Shepley first.",
    );
    const next = await bareWorkspace();
    await save(next, "Of the new one.");
    await owner.query(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       values ($1, $2, $1, 'viewer', now())`,
      [userId, next],
    );
    expect(await read()).toContain("Of the new one.");
    expect(await read()).not.toContain("Of the old one.");
  });

  test("no guest and no reviewer, whatever stands in the tables", async () => {
    const ws = await bareWorkspace();
    const { userId } = await person(ws, "admin", { guest: true });
    await owner.query(
      `insert into auth."user" (id, name, email) values ($1, 'R', $2)`,
      [REVIEW, newEmail()],
    );
    await owner.query(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       values ($1, $2, $1, 'admin', now())`,
      [REVIEW, ws],
    );
    env.REVIEW_LOGIN = "0".repeat(64);
    try {
      for (const id of [userId, REVIEW]) {
        const res = await policy(await tokenFor(id, await agree(id)));
        expect([res.status, challenge(res)]).toEqual([403, null]);
        expect(await sentence(res)).toBe(
          "Apps connect to an account of your own.",
        );
      }
    } finally {
      env.REVIEW_LOGIN = undefined;
      await owner.query(`delete from auth."user" where id = $1`, [REVIEW]);
    }
  });

  test("a workspace that goes while it is read gives no answer about it", async () => {
    const { ws, token } = await someone();
    const { newestBook: real } =
      await vi.importActual<typeof import("@/shop/book")>("@/shop/book");
    vi.mocked(newestBook).mockImplementationOnce(async (tx) => {
      await owner.query("delete from auth.organization where id = $1", [ws]);
      return real(tx);
    });
    const res = await policy(token);
    expect(res.status).toBe(200);
    expect(await result(res)).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "You are no longer in this workspace." }],
    });
    expect((await policy(token)).status).toBe(403);
  });
});

describe("sixty calls a minute", () => {
  test("for a person, over all of their apps", async () => {
    const one = await someone();
    const other = await agree(one.userId);
    const tokens = [one.token, await tokenFor(one.userId, other)];
    const somebodyElse = await someone(one.ws);
    vi.useFakeTimers({ toFake: ["Date"] });
    const minute = Math.ceil(Date.now() / 60_000) * 60_000;
    vi.setSystemTime(minute + 15_000);
    const statuses = [];
    for (let i = 0; i < 60; i++)
      statuses.push((await policy(tokens[i % 2])).status);
    expect(new Set(statuses)).toEqual(new Set([200]));
    for (const token of tokens) {
      const res = await policy(token);
      expect([res.status, res.headers.get("retry-after")]).toEqual([429, "45"]);
      expect(await sentence(res)).toBe(
        "Too many calls. Shepley answers 60 a minute.",
      );
    }
    expect((await policy(somebodyElse.token)).status).toBe(200);
    vi.setSystemTime(minute + 60_000);
    expect((await policy(one.token)).status).toBe(200);
  });
});

describe("what is no call", () => {
  test("any method but POST", async () => {
    const { token } = await someone();
    const others = { GET, PUT, PATCH, DELETE, OPTIONS };
    for (const [method, handle] of Object.entries(others)) {
      const res = await handle(
        new Request(MCP, {
          method,
          headers: { host: SITE.host, authorization: `Bearer ${token}` },
        }),
      );
      expect([res.status, res.headers.get("allow")]).toEqual([405, "POST"]);
      await sentence(res);
    }
  });

  test("a page of another site, and another name for this server", async () => {
    const { token } = await someone();
    const wrong: Record<string, string | null>[] = [
      { origin: "https://zebra.example.com" },
      { origin: "null" },
      { origin: `${SITE.origin}.zebra.example.com` },
      { origin: `https://${SITE.host}` },
      { host: "zebra.example.com" },
      { host: SITE.hostname },
      { host: null },
    ];
    for (const headers of wrong) {
      const res = await policy(token, headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await sentence(res)).not.toContain("zebra");
    }
    expect((await policy(token, { origin: SITE.origin })).status).toBe(200);
    expect(said()).not.toContain("zebra");
  });

  test("a body of more than 64 KB, whatever its length is said to be", async () => {
    const big = `{"zebra": "${"x".repeat(64 * 1024)}"}`;
    // Before anyone looks at a token.
    const res = await send(big, { headers: { "content-length": "9" } });
    expect([res.status, res.headers.get("connection")]).toEqual([413, "close"]);
    expect(await sentence(res)).not.toContain("zebra");
  });

  test("a body that is no JSON, no object or a list of calls", async () => {
    const { token } = await someone();
    const one = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    for (const body of [
      "zebra",
      '{"zebra"',
      "",
      "[]",
      [one, one],
      "7",
      "null",
    ]) {
      const res = await send(body, { token });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await sentence(res)).not.toContain("zebra");
    }
    expect(said()).not.toContain("zebra");
  });

  test("headers that say something else than the body, and what nobody knows", async () => {
    const { token } = await someone();
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const answers = {
      name: await policy(token, { "mcp-name": "zebra" }),
      method: await policy(token, { "mcp-method": "zebra" }),
      version: await policy(token, { "mcp-protocol-version": "zebra" }),
      tool: await call("tools/call", { name: "zebra" }, { token }),
      "tool that is a list": await call(
        "tools/call",
        { name: ["get_policy"] },
        { token, headers: { "mcp-name": "get_policy" } },
      ),
      "tool that is an object": await call(
        "tools/call",
        { name: { toString: 5, zebra: 1 } },
        { token, headers: { "mcp-name": "get_policy" } },
      ),
      inherited: await call("tools/call", { name: "constructor" }, { token }),
      "no name": await call("tools/call", { zebra: 1 }, { token }),
      unknown: await call("zebra/zebra", {}, { token }),
      "old version": await send(list, {
        token,
        headers: { "mcp-protocol-version": "zebra" },
      }),
      "old tool": await send(
        { ...list, method: "tools/call", params: { name: "zebra" } },
        { token },
      ),
      "old unknown": await send({ ...list, method: "zebra" }, { token }),
      "old beginning": await send(
        { ...list, method: "initialize", params: { zebra: "zebra" } },
        { token },
      ),
      "no rpc": await send({ zebra: "zebra" }, { token }),
      "other type": await send(list, {
        token,
        headers: { "content-type": "text/zebra" },
      }),
      accept: await send(list, { token, headers: { accept: "text/zebra" } }),
    };
    for (const [what, res] of Object.entries(answers)) {
      expect(res.status, what).toBeLessThan(500);
      expect(res.headers.get("cache-control"), what).toBe("private, no-store");
      const text = await res.text();
      expect(text, what).toContain('"error"');
      expect(text, what).not.toMatch(/zebra|constructor/);
    }
    expect(said()).not.toContain("zebra");
  });

  /** The code and the sentence, from JSON or from the one message of a stream. */
  async function told(res: Response) {
    expect(res.status).toBe(200);
    const text = await res.text();
    const { error, id, ...rest } = JSON.parse(
      text.match(/^data: (.+)$/m)?.[1] ?? text,
    );
    expect(Object.keys(rest)).toEqual(["jsonrpc"]);
    expect(Object.keys(error).sort()).toEqual(["code", "message"]);
    return [id, error.code, error.message];
  }
  const UNFIT =
    "The arguments do not fit. The tool's input schema says what it takes.";

  test("what the library refuses with 200 is said in our words too", async () => {
    const { token } = await someone();
    const old = (method: string, params: unknown) =>
      send({ jsonrpc: "2.0", id: 5, method, params }, { token });
    const beginning = {
      protocolVersion: "2025-06-18",
      clientInfo: { name: "Test", version: "1" },
      capabilities: { experimental: { zebra: 5 } },
    };
    expect(await told(await old("initialize", beginning))).toEqual([
      5,
      expect.any(Number),
      "Shepley cannot answer this. The headers or the body are not as they should be.",
    ]);
    expect(await told(await old("zebra", {}))).toEqual([
      5,
      -32_601,
      "Shepley has no such method.",
    ]);
    // For who listens, whether older or newer.
    for (const res of [
      await old("subscriptions/listen", { notifications: {} }),
      await call(
        "subscriptions/listen",
        { notifications: { toolsListChanged: true } },
        { token },
      ),
    ])
      expect((await told(res))[2]).toBe(
        "Shepley has no subscriptions. Call a tool again to see what is new.",
      );
    expect(said()).not.toContain("zebra");
  });

  test("arguments that do not fit, in our words and with the code of the library", async () => {
    const { token } = await someone();
    const run = vi.fn(async () => ({}));
    const input = z.object({ count: z.number(), kind: z.enum(["a"]) });
    tools.made_up = { ...tools.get_policy, input, run };
    onTestFinished(() => {
      delete tools.made_up;
    });
    for (const [name, args] of [
      ["get_policy", "x"],
      ["get_policy", null],
      ["get_policy", ["zebra"]],
      ["made_up", undefined],
      ["made_up", { count: "zebra", kind: "zebra", zebra: 1 }],
    ] as const) {
      const params = { name, arguments: args };
      const old = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
      for (const res of [
        await call("tools/call", params, { token }),
        await send(old, { token }),
      ])
        expect(await told(res), JSON.stringify(args)).toEqual([
          1,
          -32_602,
          UNFIT,
        ]);
    }
    expect(run).not.toHaveBeenCalled();
    expect(said()).not.toContain("zebra");
  });

  test("an app that hangs up during a call is no fault of ours", async () => {
    const { token } = await someone();
    const { newestBook: real } =
      await vi.importActual<typeof import("@/shop/book")>("@/shop/book");
    const params = { name: "get_policy", arguments: {} };
    const old = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
    for (const start of [
      (signal: AbortSignal) => call("tools/call", params, { token, signal }),
      (signal: AbortSignal) => send(old, { token, signal }),
    ]) {
      const app = new AbortController();
      vi.mocked(newestBook).mockImplementationOnce((tx) => {
        app.abort();
        return real(tx);
      });
      const res = await start(app.signal);
      expect(res.status).toBeLessThan(500);
      // Nobody is there to read a refusal.
      expect(await res.text()).not.toContain('"error"');
    }
    expect(logs[3]).not.toHaveBeenCalled();
  });

  test("an app of a version that is not there yet is told which are", async () => {
    const { token } = await someone();
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": "2099-01-01",
      "io.modelcontextprotocol/clientInfo": { name: "Test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const res = await send(
      { jsonrpc: "2.0", id: 3, method: "server/discover", params: { _meta } },
      {
        token,
        headers: {
          "mcp-protocol-version": "2099-01-01",
          "mcp-method": "server/discover",
        },
      },
    );
    expect(res.status).toBe(400);
    const { id, error } = await res.json();
    expect(id).toBe(3);
    expect(error.data.supported).toContain(NEW);
    expect(JSON.stringify(error)).not.toContain("2099");
  });

  test.each([
    "subscriptions/listen",
    "events/stream",
  ])("no stream stays open: %s", async (method) => {
    const { token } = await someone();
    const notifications = { toolsListChanged: true };
    const res = await call(method, { notifications }, { token });
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    // Waits for the end.
    expect(JSON.parse(await res.text())).toMatchObject({
      error: { code: expect.any(Number) },
    });
  });

  test("what an app from before sends and wants no answer to ends too", async () => {
    const { token } = await someone();
    for (const method of ["notifications/initialized", "notifications/zebra"]) {
      const res = await send({ jsonrpc: "2.0", method }, { token });
      expect([res.status, await res.text()]).toEqual([202, ""]);
    }
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect(await (await send(ping, { token })).text()).toContain('"result"');
  });
});

describe("when something breaks", () => {
  test("in a tool: a fixed sentence, and none of why in the answer or the log", async () => {
    const { token, userId } = await someone();
    vi.mocked(newestBook).mockRejectedValueOnce(
      new Error('no row for "zebra"', { cause: new Error('at "zebra"') }),
    );
    const res = await policy(token);
    expect(res.status).toBe(200);
    const got = await result(res);
    expect(got).toMatchObject({
      isError: true,
      content: [
        { type: "text", text: "Shepley could not answer. Try again later." },
      ],
    });
    expect(got).not.toHaveProperty("structuredContent");
    expect(said()).not.toMatch(new RegExp(`zebra|${userId}|example\\.com`));
    expect(logs[0].mock.calls.flat()).toEqual([
      expect.stringMatching(/^mcp: get_policy, \d+ ms, failed$/),
    ]);
    expect(logs[3].mock.calls.flat()).toEqual(["mcp get_policy: at …"]);
  });

  /** Has the library answer the next call with this, as a stream or as JSON. */
  const answersWith = (body: string, type: string, status = 200) =>
    vi
      .mocked(answerCall)
      .mockResolvedValueOnce(
        new Response(body, { status, headers: { "content-type": type } }),
      );

  test("an older app that hangs up after the first sign of life is no fault", async () => {
    const { token } = await someone();
    answersWith(": keepalive\n\n", "text/event-stream");
    const res = await policy(token);
    expect([res.status, await res.text()]).toEqual([200, ": keepalive\n\n"]);
    expect(logs[3]).not.toHaveBeenCalled();
  });

  test("a refusal behind another message of the stream is said in our words", async () => {
    const { token } = await someone();
    const message = (m: object) =>
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...m })}\n\n`;
    answersWith(
      message({ method: "notifications/progress", params: {} }) +
        message({ id: 4, error: { code: -32_602, message: "zebra" } }),
      "text/event-stream",
    );
    const text = await (await policy(token)).text();
    expect(text).not.toContain("zebra");
    expect(JSON.parse(text)).toMatchObject({ id: 4, error: { code: -32_602 } });
  });

  test("in the library: no word that the caller was wrong", async () => {
    const { token } = await someone();
    answersWith(
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"zebra"}}',
      "application/json",
      500,
    );
    const res = await policy(token);
    expect(res.status).toBe(500);
    expect(await sentence(res)).toBe(
      "Shepley could not answer. Try again later.",
    );
  });

  test("before it: 500 and the same silence", async () => {
    vi.spyOn(auth.api, "getJwks").mockRejectedValue(new Error('"zebra"'));
    vi.useFakeTimers({ toFake: ["Date"] });
    // Late enough that the keys have to be read again.
    vi.setSystemTime(Date.now() + 50 * 60_000);
    const { userId, client } = await someone();
    const res = await policy(await tokenFor(userId, client));
    expect(res.status).toBe(500);
    expect(await sentence(res)).toBe(
      "Shepley could not answer. Try again later.",
    );
    expect(said()).toContain("mcp: ");
    expect(said()).not.toContain("zebra");
  });
});
