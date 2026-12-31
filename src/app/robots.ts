import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/asks",
        "/cases",
        "/answers",
        "/shop",
        "/account",
        "/people",
        "/limits",
        "/policy",
        "/keys",
        "/plan",
        "/welcome",
        "/connect",
        "/api/",
        // Its address holds a one-time token.
        "/sign-in/link",
      ],
    },
  };
}
