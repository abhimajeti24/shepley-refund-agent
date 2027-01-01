import { MCP } from "@/connect/scopes";
import { bytesOf } from "@/lib/body";
import { logKind } from "@/lib/log";
import { answerCall, BROKEN } from "@/mcp/server";
import { tools } from "@/mcp/tools";
import { memberOfToken, refuse } from "@/mcp/who";

// The one address for connected AI apps. They come with a token that a person
// gave them at /connect, and with nothing else: no cookie and no API key counts.

const MOST_BYTES = 64 * 1024;
const site = new URL(MCP);
const notACall = (code = -32_600) =>
  refuse(400, "The body is not one call in JSON.", {}, code);

/**
 * The library's refusal without its words, which repeat what the app sent. The
 * code says what was wrong. An app that is newer than this server needs the
 * versions, and the library of an app wants to read both of these.
 */
async function inOurWords(res: Response) {
  const { error, id } = await res.json();
  const supported = error?.data?.supported;
  return Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code: error?.code ?? -32_600,
        message:
          "Shepley cannot answer this. The headers or the body are not as they should be.",
        ...(supported && { data: { supported, requested: "another" } }),
      },
      id: id ?? null,
    },
    { status: res.status },
  );
}

async function answer(request: Request): Promise<Response> {
  if (request.method !== "POST")
    return refuse(405, "Send a POST.", { Allow: "POST" });
  // A page of another site, or a name that somebody else points at this server.
  // Apps call from a server or a program and send no Origin.
  const origin = request.headers.get("origin");
  if (
    request.headers.get("host") !== site.host ||
    (origin !== null && origin !== site.origin)
  )
    return refuse(403, "Not from there.");

  const bytes = await bytesOf(request, MOST_BYTES);
  if (bytes === "broken")
    return refuse(400, "The body broke off before its end.");
  if (bytes === "too_large")
    return refuse(413, "The body is larger than 64 KB.", {
      Connection: "close",
    });

  const who = await memberOfToken(request);
  if (who instanceof Response) return who;

  let call: {
    id?: unknown;
    method?: unknown;
    params?: { name?: unknown };
  } | null;
  try {
    call = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return notACall(-32_700);
  }
  // A list too: to older apps it is up to 100 calls, which would count as one.
  if (typeof call !== "object" || call === null || Array.isArray(call))
    return notACall();
  // The library would repeat the name. It says 200 too: the request was fine.
  const { id, method, params } = call;
  if (method === "tools/call" && !Object.hasOwn(tools, String(params?.name)))
    return refuse(
      200,
      "Shepley has no such tool.",
      {},
      -32_602,
      typeof id === "string" || typeof id === "number" ? id : null,
    );

  const res = await answerCall(who.member, request, call);
  return res.ok ? res : inOurWords(res);
}

async function handle(request: Request): Promise<Response> {
  let res: Response;
  try {
    res = await answer(request);
  } catch (e) {
    logKind("mcp", e);
    res = refuse(500, BROKEN, {}, -32_603);
  }
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export {
  handle as DELETE,
  handle as GET,
  handle as OPTIONS,
  handle as PATCH,
  handle as POST,
  handle as PUT,
};
