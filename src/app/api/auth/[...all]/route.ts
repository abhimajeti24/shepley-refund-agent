import { auth } from "@/auth/server";
import { logError } from "@/lib/log";

async function handle(req: Request) {
  try {
    return await auth.handler(req);
  } catch (e) {
    logError(`${req.method} ${new URL(req.url).pathname}`, e);
    return Response.json({ error: "internal" }, { status: 500 });
  }
}

export { handle as GET, handle as POST };
