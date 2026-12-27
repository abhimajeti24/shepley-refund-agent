import { product } from "@/lib/product";

// Made once, when the site is built. Its end has to be less than a year away,
// so a site that nobody has built for that long stops vouching for it.
export const dynamic = "force-static";
const DAYS = 360;

/** Where to report a hole, in the form of RFC 9116. No address of a person. */
export function GET() {
  const expires = new Date(Date.now() + DAYS * 86_400_000).toISOString();
  return new Response(
    [
      `Contact: ${product.repo}/security/advisories/new`,
      `Expires: ${expires}`,
      `Policy: ${product.repo}/blob/main/SECURITY.md`,
      "Preferred-Languages: en",
      "",
    ].join("\n"),
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}
