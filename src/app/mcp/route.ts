import { MCP, READ } from "@/connect/scopes";
import { bytesOf } from "@/lib/body";
import { logKind } from "@/lib/log";
import { answerCall, BROKEN } from "@/mcp/server";
import { tools } from "@/mcp/tools";
import { memberOfToken, needsScopes, refuse } from "@/mcp/who";

// The one address for connected AI apps. They come with a token that a person
// gave them at /connect, and with nothing else: no cookie and no API key counts.

const MOST_BYTES = 64 * 1024;
const site = new URL(MCP);
const notACall = (code = -32_600) =>
  refuse(400, "The body is not one call in JSON.", {}, code);

/** Why the library refused, as far as its code and the method say. */
const because = (method: unknown, code: number) =>
  method === "subscriptions/listen"
    ? "Shepley has no subscriptions. Call a tool again to see what is new."
    : code === -32_601
      ? "Shepley has no such method."
      : "Shepley cannot answer this. The headers or the body are not as they should be.";

/**
 * The library's answer, and a refusal without its words, which repeat what the
 * app sent. Many of those come with status 200. An app that is newer than this
 * server needs the versions, and the library of an app wants to read both of
 * these.
 */
async function inOurWords(res: Response, method: unknown) {
  // The app hung up. There is no body, and nobody to read one.
  if (res.status === 499) return res;
  const text = await res.text();
  // Older apps get their answer in a stream, maybe after other messages. Split at
  // "\n" alone: a pattern would also end a line at letters that JSON leaves as they
  // are. One that hung up got no message at all.
  const stream = res.headers.get("content-type")?.startsWith("text/event-");
  const messages = stream
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length))
    : [text];
  const refused = messages
    .filter((message) => message.trim())
    .map((message) => JSON.parse(message))
    .find((message) => message.error);
  if (res.ok && !refused) return new Response(text || null, res);
  const { error, id } = refused ?? {};
  const code = error?.code ?? -32_600;
  const supported = error?.data?.supported;
  return Response.json(
    {
      jsonrpc: "2.0",
      error: {
        code,
        // Its own fault, and not the caller's.
        message: res.status === 500 ? BROKEN : because(method, code),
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
    params?: { name?: unknown; arguments?: unknown };
  } | null;
  try {
    call = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return notACall(-32_700);
  }
  // A list too: to older apps it is up to 100 calls, which would count as one.
  if (typeof call !== "object" || call === null || Array.isArray(call))
    return notACall();
  const { id, method, params } = call;
  if (method === "tools/call") {
    // The library would repeat what was sent. It says 200 too: the request was
    // fine.
    const no = (message: string) =>
      refuse(
        200,
        message,
        {},
        -32_602,
        typeof id === "string" || typeof id === "number" ? id : null,
      );
    const name = params?.name;
    if (typeof name !== "string" || !Object.hasOwn(tools, name))
      return no("Shepley has no such tool.");
    const { needs, input } = tools[name];
    if (needs && !who.scopes.includes(needs)) return needsScopes(READ, needs);
    const { arguments: given = {} } = params ?? {};
    if (!input.safeParse(given).success)
      return no(
        "The arguments do not fit. The tool's input schema says what it takes.",
      );
  }

  return inOurWords(await answerCall(who.member, request, call), method);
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
