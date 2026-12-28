import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

const HOW = "aes-256-gcm";
const NONCE = 12;
const TAG = 16;

function key() {
  if (!env.SHOPIFY_TOKEN_KEY) throw new Error("SHOPIFY_TOKEN_KEY is not set");
  return Buffer.from(env.SHOPIFY_TOKEN_KEY, "hex");
}

/**
 * Encrypts a token for the database. `about` says which store and which column
 * it is for, and it opens only with the same: one that somebody moves to
 * another row is worth nothing there.
 */
export function seal(text: string, about: string): string {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv(HOW, key(), nonce, { authTagLength: TAG });
  cipher.setAAD(Buffer.from(about));
  const sealed = [nonce, cipher.update(text, "utf8"), cipher.final()];
  return Buffer.concat([...sealed, cipher.getAuthTag()]).toString("base64url");
}

/** Throws for anything but what `seal` gave for the same `about` and key. */
export function unseal(sealed: string, about: string): string {
  const all = Buffer.from(sealed, "base64url");
  // Fixed, as this cipher would also take a shorter tag.
  const decipher = createDecipheriv(HOW, key(), all.subarray(0, NONCE), {
    authTagLength: TAG,
  });
  decipher.setAAD(Buffer.from(about));
  decipher.setAuthTag(all.subarray(-TAG));
  return Buffer.concat([
    decipher.update(all.subarray(NONCE, -TAG)),
    decipher.final(),
  ]).toString();
}
