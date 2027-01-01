/**
 * Why something failed, without the data involved. The innermost error says
 * why. The ones around it, like Drizzle's, repeat every query parameter, which
 * can include customer details and session tokens.
 */
function why(error: unknown): string {
  let e = error;
  while (e instanceof Error && e.cause instanceof Error) e = e.cause;
  if (!(e instanceof Error)) return String(e).split("\n")[0];
  // A refused connection has a code and an empty message.
  const text = e.message || String((e as { code?: string }).code ?? e.name);
  return text.split("\n")[0];
}
const MOST = 300;
/** The search for addresses takes the square of the length, so not of any text. */
const SEARCHED = 4000;
const reason = (error: unknown) => why(error).slice(0, MOST);

export function logError(where: string, error: unknown) {
  console.error(`${where}: ${reason(error)}`);
}

/**
 * The same without what the error quotes. Postgres names the value it could not
 * take, and that can be one of a customer.
 */
export function logKind(where: string, error: unknown) {
  // Without its end where the line was cut.
  console.error(`${where}: ${reason(error).replace(/"[^"]*("|$)/g, "…")}`);
}

/**
 * The same without addresses. The library that signs people in names the AI app
 * that it could not reach. The second is how Node names a host: it stands after
 * the code of the error.
 */
export function logNoAddress(where: string, error: unknown) {
  // To 300 letters last, or a long address would take the place of what comes
  // after it.
  const text = why(error)
    .slice(0, SEARCHED)
    .replace(/[a-z][a-z\d+.-]*:\/\/\S+/gi, "…")
    .replace(/\b(E[A-Z_]{3,}) \S+/g, "$1 …")
    .slice(0, MOST);
  console.error(`${where}: ${text}`);
}

/**
 * For `.catch()`: passes a failure on with its reason alone. Next.js prints
 * whatever a page throws, causes included.
 */
export function dropData(error: unknown): never {
  throw error instanceof Error && error.cause
    ? new Error(reason(error))
    : error;
}
