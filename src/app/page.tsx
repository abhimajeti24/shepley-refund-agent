import { redirect } from "next/navigation";

// ponytail: the landing page is Phase 4. Until then the product is the front door.
export default function Home() {
  redirect("/shop");
}
