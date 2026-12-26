import { AuthError, type Member, requireMember } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { type Tx, withWorkspace } from "@/db/client";
import { logError } from "./log";

type Context<P> = { tx: Tx; member: Member; params: P; req: Request };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

/**
 * The way to write an API route that touches a workspace's data: only the export
 * goes its own, because it streams. It checks the person and their role, opens
 * that workspace, and turns errors into answers that say nothing about what went
 * wrong inside. A null result is a 404.
 */
export function tenantRoute<P = Record<string, never>>(
  min: Role,
  handler: (ctx: Context<P>) => Promise<unknown>,
) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    try {
      const member = await requireMember(req.headers, min);
      const params = await ctx.params;
      const result = await withWorkspace(member.workspaceId, (tx) =>
        handler({ tx, member, params, req }),
      );
      return result === null ? json({ error: "not_found" }, 404) : json(result);
    } catch (e) {
      if (e instanceof AuthError) return json({ error: e.code }, e.status);
      logError(`${req.method} ${new URL(req.url).pathname}`, e);
      return json({ error: "internal" }, 500);
    }
  };
}
