import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { verifyJwsAccessToken } from "better-auth/oauth2";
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
import { GET as serverSays } from "@/app/.well-known/oauth-authorization-server/[[...path]]/route";
import { GET as resourceSays } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import Connect from "@/app/(auth)/connect/page";
import { GET, POST } from "@/app/api/auth/[...all]/route";
import { auth } from "@/auth/server";
import { appName, wayBack } from "@/connect/app-name";
import { closeShop, leave, leaveAlone, removeMember } from "@/leaving/close";
import { env } from "@/lib/env";
import { REVIEW } from "@/review/plugin";
import {
  connect,
  decide,
  exchange,
  inside,
  MCP,
  open,
  published,
  renew,
  request,
  send,
  shownTo,
  someApp,
  type Tokens,
} from "./helpers/ai-app";
import {
  createWorkspace,
  newAddress,
  newEmail,
  person,
  post,
  signIn,
} from "./helpers/auth";
import { bareWorkspace, owner, storeIn } from "./helpers/db";
import { aloneWithTheReviewer } from "./helpers/reviewer";

// What Next.js gives a page.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));

// No test asks the internet. What an app publishes comes from here, and an
// address that is not here gets the library's own transport with a name server
// that a test puts in, or none.
const net = vi.hoisted(() => ({
  answers: new Map<string, (signal?: AbortSignal | null) => unknown>(),
  asked: [] as string[],
}));
vi.mock("@better-auth/cimd/node", async (real) => {
  const it = await real<typeof import("@better-auth/cimd/node")>();
  const fetchClientMetadataResource: typeof it.fetchClientMetadataResource = (
    input,
    init,
  ) => {
    const url = String(input instanceof Request ? input.url : input);
    net.asked.push(url);
    const answer = net.answers.get(url);
    return answer
      ? (answer(init?.signal) as Promise<Response>)
      : it.fetchClientMetadataResource(input, init);
  };
  return { ...it, fetchClientMetadataResource };
});

/** A name server that knows one address, and the names it was asked for. */
function namesLeadTo(address: string) {
  const names: string[] = [];
  const before = dns.promises.lookup;
  dns.promises.lookup = (async (name: string) => {
    names.push(name);
    return [{ address, family: address.includes(":") ? 6 : 4 }];
  }) as never;
  syncBuiltinESMExports();
  onTestFinished(() => {
    dns.promises.lookup = before;
    syncBuiltinESMExports();
  });
  return names;
}

const publish = (url: string, document: unknown) =>
  net.answers.set(url, async () => Response.json(document));
