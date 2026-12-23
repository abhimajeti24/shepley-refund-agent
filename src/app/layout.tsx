import type { Metadata } from "next";
import { Hanken_Grotesk, Spline_Sans_Mono } from "next/font/google";
import { connection } from "next/server";
import { env } from "@/lib/env";
import { product } from "@/lib/product";
import "./globals.css";

const sans = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-hanken" });
// For ids and file names only, and the front page shows none, so no page waits for it.
const mono = Spline_Sans_Mono({
  subsets: ["latin"],
  variable: "--font-spline-mono",
  preload: false,
});

export const metadata: Metadata = {
  metadataBase: new URL(env.BETTER_AUTH_URL),
  title: { default: product.name, template: `%s · ${product.name}` },
  description: product.tagline,
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Pages are never built ahead of time: their scripts need a nonce per request.
  await connection();
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
