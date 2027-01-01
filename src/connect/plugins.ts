import { createCimdClientDiscovery } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getIP } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { AuthError, requireMember } from "@/auth/guard";
import { REVIEW } from "@/review/plugin";
import { NO_ROOM, roomForApp } from "./new-apps";
import { MCP, READ, SAMPLES } from "./scopes";

// A member lets an AI app of their own read their workspace. The app says who it
// is by the address of a document that it publishes, the person agrees at
// /connect, and the app gets a token that is good for /mcp and nothing else.

const DAY = 60 * 60 * 24;

/**
 * Whether whoever is signed in may connect an app now: a member, no guest and
 * not the reviewers, who signed in within the last 24 hours.
 */
async function mayConnect(headers: Headers): Promise<boolean> {
  try {
    const who = await requireMember(headers, "viewer", { fresh: true });
    return !who.guest && who.userId !== REVIEW;
  } catch (e) {
    if (e instanceof AuthError) return false;
    throw e;
  }
}

const signing = jwt({
  // Or every answer about a session would hold a token of the person.
  disableSettingJwtHeader: true,
});

/** Lets an app come with the address of its document, and with nothing else. */
const documents = createCimdClientDiscovery({
  // Looks the name up once, and connects to no address that is not public. The
  // library adds: https only, 5 seconds, 5 KB, JSON, and no redirect. The keys of
  // an app that signs (`jwks_uri`) come the same way, from the app's own host or
  // from this site. They may have 64 KB, and the counts below do not hold for
  // them: only the limits of the token and revoke addresses do.
  fetchClientMetadataResource,
  metadataProfile: "mcp-2026-07-28",
  metadataRevalidationInterval: "1h",
  // An app's host that is down for a while must not end its connections.
  metadataStaleIfError: "24h",
  // Anybody can have us ask an address, so not often. Each server counts alone.
  metadataFetchPolicy: {
    minimumFetchInterval: 1,
    maximumConcurrentFetches: 16,
    maximumConcurrentFetchesPerOrigin: 4,
    maximumFetchesPerMinute: 120,
    maximumFetchesPerOriginPerMinute: 30,
  },
});

/**
 * The same, with a place taken for each app that has no row yet. One that has
 * one always passes, or strangers could end the connections of others. Not in
 * `isMetadataDocumentUrlAllowed`, which is made for such a check: by then the
 * library has counted the request for the minute of that host. So whoever is
 * refused could still use it up, and keep out the apps that are really there.
 */
const clientDiscovery: typeof documents = {
  ...documents,
  resolve: async (ctx, client, known) => {
    const from = ctx.request ?? ctx.headers ?? new Headers();
    if (!known && !(await roomForApp(getIP(from, ctx.context.options))))
      throw new APIError("TOO_MANY_REQUESTS", {
        code: NO_ROOM,
        error: "temporarily_unavailable",
        error_description: "too many new apps today, try again tomorrow",
      });
    return documents.resolve(ctx, client, known);
  },
};

const provider = mcp({
  resource: MCP,
  extensions: [{ clientDiscovery }],
  loginPage: "/connect",
  consentPage: "/connect",
  // Made for a page to sign up at. It is the one thing that the library asks
  // before every code, however it got there: also for an agreement that is there
  // already, and for a request that is sent along with another call. The page
  // says what is missing.
  signup: {
    page: "/connect",
    shouldRedirect: async ({ headers }) => !(await mayConnect(headers)),
  },
  // None of who the person is: an app learns their id and that of the sign-in.
  scopes: [READ, SAMPLES, "offline_access"],
  grantTypes: ["authorization_code", "refresh_token"],
  // How long the page at /connect is good. Longer than the link in a sign-in
  // mail, which some have to wait for first. The library gives a code the same
  // time, and it is cut short below.
  codeExpiresIn: 15 * 60,
  accessTokenExpiresIn: 60 * 60,
  refreshTokenExpiresIn: 30 * DAY,
  // A used one gets the same answer for these seconds. After them nobody can
  // renew any more, as only a thief would send it. The agreement stays, and with
  // it what was given before, for its hour. Not 0: an app whose answer was
  // lost on the way asks again with the token it has, and would lose the
  // connection for it.
  refreshTokenReuseInterval: 10,
  // An app has no secret here, as nobody hands one out.
  advertisedMetadata: {
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  },
  // For the page at /connect, which looks up an app by its signed address. The
  // address on the web that this opens too is closed below.
  allowPublicClientPrelogin: true,
  // Nobody manages apps or resources, also not through a call from this server.
  clientPrivileges: () => false,
  resourcePrivileges: () => false,
  // For each address, as the library counts. Nobody connects so often.
  rateLimit: { authorize: { window: 60, max: 10 } },
});

const pressFailed = (status: 401 | 403, code: string) =>
  new APIError(status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", { code });

/**
 * What the page at /connect checks, checked again where the press arrives. The
 * guest plugin refuses guests and reviewers there. A no needs none of it.
 */
const members = {
  id: "connect",
  init: () => ({
    options: {
      databaseHooks: {
        verification: {
          create: {
            // An app uses its code at once, so five minutes are enough for it.
            before: async ({ value }: { value: string }) =>
              value.startsWith('{"type":"authorization_code"')
                ? { data: { expiresAt: new Date(Date.now() + 5 * 60_000) } }
                : undefined,
          },
        },
      },
    },
  }),
  hooks: {
    before: [
      {
        matcher: ({ path, body }) =>
          path === "/oauth2/consent" && body?.accept !== false,
        handler: createAuthMiddleware(async (ctx) => {
          const now = await requireMember(
            ctx.headers ?? new Headers(),
            "viewer",
            { fresh: true },
          ).catch((e) => {
            if (!(e instanceof AuthError)) throw e;
            throw pressFailed(e.status, e.code);
          });
          // The yes of whoever read the page, for the workspace that it named.
          // By now another tab can have signed in somebody else, or they can be
          // in another workspace. The page's ids are only held against these.
          const { userId, workspaceId } = ctx.body ?? {};
          if (userId !== now.userId || workspaceId !== now.workspaceId)
            throw pressFailed(403, "not_as_shown");
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

export const connectPlugins = [signing, provider, members];

const open = new Set([
  "/oauth2/authorize",
  "/oauth2/consent",
  "/oauth2/token",
  "/oauth2/revoke",
  "/jwks",
]);
/**
 * All other addresses that these plugins bring, also one that a later version
 * adds: 404. Most of them manage apps or tell who somebody is.
 */
export const closedPaths = connectPlugins
  .flatMap((plugin) =>
    Object.values("endpoints" in plugin ? (plugin.endpoints ?? {}) : {}),
  )
  .flatMap(({ path }: { path?: string }) =>
    path && !open.has(path) ? [path] : [],
  );
