import { createHmac, timingSafeEqual } from "node:crypto";

// Shopify signs with the secret of the app, and each store has an app of its
// own. So a right signature also says which store it is from.

function same(right: string, given: string) {
  const [a, b] = [Buffer.from(right), Buffer.from(given)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether Shopify itself sent an admin back with these. */
export function isShopifysWayBack(
  params: URLSearchParams,
  secret: string,
): boolean {
  const rest = new URLSearchParams(params);
  // The second is an older kind, which the first does not cover.
  for (const name of ["hmac", "signature"]) rest.delete(name);
  rest.sort();
  return same(
    createHmac("sha256", secret).update(rest.toString()).digest("hex"),
    params.get("hmac") ?? "",
  );
}

/**
 * Whether Shopify itself signed this body. The headers of a message are not
 * signed, and not all that is signed is a message.
 */
export const isShopifysBody = (
  body: Buffer,
  signature: string,
  secret: string,
): boolean =>
  same(createHmac("sha256", secret).update(body).digest("base64"), signature);
