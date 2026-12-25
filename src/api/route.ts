import { logError } from "@/lib/log";
import { type ApiErrorCode, apiErrors } from "./facts";
import { checkKey, type KeyUse } from "./keys";

export { apiErrors };

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string = apiErrors[code].message,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

type Context<P> = { shop: KeyUse; params: P; req: Request };

/** No header lets a browser on another site read it: a key is not for one. */
const uncached = { "Cache-Control": "private, no-store" };

/**
 * The only way to write a route that an API key opens. It reads the key, never
 * a session, and turns errors into answers that say nothing about what went
 * wrong inside.
 */
export function keyRoute<P = Record<string, never>>(
  handler: (ctx: Context<P>) => Promise<Response>,
) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    try {
      const shop = await checkKey(req.headers);
      if (shop === "bad_key") throw new ApiError("bad_key");
      if ("retryAfter" in shop)
        throw new ApiError("too_many_requests", undefined, {
          "Retry-After": String(shop.retryAfter),
        });
      const res = await handler({ shop, params: await ctx.params, req });
      for (const [name, value] of Object.entries(uncached))
        res.headers.set(name, value);
      return res;
    } catch (e) {
      const known = e instanceof ApiError;
      // /api/v1 and the route's name. What follows is the caller's own words.
      const route = new URL(req.url).pathname.split("/").slice(0, 4).join("/");
      if (!known) logError(`${req.method} ${route}`, e);
      const { code, message, headers } = known ? e : new ApiError("internal");
      return Response.json(
        { error: code, message },
        {
          status: apiErrors[code].status,
          headers: { ...headers, ...uncached },
        },
      );
    }
  };
}
