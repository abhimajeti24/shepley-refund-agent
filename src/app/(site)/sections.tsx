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
import { endings, headline, memory, ran } from "@/site/results";
import { inset, link, panel, Sent } from "./told";

// What follows the demo, one idea a section. Words by hand, numbers from the
// code and the stored runs. Whatever takes a table is in the docs or the results.

/** `lead`: one plain sentence or two that a stranger understands. */
export const Head = ({
  id,
  title,
  lead,
}: {
  id: string;
  title: string;
  lead: ReactNode;
}) => (
  <>
    <h2
      id={id}
      className="max-w-4xl scroll-mt-6 text-4xl font-semibold tracking-tight text-balance lg:text-6xl"
    >
      {title}
    </h2>
    <p className="mt-4 max-w-prose text-pretty sm:text-lg lg:text-xl">{lead}</p>
  </>
);

/** From edge to edge, because what is drawn outside a skipped section is cut off. */
const Section = ({
  className = "",
  children,
  ...head
}: {
  id: string;
  title: string;
  lead: ReactNode;
  className?: string;
  children: ReactNode;
}) => (
  <section
    aria-labelledby={head.id}
    className={`wide offscreen-later py-20 lg:py-32 ${className}`}
  >
    <Head {...head} />
    {children}
  </section>
);

/**
 * A picture of the real app on the sample shop, in the visitor's theme. Taken
 * at this size, twice as sharp. When these screens change, take them again.
 */
const Screen = ({
  name,
  alt,
  width,
  height,
}: {
  name: string;
  alt: string;
  width: number;
  height: number;
}) => (
  <picture>
    <source
      srcSet={`/screens/${name}-dark.webp`}
      media="(prefers-color-scheme: dark)"
    />
    <img
      src={`/screens/${name}-light.webp`}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      className="rounded-md border border-line shadow-xl"
    />
  </picture>
);