/** One that is published, and named by its address and where it goes back to. */
function app(change: Record<string, unknown> = {}) {
  const made = someApp(change);
  publish(made.client, made.document);
  return made;
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  net.asked = [];
  net.answers.clear();
  for (const [url, document] of Object.entries(published))
    publish(url, { client_id: url, ...document });
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const member = async () =>
  (await createWorkspace(await signIn(newEmail()), "Tarn")).headers;
const rows = async (table: string, client: string) =>
  (
    await owner.query(`select * from auth.${table} where client_id = $1`, [
      client,
    ])
  ).rows;
const refused = async (res: Response) => [res.status, (await res.json()).error];

describe("the apps that people use", () => {
  const [claude, code, vscode] = Object.keys(published);
  test.each([
    ["Claude", claude, "https://claude.ai/api/mcp/auth_callback"],
    ["Claude Code", code, "http://localhost:3118/callback"],
    ["Claude Code", code, "http://127.0.0.1:49152/callback"],
    ["VS Code", vscode, "http://127.0.0.1:33418/"],
    ["VS Code", vscode, "https://vscode.dev/redirect"],
  ])("%s at %s gets a token at %s", async (_, client, redirect) => {
    const headers = await member();
    const query = request(client, redirect);
    const page = await open(query, headers);
    expect(page.pathname).toBe("/connect");
    const { url } = await (await decide(page, headers)).json();
    const back = new URL(url);
    expect(back.href.startsWith(redirect)).toBe(true);
    expect(back.searchParams.get("state")).toBe("st4te");
    const res = await exchange(
      client,
      redirect,
      back.searchParams.get("code") as string,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const tokens: Tokens = await res.json();
    expect(tokens).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "shepley:read offline_access",
      refresh_token: expect.any(String),
    });
    const { head, claims } = inside(tokens.access_token);
    expect(head.typ).toBe("at+jwt");
    expect(claims).toMatchObject({
      aud: MCP,
      azp: client,
      iss: `${env.BETTER_AUTH_URL}/api/auth`,
      scope: "shepley:read offline_access",
    });
    // Nothing about the person but two ids: theirs, and that of the sign-in.
    expect(Object.keys(claims).sort().join(" ")).toBe(
      "aud azp client_id exp iat iss jti scope sid sub",
    );
    // Any library can check it with what the metadata names.
    const keys = await (
      await GET(new Request(`${env.BETTER_AUTH_URL}/api/auth/jwks`))
    ).json();
    expect(
      await verifyJwsAccessToken(tokens.access_token, {
        verifyOptions: { audience: MCP, issuer: claims.iss },
        jwksFetch: async () => keys,
      }),
    ).toMatchObject({ sub: claims.sub });
  });

  /** Where an app ends that wants its answer without a question. */
  const quietly = async (client: string, redirect: string, who: Headers) => {
    const asked = request(client, redirect, { prompt: "none" });
    const back = await open(asked, who);
    expect(back.href.split("?")[0]).toBe(redirect);
    expect(back.searchParams.get("state")).toBe("st4te");
    expect(back.searchParams.get("iss")).toBe(
      `${env.BETTER_AUTH_URL}/api/auth`,
    );
    const { error, code } = Object.fromEntries(back.searchParams);
    return code ? "a code" : error;
  };
  /** It leads to the page, and what was agreed to before gives no code. */
  const isAsked = async (client: string, redirect: string, who: Headers) => {
    const page = await open(request(client, redirect), who);
    expect(page.origin + page.pathname).toBe(`${env.BETTER_AUTH_URL}/connect`);
    expect(page.searchParams.has("sig")).toBe(true);
    expect(page.searchParams.has("code")).toBe(false);
    return page;
  };

  test("who agreed and signed in more than a day ago gets no code from it", async () => {
    const { email, userId } = await person(await bareWorkspace(), "viewer");
    const old = await signIn(email);
    const { client, redirect } = app();
    await connect(old, client, redirect);
    expect(await quietly(client, redirect, old)).toBe("consent_required");
    await owner.query(
      `update auth.session set created_at = now() - interval '25 hours'
       where user_id = $1`,
      [userId],
    );
    const page = await isAsked(client, redirect, old);
    expect((await decide(page, old)).status).toBe(401);
    expect(await quietly(client, redirect, old)).toBe("login_required");
    // Signed in again, they are at the same page, and it takes their yes.
    const { url } = await (await decide(page, await signIn(email))).json();
    expect(new URL(url).searchParams.get("code")).toBeTruthy();
  });

  test("the same request, sent along with another call, gets no code either", async () => {
    const ws = await bareWorkspace();
    const { email, userId } = await person(ws, "admin");
    const headers = await signIn(email);
    const { client, redirect } = app();
    await connect(headers, client, redirect);
    for (const signedIn of ["1 minute", "25 hours"]) {
      await owner.query(
        `update auth.session set created_at = now() - $2::interval
         where user_id = $1`,
        [userId, signedIn],
      );
      const page = await open(request(client, redirect));
      // The library goes on with it after any answer that sets the cookie anew.
      const res = await post(
        "/organization/set-active",
        { organizationId: ws, oauth_query: page.search.slice(1) },
        headers,
      );
      expect(res.headers.getSetCookie().join()).toContain("session_token");
      const { url } = await res.json();
      expect(new URL(url, env.BETTER_AUTH_URL).pathname, signedIn).toBe(
        "/connect",
      );
    }
  });

  test.each([
    [
      "is a guest",
      `update auth."user" set guest = true where id = $1`,
      "Apps connect to an account",
    ],
    [
      "has no workspace any more",
      "delete from auth.member where user_id = $1",
      "Apps connect to a workspace",
    ],
  ])("who agreed and %s gets no code from it", async (_, change) => {
    const { email, userId } = await person(await bareWorkspace(), "admin");
    const headers = await signIn(email);
    const { client, redirect } = app();
    await connect(headers, client, redirect);
    await owner.query(change, [userId]);
    await isAsked(client, redirect, headers);
    expect(await quietly(client, redirect, headers)).toBe("login_required");
  });

  test("nobody signed in, or nobody who agreed: an app that wants no question is told which", async () => {
    const { client, redirect } = app();
    expect(await quietly(client, redirect, new Headers())).toBe(
      "login_required",
    );
    expect(await quietly(client, redirect, await member())).toBe(
      "consent_required",
    );
  });

  // A program on their computer can say that it is any app, and some sites hand
  // the code on to one, as vscode.dev does.
  test("who agreed is asked again at each new sign-in, wherever the app goes back to", async () => {
    const [claude, code, vscode] = Object.keys(published);
    const headers = await member();
    const web = app();
    const own = "com.example.app:/oauth";
    const native = app({ application_type: "native", redirect_uris: [own] });
    for (const [client, back] of [
      [web.client, web.redirect],
      [claude, "https://claude.ai/api/mcp/auth_callback"],
      [vscode, "https://vscode.dev/redirect"],
      [code, "http://localhost:3118/callback"],
      [code, "http://127.0.0.1:49152/callback"],
      [native.client, own],
    ]) {
      await connect(headers, client, back);
      await isAsked(client, back, headers);
      // And one that wants no question gets no code without it.
      expect(await quietly(client, back, headers), back).toBe(
        "consent_required",
      );
      // The question can be answered as often as it is asked.
      await connect(headers, client, back);
    }
    expect(await rows("oauth_consent", web.client)).toHaveLength(1);
  });

  test("one that asks for more asks the person again, and there is one agreement", async () => {
    const headers = await member();
    const { client, redirect } = app();
    await connect(headers, client, redirect);
    const more = { scope: "shepley:read shepley:samples offline_access" };
    expect(
      (await open(request(client, redirect, more), headers)).pathname,
    ).toBe("/connect");
    const { scope } = await connect(headers, client, redirect, more);
    expect(scope).toBe(more.scope);
    expect(await rows("oauth_consent", client)).toMatchObject([
      { scopes: more.scope.split(" "), resources: [MCP], last_used_on: null },
    ]);
  });

  test("one that names no permission gets to read, and nothing it did not ask for", async () => {
    const headers = await member();
    for (const [scope, gets] of [
      [null, "shepley:read"],
      ["", "shepley:read"],
      ["offline_access", "offline_access shepley:read"],
      ["shepley:samples", "shepley:samples"],
    ]) {
      const { client, redirect } = app();
      const tokens = await connect(headers, client, redirect, { scope });
      expect(tokens.scope, String(scope)).toBe(gets);
      expect("refresh_token" in tokens).toBe(gets?.includes("offline_access"));
    }
  });

  test.each([
    "login",
    "consent",
    "select_account",
    "create",
    "login consent",
  ])("one that wants the person asked once more, by %s, has them asked once", async (prompt) => {
    const headers = await member();
    const { client, redirect } = app();
    await connect(headers, client, redirect);
    const asked = { prompt, max_age: "0" };
    const page = await open(request(client, redirect, asked), headers);
    expect(page.pathname).toBe("/connect");
    expect(page.searchParams.has("error")).toBe(false);
    const { url } = await (await decide(page, headers)).json();
    expect(new URL(url).searchParams.get("code")).toBeTruthy();
  });

  test("a sign-in that the library renews on the way gets one page and one code", async () => {
    const email = newEmail();
    const { headers } = await createWorkspace(await signIn(email), "Tarn");
    const { client, redirect } = app();
    // Its next use after a day moves its end.
    await owner.query(
      `update auth.session set expires_at = now() + interval '5 days',
         updated_at = now() - interval '2 days'
       where user_id = (select id from auth."user" where email = $1)`,
      [email],
    );
    const page = await open(request(client, redirect), headers);
    expect(page.pathname).toBe("/connect");
    expect(page.searchParams.has("error")).toBe(false);
  });
});

