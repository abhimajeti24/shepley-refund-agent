import { and, eq, exists, lt, ne, not, sql } from "drizzle-orm";
import {
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
} from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { env } from "@/lib/env";
import { dropData } from "@/lib/log";
import { MCP } from "./scopes";

/**
 * Deletes what AI apps leave behind, as the library never does: tokens and
 * signatures past their end, and apps that nobody agreed to, a day after they were
 * stored. Anybody can have such a row made, by naming a document. So it does not
 * count when one was last read, or naming each again every day would keep them all.
 */
export async function forgetApps(now: Date): Promise<void> {
  for (const table of [
    oauthRefreshToken,
    oauthAccessToken,
    oauthClientAssertion,
  ])
    await authDb.delete(table).where(lt(table.expiresAt, now)).catch(dropData);
  // Once the site has another address, a token for the old one opens nothing. An
  // app has to be connected again, and so its old agreement is no agreement. Not
  // on a preview: with the database of the live site it would end all of them.
  if (!env.VERCEL_ENV || env.VERCEL_ENV === "production") {
    await authDb
      .delete(oauthConsent)
      .where(not(sql`${MCP} = any(${oauthConsent.resources})`))
      .catch(dropData);
    await authDb
      .delete(oauthResource)
      .where(ne(oauthResource.identifier, MCP))
      .catch(dropData);
  }
  await authDb
    .delete(oauthClient)
    .where(
      and(
        lt(oauthClient.createdAt, new Date(+now - 24 * 3_600_000)),
        not(
          exists(
            authDb
              .select({ id: oauthConsent.id })
              .from(oauthConsent)
              .where(eq(oauthConsent.clientId, oauthClient.clientId)),
          ),
        ),
      ),
    )
    .catch(dropData);
}
