export const passwordOf = (url: string) =>
  decodeURIComponent(new URL(url).password);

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
