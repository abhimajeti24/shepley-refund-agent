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
    // Their names carry no hash, so a changed picture shows after a day.
    {
      source: "/moss/:path*",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
  ],
};

export default withWorkflow(nextConfig);
