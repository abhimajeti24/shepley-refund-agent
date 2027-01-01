import { randomUUID } from "node:crypto";
import { signJWT } from "better-auth/plugins";
import { POST } from "@/app/mcp/route";
import type { Role } from "@/auth/roles";
import { auth } from "@/auth/server";
import { env } from "@/lib/env";
import { MCP } from "./ai-app";
import { person } from "./auth";
import { bareWorkspace, owner } from "./db";

// A connected AI app that calls /mcp.

export const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;
const SITE = new URL(MCP);
/** The version that apps of today speak. */
export const NEW = "2026-07-28";

/** A token as the sign-in makes one, but for what a test changes in it. */
export async function tokenFor(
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
export async function agree(
  userId: string,
  scopes = "{shepley:read,offline_access}",
) {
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
export async function someone(
  workspaceId?: string,
  role: Role = "viewer",
  scope = "shepley:read offline_access",
) {
  const ws = workspaceId ?? (await bareWorkspace());
  const { userId } = await person(ws, role);
  const client = await agree(userId, `{${scope.replaceAll(" ", ",")}}`);
  const token = await tokenFor(userId, client, { scope });
  return { ws, userId, client, token };
}

export type Sent = {
  token?: string;
  headers?: Record<string, string | null>;
  signal?: AbortSignal;
};
/** One request, as an app's own server would send it. */
export function send(
  body: unknown,
  { token, headers = {}, signal }: Sent = {},
) {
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
export function call(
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

/** What a tool gave, from an answer of `call`. */
export const result = async (res: Response) => (await res.json()).result;
