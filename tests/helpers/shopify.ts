import { randomUUID } from "node:crypto";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { madeUpApps, standIn } from "../../e2e/shopify-stand-in";
import { bareWorkspace, owner } from "./db";

/**
 * Starts the stand-in with stores that no other file has, and sets the settings
 * that lead to it. The app reads those once, when it is first imported, so call
 * this in `vi.hoisted`. For the same reason this file imports the app late.
 */
export async function startShopify() {
  const apps = madeUpApps(150, `example-store-${randomUUID()}`);
  const shopify = await standIn(apps);
  Object.assign(process.env, {
    SHOPIFY_APPS: JSON.stringify(apps),
    SHOPIFY_TOKEN_KEY: "5a".repeat(32),
    SHOPIFY_API: shopify.origin,
  });
  const free = Object.keys(apps);

  /** Someone new in this workspace. */
  async function member(workspaceId: string, role: Role = "admin") {
    const { person } = await import("./auth");
    const { userId } = await person(workspaceId, role);
    return { userId, workspaceId, role } satisfies Member;
  }
  /** A workspace for a store of its own, not connected yet, and its admin. */
  async function shop() {
    const address = free.pop();
    if (!address) throw new Error("make more stores");
    const workspaceId = await bareWorkspace();
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [workspaceId, address],
    );
    return {
      address,
      workspaceId,
      admin: await member(workspaceId),
      it: shopify.of(address),
    };
  }
  /** Presses Connect and approves at Shopify. Gives what comes back, unread. */
  async function approve(as: Member, now?: Date) {
    const { beginConnect } = await import("@/shopify/access");
    const to = await beginConnect(as, now);
    // A file that loads the app anew could lose the setting on the way.
    if (!to.startsWith(`${shopify.origin}/`)) throw new Error("not here");
    const page = await (await fetch(to)).text();
    const link = page.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&");
    if (!link) throw new Error("nothing to approve");
    return new URL(link).searchParams;
  }
  /** The same with a store that is connected. */
  async function connected() {
    const made = await shop();
    const { finishConnect } = await import("@/shopify/access");
    const back = await approve(made.admin);
    const problem = await finishConnect(back, made.admin);
    if (problem) throw new Error(`not connected: ${problem}`);
    return made;
  }
  // The same object, so that a test can change how it delivers a message.
  return Object.assign(shopify, { apps, member, shop, approve, connected });
}

/** The row of this workspace's store, as the database holds it. */
export async function rowOf(workspaceId: string) {
  const { rows } = await owner.query(
    "select * from stores where workspace_id = $1",
    [workspaceId],
  );
  return rows[0];
}
