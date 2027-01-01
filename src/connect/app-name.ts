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
 * The address of the document that an app is known by, and the host in it. The
 * library takes no other than https, in plain letters. It is written here as a
 * browser does it, so that a space in it is spelled out and nobody can put words
 * of their own into it. A row that holds something else is shown as it is, as
 * it must not take the page away from the other apps.
 */
export function appAddress(client: string): { host: string; address: string } {
  const url = URL.canParse(client) ? new URL(client) : null;
  return { host: url?.host || client, address: url?.href ?? client };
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
