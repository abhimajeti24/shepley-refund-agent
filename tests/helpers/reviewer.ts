import pg from "pg";

/**
 * All reviewers share one user with a fixed id and address, and test files run
 * side by side on one database. Whoever signs that user in or deletes them waits
 * here for their turn. Gives back what ends it.
 */
export async function aloneWithTheReviewer(): Promise<() => Promise<void>> {
  const turn = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await turn.connect();
  await turn.query(
    "select pg_advisory_lock(hashtext('a test has the reviewer'))",
  );
  return () => turn.end();
}
