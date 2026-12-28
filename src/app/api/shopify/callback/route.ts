import { AuthError, requireMember } from "@/auth/guard";
import { env } from "@/lib/env";
import { logError } from "@/lib/log";
import { type ConnectProblem, finishConnect } from "@/shopify/access";

/**
 * Where Shopify sends an admin back to. Whatever came of it, they land on the
 * orders page, whose address holds nothing of what Shopify sent along.
 */
export async function GET(req: Request): Promise<Response> {
  let problem: ConnectProblem | null;
  try {
    const member = await requireMember(req.headers, "admin");
    problem = await finishConnect(new URL(req.url).searchParams, member);
  } catch (e) {
    // Their session ended meanwhile, or their role changed. The orders page
    // sends them to sign in, and what they began is too old by then.
    if (e instanceof AuthError) problem = "expired";
    else {
      logError("GET /api/shopify/callback", e);
      problem = "failed";
    }
  }
  const to = new URL("/shop", env.BETTER_AUTH_URL);
  if (problem) to.searchParams.set("problem", problem);
  return new Response(null, {
    status: 303,
    headers: { Location: to.href, "Cache-Control": "private, no-store" },
  });
}