describe("what an app publishes about itself", () => {
  /** Where the browser ends, which is never at the app. */
  const isRefused = async (client: string, redirect: string) => {
    const page = await open(request(client, redirect), await member());
    expect(page.origin + page.pathname).toBe(`${env.BETTER_AUTH_URL}/connect`);
    expect(page.searchParams.get("error")).toBeTruthy();
    expect(page.searchParams.has("sig")).toBe(false);
    expect(await rows("oauth_client", client)).toEqual([]);
  };
  const back = "https://app.example.com/back";

  test.each([
    "http://app.example.com/app.json",
    "https://169.254.169.254/app.json",
    "https://127.0.0.1/app.json",
    "https://10.0.0.8/app.json",
    "https://[::1]/app.json",
    "https://localhost/app.json",
    "https://app.localhost/app.json",
    "https://me:secret@app.example.com/app.json",
    "an-app-that-nobody-knows",
  ])("%s is never asked", async (client) => {
    const names = namesLeadTo("127.0.0.1");
    await isRefused(client, back);
    expect([...net.asked, ...names]).toEqual([]);
  });

  // So the address that the person reads hides, turns and mimics no letter.
  test.each([
    ["nobody sees", "a\u200bpp.example.com/app.json"],
    ["turns the others around", "app.example.com/\u202enosj.ppa"],
    ["looks like another", "cl\u0430ude.example.com/app.json"],
  ])("one with a letter that %s is never asked", async (_, rest) => {
    const names = namesLeadTo("127.0.0.1");
    await isRefused(`https://${rest}`, back);
    expect([...net.asked, ...names]).toEqual([]);
  });

  test.each([
    "10.1.2.3",
    "169.254.169.254",
    "127.0.0.1",
    "::1",
    "fd00::1",
  ])("a name that leads to %s is looked up and not asked", async (address) => {
    const names = namesLeadTo(address);
    const host = `${randomUUID()}.example.com`;
    await isRefused(`https://${host}/app.json`, back);
    expect(names).toEqual([host]);
  });

  test("one that leads elsewhere is not followed", async () => {
    const { client, redirect } = someApp();
    const elsewhere = app();
    net.answers.set(client, async () =>
      Response.redirect(elsewhere.client, 302),
    );
    await isRefused(client, redirect);
    expect(net.asked).toEqual([client]);
  });

  // What the threat model says beside the document: a second address.
  describe("one that signs", () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = { ...pair.publicKey.export({ format: "jwk" }), kid: "one" };
    const signing = (keys: (site: string) => string) => {
      const site = `https://${randomUUID()}.example.com`;
      const made = {
        client: `${site}/app.json`,
        redirect: `${site}/back`,
        keys: keys(site),
      };
      publish(made.client, {
        ...someApp().document,
        client_id: made.client,
        redirect_uris: [made.redirect],
        token_endpoint_auth_method: "private_key_jwt",
        jwks_uri: made.keys,
      });
      return made;
    };
    /** What the app sends with a code: that it is who it says. */
    const signed = (client: string) => {
      const now = Math.floor(Date.now() / 1000);
      const said = [
        { alg: "ES256", kid: "one", typ: "JWT" },
        {
          iss: client,
          sub: client,
          aud: `${env.BETTER_AUTH_URL}/api/auth/oauth2/token`,
          jti: randomUUID(),
          iat: now,
          exp: now + 60,
        },
      ]
        .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
        .join(".");
      const by = sign("sha256", Buffer.from(said), {
        key: pair.privateKey,
        dsaEncoding: "ieee-p1363",
      });
      return {
        client_assertion: `${said}.${by.toString("base64url")}`,
        client_assertion_type:
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      };
    };

    test.each([
      [60, 200],
      [65, 400],
    ])("has its keys asked for, and with %i KB of them is answered %i", async (kb, status) => {
      const { client, redirect, keys } = signing((site) => `${site}/keys`);
      publish(keys, { keys: [key], more: "x".repeat(kb * 1024) });
      const code = await codeFor(client, redirect, await member());
      expect(net.asked).toEqual([client]);
      const res = await exchange(client, redirect, code, signed(client));
      expect(res.status).toBe(status);
      expect(net.asked).toEqual([client, keys]);
    });

    test("and names them on another host: refused before anybody is asked, and that host is not", async () => {
      const { client, redirect, keys } = signing(
        () => `https://${randomUUID()}.example.com/keys`,
      );
      publish(keys, { keys: [key] });
      await isRefused(client, redirect);
      expect(net.asked).toEqual([client]);
    });
  });

  test("one of 50 MB is left after the first of it", async () => {
    const { client, redirect } = someApp();
    let sent = 0;
    net.answers.set(
      client,
      async () =>
        new Response(
          new ReadableStream({
            pull(to) {
              if (sent >= 50_000_000) return to.close();
              sent += 4_096;
              to.enqueue(new Uint8Array(4_096).fill(32));
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    await isRefused(client, redirect);
    expect(sent).toBeLessThan(50_000);
  });

  test("one that does not answer is waited for five seconds", async () => {
    const { client, redirect } = someApp();
    net.answers.set(
      client,
      (signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const began = Date.now();
    await isRefused(client, redirect);
    expect(Date.now() - began).toBeLessThan(7_000);
  });

  test("one that is no JSON", async () => {
    const { client, redirect, document } = someApp();
    net.answers.set(
      client,
      async () =>
        new Response(JSON.stringify(document), {
          headers: { "content-type": "text/html" },
        }),
    );
    await isRefused(client, redirect);
    net.answers.set(
      client,
      async () =>
        new Response("<html>", {
          headers: { "content-type": "application/json" },
        }),
    );
    await isRefused(client, redirect);
  });

  test.each([
    ["the address of another", { client_id: "https://claude.ai/app.json" }],
    ["a secret", { token_endpoint_auth_method: "client_secret_basic" }],
    ["a secret in it", { client_secret: "s3cret" }],
    ["no name", { client_name: undefined }],
    ["nowhere to go back to", { redirect_uris: undefined }],
    [
      "a way back that is no way",
      {
        redirect_uris: ["https://app.example.com/back", "javascript:alert(1)"],
      },
    ],
    ["a permission that is not ours", { scope: "openid email" }],
  ])("one with %s", async (_, change) => {
    const { client, redirect } = app(change);
    await isRefused(client, redirect);
  });

  test("a host that is down for a while ends no connection", async () => {
    const headers = await member();
    const { client, redirect } = app();
    await connect(headers, client, redirect);
    // The document is good for an hour.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + 2 * 3_600_000,
    });
    net.answers.set(client, async () => new Response("", { status: 503 }));
    const page = await open(request(client, redirect), headers);
    expect(page.searchParams.has("sig")).toBe(true);
    expect(page.searchParams.has("error")).toBe(false);
    expect(net.asked.filter((url) => url === client)).toHaveLength(2);
    // The library says so with the address of the app.
    const said = JSON.stringify(errors.mock.calls);
    expect(said).toContain("cimd is serving the stored client …");
    expect(said).not.toContain(new URL(client).host);
  });

  test("a minute has room for 30 of one host, then the person reads why", async () => {
    const site = `https://${randomUUID()}.example.com`;
    const headers = await member();
    const pages: URL[] = [];
    for (let i = 0; i < 31; i++) {
      const client = `${site}/${i}.json`;
      publish(client, { ...someApp().document, client_id: client });
      pages.push(await open(request(client, `${site}/back`), headers));
    }
    expect(net.asked).toHaveLength(30);
    expect(pages.at(-1)?.searchParams.get("error")).toBe("busy");
  });
});

describe("the way back", () => {
  test("an address that the app did not publish: an error here, and nobody is sent there", async () => {
    const { client } = app();
    const headers = await member();
    for (const wrong of [
      "https://evil.example.com/back",
      `${new URL(client).origin}/back/more`,
      `${new URL(client).origin}/back?to=evil`,
      "http://localhost:3118/back",
      null,
    ]) {
      const page = await open(
        request(client, "", { redirect_uri: wrong }),
        headers,
      );
      expect(page.origin + page.pathname).toBe(
        `${env.BETTER_AUTH_URL}/connect`,
      );
      expect(page.searchParams.has("error")).toBe(true);
      expect(page.searchParams.has("sig")).toBe(false);
    }
  });

  test("only the port of a program on this computer may differ", async () => {
    const [, code] = Object.keys(published);
    const page = await open(
      request(code, "http://localhost:3118/other"),
      await member(),
    );
    expect(page.searchParams.has("error")).toBe(true);
  });

  test("Cancel: the app is told no, and no agreement is stored", async () => {
    const { client, redirect } = app();
    const headers = await member();
    const page = await open(request(client, redirect), headers);
    const { url } = await (await decide(page, headers, false)).json();
    expect(url.startsWith(redirect)).toBe(true);
    expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({
      error: "access_denied",
      state: "st4te",
    });
    expect(await rows("oauth_consent", client)).toEqual([]);
  });

  test.each([
    ["no S256", { code_challenge: null, code_challenge_method: null }],
    ["a plain one", { code_challenge_method: "plain" }],
    ["one without its method", { code_challenge_method: null }],
    ["another answer than a code", { response_type: "token" }],
    ["a permission that is not there", { scope: "shepley:write" }],
    ["one that is not for apps", { scope: "openid shepley:read" }],
    ["no resource", { resource: null }],
    ["another resource", { resource: "https://evil.example.com/mcp" }],
    ["the site itself", { resource: env.BETTER_AUTH_URL }],
    [
      "who the person is",
      { resource: `${env.BETTER_AUTH_URL}/api/auth/oauth2/userinfo` },
    ],
  ])("%s: refused before anybody is asked", async (_, change) => {
    const { client, redirect } = app();
    const page = await open(request(client, redirect, change), await member());
    expect(page.href).toMatch(/[?#&]error=\w/);
    expect(page.href).not.toMatch(/[?#&](sig|code)=/);
  });

  test("two resources at once are refused, also with ours among them", async () => {
    const { client, redirect } = app();
    const query = request(client, redirect);
    query.append("resource", `${env.BETTER_AUTH_URL}/api/auth/oauth2/userinfo`);
    const page = await open(query, await member());
    expect(page.searchParams.get("error")).toBe("invalid_target");
  });
});

/** A code for somebody who agreed. */
async function codeFor(client: string, redirect: string, headers: Headers) {
  const page = await open(request(client, redirect), headers);
  const { url } = await (await decide(page, headers)).json();
  return new URL(url).searchParams.get("code") as string;
}

describe("the code", () => {
  test("used twice: refused, and what the first one gave is taken back", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const code = await codeFor(client, redirect, headers);
    const first: Tokens = await (await exchange(client, redirect, code)).json();
    expect(await refused(await exchange(client, redirect, code))).toEqual([
      400,
      "invalid_grant",
    ]);
    expect(
      await refused(await renew(client, first.refresh_token as string)),
    ).toEqual([400, "invalid_grant"]);
  });

  test("is good for five minutes", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const codes = [
      await codeFor(client, redirect, headers),
      await codeFor(client, redirect, headers),
    ];
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: now + 4.5 * 60_000 });
    expect((await exchange(client, redirect, codes[0])).status).toBe(200);
    vi.setSystemTime(now + 5.5 * 60_000);
    expect((await exchange(client, redirect, codes[1])).status).toBe(400);
  });

  test.each([
    ["another secret", { code_verifier: "x".repeat(43) }],
    ["another way back", { redirect_uri: "https://app.example.com/other" }],
    ["another app", { client_id: Object.keys(published)[0] }],
    ["another resource", { resource: "https://evil.example.com/mcp" }],
  ])("with %s: no token", async (_, change) => {
    const headers = await member();
    const { client, redirect } = app();
    const code = await codeFor(client, redirect, headers);
    const res = await exchange(client, redirect, code, change);
    expect(res.ok).toBe(false);
    expect(await res.text()).not.toContain("access_token");
  });

  test("the agreement is gone before it is used: nothing to renew with", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const code = await codeFor(client, redirect, headers);
    await owner.query("delete from auth.oauth_consent where client_id = $1", [
      client,
    ]);
    expect((await exchange(client, redirect, code)).ok).toBe(false);
    expect(await rows("oauth_refresh_token", client)).toEqual([]);
  });

  // Nothing is stored of such a token, so nothing can refuse it here. /mcp has to
  // look for the agreement on every call.
  test("the agreement is gone, and it asked for no more than an hour: a token that names no agreement", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const page = await open(
      request(client, redirect, { scope: "shepley:read" }),
      headers,
    );
    const { url } = await (await decide(page, headers)).json();
    await owner.query("delete from auth.oauth_consent where client_id = $1", [
      client,
    ]);
    const res = await exchange(
      client,
      redirect,
      new URL(url).searchParams.get("code") as string,
    );
    const tokens: Tokens = await res.json();
    expect(tokens.expires_in).toBe(3600);
    expect(tokens).not.toHaveProperty("refresh_token");
    expect(inside(tokens.access_token).claims.azp).toBe(client);
    expect(await rows("oauth_consent", client)).toEqual([]);
  });
});

describe("renewing", () => {
  test("gives a new pair for the same resource, and only for it", async () => {
    const { client, redirect } = app();
    const first = await connect(await member(), client, redirect);
    const old = first.refresh_token as string;
    expect(
      (await renew(client, old, { resource: "https://evil.example.com/mcp" }))
        .ok,
    ).toBe(false);
    expect((await renew(client, old, { scope: "shepley:samples" })).ok).toBe(
      false,
    );
    const next: Tokens = await (await renew(client, old)).json();
    expect(next.refresh_token).not.toBe(old);
    expect(inside(next.access_token).claims.aud).toBe(MCP);
  });

  test("the old one again within ten seconds gets the same answer, and after them nobody can renew", async () => {
    const { client, redirect } = app();
    const first = await connect(await member(), client, redirect);
    const old = first.refresh_token as string;
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const next: Tokens = await (await renew(client, old)).json();
    vi.setSystemTime(now + 8_000);
    const same: Tokens = await (await renew(client, old)).json();
    expect(same.refresh_token).toBe(next.refresh_token);
    vi.setSystemTime(now + 12_000);
    expect(await refused(await renew(client, old))).toEqual([
      400,
      "invalid_grant",
    ]);
    expect(
      await refused(await renew(client, next.refresh_token as string)),
    ).toEqual([400, "invalid_grant"]);
    expect(await rows("oauth_refresh_token", client)).toEqual([]);
    // The agreement stays: see "a token to renew with that is used twice" in
    // tests/connected.test.ts.
    expect(await rows("oauth_consent", client)).toHaveLength(1);
  });

  test("one that was not used for 30 days is dead", async () => {
    const { client, redirect } = app();
    const { refresh_token } = await connect(await member(), client, redirect);
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + (30 * 24 + 1) * 3_600_000,
    });
    // Its document is asked for again by then.
    expect(await refused(await renew(client, refresh_token as string))).toEqual(
      [400, "invalid_grant"],
    );
  });

  test("goes on after the person signed out, and an app can end it itself", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const { refresh_token } = await connect(headers, client, redirect);
    expect((await post("/sign-out", {}, headers)).ok).toBe(true);
    const next: Tokens = await (
      await renew(client, refresh_token as string)
    ).json();
    const ended = await send("/oauth2/revoke", {
      client_id: client,
      token: next.refresh_token as string,
      token_type_hint: "refresh_token",
    });
    expect(ended.ok).toBe(true);
    expect((await renew(client, next.refresh_token as string)).ok).toBe(false);
  });

  test("neither a code nor a token is stored as it is, and the signing key is encrypted", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const code = await codeFor(client, redirect, headers);
    const stored = async () =>
      JSON.stringify(
        await Promise.all(
          [
            "select * from auth.verification",
            "select * from auth.oauth_refresh_token",
            "select * from auth.oauth_access_token",
          ].map(async (query) => (await owner.query(query)).rows),
        ),
      );
    expect(await stored()).toContain(client);
    expect(await stored()).not.toContain(code);
    const first: Tokens = await (await exchange(client, redirect, code)).json();
    const next: Tokens = await (
      await renew(client, first.refresh_token as string)
    ).json();
    const all = await stored();
    for (const token of [first, next].flatMap((t) => [
      t.access_token,
      t.refresh_token as string,
    ]))
      expect(all).not.toContain(token);
    const keys = await owner.query("select private_key from auth.jwks");
    expect(keys.rowCount).toBeGreaterThan(0);
    for (const { private_key } of keys.rows)
      expect(private_key).not.toMatch(/"d"|"kty"/);
  });
});

