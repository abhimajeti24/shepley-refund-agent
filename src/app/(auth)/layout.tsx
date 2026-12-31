import { Wordmark } from "@/components/wordmark";
import { paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh flex-col lg:grid lg:grid-cols-2">
      <div className="px-5 pt-8 pb-10 sm:px-10 lg:flex lg:flex-col lg:justify-between lg:p-14">
        <Wordmark />
        <div className="mt-8 max-w-md lg:mt-0">
          <p className="text-4xl font-semibold tracking-tight lg:text-6xl">
            {product.tagline}
          </p>
          <p className="mt-4 text-slate lg:text-xl">
            {product.name} works refund and return tickets for online shops.
            When your policy runs out, it asks you, then remembers.
          </p>
        </div>
        <p className="hidden max-w-md text-sm text-slate lg:block">
          {product.name} is in a pilot, by invitation.
          {paymentsAre() === "test" && " Payments for its plans are a test."}
        </p>
      </div>
      <main className="flex-1 border-t border-line bg-paper px-5 py-10 sm:px-10 lg:flex lg:items-center lg:border-t-0 lg:border-l lg:p-14">
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}
