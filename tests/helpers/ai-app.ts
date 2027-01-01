import { createHash, randomBytes, randomUUID } from "node:crypto";
import { POST } from "@/app/api/auth/[...all]/route";
import { GET as authorize } from "@/app/api/auth/oauth2/authorize/route";
import { membershipOf, openSession } from "@/auth/guard";
import { env } from "@/lib/env";
import { newAddress, post } from "./auth";

// An AI app that asks to be connected, and what it publishes about itself.

/**
 * What the three apps publish, by its address. The addresses, the kinds of
 * grants and the places to go back to are theirs, as read on 31 December 2026.
 */
export const published = {
  "https://claude.ai/oauth/mcp-oauth-client-metadata": {
    client_name: "Claude",
    client_uri: "https://claude.ai",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    grant_types: [
      "authorization_code",
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    ],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  "https://claude.ai/oauth/claude-code-client-metadata": {
    client_name: "Claude Code",
    client_uri: "https://claude.ai",
    application_type: "native",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  "https://vscode.dev/oauth/client-metadata.json": {
    client_name: "Visual Studio Code",
    client_uri: "https://vscode.dev",
    application_type: "native",
    redirect_uris: ["http://127.0.0.1:33418/", "https://vscode.dev/redirect"],
    grant_types: [
      "authorization_code",
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:device_code",
    ],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
} as const;

/** The address that tokens are made for. */
export const MCP = `${env.BETTER_AUTH_URL}/mcp`;
const VERIFIER = randomBytes(32).toString("base64url");

/** What an app sends the browser with. A null leaves that part out. */
export function request(
  client: string,
  redirect: string,
  change: Record<string, string | null> = {},
) {
  const all = {
    response_type: "code",
    client_id: client,
    redirect_uri: redirect,
    state: "st4te",
    scope: "shepley:read offline_access",
    resource: MCP,
    code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    code_challenge_method: "S256",
    ...change,
  };
  return new URLSearchParams(
    Object.entries(all).filter((e): e is [string, string] => e[1] !== null),
  );
}

/** Goes there as a browser does, and gives where it is sent. */
export async function open(query: URLSearchParams, headers = new Headers()) {
  const h = new Headers(headers);
  if (!h.has("x-forwarded-for")) h.set("x-forwarded-for", newAddress());
  h.set("accept", "text/html");
  h.set("sec-fetch-mode", "navigate");
  const res = await authorize(
    new Request(`${env.BETTER_AUTH_URL}/api/auth/oauth2/authorize?${query}`, {
      headers: h,
    }),
  );
  const to = res.headers.get("location");
  if (!to) throw new Error(`no redirect: ${res.status} ${await res.text()}`);
  return new URL(to, env.BETTER_AUTH_URL);
}

/** Who and which workspace the page shows to whoever is signed in there. */
export async function shownTo(headers: Headers) {
  // Without renewing the sign-in: the press is what a test wants to look at.
  const userId = (await openSession(headers, false))?.user.id;
  if (!userId) return {};
  return { userId, workspaceId: (await membershipOf(userId))?.workspaceId };
}

/** Presses Connect or Cancel on the page that `open` led to. */
export const decide = async (
  page: URL,
  headers: Headers,
  accept = true,
  shown: Record<string, unknown> | null = null,
) =>
  post(
    "/oauth2/consent",
    {
      accept,
      oauth_query: page.search.slice(1),
      ...(shown ?? (await shownTo(headers))),
    },
    headers,
  );

/** What the app sends from its own server or program. */
export const send = (
  path: string,
  form: Record<string, string>,
  address = newAddress(),
) =>
  POST(
    new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": address,
      },
      body: new URLSearchParams(form),
    }),
  );
export const exchange = (
  client: string,
  redirect: string,
  code: string,
  change: Record<string, string> = {},
) =>
  send("/oauth2/token", {
    grant_type: "authorization_code",
    client_id: client,
    redirect_uri: redirect,
    code,
    code_verifier: VERIFIER,
    resource: MCP,
    ...change,
  });
export const renew = (client: string, token: string, change = {}) =>
  send("/oauth2/token", {
    grant_type: "refresh_token",
    client_id: client,
    refresh_token: token,
    resource: MCP,
    ...change,
  });

export type Tokens = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
};

/** The whole way, for somebody signed in: from asking to the tokens. */
export async function connect(
  headers: Headers,
  client: string,
  redirect: string,
  change: Record<string, string | null> = {},
): Promise<Tokens> {
  const page = await open(request(client, redirect, change), headers);
  if (page.pathname !== "/connect") throw new Error(`led to ${page.pathname}`);
  const res = await decide(page, headers);
  if (!res.ok) throw new Error(`refused: ${res.status} ${await res.text()}`);
  const back = new URL((await res.json()).url);
  const got = await exchange(
    client,
    redirect,
    back.searchParams.get("code") ?? "",
  );
  if (!got.ok) throw new Error(`no token: ${got.status} ${await got.text()}`);
  return got.json();
}

/** What is written in a signed token, unchecked. */
export const inside = (jwt: string) => {
  const [head, claims] = jwt
    .split(".")
    .slice(0, 2)
    .map((part) => JSON.parse(Buffer.from(part, "base64url").toString()));
  return { head, claims };
};

/** Another app than the three, with an address of its own. */
export function someApp(change: Record<string, unknown> = {}) {
  // Each has its own host: the documents of one host are counted together.
  const site = `https://${randomUUID()}.example.com`;
  const [client, redirect] = [`${site}/app.json`, `${site}/back`];
  return {
    client,
    redirect,
    document: {
      client_id: client,
      client_name: "Some App",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...change,
    },
  };
}
