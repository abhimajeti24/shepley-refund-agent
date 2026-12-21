import { sql } from "drizzle-orm";
import { AuthError, type Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import type { Tx } from "@/db/client";
import { workspaceSettings } from "@/db/schema";

/** Whether an admin has stopped all runs in this workspace. */
export async function stopped(tx: Tx): Promise<boolean> {
  const [row] = await tx
    .select({ paused: workspaceSettings.paused })
    .from(workspaceSettings);
  return row?.paused ?? false;
}

/**
 * Stops or resumes every action in the workspace. Nothing goes out while
 * stopped; cases stay as they are and wait. Admins only.
 */
export async function setStopped(tx: Tx, m: Member, paused: boolean) {
  if (!hasRole(m.role, "admin")) throw new AuthError("forbidden");
  const set = { paused, pausedBy: paused ? m.userId : null };
  await tx
    .insert(workspaceSettings)
    .values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      ...set,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.workspaceId,
      set: { ...set, updatedAt: new Date() },
    });
}
