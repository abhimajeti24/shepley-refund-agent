import { z } from "zod";
import { bytesOf } from "@/lib/body";
import { logError } from "@/lib/log";
import { removed } from "@/shopify/access";
import { appOf } from "@/shopify/calls";
import { isShopifysBody } from "@/shopify/signed";

const MOST_BYTES = 65_536;
const no = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

const Message = z.object({ myshopify_domain: z.unknown().optional() });
/**
 * Whether these bytes are a message, and about this store. A right signature
 * alone does not say so: Shopify signs the address that an admin comes back to
 * with the same secret, and whoever has one could send it here as a body. That
 * is no JSON object. A message without the name of the store is taken, as in
 * Shopify's own example it is null, and a real removal has to be heard.
 */
function isAbout(address: string, body: Buffer) {
  try {
    const { myshopify_domain: named } = Message.parse(JSON.parse(`${body}`));
    return typeof named !== "string" || named === address;
  } catch {
    return false;
  }
}

/**
 * When it happened. By the header, which is not signed: never in the future. It
 * only says whether the message is older than the connection.
 */
function when(header: string | null) {
  const at = Date.parse(header ?? "");
  return new Date(Math.min(Number.isNaN(at) ? Infinity : at, Date.now()));
}

/**
 * Shopify says that the app was removed. The header names a store, and only the
 * secret of that store's own app makes a right signature. Nobody learns here
 * which stores there are.
 */
export async function POST(req: Request): Promise<Response> {
  const body = await bytesOf(req, MOST_BYTES);
  if (body === "too_large")
    return no(400, "bad_request", { Connection: "close" });
  if (body === "broken") return no(400, "bad_request");
  const address = req.headers.get("x-shopify-shop-domain") ?? "";
  const app = appOf(address);
  const signature = req.headers.get("x-shopify-hmac-sha256") ?? "";
  if (
    !app ||
    !isShopifysBody(body, signature, app.secret) ||
    !isAbout(address, body)
  )
    return no(401, "unauthorized");
  if (req.headers.get("x-shopify-topic") === "app/uninstalled")
    try {
      await removed(address, when(req.headers.get("x-shopify-triggered-at")));
    } catch (e) {
      // Our access still works, or something is down. Shopify sends it again, up
      // to 8 times in 4 hours.
      logError("POST /api/shopify/webhooks", e);
      return no(503, "try_again");
    }
  return Response.json({ ok: true });
}
