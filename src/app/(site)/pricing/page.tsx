import type { Metadata } from "next";
import Link from "next/link";
import { plans, teamIsFor } from "@/billing/plans";
import { modelOn, paymentsAre } from "@/lib/env";
import { rupees } from "@/lib/format";
import { product } from "@/lib/product";
import { aiLimit, whoGetsAi } from "@/site/docs";
import { Numbers } from "../docs/parts";
import { link, Part } from "../part";

export const metadata: Metadata = {
  title: "Pricing",
  description: `What ${product.name} costs a month, and what counts as a case.`,
};

export default function Pricing() {
  return (
    <div className="max-w-prose tabular-nums">
      <h1 className="text-3xl font-semibold">Pricing</h1>
      <p className="mt-3 mb-6">
        {product.name} is in a pilot, by invitation.{" "}
        {paymentsAre() === "test" &&
          "For now payments are a test, and no money moves. "}
        A shop can be invited to connect its Shopify store. Any other workspace
        comes with a sample shop.
      </p>
      <Numbers
        head={["Plan", "Price a month", "Cases a month"]}
        rows={Object.values(plans).map(({ name, paise, cases }) => [
          name,
          paise ? rupees(paise) : "Free",
          String(cases),
        ])}
      />
      <p className="mt-3">
        The price is the whole amount. No tax is added to it.
      </p>
      {paymentsAre() === "live" && (
        <p className="mt-3">
          {teamIsFor} You pay for it each month through Razorpay, until you end
          it.{" "}
          <Link href="/refunds" prefetch={false} className={link}>
            How to end it, and when you get money back
          </Link>
        </p>
      )}

      <Part title="What counts as a case">
        <p>
          A ticket counts as a case while it is open, and when it has closed
          without a person taking it over. So one that your staff answer counts,
          and one that they take over does not.{" "}
          <Link href="/docs/plans#counts" prefetch={false} className={link}>
            What counts, and what does not
          </Link>
        </p>
        <p>
          Nobody is charged for extra cases. Once a plan is used up, new tickets
          are refused until there is room again.
        </p>
      </Part>

      <Part title="When no AI is available">
        <p>
          A ticket then goes to the shop&rsquo;s own staff.{" "}
          {modelOn()
            ? `${whoGetsAi} ${aiLimit} `
            : "No AI model is connected on this site yet, so for now every ticket you send goes to them. "}
          {modelOn() && (
            <>
              <Link href="/docs/plans#ai" prefetch={false} className={link}>
                AI for a connected shop
              </Link>
              .{" "}
            </>
          )}
          <Link href="/docs/recorded" prefetch={false} className={link}>
            What is real and what is recorded
          </Link>
        </p>
      </Part>
    </div>
  );
}
