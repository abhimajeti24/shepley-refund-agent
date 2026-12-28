import { bytesOf } from "@/lib/body";
import { logError } from "@/lib/log";
import { removed } from "@/shopify/access";
import { appOf } from "@/shopify/calls";
import { isShopifysBody } from "@/shopify/signed";

const MOST_BYTES = 65_536;
const no = (status: number, error: string, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

/** When it happened. By the header, which is not signed: never in the future. */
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
  if (!app || !isShopifysBody(body, signature, app.secret))
    return no(401, "unauthorized");
  // Nothing in the body is needed, so it is not read.
  if (req.headers.get("x-shopify-topic") === "app/uninstalled")
    try {
      await removed(address, when(req.headers.get("x-shopify-triggered-at")));
    } catch (e) {
      // Shopify sends it again, up to 8 times in 4 hours.
      logError("POST /api/shopify/webhooks", e);
      return no(503, "try_again");
    }
  return Response.json({ ok: true });
}
