import { unstable_doesMiddlewareMatch as goesThrough } from "next/experimental/testing/server";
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

test("pages get the policy, and the pictures of Moss do not pass through here", () => {
  const passes = (url: string) => goesThrough({ config, nextConfig, url });
  for (const page of ["/", "/results", "/sign-in", "/asks", "/moss", "/mossy"])
    expect(passes(page), page).toBe(true);
  for (const file of ["/moss/gather-00.webp", "/moss/stuck.webp"])
    expect(passes(file), file).toBe(false);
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

test("fixed headers go on every response, and pictures of Moss keep for a day", async () => {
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
      source: "/moss/:path*",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
  ]);
});