describe("who may agree", () => {
  const tries = async (headers: Headers, accept = true) => {
    const { client, redirect } = app();
    // Whoever looks, the page is the same: signed for nobody in particular.
    const page = await open(request(client, redirect));
    expect(page.pathname).toBe("/connect");
    const res = await decide(page, headers, accept);
    expect(await rows("oauth_consent", client)).toEqual([]);
    return [res.status, (await res.json()).code];
  };

  test("nobody without a sign-in", async () => {
    expect((await tries(new Headers()))[0]).toBe(401);
  });

  test("no guest, and not the reviewers", async () => {
    const ws = await bareWorkspace();
    const { email, userId } = await person(ws, "admin");
    const headers = await signIn(email);
    await owner.query(`update auth."user" set guest = true where id = $1`, [
      userId,
    ]);
    expect(await tries(headers)).toEqual([403, "GUEST"]);
  });

  test("nobody without a workspace", async () => {
    expect(await tries(await signIn(newEmail()))).toEqual([
      403,
      "no_workspace",
    ]);
  });

  // Two tabs are enough for it, or a page that stood open.
  describe("nobody but the person, and for the workspace, that the page showed", () => {
    const pressed = async (
      headers: Headers,
      shown: Record<string, unknown>,
      accept = true,
    ) => {
      const { client, redirect } = app();
      const page = await open(request(client, redirect), headers);
      const res = await decide(page, headers, accept, shown);
      const said = await res.json();
      return {
        was: [res.status, said.code],
        agreed: (await rows("oauth_consent", client)).map((r) => r.user_id),
        codes: (
          await owner.query(
            "select from auth.verification where position($1 in value) > 0",
            [client],
          )
        ).rowCount,
      };
    };
    const no = { was: [403, "not_as_shown"], agreed: [], codes: 0 };
    const someoneIn = async (ws: string) => {
      const { userId, email } = await person(ws, "admin");
      return { userId, workspaceId: ws, headers: await signIn(email) };
    };

    test("somebody else signed in since, here or in another workspace", async () => {
      const ws = await bareWorkspace();
      const { headers, ...shown } = await someoneIn(ws);
      for (const other of [
        await someoneIn(ws),
        await someoneIn(await bareWorkspace()),
      ])
        expect(await pressed(other.headers, shown)).toEqual(no);
      expect(await pressed(headers, shown)).toEqual({
        was: [200, undefined],
        agreed: [shown.userId],
        codes: 1,
      });
    });

    test("the same person, who is in another workspace by then", async () => {
      const [before, now] = [await bareWorkspace(), await bareWorkspace()];
      const { headers, ...shown } = await someoneIn(before);
      await owner.query(
        "update auth.member set organization_id = $2 where user_id = $1",
        [shown.userId, now],
      );
      expect(await pressed(headers, shown)).toEqual(no);
      expect(
        (await pressed(headers, { ...shown, workspaceId: now })).agreed,
      ).toEqual([shown.userId]);
    });

    test("a press that does not say it, or not as the page does", async () => {
      const { headers, userId, workspaceId } = await someoneIn(
        await bareWorkspace(),
      );
      for (const shown of [
        {},
        { userId },
        { workspaceId },
        { userId: null, workspaceId: null },
        { userId: [userId], workspaceId: [workspaceId] },
        { userId: workspaceId, workspaceId: userId },
      ])
        expect(await pressed(headers, shown), JSON.stringify(shown)).toEqual(
          no,
        );
    });

    test("anybody may say no, whatever the page showed", async () => {
      const { headers } = await someoneIn(await bareWorkspace());
      const { was, agreed, codes } = await pressed(headers, {}, false);
      expect([was[0], agreed, codes]).toEqual([200, [], 0]);
    });
  });

  test("nobody who signed in more than a day ago, though they may say no", async () => {
    const { email, userId } = await person(await bareWorkspace(), "viewer");
    const headers = await signIn(email);
    await owner.query(
      `update auth.session set created_at = now() - interval '25 hours'
       where user_id = $1`,
      [userId],
    );
    expect(await tries(headers)).toEqual([401, "stale"]);
    expect((await tries(headers, false))[0]).toBe(200);
  });

  test("the day ends between the page and the press: to sign in again, and nothing breaks", async () => {
    const { email, userId } = await person(await bareWorkspace(), "viewer");
    const headers = await signIn(email);
    const { client, redirect } = app();
    const page = await open(request(client, redirect), headers);
    expect(page.searchParams.has("sig")).toBe(true);
    // As old as it says: its next use moves its end too.
    await owner.query(
      `update auth.session set created_at = now() - interval '25 hours',
         updated_at = now() - interval '25 hours',
         expires_at = now() + interval '143 hours'
       where user_id = $1`,
      [userId],
    );
    for (const press of ["first", "second"]) {
      const res = await decide(page, headers);
      expect([press, res.status, (await res.json()).code]).toEqual([
        press,
        401,
        "stale",
      ]);
    }
    expect(errors.mock.calls).toEqual([]);
    expect(await rows("oauth_consent", client)).toEqual([]);
  });

  test("any role", async () => {
    const { email } = await person(await bareWorkspace(), "viewer");
    const { client, redirect } = app();
    expect(
      (await connect(await signIn(email), client, redirect)).access_token,
    ).toBeTruthy();
  });

  test("a page that was changed, or that is older than 15 minutes, counts for nothing", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const page = await open(request(client, redirect), headers);
    const changed = new URL(page);
    changed.searchParams.set("scope", "shepley:read shepley:samples");
    expect((await decide(changed, headers)).status).toBe(400);
    const bare = new URL(page);
    bare.searchParams.delete("sig");
    expect((await decide(bare, headers)).status).toBe(400);
    const bareYes = { accept: true, ...(await shownTo(headers)) };
    expect((await post("/oauth2/consent", bareYes, headers)).status).toBe(400);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15.5 * 60_000 });
    expect((await decide(page, headers)).status).toBe(400);
    expect(await rows("oauth_consent", client)).toEqual([]);
  });

  // Whoever has to sign in first waits for a mail, and its link is good for ten.
  test("the page is good for 15 minutes, and the code after it for five", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const opened = Date.now();
    const page = await open(request(client, redirect), headers);
    vi.useFakeTimers({ toFake: ["Date"], now: opened + 14.5 * 60_000 });
    const res = await decide(page, headers);
    expect(res.status).toBe(200);
    const code = new URL((await res.json()).url).searchParams.get("code");
    vi.setSystemTime(opened + 20 * 60_000);
    const late = await exchange(client, redirect, code as string);
    expect(late.status).toBe(400);
  });

  test("another site cannot press for them", async () => {
    const headers = await member();
    const { client, redirect } = app();
    const page = await open(request(client, redirect), headers);
    const res = await POST(
      new Request(`${env.BETTER_AUTH_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: {
          cookie: headers.get("cookie") as string,
          origin: "https://evil.example.com",
          "content-type": "application/json",
          "x-forwarded-for": newAddress(),
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: page.search.slice(1),
          ...(await shownTo(headers)),
        }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await rows("oauth_consent", client)).toEqual([]);
  });
});

describe("the page", () => {
  /** What somebody reads there, or where they are sent. */
  async function read(page: URL, headers = new Headers()) {
    asking = headers;
    const given: Record<string, string[]> = {};
    for (const [name, value] of page.searchParams)
      given[name] = [...(given[name] ?? []), value];
    const searchParams = Promise.resolve(
      Object.fromEntries(
        Object.entries(given).map(([k, v]) => [k, v.length > 1 ? v : v[0]]),
      ),
    );
    try {
      const html = renderToStaticMarkup(
        await Connect({ params: Promise.resolve({}), searchParams }),
      );
      return html
        .replace(/<[^>]*>/g, " ")
        .replace(/&#x27;|’/g, "'")
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replace(/\s+/g, " ")
        .replace(/ ([.,])/g, "$1")
        .trim();
    } catch (e) {
      const [what, , to] = String(Object(e).digest).split(";");
      if (what !== "NEXT_REDIRECT") throw e;
      return to;
    }
  }
  const shown = async (
    headers: Headers,
    document: Record<string, unknown> = {},
    change: Record<string, string | null> = {},
  ) => {
    const { client, redirect } = app(document);
    const page = await open(request(client, redirect, change), headers);
    return { text: await read(page, headers), page, client, redirect };
  };

  test("says who asks, for what, where it goes, and who they are", async () => {
    const email = newEmail();
    const { headers } = await createWorkspace(
      await signIn(email),
      "Tarn & Field",
    );
    const { text, client } = await shown(headers);
    const host = new URL(client).host;
    for (const said of [
      "Connect Some App to Shepley",
      `Some App, from ${host}, wants access to your workspace Tarn & Field.`,
      "Read what waits for an answer, the cases, the policy with its limits and the saved answers",
      "Stay connected after you sign out",
      "It can't approve, change or save anything.",
      "What it reads goes to the company behind the app. That includes the name or address of each customer and what they wrote, also in a ticket that somebody sent there.",
      `Any app can choose this name, so check its whole address: ${client} What it can do`,
      `After this you go to ${host}.`,
      `Signed in as ${email}`,
      "Connect Cancel",
      "Use another account",
    ])
      expect(text).toContain(said);
    for (const other of ["sample case", "left out", "this computer"])
      expect(text).not.toContain(other);
    expect(text).not.toMatch(/[—–;!]/);
  });

  test("names only what is asked for, and what a store leaves out", async () => {
    const ws = await bareWorkspace();
    await storeIn(ws);
    const { email } = await person(ws, "viewer");
    const { text } = await shown(
      await signIn(email),
      {},
      { scope: "shepley:read shepley:samples" },
    );
    expect(text).toContain("Start a sample case, only in a sample shop");
    expect(text).not.toContain("Stay connected");
    expect(text).toContain(
      "The names and addresses of your customers, and what they wrote, are left out.",
    );
    expect(text).not.toContain("everything");
  });

  test("does not say that it reads the workspace if it did not ask for that", async () => {
    const { text } = await shown(
      await member(),
      {},
      { scope: "shepley:samples" },
    );
    expect(text).toContain(
      "What it can do Start a sample case, only in a sample shop It can't",
    );
    expect(text).not.toContain("Read what waits");
  });

  test("a program on this computer is named, with a warning", async () => {
    const [, code] = Object.keys(published);
    const headers = await member();
    const page = await open(
      request(code, "http://localhost:3118/callback"),
      headers,
    );
    const text = await read(page, headers);
    expect(text).toContain("Claude Code, from claude.ai,");
    expect(text).toContain(`so check its whole address: ${code} `);
    expect(text).toContain(
      "After this you go to a program at localhost:3118. It runs on this computer. Go on only if you started it there.",
    );
  });

  test("a name that hides or turns its letters is shown as it is, and cut", async () => {
    const headers = await member();
    const { text } = await shown(headers, {
      client_name: `\u202eClaude\u200b\n by <b>${"A".repeat(60)}`,
    });
    expect(text).toContain(
      `Connect Claude by <b>${"A".repeat(27)}… to Shepley`,
    );
    expect(appName("\u200b\u2066 \u00ad")).toBeNull();
    expect(appName(undefined)).toBeNull();
    // Whole signs, also those of two halves.
    expect(appName("\u{1f9e2}".repeat(50))).toBe(`${"\u{1f9e2}".repeat(40)}…`);
  });

  test("an address says no words of its own, and none that is no address breaks the page", async () => {
    const headers = await member();
    const { redirect, document, client: plain } = someApp();
    const client = `${plain} is good`;
    publish(client, { ...document, client_id: client });
    expect(
      await read(await open(request(client, redirect), headers), headers),
    ).toContain(`so check its whole address: ${plain}%20is%20good What`);
    // None comes in this way, so the row is written by hand.
    const none = `no-address-${randomUUID()}`;
    await owner.query(
      `insert into auth.oauth_client
         (id, client_id, redirect_uris, token_endpoint_auth_method,
          grant_types, response_types, updated_at)
       values ($1, $1, $2, 'none', '{authorization_code}', '{code}', now())`,
      [none, [redirect]],
    );
    await owner.query(
      `insert into auth.oauth_client_resource (id, client_id, resource_id)
       values ($1, $1, $2)`,
      [none, MCP],
    );
    expect(
      await read(
        await open(request(none, redirect, { scope: null }), headers),
        headers,
      ),
    ).toContain(`so check its whole address: ${none} What`);
  });

  test("where it leads back to", () => {
    for (const [address, to, here] of [
      ["https://claude.ai/api/mcp/auth_callback", "claude.ai", false],
      ["http://127.0.0.1:33418/", "127.0.0.1:33418", true],
      ["http://[::1]:8080/back", "[::1]:8080", true],
      ["https://localhost.example.com/", "localhost.example.com", false],
      ["https://127.0.0.1.example.com/", "127.0.0.1.example.com", false],
      ["cursor://anysphere/oauth", "cursor", true],
      ["com.example.app:/oauth", "com.example.app", true],
    ] as const)
      expect(wayBack(address), address).toEqual({ to, here });
  });

  test("signed out: to sign-in, and from its link back to the same request", async () => {
    const { client, redirect } = app();
    const page = await open(request(client, redirect));
    const to = new URL(await read(page), env.BETTER_AUTH_URL);
    expect(to.pathname).toBe("/sign-in");
    const next = to.searchParams.get("next") as string;
    // As the mailed link does it, where the address passes through once more.
    const { safeReturnPath } = await import("@/lib/return-path");
    const back = new URL(safeReturnPath(next), env.BETTER_AUTH_URL);
    const headers = await member();
    expect(await read(back, headers)).toContain("Connect Some App to Shepley");
    expect((await decide(back, headers)).status).toBe(200);
  });

  test("signed in more than a day ago: to sign in again, and back", async () => {
    const { email, userId } = await person(await bareWorkspace(), "admin");
    const headers = await signIn(email);
    await owner.query(
      `update auth.session set created_at = now() - interval '25 hours'
       where user_id = $1`,
      [userId],
    );
    const { text } = await shown(headers);
    expect(text).toMatch(/^\/sign-in\?next=%2Fconnect%3F.*&again=1$/);
  });

  test("a guest, a reviewer and somebody without a workspace read why not", async () => {
    const guest = await person(await bareWorkspace(), "admin");
    const asGuest = await signIn(guest.email);
    await owner.query(`update auth."user" set guest = true where id = $1`, [
      guest.userId,
    ]);
    const { text } = await shown(asGuest);
    expect(text).toBe(
      "Apps connect to an account A guest shop has none. Sign in to connect this app to your workspace. Sign in",
    );
    expect((await shown(await signIn(newEmail()))).text).toBe(
      "Apps connect to a workspace You have none yet. Open one, then go back to your app and connect it again. Open a workspace",
    );
  });

  test("the reviewers' login reads why not, and is refused where the press arrives", async () => {
    onTestFinished(await aloneWithTheReviewer());
    const { createHash } = await import("node:crypto");
    const pair = { username: "shepley-review", password: "made-up-here" };
    env.REVIEW_LOGIN = createHash("sha256")
      .update(`${pair.username}:${pair.password}`)
      .digest("hex");
    onTestFinished(() => {
      env.REVIEW_LOGIN = undefined;
    });
    await owner.query("delete from auth.rate_limit where key like 'review:%'");
    const res = await post("/sign-in/review", pair);
    const headers = new Headers({
      cookie: res.headers.getSetCookie()[0].split(";")[0],
    });
    const { text, page, client } = await shown(headers);
    expect(text).toBe(
      "Apps connect to an account The login for reviewers can't connect one. Back to Shepley",
    );
    const press = await decide(page, headers);
    expect([press.status, (await press.json()).code]).toEqual([403, "REVIEW"]);
    expect(await rows("oauth_consent", client)).toEqual([]);
    // Should there ever be an agreement of theirs, it gives no code.
    await owner.query(
      `insert into auth.oauth_consent
         (id, client_id, user_id, resources, scopes, created_at, updated_at)
       values ($1, $1, $2, $3, '{shepley:read,offline_access}', now(), now())`,
      [client, REVIEW, [MCP]],
    );
    const again = await open(
      request(client, page.searchParams.get("redirect_uri") as string),
      headers,
    );
    expect(again.pathname).toBe("/connect");
    expect(again.searchParams.has("code")).toBe(false);
    await owner.query("delete from auth.organization where id = $1", [REVIEW]);
    await owner.query(`delete from auth."user" where id = $1`, [REVIEW]);
  }, 120_000);

  test("the document has to be read again and there is no room: the page says so", async () => {
    const headers = await member();
    const site = `https://${randomUUID()}.example.com`;
    const at = (path: string) => {
      publish(`${site}${path}`, {
        ...someApp().document,
        client_id: `${site}${path}`,
        redirect_uris: [`${site}/back`],
      });
      return `${site}${path}`;
    };
    const client = at("/app.json");
    const began = Date.now();
    await open(request(client, `${site}/back`), headers);
    // It is good for an hour, and the page for 15 minutes.
    vi.useFakeTimers({ toFake: ["Date"], now: began + 58 * 60_000 });
    const page = await open(request(client, `${site}/back`), headers);
    expect(page.searchParams.has("sig")).toBe(true);
    vi.setSystemTime(began + 61 * 60_000);
    for (let i = 0; i < 30; i++)
      await open(request(at(`/${i}.json`), `${site}/back`), headers);
    expect(await read(page, headers)).toBe(
      "This app is not connected There were too many tries. Wait a minute, then start again from your app.",
    );
  });

  test("a request that is too old, changed or none at all: back to the app, in words", async () => {
    const headers = await member();
    const { page } = await shown(headers);
    const why =
      "This app is not connected Its request was not complete, or it is more than 15 minutes old. Go back to your app and connect it again from there.";
    const other = new URL(page);
    other.searchParams.set("client_id", Object.keys(published)[0]);
    for (const wrong of [
      other,
      new URL("/connect", env.BETTER_AUTH_URL),
      new URL("/connect?error=invalid_redirect", env.BETTER_AUTH_URL),
    ])
      for (const who of [headers, new Headers()])
        expect(await read(wrong, who)).toBe(why);
    expect(
      await read(new URL("/connect?error=busy", env.BETTER_AUTH_URL)),
    ).toBe(
      "This app is not connected There were too many tries. Wait a minute, then start again from your app.",
    );
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15.5 * 60_000 });
    expect(await read(page, headers)).toBe(why);
  });
});

