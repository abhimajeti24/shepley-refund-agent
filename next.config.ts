import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

/** Before durable runs wrap it, which makes it a function. */
export const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Otherwise "next dev" writes an AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // The Content Security Policy changes per request, so src/proxy.ts sets it.
  headers: async () => [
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
    // The pictures of Moss and of the app. Their names carry no hash, so a
    // changed one shows after a day.
    {
      source: "/:folder(moss|screens)/:file([^/]+\\.webp)",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
    // The routes say this themselves. Next.js answers a wrong method without.
    {
      source: "/api/v1/:path*",
      headers: [{ key: "Cache-Control", value: "private, no-store" }],
    },
  ],
};

export default withWorkflow(nextConfig);
