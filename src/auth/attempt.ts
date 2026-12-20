type Failure = { status?: number; code?: string };

/** Runs one sign-in call from the browser. A dropped connection is a failure, not a crash. */
export async function attempt(
  run: () => Promise<{ error?: Failure | null }>,
): Promise<Failure | null> {
  try {
    return (await run()).error ?? null;
  } catch {
    return { status: 0 };
  }
}