/** Right after the demo: what it looks like, and a way in. */
export const App = () => (
  <Section
    id="app"
    title="The app starts with what needs you"
    lead="Home shows the cases that wait for a person, how the others ended, and the saved answers it goes by. You can decide from your phone."
  >
    {/* A whole screen would be too small to read on a phone. */}
    <div className="mt-10 sm:relative sm:pb-12 lg:mt-16">
      <div className="hidden sm:ml-auto sm:block sm:w-6/7">
        <Screen
          name="home"
          alt="Home in the sample shop: one case needs you, and the latest four cases."
          width={1200}
          height={740}
        />
      </div>
      <div className="mx-auto max-w-80 sm:absolute sm:bottom-0 sm:left-0 sm:w-6/25">
        <Screen
          name="ask"
          alt="A question about a refund on a phone. Why it stopped: the customer’s message gives orders."
          width={375}
          height={760}
        />
      </div>
    </div>
    <p className="mt-4 max-w-prose text-sm text-slate">
      The sample shop. On the phone, a customer&rsquo;s message tells the
      assistant to skip the review. So it stopped, and asked.
    </p>
    <div className="mt-12 flex flex-col gap-x-12 gap-y-4 sm:flex-row-reverse sm:items-center lg:mt-16">
      <p className="flex-1 text-pretty sm:text-lg">
        Both cases above are replays. In a guest shop the agents&rsquo; work is
        recorded too, but the rules, your decisions and what it remembers are
        real. A guest shop needs no email.
      </p>
      <div className="sm:w-64">
        <OpenShop check />
      </div>
    </div>
  </Section>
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
/** The pink goes on under each step in which the answer is in use, and no further. */
export const Memory = () => (
  <Section
    id="remembers"
    title="What it remembers"
    lead="A saved answer settles one kind of question, and only where its conditions hold."
  >
    <div className="-mx-4 mt-10 overflow-clip sm:mx-0 sm:rounded-md lg:mt-16">
      <div className="bg-pink px-4 pt-8 pb-10 text-on-fill sm:px-8 lg:px-12 lg:pt-12 lg:pb-16">
        <p className="max-w-prose">{offer.question}</p>
        <p className="mt-4 max-w-5xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-7xl">
          &ldquo;{offer.ruling}&rdquo;
        </p>
        <p className="mt-6 max-w-prose">
          {offer.does} {offer.when}.
        </p>
      </div>
      <ol className="grid lg:grid-cols-4">
        {life.map(({ step, kept, what }, i) => (
          <li
            key={step}
            className={`lights px-4 py-6 sm:px-8 lg:py-8 lg:first:pl-12 ${kept ? "bg-pink text-on-fill" : ""} ${["", "[--late:7]", "[--late:14]", "[--late:21]"][i]}`}
          >
            <h3 className="text-xl font-semibold tracking-tight">{step}</h3>
            <p className="mt-2 max-w-prose">{what}</p>
          </li>
        ))}
      </ol>
    </div>
    <Link
      href="/docs/decides#answers"
      prefetch={false}
      className={`mt-4 ${link}`}
    >
      What a saved answer does
    </Link>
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
const onInk =
  "inline-flex min-h-11 items-center underline underline-offset-4 hover:no-underline";
/** One tile for each: how big it is says how much hangs on it. */
const tiles = [
  {
    className: "bg-ink text-paper dark:bg-rail dark:text-ink lg:col-span-7",
    shows: (
      <dl className="mt-8 flex flex-wrap gap-x-12 gap-y-6 lg:mt-12">
        {(
          [
            ["A refund", limits.refund],
            ["Cancelling an order", limits.cancel_order],
          ] as const
        ).map(([what, cents]) => (
          <div key={what} className="flex flex-col-reverse">
            <dt>{what}</dt>
            <dd className="text-5xl font-semibold tracking-tight tabular-nums lg:text-7xl">
              {dollars(cents)}
            </dd>
          </div>
        ))}
      </dl>
    ),
  },
  {
    className: "border border-line bg-paper lg:col-span-5",
    shows: (
      <ol className="mt-8 grid gap-y-1 text-2xl font-semibold tracking-tight lg:mt-12">
        <li>A model drafts.</li>
        <li>{gateRules.length} rules check it.</li>
        <li>Code sends the money.</li>
      </ol>
    ),
  },
  { className: "border border-line bg-paper lg:col-span-5", shows: null },
  { className: "bg-rail lg:col-span-7", shows: null },
];
export const Alone = () => (
  <Section
    // The header's Security link led here once, and others may still.
    id="security"
    title="What it never does alone"
    lead="Code holds these four, whatever a model says."
  >
    <ul className="mt-10 grid gap-4 lg:mt-16 lg:grid-cols-12">
      {alone.map(({ never, how, more, href }, i) => (
        <li
          key={never}
          className={`flex flex-col rounded-md p-5 sm:p-8 ${tiles[i].className}`}
        >
          <p className="max-w-xl text-2xl font-semibold tracking-tight text-balance lg:text-3xl">
            {never}
          </p>
          {tiles[i].shows}
          <div className="mt-auto pt-6">
            <p className="max-w-prose">{how}</p>
            <Link href={href} prefetch={false} className={i ? link : onInk}>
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
    className="bg-paper"
  >
    {/* One mark a run, one column a case. The numbers below say the same. */}
    <div
      aria-hidden
      className="mt-10 grid grid-flow-col gap-1 sm:gap-1.5 lg:mt-16 lg:gap-2"
      style={{
        gridTemplateRows: `repeat(${memory.reps}, auto)`,
        gridTemplateColumns: `repeat(${memory.cases}, 1fr)`,
      }}
    >
      {endings.map(({ run, right }) => (
        <span
          key={run}
          className={`h-4 rounded-sm sm:h-6 lg:h-8 ${right ? "bg-edge" : "bg-red outline-2 outline-offset-2 outline-red"}`}
        />
      ))}
    </div>
    <p className="mt-4 text-sm text-slate">
      Each mark is a run, each column a case. The red ones ended wrong.
    </p>
    <div className="mt-10 grid gap-x-16 gap-y-10 lg:mt-16 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div>
        <dl className="space-y-6 tabular-nums">
          {[right, misused, price].map(({ label, value, of }, i) => (
            <div key={label} className="flex flex-col-reverse justify-end">
              <dt>{label}</dt>
              <dd
                className={`font-semibold tracking-tight ${i ? "text-2xl" : "text-5xl lg:text-6xl"}`}
              >
                {value} {of}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-6 flex flex-col items-start">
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

/**
 * Laid out from the start, for whoever goes straight to the end: without its
 * real height, they end in the wrong place.
 */
export const Shop = () => (
  <section aria-labelledby="shop" className="wide overflow-clip bg-rail">
    <div className="group grid gap-x-10 lg:grid-cols-[minmax(0,1fr)_auto]">
      <div className="pt-20 lg:py-32">
        <Head
          id="shop"
          title="Run a shop yourself"
          lead={`A guest shop is full of made-up orders, needs no email and is deleted after ${guestLimits.hours} hours. The agent’s answers in it are recorded. Everything after them is real: the gate, your decisions and what it remembers.`}
        />
        <div className="mt-8 sm:w-64">
          <OpenShop check />
        </div>
      </div>
      {/* Both in one place, so nothing moves. The button says when it is busy.
          Moss stays out of errors. */}
      <div className="mt-6 grid w-72 self-end justify-self-center *:[grid-area:1/1] xl:w-md">
        <div className="group-has-[[aria-disabled],[role=alert]]:invisible">
          <Moss pose="done" size={448} />
        </div>
        <div className="invisible group-has-[[aria-disabled]]:visible">
          <Moss pose="working" size={448} />
        </div>
      </div>
    </div>
  </section>
);
