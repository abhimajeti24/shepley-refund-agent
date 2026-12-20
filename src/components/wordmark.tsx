import Image from "next/image";
import icon from "@/app/icon.svg";
import { product } from "@/lib/product";

/** Moss and the name. Only outside the app: inside it, canary means someone is needed. */
export function Wordmark() {
  return (
    <p className="flex items-center gap-x-3 text-xl font-semibold">
      <Image src={icon} alt="" width={40} height={40} />
      {product.name}
    </p>
  );
}
