import { isAPIError } from "better-auth/api";
import {
  createDpopReplayStore,
  verifyAccessTokenRequest,
} from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import { type Member, membershipOf } from "@/auth/guard";
import { auth } from "@/auth/server";
import { MCP, READ, SAMPLES } from "@/connect/scopes";
import { oauthConsent, user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { takePlaces } from "@/lib/counted";
import { dropData } from "@/lib/log";
import { REVIEW } from "@/review/plugin";
import { mcpLimits } from "./facts";

const MINUTE = 60_000;

/** An answer without a result. The sentence is ours and never quotes the request. */
export const refuse = (
  status: number,
  message: string,
  headers: Record<string, string> = {},
  /** Of JSON-RPC. This one is free for a server to use. */
  code = -32_000,
  id: string | number | null = null,
) =>
  Response.json(
    { jsonrpc: "2.0", error: { code, message }, id },
    { status, headers },
  );

/** Tells the app where the person can connect it, and for what. */
const challenge = (scopes: string[], error?: string) => ({
  "WWW-Authenticate": `Bearer ${error ? `error="${error}", ` : ""}resource_metadata="${new URL(MCP).origin}/.well-known/oauth-protected-resource/mcp", scope="${scopes.join(" ")}"`,
});
/** The app can ask the person for these, and then it works. */
export const needsScopes = (...scopes: string[]) =>
  refuse(
    403,
    "This app may not do that yet. Connect it again and allow it.",
    challenge(scopes, "insufficient_scope"),
  );
/**
 * What an app without a good token is told to ask for. It asks the person for
 * just these, and they are to see both before they agree.
 */
const BOTH = [READ, SAMPLES];
const connectAgain = () =>
  refuse(
    401,
    "Connect this app to Shepley again.",
    challenge(BOTH, "invalid_token"),
  );

/** What is written in the token, or null when it is not a good one for here. */
async function claimsOf(request: Request) {
  const context = await auth.$context;
  try {
    const claims = await verifyAccessTokenRequest(
      {
        authorizationHeader: request.headers.get("authorization"),
        dpopProofJwt: request.headers.get("dpop"),
        method: request.method,
        url: MCP,
      },
      {
        verifyOptions: {
          issuer: context.baseURL,
          audience: MCP,
          // The same key signs the JWT of a session, which is no token for here.
          typ: "at+jwt",
          requiredClaims: ["azp", "sub", "exp", "iat"],
        },
        // Read in here, and kept for a few minutes.
        jwksFetch: () => auth.api.getJwks(),
        jwksCacheKey: auth,
        dpop: { replayStore: createDpopReplayStore(context) },
      },
    );
    return {
      userId: String(claims.sub),
      clientId: String(claims.azp),
      scopes: String(claims.scope ?? "").split(" "),
      /** In whole seconds, as the token has it. */
      givenAt: Number(claims.iat),
    };
  } catch (e) {
    if (isAPIError(e) && e.status === "UNAUTHORIZED") return null;
    throw e;
  }
}

/**
 * Who an app asks for, and what they let it do, or the answer that says no. A
 * token is good for an hour whatever happens, so the agreement and the
 * membership are read at every call.
 */
export async function memberOfToken(
  request: Request,
): Promise<{ member: Member; scopes: string[] } | Response> {
  if (!request.headers.has("authorization"))
    return refuse(401, "Connect this app to Shepley first.", challenge(BOTH));
  const claims = await claimsOf(request);
  if (!claims) return connectAgain();
  const { userId, clientId, givenAt } = claims;

  const ofBoth = and(
    eq(oauthConsent.userId, userId),
    eq(oauthConsent.clientId, clientId),
  );
  const [agreed] = await authDb
    .select({
      scopes: oauthConsent.scopes,
      resources: oauthConsent.resources,
      since: oauthConsent.createdAt,
      lastUsedOn: oauthConsent.lastUsedOn,
      guest: user.guest,
    })
    .from(oauthConsent)
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(ofBoth)
    .catch(dropData);
  if (!agreed?.resources?.includes(MCP)) return connectAgain();
  // Given under an agreement that was ended, and the same app was connected
  // again since. A second yes leaves the start of a standing one as it is.
  if (givenAt < Math.floor(+agreed.since / 1000)) return connectAgain();
  const scopes = claims.scopes.filter((s) => agreed.scopes.includes(s));
  if (!scopes.includes(READ)) return needsScopes(READ);

  // Neither can connect an app. Should there be an agreement all the same.
  if (agreed.guest || userId === REVIEW)
    return refuse(403, "Apps connect to an account of your own.");
  const membership = await membershipOf(userId);
  if (!membership)
    return refuse(403, "You are in no workspace. Open one in Shepley first.");

  const now = new Date();
  const place = { key: `mcp:${userId}`, most: mcpLimits.callsPerMinute };
  if (!(await takePlaces([place], MINUTE, now)))
    return refuse(
      429,
      `Too many calls. Shepley answers ${mcpLimits.callsPerMinute} a minute.`,
      {
        "Retry-After": String(Math.ceil((MINUTE - (+now % MINUTE)) / 1000)),
      },
    );

  const today = now.toISOString().slice(0, 10);
  if (agreed.lastUsedOn !== today)
    await authDb
      .update(oauthConsent)
      .set({ lastUsedOn: today })
      .where(ofBoth)
      .catch(dropData);
  return { member: { userId, ...membership }, scopes };
}
