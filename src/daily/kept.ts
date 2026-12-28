/**
 * How long a customer's words, name and address are kept: after the last thing
 * that happened in a case that ended, after Shopify said that the app was removed
 * and refused our access, and after it said only that the access has ended.
 * blank_case in drizzle/0032_blank_case.sql has the same three and decides. Tests
 * hold both to the same. In a file of its own, as the public pages say them too
 * and may not reach the database.
 */
export const KEPT = { endedDays: 90, removedHours: 48, lostDays: 30 };
