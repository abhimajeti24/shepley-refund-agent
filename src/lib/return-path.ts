export const HOME = "/asks";

/**
 * Where to go after signing in. The value comes from the address bar, so it must
 * stay on this site. Browsers read "//x", "/\x" and "/<tab>/x" as another site,
 * so the URL parser decides, and its own answer is checked once more.
 */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value?.startsWith("/")) return HOME;
  const base = "http://here.invalid";
  if (!URL.canParse(value, base)) return HOME;
  const url = new URL(value, base);
  if (url.origin !== base || url.pathname.startsWith("//")) return HOME;
  return url.pathname + url.search;
}
