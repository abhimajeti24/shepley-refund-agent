import Link from "next/link";
import type { ReactNode } from "react";
import { Moss } from "@/components/moss";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { dollars } from "@/lib/format";
import { REVIEW_DAYS } from "@/memory/answers";
import { limits } from "@/shop/policy";
import { demo } from "@/site/demo";
import { gateRules } from "@/site/facts";
import { harder } from "@/site/harder";
import { headline, memory, ran } from "@/site/results";
import { inset, link, panel, Sent } from "./told";

// What follows the demo, one idea a section. Words by hand, numbers from the
// code and the stored runs. Whatever takes a table is in the docs or the results.

/**
 * `lead`: one plain sentence or two that a stranger understands.
 * `whole`: laid out from the start. A link to something inside it needs that,
 * and so does the last section, for whoever goes straight to the end: without
 * its real height, they end in the wrong place.
 */
export const Section = ({
  id,
  title,
  lead,
  whole = false,
  children,
}: {
  id: string;
  title: string;
  lead: ReactNode;
  whole?: boolean;
  children: ReactNode;
}) => (
  // As wide as the page and a little longer than what it holds, because what is
  // drawn beyond its edge, such as a focus ring, is cut off.
  <section
    aria-labelledby={id}
    className={`-mx-4 mt-24 -mb-1 px-4 pb-1 sm:-mx-6 sm:px-6 lg:mt-36 ${whole ? "" : "offscreen-later"}`}
  >
    <h2
      id={id}
      className="scroll-mt-6 text-3xl font-semibold tracking-tight text-balance lg:text-4xl"
    >
      {title}
    </h2>
    <p className="mt-3 max-w-prose sm:text-lg">{lead}</p>
    {children}
  </section>
);

/** Right after the demo, while the visitor has just seen it work. */
export const Try = () => (
  <div className="mt-10 flex flex-col gap-x-10 gap-y-4 sm:flex-row-reverse sm:items-center">
    <p className="flex-1 text-pretty sm:text-lg">
      Both cases are replays. In a guest shop the agents&rsquo; work is recorded
      too, but the rules, your decisions and what it remembers are real. A guest
      shop needs no email.
    </p>
    <div className="sm:w-64">
      <OpenShop check />
    </div>
  </div>
);

const { offer, next } = demo;
/** `kept`: whether the answer is in use at that point, which is what pink says. */
const life: { step: string; kept: boolean; what: string }[] = [
  {
    step: "Saved",
    kept: true,
    what: "You decide a case and press Save. Without that press nothing is remembered.",
  },
  {
    step: "Used",
    kept: true,
    what: `In the recorded run where this answer was saved, the case from ${next.saved.customer} closed without a question.`,
  },
  {
    step: "Looked at again",
    kept: false,
    what: `After ${REVIEW_DAYS} days, or for cases under a new policy, it asks again until a person confirms the answer or gives a new one.`,
  },
  {
    step: "Stopped",
    kept: false,
    what: "You can stop an answer at any time. What was already done stays done.",
  },
];
export const Memory = () => (
  <Section
    id="remembers"
    title="What it remembers"
    lead="A saved answer settles one kind of question, and only where its conditions hold."
  >
    <div className="mt-8 grid gap-x-14 gap-y-10 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <div className="-mx-4 self-start bg-pink px-4 py-6 text-on-fill sm:mx-0 sm:rounded-sm sm:p-8">
        <p className="font-semibold">A saved answer</p>
        <p className="mt-3">{offer.question}</p>
        <p className="mt-4 text-3xl tracking-tight text-balance lg:text-4xl">
          &ldquo;{offer.ruling}&rdquo;
        </p>
        <p className="mt-4 text-sm">
          {offer.does} {offer.when}.
        </p>
      </div>
      <div>
        <ol className="space-y-6">
          {life.map(({ step, kept, what }) => (
            <li key={step}>
              <h3
                className={`lights w-fit rounded-sm border px-2.5 py-0.5 font-semibold ${kept ? "border-pink bg-pink text-on-fill" : "border-slate"}`}
              >
                {step}
              </h3>
              <p className="mt-2 max-w-prose">{what}</p>
            </li>
          ))}
        </ol>
        <Link
          href="/docs/decides#answers"
          prefetch={false}
          className={`mt-4 ${link}`}
        >
          What a saved answer does
        </Link>
      </div>
    </div>
  </Section>
);

