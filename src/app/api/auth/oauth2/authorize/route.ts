import { auth } from "@/auth/server";
import { NO_ROOM } from "@/connect/new-apps";
import { MCP, READ } from "@/connect/scopes";
import { env } from "@/lib/env";
import { logError } from "@/lib/log";

/** Where an app is sent that wants no question, without a code it may not have. */
function unasked(to: string): URL {
  const url = new URL(to, env.BETTER_AUTH_URL);
  const said = url.searchParams;
  // What the library says for the page to sign up at, see src/connect/plugins.ts.
  if (said.get("error") === "interaction_required") {
    said.set("error", "login_required");
    said.set("error_description", "authentication required");
  }
  // The code is known to nobody then, and ends by itself.
  if (said.has("code")) {
    said.delete("code");
    said.set("error", "consent_required");
  }
  return url;
}

/**
 * Where an AI app sends the browser of somebody who wants to connect it. The
 * library does the work. It is asked here for what this site can do, and
 * whatever it says, a person never ends on a page of JSON.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const query = url.searchParams;
  // Without this it would take a request that names no permission for all.
  const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
  if (!scopes.some((scope) => scope.startsWith("shepley:")))
    query.set("scope", [...scopes, READ].join(" "));
  // /connect asks for all of it at once: who they are, a recent sign-in, and
  // whether they agree. Asked for a sign-in alone, the library would come back
  // to the same page for ever.
  const quiet = query.get("prompt")?.split(" ").includes("none");
  // Any program on their computer can say that it is this app, and wait there for
  // the code, or have it handed on by a site, as vscode.dev does. So the person is
  // asked at each new sign-in of any app, whatever they agreed to before.
  if (!quiet) query.set("prompt", "consent");
  query.delete("max_age");
  // A token for something else, or for nothing in particular, opens nothing. So
  // the app is told now, and not after a person agreed. The library does not
  // know this name, and refuses it to the app where it may.
  if (query.getAll("resource").some((r) => r !== MCP) || !query.has("resource"))
    query.set("resource", "urn:shepley:unknown");
  const headers = new Headers(req.headers);
  // It would answer a script in JSON. This address is for browsers.
  headers.set("accept", "text/html");
  headers.delete("sec-fetch-mode");
  let error = "app";
  try {
    const res = await auth.handler(new Request(url, { headers }));
    const to = res.headers.get("location");
    if (to && quiet) return Response.redirect(unasked(to));
    if (to) return res;
    if (res.status === 429)
      error = (await res.json()).code === NO_ROOM ? NO_ROOM : "busy";
  } catch (e) {
    logError("GET /api/auth/oauth2/authorize", e);
  }
  return Response.redirect(
    new URL(`/connect?error=${error}`, env.BETTER_AUTH_URL),
  );
}
