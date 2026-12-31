import type { Metadata } from "next";
import Link from "next/link";
import { plans, teamIsFor } from "@/billing/plans";
import { modelOn, paymentsAre } from "@/lib/env";
import { rupees } from "@/lib/format";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import { link, Part } from "../part";

export const metadata: Metadata = {
  title: "Terms",
  description: `What you and we agree to when a shop uses ${product.name}.`,
};

/** Change it with the text. */
const changed = "1 January 2027";

// What is promised here is for the site's owner to decide. Change none of it alone.
export default function Terms() {
  const { name, cases, paise } = plans.team;
  return (
    <div className="max-w-prose tabular-nums">
      <h1 className="text-3xl font-semibold">Terms</h1>
      <p className="mt-3">
        {product.name} is offered by {contact.name}, {contact.address}. In these
        terms that is &ldquo;we&rdquo;, and the shop that uses {product.name} is
        &ldquo;you&rdquo;.{" "}
        <Link href="/contact" prefetch={false} className={link}>
          How to reach us
        </Link>
      </p>

      <Part title="What it is">
        <p>
          {product.name} works refund and return tickets for online shops. It is
          a pilot, by invitation, and it can change.
        </p>
        <p>
          The {name} plan covers {cases} cases a month.{" "}
          <Link href="/docs/plans#counts" prefetch={false} className={link}>
            What counts as a case
          </Link>
        </p>
        <p>
          When no AI is available, a ticket goes to the shop&rsquo;s own staff.{" "}
          {modelOn()
            ? "What the models cost has a limit each month, for each shop and for all shops together, and once one of them is reached, tickets go to that staff too. "
            : "No AI model is connected on this site yet, so for now every ticket you send goes to them. "}
          <Link href="/docs/recorded" prefetch={false} className={link}>
            What is real and what is recorded
          </Link>
        </p>
      </Part>

      <Part title="Your part">
        <ul className="list-disc space-y-1 pl-6 marker:text-slate">
          <li>Keep your sign-in safe.</li>
          <li>
            Have the right to send us your customers&rsquo; data.{" "}
            <Link href="/privacy" prefetch={false} className={link}>
              What we keep
            </Link>
          </li>
          <li>Check what you approve.</li>
        </ul>
      </Part>

      <Part title="What is not allowed">
        <ul className="list-disc space-y-1 pl-6 marker:text-slate">
          <li>Breaking the law with {product.name}.</li>
          <li>Attacking the service.</li>
          <li>Reselling it.</li>
        </ul>
      </Part>

      <Part title="Paying">
        <p>
          {name} costs {rupees(paise)} a month. You pay each month in rupees,
          through Razorpay. It is renewed every month until it is ended.
          {paymentsAre() === "test" &&
            " For now payments are a test, and no money moves."}
        </p>
        {paymentsAre() === "live" && (
          <p>
            {teamIsFor} If the store is disconnected later, Team goes on and is
            charged until you end it.
          </p>
        )}
        <p>
          <Link href="/refunds" prefetch={false} className={link}>
            Refunds
          </Link>{" "}
          says when you get money back.
        </p>
      </Part>

      <Part title="Ending it">
        <p>
          You can end {name} on the Plan page, under Settings, at any time. It
          then stays to the end of the paid month.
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
          Settings, at any time. That ends {name} at once. Deleting gives no
          money back by itself, and the cases on{" "}
          <Link href="/refunds" prefetch={false} className={link}>
            Refunds
          </Link>{" "}
          still count.
        </p>
        <p>
          The hosts, the mail service and Razorpay keep some records after you
          delete your workspace.{" "}
          <Link href="/privacy" prefetch={false} className={link}>
            What they keep
          </Link>
        </p>
        <p>
          We can end your use of {product.name} with 30 days&rsquo; notice, or
          at once if it is misused. Then we give back the unused days of the
          paid month, unless it was misuse.
        </p>
      </Part>

      <Part title="What we owe at most">
        <p>
          If something goes wrong, we owe you at most what you paid us in the
          last 12 months. Where the law does not allow such a limit, it does not
          hold.
        </p>
      </Part>

      <Part title="Changes, and the law">
        <p>If these terms change, we tell you by email 14 days before.</p>
        <p>Indian law applies.</p>
      </Part>

      <p className="mt-10 text-slate">Last changed on {changed}.</p>
    </div>
  );
}
