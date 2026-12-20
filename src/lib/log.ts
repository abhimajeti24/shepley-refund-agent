/**
 * Logs why something failed, without the data involved. Drizzle's own message
 * repeats every query parameter, which can include customer details.
 */
export function logError(where: string, error: unknown) {
  const e = error instanceof Error ? error : new Error(String(error));
  const reason = e.cause instanceof Error ? e.cause.message : e.message;
  console.error(`${where}: ${reason.split("\n")[0].slice(0, 300)}`);
}
