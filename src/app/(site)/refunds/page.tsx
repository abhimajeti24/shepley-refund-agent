import type { Metadata } from "next";
import Link from "next/link";
import { plans } from "@/billing/plans";
import { paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import { link, Part } from "../part";

const { name } = plans.team;

export const metadata: Metadata = {
  title: "Refunds",
  description: `How to end the ${name} plan of ${product.name}, and when you get money back.`,
};

/** Change it with the text. */
const changed = "1 January 2027";

// What is promised here is for the site's owner to decide. Change none of it alone.
export default function Refunds() {
  return (
    <div className="max-w-prose">
      <h1 className="text-3xl font-semibold">Refunds</h1>
      <p className="mt-3">
        This page is about {name}, the paid plan of {product.name}. For a refund
        from a shop that uses {product.name}, ask that shop.
      </p>

      <Part title={`Ending or cancelling ${name}`}>
        <p>
          You can end {name} on the Plan page, under Settings, at any time. It
          stays to the end of the paid month and is not charged again. While a
          month&rsquo;s payment has not gone through, ending takes {name} away
          at once.
        </p>
        {paymentsAre() === "live" && (
          <p>
            Whoever pays for Team and has no account in the workspace any more
            should{" "}
            <Link href="/contact" prefetch={false} className={link}>
              write to us
            </Link>
            , and we end it.
          </p>
        )}
        <p>
          You can also delete your workspace on the Account page, under
          Settings. That ends {name} at once. Deleting gives no money back by
          itself, and the cases below still count.
        </p>
      </Part>

      <Part title="When you get money back">
        <ul className="list-disc space-y-2 pl-6 marker:text-slate">
          <li>
            The first payment is given back in full if you ask within 7 days of
            paying it.
          </li>
          <li>
            A payment that was taken twice, or after you ended {name}, is always
            given back in full.
          </li>
          <li>
            If {product.name} could not take tickets for more than 24 hours in a
            row, those days are given back when you ask.
          </li>
          <li>
            If we end your use of {product.name}, the unused days are given back
            as the{" "}
            <Link href="/terms" prefetch={false} className={link}>
              Terms
            </Link>{" "}
            say.
          </li>
        </ul>
        <p>Otherwise a month that has begun is not refunded.</p>
      </Part>

      <Part title="How to ask">
        <p>
          Write to{" "}
          <a href={`mailto:${contact.email}`} className={link}>
            {contact.email}
          </a>
          . You get an answer within 3 working days.
        </p>
        <p>
          The money goes back the way it was paid. At Razorpay that takes 5 to 7
          working days.
        </p>
      </Part>

      <p className="mt-10 text-slate">Last changed on {changed}.</p>
    </div>
  );
}
