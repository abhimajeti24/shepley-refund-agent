import { type NextRequest, NextResponse } from "next/server";

/**
 * Sets the Content Security Policy: only scripts and styles carrying this
 * request's nonce may run, so injected markup cannot. Next.js reads the nonce
 * from the request header and adds it to its own tags. The other security
 * headers never change and are in next.config.ts.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  // In development React uses eval for readable errors, and the error overlay
  // adds styles without a nonce.
  const dev = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${dev ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    // style="" attributes cannot carry a nonce, and cannot run code.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

// Durable runs talk to themselves under /.well-known/workflow/: no session there.
// A picture runs nothing, and the front page can ask for 60 of Moss. Only the
// files themselves, and the screens of the app beside them: anything else under
// /moss/ is a page, and needs the policy.
// Tickets: with a proxy in front, Next.js takes in up to 10 MB of a body before
// the route has seen the key. The same for what Razorpay, Shopify and AI apps send.
// Exactly those addresses, for the same reason.
export const config = {
  matcher:
    "/((?!_next/static|_next/image|.well-known/workflow/|(?:moss|screens)/[^/]+\\.webp$|api/v1/tickets$|api/billing/razorpay$|api/shopify/webhooks$|mcp$).*)",
};
