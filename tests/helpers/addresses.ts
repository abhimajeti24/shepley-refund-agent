/** Database addresses that are not whole. MADEUP is the password, or a piece of it. */
export const broken = [
  // The front is gone, whole or in part.
  "//u:MADEUP@h.invalid/db",
  "/u:MADEUP@h.invalid/db",
  "u:MADEUP@h.invalid/db",
  "postgres:u:MADEUP@h.invalid/db",
  "postgres:/u:MADEUP@h.invalid/db",
  "'postgres://u:MADEUP@h.invalid/db'",
  // No host, or no name before the password.
  "postgres://u:MADEUP@/db",
  "postgres://MADEUP@h.invalid/db",
  // A password with a slash in it ends the host too early.
  "postgres://h.invalid:1/MADEUP@h.invalid/db",
  // One with "@", "/" and then "?" or "#" leaves a host and a database that look right.
  "postgresql://usr:aa@MADEUP.invalid/cc?dd@h.invalid/db",
  "postgresql://usr:aa@MADEUP.invalid/cc#dd@h.invalid/db",
  // A "%" that stands for no character.
  "postgres://u:MADEUP%@h.invalid/db",
  // Two in one line.
  "postgres://u:p@h.invalid/dbpostgres://u:MADEUP@h.invalid/db",
];
