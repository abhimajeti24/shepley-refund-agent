import { apiCase } from "@/api/cases";
import { ApiError, keyRoute } from "@/api/route";
import { openTicket, TicketForm, ticketLimits } from "@/api/tickets";
import { withWorkspace } from "@/db/client";

/** What is wrong with each field, in words that never repeat what was sent. */
const fields: Record<string, string> = {
  from: `from: an email address of at most ${ticketLimits.from} characters`,
  subject: `subject: 1 to ${ticketLimits.subject} characters`,
  message: `message: 1 to ${ticketLimits.message.toLocaleString("en-US")} characters`,
};
const notAnObject = "The body is not a JSON object.";

/** The body as JSON, counted as it arrives: Content-Length can lie. */
async function json(req: Request): Promise<unknown> {
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    // Fails when the sender hangs up: no fault of ours, so none is logged.
    const { done, value } = await reader.read().catch(() => {
      throw new ApiError("bad_request", "The body broke off before its end.");
    });
    if (done) break;
    size += value.byteLength;
    if (size > ticketLimits.bodyBytes) {
      // Not waited for: the answer does not depend on it.
      reader.cancel().catch(() => {});
      // Without this, the next request on the connection gets no answer: what
      // was left unread is in its way.
      throw new ApiError("too_large", undefined, { Connection: "close" });
    }
    chunks.push(value);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    return JSON.parse(text);
  } catch {
    // The parser's own message quotes the body.
    throw new ApiError("bad_request", notAnObject);
  }
}

async function ticketOf(req: Request) {
  const type = req.headers.get("content-type")?.split(";")[0].trim();
  if (type?.toLowerCase() !== "application/json")
    throw new ApiError("bad_request", "Content-Type must be application/json.");
  const form = TicketForm.safeParse(await json(req));
  if (form.success) return form.data;
  const { issues } = form.error;
  for (const issue of issues)
    if (issue.code === "unrecognized_keys")
      throw new ApiError(
        "bad_request",
        `Unknown field: ${issue.keys[0].slice(0, 60)}`,
      );
  const [{ path, code }] = issues;
  const field = String(path[0] ?? "");
  throw new ApiError(
    "bad_request",
    // "custom" is text that cannot be stored.
    code === "custom"
      ? `${field}: no NUL characters and no half of an emoji`
      : (fields[field] ?? notAnObject),
  );
}

export const POST = keyRoute(async ({ shop, req }) => {
  const key = req.headers.get("idempotency-key");
  if (!key) throw new ApiError("idempotency_key_missing");
  if (key.length > ticketLimits.idempotencyKey || !/^[\x20-\x7e]+$/.test(key))
    throw new ApiError(
      "bad_request",
      `Idempotency-Key: 1 to ${ticketLimits.idempotencyKey} printable ASCII characters`,
    );
  const opened = await openTicket(shop, await ticketOf(req), key);
  if (typeof opened === "string") throw new ApiError(opened);
  if ("refused" in opened) throw new ApiError(opened.refused, opened.message);
  const made = await withWorkspace(shop.workspaceId, (tx) =>
    apiCase(tx, opened.caseId),
  );
  // A guest's shop can close in between. The next try hears that of the key.
  if (!made) throw new ApiError("internal");
  return Response.json(made, {
    status: 201,
    headers: opened.repeated ? { "Idempotent-Replayed": "true" } : {},
  });
});
