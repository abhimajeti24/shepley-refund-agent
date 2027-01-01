const MOST = 40;

/**
 * What an app calls itself, as far as it can be shown. Anybody can write
 * anything there: signs that nobody sees or that turn the text around are taken
 * out, and a long one is cut. Null when nothing is left.
 */
export function appName(said: string | null | undefined): string | null {
  const letters = [
    ...(said ?? "")
      .replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
      .replace(/\s+/g, " ")
      .trim(),
  ];
  if (letters.length <= MOST) return letters.join("") || null;
  return `${letters.slice(0, MOST).join("").trimEnd()}…`;
}

/**
 * Where the browser goes after the answer: the host of a site, or a program on
 * the person's own computer. Another program there can listen in its place.
 */
export function wayBack(address: string): { to: string; here: boolean } {
  const { protocol, hostname, host } = new URL(address);
  if (!/^https?:$/.test(protocol))
    return { to: protocol.slice(0, -1), here: true };
  return {
    to: host,
    here: /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname),
  };
}