describe("whoever goes takes their apps along", () => {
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
  /** Someone with an app that is connected, and a code that it has not used yet. */
  async function connected(
    ws: string,
    role: "admin" | "viewer" = "admin",
    guest = false,
  ) {
    const one = await person(ws, role);
    const headers = await signIn(one.email);
    const { client, redirect } = app();
    const tokens = await connect(headers, client, redirect);
    const code = await codeFor(client, redirect, headers);
    if (guest)
      await owner.query(`update auth."user" set guest = true where id = $1`, [
        one.userId,
      ]);
    expect(await left(one.userId)).toEqual(["agreement", "code", "token"]);
    return { ...one, headers, client, redirect, code, tokens };
  }
  const gone = async (who: Awaited<ReturnType<typeof connected>>) => {
    expect(await left(who.userId)).toEqual([]);
    expect(
      (await renew(who.client, who.tokens.refresh_token as string)).ok,
    ).toBe(false);
    expect((await exchange(who.client, who.redirect, who.code)).ok).toBe(false);
  };

  test("a workspace is deleted: also those of the others in it, who keep their account", async () => {
    const [ws, elsewhere] = [await bareWorkspace(), await bareWorkspace()];
    const [admin, other, stranger] = [
      await connected(ws),
      await connected(ws, "viewer"),
      await connected(elsewhere),
    ];
    expect(await leave(admin.userId, ws)).toBe("left");
    await gone(admin);
    // Or an app would read the next workspace they are in, which they were
    // never asked about. The code is good for minutes, and opens nothing now.
    expect(await left(other.userId)).toEqual(["code"]);
    expect((await exchange(other.client, other.redirect, other.code)).ok).toBe(
      false,
    );
    expect(
      (
        await owner.query(`select from auth."user" where id = $1`, [
          other.userId,
        ])
      ).rowCount,
    ).toBe(1);
    expect(await left(stranger.userId)).toEqual(["agreement", "code", "token"]);
  });

  test("an account without a workspace is deleted", async () => {
    const ws = await bareWorkspace();
    const who = await connected(ws);
    await owner.query("delete from auth.member where user_id = $1", [
      who.userId,
    ]);
    expect(await leave(who.userId, null)).toBe("left");
    await gone(who);
  });

  test("somebody leaves a store alone, and somebody is taken out of it", async () => {
    const ws = await bareWorkspace();
    await storeIn(ws);
    const [admin, one, two] = [
      await connected(ws),
      await connected(ws, "viewer"),
      await connected(ws, "viewer"),
    ];
    expect(await leaveAlone(one.userId)).toBe("ok");
    await gone(one);
    const by = {
      userId: admin.userId,
      workspaceId: ws,
      role: "admin",
    } as const;
    expect(await removeMember(by, two.userId)).toBe("ok");
    await gone(two);
    expect(await left(admin.userId)).toEqual(["agreement", "code", "token"]);
  });

  test("a guest shop closes, should one of theirs ever have an app", async () => {
    const who = await connected(await bareWorkspace(), "admin", true);
    await closeShop(who.userId);
    await gone(who);
  });
});

