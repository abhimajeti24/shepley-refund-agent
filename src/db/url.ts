export const passwordOf = (url: string) =>
  decodeURIComponent(new URL(url).password);

/**
 * Whether name, password, host and database are there, each in its place. An
 * error about a broken address can hold all of it. And `pg` guesses at one
 * where a part is missing, and may take the password for a part of the host's
 * or the database's name. Those are printed, and stand in its errors.
 */
export function isWhole(url: string): boolean {
  if (!/^postgres(ql)?:\/\//.test(url)) return false;
  try {
    passwordOf(url);
  } catch {
    return false;
  }
  const { username, password, hostname, pathname, search, hash } = new URL(url);
  return (
    !!(username && password && hostname) &&
    /^\/[^/:@]+$/.test(pathname) &&
    // The "@" before the real host. A "/" in the password ended this one early.
    !`${search}${hash}`.includes("@")
  );
}

export function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.href;
}

/** Server and database name. Neon's pooled address is the direct one plus "-pooler". */
export function databaseOf(url: string): string {
  const { hostname, port, pathname } = new URL(url);
  return `${hostname.replace("-pooler.", ".")}:${port || 5432}${pathname}`;
}
