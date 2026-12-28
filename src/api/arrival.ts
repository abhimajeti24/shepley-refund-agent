import { type SQL, sql } from "drizzle-orm";
import { cases } from "@/db/schema";

/**
 * Stands before the key of a ticket that staff typed. The API takes plain ASCII
 * only, so none of its own keys can begin like this.
 */
const TYPED = "typed·";
export const typedKey = (key: string) => TYPED + key;

/** How a ticket came: sent with a key, or typed by staff. Null for a sample. */
export type Arrival = "api" | "typed" | null;
export const arrival: SQL<Arrival> = sql`case
  when starts_with(${cases.idempotencyKey}, ${TYPED}) then 'typed'
  when ${cases.idempotencyKey} is not null then 'api' end`;