describe("the addresses", () => {
  const OURS = [
    "GET /jwks",
    "GET /oauth2/authorize",
    "POST /oauth2/consent",
    "POST /oauth2/revoke",
    "POST /oauth2/token",
  ];

  test("of all that the packages bring, only these answer", async () => {
    const brought = auth.options.plugins
      .filter(({ id }) => ["jwt", "oauth-provider", "cimd"].includes(id))
      .flatMap((plugin) =>
        Object.entries("endpoints" in plugin ? (plugin.endpoints ?? {}) : {}),
      ) as [
      string,
      { path?: string; options: { method: string | string[] } },
    ][];
    expect(brought.length).toBeGreaterThan(35);
    for (const [name] of brought) expect(auth.api).toHaveProperty(name);
    const headers = await member();
    const answered: string[] = [];
    for (const [, { path, options }] of brought) {
      // Without a path no request reaches it.
      if (!path) continue;
      for (const method of [options.method].flat()) {
        const h = new Headers(headers);
        h.set("origin", env.BETTER_AUTH_URL);
        h.set("x-forwarded-for", newAddress());
        if (method !== "GET") h.set("content-type", "application/json");
        const res = await auth.handler(
          new Request(
            `${env.BETTER_AUTH_URL}/api/auth${path.replace(/:\w+/g, "x")}`,
            {
              method,
              headers: h,
              ...(method !== "GET" && { body: "{}" }),
            },
          ),
        );
        if (res.status !== 404) answered.push(`${method} ${path}`);
      }
    }
    // A form sent to it is the same request, and no route takes one there.
    expect(answered.sort()).toEqual([...OURS, "POST /oauth2/authorize"].sort());
  });

  test("the way in takes no form, and the others come by the one route", async () => {
    const way = await import("@/app/api/auth/oauth2/authorize/route");
    expect(Object.keys(way)).toEqual(["GET"]);
  });

  test("nobody may manage apps or resources, whoever asks and from wherever", async () => {
    const headers = await member();
    for (const call of [
      () =>
        auth.api.createOAuthClient({
          headers,
          body: { redirect_uris: ["https://app.example.com/back"] },
        }),
      () => auth.api.getOAuthClients({ headers }),
      () => auth.api.adminListOAuthResources({ headers }),
    ])
      await expect(call()).rejects.toMatchObject({ statusCode: 401 });
  });

  const says = async (
    route: (req: Request) => Promise<Response>,
    path: string,
  ) => {
    const res = await route(
      new Request(`${env.BETTER_AUTH_URL}/.well-known/${path}`),
    );
    return [res.status, await res.json().catch(() => null)];
  };

  test("an app finds out where to go", async () => {
    const [status, resource] = await says(
      resourceSays,
      "oauth-protected-resource/mcp",
    );
    expect(status).toBe(200);
    const issuer = `${env.BETTER_AUTH_URL}/api/auth`;
    expect(resource).toMatchObject({
      resource: MCP,
      authorization_servers: [issuer],
      scopes_supported: ["shepley:read", "shepley:samples"],
      bearer_methods_supported: ["header"],
    });
    const [ok, server] = await says(
      serverSays,
      "oauth-authorization-server/api/auth",
    );
    expect(ok).toBe(200);
    expect(server).toMatchObject({
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      revocation_endpoint: `${issuer}/oauth2/revoke`,
      jwks_uri: `${issuer}/jwks`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      scopes_supported: ["shepley:read", "shepley:samples", "offline_access"],
    });
    expect(server).not.toHaveProperty("registration_endpoint");
    expect(server).not.toHaveProperty("userinfo_endpoint");
  });

  test("the way in and the tokens are counted in the database", async () => {
    const from = newAddress();
    const { client, redirect } = app();
    const query = request(client, redirect);
    const ask = () =>
      auth.handler(
        new Request(
          `${env.BETTER_AUTH_URL}/api/auth/oauth2/authorize?${query}`,
          {
            headers: { "x-forwarded-for": from },
          },
        ),
      );
    for (let i = 0; i < 10; i++) expect((await ask()).status).toBe(302);
    expect((await ask()).status).toBe(429);
    const { rows: counts } = await owner.query(
      "select key, count from auth.rate_limit where key like $1",
      [`${from}|%`],
    );
    expect(counts).toEqual([
      { key: expect.stringContaining("/oauth2/authorize"), count: 10 },
    ]);
  });
});