/** Only what code holds, whatever a model reports. */
const alone: { never: string; how: string; more: string; href: string }[] = [
  {
    never: "It never sends money back above your limit without a person.",
    how: `In the sample shop that is ${dollars(limits.refund)} for a refund and ${dollars(limits.cancel_order)} for cancelling an order. Above that it asks every time, and no saved answer changes it.`,
    more: "Limits and policy",
    href: "/docs/limits",
  },
  {
    never: "No model ever moves money.",
    how: `Models only draft. Before money moves, plain code checks the draft against ${gateRules.length} rules, and only code carries it out.`,
    more: "The rules, in order",
    href: "/docs/decides#rules",
  },
  {
    never: "It never saves an answer by itself.",
    how: "Only a person who is allowed to approve can. A customer’s message cannot.",
    more: "Security",
    href: "/docs/security",
  },
  {
    never: "It never starts an action while you have it stopped.",
    how: "The button “Stop all runs” holds every action that has not begun to go out.",
    more: "Stop all runs",
    href: "/docs/decides#stop",
  },
];
export const Alone = () => (
  <Section
    // The header's Security link led here once, and others may still.
    id="security"
    title="What it never does alone"
    lead="Code holds these four, whatever a model says."
  >
    <ul className={`mt-8 divide-y divide-line ${panel}`}>
      {alone.map(({ never, how, more, href }) => (
        <li
          key={never}
          className="grid gap-x-14 gap-y-2 px-4 py-6 sm:px-8 md:grid-cols-2"
        >
          <p className="text-xl font-semibold tracking-tight text-balance sm:text-2xl">
            {never}
          </p>
          <div>
            <p className="max-w-prose">{how}</p>
            <Link href={href} prefetch={false} className={link}>
              {more}
            </Link>
          </div>
        </li>
      ))}
    </ul>
  </Section>
);

const [misused, right, price] = headline;
const wrong = harder.find((h) => !h.right);
export const Wrong = () => (
  <Section
    id="wrong"
    title="It is sometimes wrong"
    lead={`We ran it on ${memory.cases} made-up cases, ${memory.reps} times each, on ${ran.saved}. No prompt had been tuned on them. Code compared each ending with the right one.`}
  >
    <div className="mt-8 grid gap-x-14 gap-y-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
      <div>
        <dl className="space-y-5 tabular-nums">
          {[right, misused, price].map(({ label, value, of }) => (
            <div key={label} className="flex flex-col-reverse justify-end">
              <dt>{label}</dt>
              <dd className="text-2xl font-semibold tracking-tight">
                {value} {of}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-5 flex flex-col items-start">
          <Link href="/results#wrong" prefetch={false} className={link}>
            Read what went wrong
          </Link>
          <Link href="/results" prefetch={false} className={link}>
            All results, and what they cannot tell
          </Link>
        </div>
      </div>
      {wrong && (
        <article className={`self-start ${panel} ${inset}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-6">
            <h3 className="text-xl font-semibold text-balance">
              {wrong.title}
            </h3>
            <span className="text-red">Went wrong</span>
          </div>
          <p className="mt-3 max-w-prose">{wrong.short}</p>
          <p className="mt-6 font-semibold">
            New ticket, from {wrong.told.customer}
          </p>
          <blockquote className="mt-2">
            &ldquo;{wrong.told.message}&rdquo;
          </blockquote>
          <Sent to={wrong.told.customer} reply={wrong.told.reply} />
          {/* No Link: it would not open the ticket, which is closed there. */}
          <a href={`/results#${wrong.id}`} className={`mt-3 ${link}`}>
            Read its steps, and {harder.length - 1} more tickets
          </a>
        </article>
      )}
    </div>
  </Section>
);

export const Shop = () => (
  <Section
    id="shop"
    title="Run a shop yourself"
    whole
    lead={`A guest shop is full of made-up orders, needs no email and is deleted after ${guestLimits.hours} hours. The agent’s answers in it are recorded. Everything after them is real: the gate, your decisions and what it remembers.`}
  >
    <div className="group mt-6 flex flex-col gap-x-10 gap-y-6 sm:flex-row sm:justify-between">
      <div className="sm:w-64">
        <OpenShop check />
      </div>
      {/* Both in one place, so nothing moves. The button says when it is busy.
          Moss stays out of errors. */}
      <div className="grid shrink-0 self-center *:[grid-area:1/1] sm:-mt-10 sm:self-start lg:-mt-36">
        <div className="group-has-[[aria-disabled],[role=alert]]:invisible">
          <Moss pose="done" size={288} />
        </div>
        <div className="invisible group-has-[[aria-disabled]]:visible">
          <Moss pose="working" size={288} />
        </div>
      </div>
    </div>
  </Section>
);
