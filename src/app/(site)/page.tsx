import type { Metadata } from "next";
import { headers } from "next/headers";
import { product } from "@/lib/product";
import { demo } from "@/site/demo";
import { Demo } from "./demo";
import { Harder } from "./harder";
import { RealHeights } from "./real-heights";
import {
  Access,
  Cost,
  Gate,
  Memory,
  Score,
  Security,
  Sheepdog,
} from "./sections";

export const metadata: Metadata = {
  description: `${product.name} works refund and return tickets for online shops, and asks you when your policy runs out.`,
};

export default async function Front() {
  // The one from src/proxy.ts, which Next.js puts on its own scripts by itself.
  const nonce = (await headers())
    .get("content-security-policy")
    ?.match(/'nonce-([^']+)'/)?.[1];
  return (
    <>
      <Demo demo={demo} />
      <RealHeights nonce={nonce} />
      <Sheepdog />
      <Gate />
      <Access />
      <Memory />
      <Score />
      <Cost />
      <Security />
      <Harder />
    </>
  );
}
