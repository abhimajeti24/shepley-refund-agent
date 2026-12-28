import Link from "next/link";
import type { Step, setUp } from "@/shop/ready";
import { note } from "../(settings)/setting";

/** Each step in words, and where it is done. */
const steps: Record<Step, [name: string, href: string]> = {
  connect: ["Connect Shopify", "/shop#connect"],
  policy: ["Read the policy and confirm it", "/policy"],
  limits: ["Set your limits in rupees", "/limits"],
};

/** What is left before a store's workspace takes tickets. Nothing once all is done. */
export const FirstSteps = ({
  of: { steps: left, ready, again, over },
  admin,
}: {
  of: Awaited<ReturnType<typeof setUp>>;
  admin: boolean;
}) =>
  ready ? null : (
    <section
      aria-labelledby="first-steps"
      className={`mt-6 max-w-prose py-4 ${note}`}
    >
      <h2 id="first-steps" className="text-lg font-semibold">
        Before the {again ? "next" : "first"} ticket
      </h2>
      <ol className="mt-2 divide-y divide-line">
        {left.map(({ step, done }) => {
          const [name, href] = steps[step];
          return (
            <li
              key={step}
              className="flex min-h-11 items-center justify-between gap-x-4"
            >
              {done ? (
                <>
                  <span>{name}</span> <span className="text-slate">Done</span>
                </>
              ) : (
                <Link
                  href={href}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
                >
                  {name}
                  {step === "connect" && over && " again"}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      {!admin && <p className="mt-2 text-slate">An admin does this.</p>}
    </section>
  );
