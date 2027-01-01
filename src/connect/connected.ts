import { and, desc, eq, sql } from "drizzle-orm";
import { oauthClient, oauthConsent, verification } from "@/db/auth-schema";
import { authDb, authTransaction } from "@/db/client";
import { day } from "@/lib/format";
import { dropData } from "@/lib/log";
import { appAddress, appName } from "./app-name";
import { canDo } from "./scopes";

/**
 * The AI apps that this person agreed to, the newest first, and what each may
 * do: what the agreement holds, and not what the app asked for.
 */
export async function connectedApps(userId: string) {
  const found = await authDb
    .select({
      client: oauthConsent.clientId,
      name: oauthClient.name,
      scopes: oauthConsent.scopes,
      since: oauthConsent.createdAt,
      lastUsedOn: oauthConsent.lastUsedOn,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt))
    .catch(dropData);
  return found.map(({ client, name, scopes, since, lastUsedOn }) => {
    const { host, address } = appAddress(client);
    return {
      client,
      // Anybody can take any name, and many people can publish on one host.
      name: appName(name) ?? host,
      host,
      address,
      can: canDo(scopes),
      since: day(since),
      used: lastUsedOn && day(new Date(lastUsedOn)),
    };
  });
}

/**
 * Ends the connection of this person with this app, if there is one. `/mcp`
 * reads the agreement at every call, so the next one is refused, and the tokens
 * hang on it by foreign key. A code that was not used yet does not, so it is
 * deleted beside it. The library stores it as JSON, in which a quote inside a
 * value is never a bare one.
 */
export const endConnection = (userId: string, client: string) =>
  authTransaction(async (tx) => {
    await tx
      .delete(oauthConsent)
      .where(
        and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, client)),
      );
    const holds = (key: string, value: string) =>
      sql`position(${`"${key}":${JSON.stringify(value)}`} in ${verification.value}) > 0`;
    await tx
      .delete(verification)
      .where(and(holds("userId", userId), holds("client_id", client)));
  }).catch(dropData);
