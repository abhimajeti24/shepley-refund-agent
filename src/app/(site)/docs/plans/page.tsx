import Link from "next/link";
import { plans, teamIsFor } from "@/billing/plans";
import { guestLimits } from "@/guest/limits";
import { modelOn, paymentsAre } from "@/lib/env";
import { rupees } from "@/lib/format";
import { product } from "@/lib/product";
import { aiLimit, signInHours, whoGetsAi } from "@/site/docs";
import { DocsPage, link, metadataOf, Name, Numbers } from "../parts";

export const metadata = metadataOf("/docs/plans");

export default function Plans() {
  return (
    <DocsPage
      href="/docs/plans"
      lead={
        <p>
          A plan says how many cases a workspace can have in a month.{" "}
          {product.name} is in a pilot, by invitation
          {paymentsAre() === "live"
            ? ". Team is paid each month through Razorpay, and Sandbox is free."
            : ", and its plans are still a test: Razorpay runs in test mode, and no money moves."}
        </p>
      }
      parts={[
        {
          id: "two",
          title: "The two plans",
          body: (
            <>
              <Numbers
                head={["Plan", "Price a month", "Cases a month"]}
                rows={Object.values(plans).map(({ name, paise, cases }) => [
                  name,
                  paise ? rupees(paise) : "Free",
                  String(cases),
                ])}
              />
              <p>
                Every workspace starts on {plans.sandbox.name}, and a guest shop
                stays on it.{" "}
                {modelOn()
                  ? "Team covers more cases, and only Team comes with AI, in a shop that has connected its store."
                  : "The number of cases is all that differs for now, as no AI model is connected on this site yet."}
              </p>
              <p>
                A guest shop opens {guestLimits.cases} cases in all, sample
                cases too, so it is full long before its plan is used up.
              </p>
            </>
          ),
        },
        {
          id: "ai",
          title: "AI for a connected shop",
          body: (
            <>
              <p>
                {!modelOn() &&
                  "This is built, and switched off on this site for now. "}
                {whoGetsAi} In any other shop a person gets it.
              </p>
              <p>
                {aiLimit} From the next month on a model works new ones again. A
                month begins at midnight UTC.
              </p>
              <p>
                <Link href="/privacy#ai" prefetch={false} className={link}>
                  What is sent to the company that runs the models
                </Link>
              </p>
            </>
          ),
        },
        {
          id: "counts",
          title: "What counts",
          body: (
            <>
              <p>
                A case counts when it closes without a person taking it over. So
                one that your staff answer counts, and one that they take over
                does not.
              </p>
              <p>
                It counts in the month in which its action or reply was carried
                out. A month begins and ends at midnight UTC.
              </p>
              <p>
                Cases open now count too, whenever they came. So a case that is
                still open on the first day of a month takes a place in the new
                month.
              </p>
              <p>These do not count:</p>
              <ul className="list-disc space-y-1 pl-6 marker:text-slate">
                <li>sample cases</li>
                <li>cases that a person took over</li>
                <li>
                  cases that ended in doubt, so the action may or may not have
                  gone through
                </li>
              </ul>
              <p>
                The Plan page, under Settings, shows how many of the
                month&rsquo;s cases are used.
              </p>
            </>
          ),
        },
        {
          id: "full",
          title: "When a plan is used up",
          body: (
            <>
              <p>
                A new ticket from your own system is refused with{" "}
                <Name>plan_full</Name>, and is not kept. The answer says from
                which day new tickets are taken again, and names a larger plan
                where that would help. Send the ticket again then.{" "}
                <Link href="/docs/api#errors" prefetch={false} className={link}>
                  All errors
                </Link>
              </p>
              <p>
                Open cases go on, and every case can still be read. In a
                workspace that is not a guest&rsquo;s, sample cases can still be
                run too. Nobody is charged for extra cases.
              </p>
            </>
          ),
        },
        {
          id: "team",
          title: "Start or end Team",
          body: (
            <>
              {paymentsAre() === "live" && (
                <p>
                  {teamIsFor} If the store is disconnected later, Team goes on
                  and is charged until you end it.
                </p>
              )}
              <p>
                Only an admin can change the plan, with a sign-in from the last{" "}
                {signInHours} hours. A guest cannot, and an account on this site
                is by invitation for now.
              </p>
              <ol className="list-decimal space-y-3 pl-6 marker:text-slate">
                <li>
                  On the Plan page, press <strong>Start Team</strong>.
                </li>
                <li>
                  Press <strong>Pay at Razorpay</strong>. Razorpay&rsquo;s own
                  page opens in a new tab.{" "}
                  {paymentsAre() === "live"
                    ? "You pay for the first month there."
                    : "Pay with the test card that the Plan page shows. Never type a real one."}
                </li>
                <li>
                  Come back to the Plan page. Team begins once Razorpay says
                  that the payment went through.
                </li>
              </ol>
              <p>
                Razorpay then charges for it again each month.{" "}
                <strong>End Team</strong> stops that. Team stays to the end of
                the paid month, and after that the plan is {plans.sandbox.name}.
                Team can be started again.{" "}
                <Link href="/refunds" prefetch={false} className={link}>
                  When you get money back
                </Link>
              </p>
              <p>
                If Razorpay cannot take a month&rsquo;s payment, Team stays on
                while it tries again. That month is not paid, so ending Team
                then takes it away at once. If Razorpay gives up, the plan is{" "}
                {plans.sandbox.name}.
              </p>
              <p>
                When the paid month is over and Razorpay does not answer, Team
                stays on for three days at most.
              </p>
              <p>
                Deleting the workspace ends Team too. About a minute later the
                site cancels it at Razorpay.{" "}
                <Link href="/privacy#plans" prefetch={false} className={link}>
                  What Razorpay is told, and what is kept
                </Link>
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
