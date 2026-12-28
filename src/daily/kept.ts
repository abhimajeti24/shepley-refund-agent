/**
 * How long a customer's words, name and address are kept: after the last thing
 * that happened in a case that ended, after the store was removed, and after its
 * access was lost. blank_case in drizzle/0032_blank_case.sql has the same three
 * and decides. Tests hold both to the same. In a file of its own, as the public
 * pages say them too and may not reach the database.
 */
export const KEPT = { endedDays: 90, removedHours: 48, lostDays: 30 };
