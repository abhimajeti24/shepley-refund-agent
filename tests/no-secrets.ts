import pg from "pg";

// Vitest prints whatever a failure holds, and the error of a lost connection
// holds its client: with it the password in .env.local. Sent between threads,
// even hidden properties are printed, unless the object says what it is.
for (const { prototype } of [pg.Client, pg.Pool])
  Object.defineProperty(prototype, "toJSON", {
    value: () => "a Postgres connection",
  });
// The difference an assertion shows leaves hidden properties out, and asks
// nobody. A pool keeps its whole address in its options, so they are hidden.
Object.defineProperty(pg.Pool.prototype, "options", {
  set(value) {
    Object.defineProperty(this, "options", { value, writable: true });
  },
});
