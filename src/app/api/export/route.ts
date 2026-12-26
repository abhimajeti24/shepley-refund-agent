import { AuthError, requireMember } from "@/auth/guard";
import { exportOf } from "@/leaving/export";
import { logError } from "@/lib/log";

const uncached = { "Cache-Control": "private, no-store" };

/**
 * All that a workspace holds, for its admins, as a download. Not a
 * `tenantRoute`, which would hold one transaction for as long as a browser
 * takes: each part is read when the browser has room for it.
 */
export async function GET(req: Request): Promise<Response> {
  const failed = (e: unknown) => logError("GET /api/export", e);
  try {
    const member = await requireMember(req.headers, "admin");
    const now = new Date();
    const parts = exportOf(member, now);
    let gone = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await parts.next();
          if (gone) return;
          // Asked again after each reading: the rows of a workspace that was
          // deleted meanwhile are gone, and the file would look whole without.
          const still = await requireMember(req.headers, "admin");
          if (still.workspaceId !== member.workspaceId)
            throw new Error("another workspace");
          if (gone) return;
          if (done) controller.close();
          else controller.enqueue(new TextEncoder().encode(value));
        } catch (e) {
          failed(e);
          // Not closed: then the browser says that the download failed. Without
          // the reason, which Next.js would print.
          controller.error(new Error("The export broke off"));
        }
      },
      // The browser went away, maybe while a part is being read.
      async cancel() {
        gone = true;
        await parts.return(undefined);
      },
    });
    return new Response(body, {
      headers: {
        ...uncached,
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="shepley-export-${now.toISOString().slice(0, 10)}.json"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const known = e instanceof AuthError;
    if (!known) failed(e);
    return Response.json(
      { error: known ? e.code : "internal" },
      { status: known ? e.status : 500, headers: uncached },
    );
  }
}
