import { product } from "@/lib/product";

export default function Home() {
  return (
    <main>
      <h1>{product.name}</h1>
      <p>{product.tagline}</p>
    </main>
  );
}
