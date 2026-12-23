import type { Metadata } from "next";
import { product } from "@/lib/product";
import { demo } from "@/site/demo";
import { Demo } from "./demo";
import { Harder } from "./harder";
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

export default function Front() {
  return (
    <>
      <Demo demo={demo} />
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
