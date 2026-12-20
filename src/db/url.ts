export const passwordOf = (url: string) =>
  decodeURIComponent(new URL(url).password);

export function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.href;
}
