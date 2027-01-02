import {
  unstable_doesMiddlewareMatch as goesThrough,
  unstable_getResponseFromNextConfig as told,
} from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";
import { config, proxy } from "@/proxy";
import { nextConfig } from "../next.config";

afterEach(() => vi.unstubAllEnvs());

const policy = () => {
  const header = proxy(
    new NextRequest("http://localhost:3000/shop"),
  ).headers.get("content-security-policy");
  return Object.fromEntries(
    (header ?? "").split("; ").map((directive) => {
      const [name, ...values] = directive.split(" ");
      return [name, values.join(" ")];
    }),
  );
};
const NONCE = /'nonce-([\w+/=]{20,})'/;

test("only this page's own scripts and styles may run", () => {
  const p = policy();
  const nonce = p["script-src"].match(NONCE)?.[0];
  expect(p).toEqual({
    "default-src": "'self'",
    "script-src": `'self' ${nonce} 'strict-dynamic'`,
    "style-src": `'self' ${nonce}`,
    "style-src-attr": "'unsafe-inline'",
    "img-src": "'self' data:",
    "object-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'self'",
    "frame-ancestors": "'none'",
  });
});

test("every request gets a new nonce, and the page is told which", () => {
  const [one, two] = [policy(), policy()].map((p) => p["script-src"]);
  expect(one).not.toBe(two);
  const res = proxy(new NextRequest("http://localhost:3000/shop"));
  // This is how Next.js receives the policy it copies the nonce from.
  expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(
    res.headers.get("content-security-policy"),
  );
});

test("only the pictures of Moss and of the app and the ways in for tickets, for Razorpay, for Shopify and for AI apps go without the policy, and only the pictures keep for a day", async () => {
  const passes = (url: string) => goesThrough({ config, nextConfig, url });
  const keeps = async (path: string) => {
    const url = `http://localhost${path}`;
    return (await told({ url, nextConfig })).headers.get("cache-control");
  };
  for (const page of [
    "/",
    "/results",
    "/sign-in",
    "/asks",
    "/moss",
    "/moss/",
    "/mossy",
    "/moss/nope",
    "/moss/nope.webp.html",
    "/moss/nopewebp",
    "/moss/a/b.webp",
    "/a/moss/b.webp",
    "/screens",
    "/screens/nope",
    "/screens/a/b.webp",
    // Nothing else under it: an unknown address there is a page.
    "/api/v1/ticketsx",
    "/api/v1/tickets/nope",
    "/api/v1/nope",
    "/api/v1/cases/nope",
    "/a/api/v1/tickets",
    "/api/billing",
    "/api/billing/razorpay/nope",
    "/api/billing/razorpayx",
    "/a/api/billing/razorpay",
    // People come to this one, so it is no way in for a machine.
    "/api/shopify/callback",
    "/api/shopify",
    "/api/shopify/webhooks/nope",
    "/api/shopify/webhooksx",
    "/a/api/shopify/webhooks",
    "/mcp/x",
    "/mcpx",
    "/a/mcp",
  ]) {
    expect(passes(page), page).toBe(true);
    expect(await keeps(page), page).toBe(
      page.startsWith("/api/v1/") ? "private, no-store" : null,
    );
  }
  // The proxy would read a whole body before anyone looked at the key, or
  // counted its bytes.
  expect(passes("/api/v1/tickets")).toBe(false);
  expect(passes("/api/billing/razorpay")).toBe(false);
  expect(passes("/api/shopify/webhooks")).toBe(false);
  expect(passes("/mcp")).toBe(false);
  expect(await keeps("/api/v1/tickets")).toBe("private, no-store");
  for (const file of [
    "/moss/gather-00.webp",
    "/moss/stuck.webp",
    "/screens/home-light.webp",
  ]) {
    expect(passes(file), file).toBe(false);
    expect(await keeps(file), file).toBe("public, max-age=86400");
  }
});

test("the looser rules Next.js needs are for development only", () => {
  vi.stubEnv("NODE_ENV", "production");
  const live = policy();
  expect(live["script-src"] + live["style-src"]).not.toContain("unsafe");
  vi.stubEnv("NODE_ENV", "development");
  const dev = policy();
  expect(dev["script-src"]).toMatch(
    /'nonce-.+' 'strict-dynamic' 'unsafe-eval'$/,
  );
  expect(dev["style-src"]).toBe("'self' 'unsafe-inline'");
});

test("fixed headers go on every response, and the pictures keep for a day", async () => {
  expect(await nextConfig.headers?.()).toEqual([
    {
      source: "/:path*",
      headers: [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=()",
        },
      ],
    },
    {
      source: "/:folder(moss|screens)/:file([^/]+\\.webp)",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
    // Also on what Next.js answers there by itself, such as a 405.
    {
      source: "/api/v1/:path*",
      headers: [{ key: "Cache-Control", value: "private, no-store" }],
    },
  ]);
});