test("what the library says of an app is logged without where the app is", () => {
  const log = auth.options.logger.log as (
    level: "warn",
    message: string,
    ...details: unknown[]
  ) => void;
  const keys =
    "oauth-provider is verifying client https://a.example.com/app.json?x=1 with cached keys from https://b.example.com/jwks because refreshing them failed: JWKS fetch failed: ";
  log("warn", `${keys}getaddrinfo EAI_AGAIN b.example.com`);
  log("warn", `${keys}connect ECONNREFUSED 192.0.2.7:443`);
  log("warn", "it leads to com.example.app://back", new Error("no"));
  log("warn", "sent back", new Error("to cursor://anysphere/oauth"));
  // What comes after a long address is not lost with it.
  log("warn", `at https://a.example.com/${"x".repeat(400)} ${"y".repeat(400)}`);
  const start =
    "sign-in: oauth-provider is verifying client … with cached keys from … because refreshing them failed: JWKS fetch failed:";
  expect(errors.mock.calls.flat()).toEqual([
    `${start} getaddrinfo EAI_AGAIN …`,
    `${start} connect ECONNREFUSED …`,
    "sign-in: no",
    "sign-in: to …",
    `sign-in: at … ${"y".repeat(295)}`,
  ]);
  // Nor does a very long one hold the server up.
  const began = performance.now();
  log("warn", "z".repeat(64_000));
  expect(performance.now() - began).toBeLessThan(1000);
});

test("no log line holds a code, a token, an app or a person", async () => {
  const headers = await member();
  const { client, redirect } = app();
  const code = await codeFor(client, redirect, headers);
  const tokens: Tokens = await (await exchange(client, redirect, code)).json();
  await exchange(client, redirect, code);
  await renew(client, "not-a-token");
  await open(request("https://localhost/app.json", redirect), headers);
  const said = JSON.stringify(errors.mock.calls);
  for (const secret of [
    code,
    tokens.access_token,
    tokens.refresh_token as string,
    new URL(client).host,
    "localhost/app",
    "@example.com",
  ])
    expect(said).not.toContain(secret);
});
