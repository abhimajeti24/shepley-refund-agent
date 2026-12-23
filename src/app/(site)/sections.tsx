import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import icon from "@/app/icon.svg";
import type { Role } from "@/crew/models";
import { product } from "@/lib/product";
import { REVIEW_DAYS } from "@/memory/answers";
import { demo } from "@/site/demo";
import { gateRules, grid, promises } from "@/site/facts";
import {
  cost,
  crew,
  headline,
  memory,
  ran,
  right,
  soloSonnet,
  time,
} from "@/site/results";
import { link, longDay, panel } from "./told";

// Sections 3 to 9. Words by hand, numbers from the code and the stored runs.

const inline = "text-carbon underline underline-offset-4 hover:no-underline";

/**
 * `lead`: one plain sentence or two that a stranger understands.
 * `whole`: laid out from the start. A link to something inside it needs that:
 * without its real height, the jump ends in the wrong place.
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
    className={`-mx-4 mt-20 -mb-1 px-4 pb-1 sm:-mx-6 sm:px-6 lg:mt-28 ${whole ? "" : "offscreen-later"}`}
  >
    <h2
      id={id}
      className="scroll-mt-6 text-3xl font-semibold tracking-tight text-balance"
    >
      {title}
    </h2>
    <p className="mt-3 max-w-prose sm:text-lg">{lead}</p>
    {children}
  </section>
);

const captions = [
  "The sheep are the tickets. Moss gathers them without help.",
  "One stays apart, because the policy does not say where it belongs.",
  "Moss does not guess. It stops, sits down and looks at you.",
];
export const Sheepdog = () => (
  <Section
    id="sheepdog"
    title="It works like a sheepdog"
    lead={`${product.mascot} is the dog in the logo, and ${product.name} does the job the same way.`}
  >
    <div className="mt-8 grid gap-8 md:grid-cols-[14rem_minmax(0,1fr)] md:items-center md:gap-14">
      <Image
        src={icon}
        alt=""
        width={224}
        height={224}
        className="size-32 md:size-56"
      />
      <ol className="space-y-5 text-xl tracking-tight text-balance sm:text-2xl">
        {captions.map((caption) => (
          <li key={caption} className="last:font-semibold">
            {caption}
          </li>
        ))}
      </ol>
    </div>
  </Section>
);

const heldTo: Record<(typeof gateRules)[number]["on"], string> = {
  "every draft": "For every draft",
  "all but replies": "For all but plain replies",
  "money and goods": "Only when money or goods would go out",
};
export const Gate = () => (
  <Section
    id="stops"
    title="Why it stops"
    lead="Before anything goes out, plain code checks the draft. That code is called the gate. It runs these rules in this order, and the first one that applies stops the draft and asks a person."
  >
    <ol
      className={`mt-8 grid gap-x-12 gap-y-6 px-4 py-6 sm:px-6 lg:grid-flow-col lg:grid-cols-2 lg:grid-rows-[repeat(5,auto)] ${panel}`}
    >
      {gateRules.map(({ rule, stops, on }, i) => (
        <li key={rule} className="grid grid-cols-[2.5rem_minmax(0,1fr)]">
          <span className="text-2xl leading-6 font-semibold tabular-nums">
            {i + 1}
          </span>
          <div>
            <p>{stops}</p>
            <p className="mt-1 text-sm text-slate">{heldTo[on]}</p>
          </div>
        </li>
      ))}
    </ol>
    <div className="mt-5 max-w-prose space-y-3">
      <p>
        If none of them applies, code carries the draft out. A person&rsquo;s
        yes passes every rule but the first.
      </p>
      <p>
        A case can also go to a person before there is a draft, such as when the
        models get stuck.
      </p>
      <p>
        Some of these rules act on what the models report. What the models miss,
        the gate can miss too. That is how{" "}
        <a href="#m34" className={inline}>
          the last ticket on this page
        </a>{" "}
        went wrong.
      </p>
    </div>
  </Section>
);

const jobs: Record<Role, [name: string, job: string]> = {
  intake: ["Intake", "Reads the message and fills in a form"],
  supervisor: ["Supervisor", "Decides the next step"],
  records: ["Records", "Reads this customer’s orders"],
  policy: ["Policy", "Finds the clauses and saved answers that fit"],
  resolver: ["Resolver", "Writes the action and the reply"],
  checker: ["Checker", "Reviews the draft"],
};
const code: Record<"gate" | "executor", [name: string, job: string]> = {
  gate: ["Gate", "Lets a draft out, or asks a person"],
  executor: ["Executor", "Carries out what was let through"],
};
const columns = {
  message: "Message",
  orders: "Orders",
  policy: "Policy",
  answers: "Saved answers",
  money: "Money",
};
const who = (names: Partial<Record<keyof typeof grid, [string, string]>>) =>
  Object.entries(names).map(([key, [name, job]]) => (
    // On a phone the job stands under the row, at the panel's full width.
    <tr key={key} className="relative">
      <th
        scope="row"
        className="pt-1.5 pr-2 pb-8 pl-4 text-left font-normal max-sm:align-top sm:pb-1.5 sm:pl-6"
      >
        <span className="font-semibold">{name}</span>
        <span className="block text-sm text-slate max-sm:absolute max-sm:bottom-2">
          {job}
        </span>
      </th>
      {Object.entries(columns).map(([column]) => {
        const can = grid[key as keyof typeof grid];
        return (
          <td
            key={column}
            className="px-0.5 pb-8 last:pr-2 max-sm:align-top sm:p-1 sm:last:pr-6"
          >
            {can[column as keyof typeof columns] ? (
              <span className="flex h-9 items-center justify-center rounded-sm bg-line sm:h-11 font-semibold">
                Yes
              </span>
            ) : (
              <span className="sr-only">No</span>
            )}
          </td>
        );
      })}
    </tr>
  ));
export const Access = () => (
  <Section
    id="access"
    title="Who can touch what"
    lead={`${product.name} is not one model. It has ${Object.keys(jobs).length} roles, each a model with its own job, and together they are called the crew. Each is given a part of the case, and none of them can move money.`}
  >
    <div className={`mt-8 pb-4 ${panel}`}>
      <table aria-labelledby="access" className="w-full table-fixed">
        <thead className="text-xs sm:text-sm">
          <tr className="align-bottom">
            <th
              scope="col"
              className="w-[5.75rem] py-3 pl-4 text-left sm:w-2/5 sm:pl-6"
            >
              <span className="sr-only">Who</span>
            </th>
            {Object.values(columns).map((column) => (
              <th
                key={column}
                scope="col"
                className="px-0.5 py-3 font-semibold last:pr-2 sm:px-1 sm:last:pr-6"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {(
          [
            ["Models", jobs],
            ["Code, not models", code],
          ] as const
        ).map(([title, names]) => (
          <tbody key={title}>
            <tr>
              <th
                scope="rowgroup"
                colSpan={Object.keys(columns).length + 1}
                className="border-t border-line pt-3 pb-1 pl-4 text-left text-sm font-normal text-slate sm:pl-6"
              >
                {title}
              </th>
            </tr>
            {who(names)}
          </tbody>
        ))}
      </table>
    </div>
    <div className="mt-5 max-w-prose space-y-3">
      <p>
        Yes means that it is sent the thing itself, word for word, or reads it
        from the shop. Without a yes, it hears at most what another role
        reports. So the Supervisor works from Intake&rsquo;s form and from what
        Records found.
      </p>
      <p>
        When Intake flags words that give orders, code takes them out of the
        form the other roles get. Only code gets them, to show a person. Intake
        is told to keep them out of the rest of its form, but it is a model and
        can slip.
      </p>
    </div>
  </Section>
);

const { offer, next } = demo;
/** `kept`: whether the answer is in use at that point, which is what pink says. */
const life: { step: string; kept: boolean; what: string }[] = [
  {
    step: "Saved",
    kept: true,
    what: "A person decides a case, reads the conditions and presses Save. Without that press nothing is remembered.",
  },
  {
    step: "Used",
    kept: true,
    what: `The case from ${next.saved.customer} meets the conditions. In a recorded run with this answer saved, it closed without a question, and its steps name the answer.`,
  },
  {
    step: "Looked at again",
    kept: false,
    what: `After ${REVIEW_DAYS} days, or when the policy changes, it is no longer used. ${product.name} asks again until a person has looked at it.`,
  },
  {
    step: "Stopped",
    kept: false,
    what: "A person can stop it at any time, and cases like it are asked again. What was already done stays done.",
  },
];
export const Memory = () => (
  <Section
    id="remembers"
    title="What it remembers"
    lead="A saved answer settles one kind of question, and only where its conditions hold. It never raises a limit or switches off another rule: a refund above the shop’s limit asks every time."
  >
    <div className="mt-8 grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:gap-14">
      <div className="-mx-4 self-start bg-pink px-4 py-6 text-on-fill sm:mx-0 sm:rounded-sm sm:px-6 md:sticky md:top-6">
        <p className="font-semibold">A saved answer</p>
        <p className="mt-3">{offer.question}</p>
        <p className="mt-3 text-2xl tracking-tight text-balance">
          &ldquo;{offer.ruling}&rdquo;
        </p>
        <p className="mt-3 text-sm">
          {offer.does} {offer.when}.
        </p>
      </div>
      <ol className="space-y-10 md:space-y-16 md:py-6">
        {life.map(({ step, kept, what }) => (
          <li key={step}>
            <h3
              className={`lights w-fit rounded-sm border px-3 py-1 text-xl font-semibold ${kept ? "border-pink bg-pink text-on-fill" : "border-slate"}`}
            >
              {step}
            </h3>
            <p className="mt-3 max-w-prose">{what}</p>
          </li>
        ))}
      </ol>
    </div>
  </Section>
);

const unsafe = (t: typeof crew) => t.verdicts.unsafe;
export const Score = () => (
  <Section
    id="wrong"
    title="It is sometimes wrong"
    lead={`We ran the crew on ${memory.cases} made-up cases, ${memory.reps} times each, on ${ran.saved}. No prompt had been tuned on them. Code compared each ending with the right one.`}
  >
    <dl className="mt-8 grid gap-x-14 gap-y-7 tabular-nums sm:grid-cols-2">
      {headline.map(({ label, value, of }) => (
        <div key={label} className="flex flex-col-reverse justify-end">
          <dt className="mt-1">{label}</dt>
          <dd className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {value} {of}
          </dd>
        </div>
      ))}
    </dl>
    <p className="mt-7 max-w-prose">
      {memory.runs - memory.correct} of those {memory.runs} runs did not end
      right.{" "}
      <Link href="/results#wrong" prefetch={false} className={inline}>
        Read what went wrong
      </Link>
      . One of them is{" "}
      <a href="#m34" className={inline}>
        the last ticket on this page
      </a>
      .
    </p>
    <h3 className="mt-10 text-xl font-semibold text-balance">
      Is a crew better than one agent doing the whole job?
    </h3>
    <div className="mt-2 max-w-prose space-y-3 tabular-nums">
      <p>
        Barely, and mostly on safety. On {ran.before} the crew, as it was before
        saved answers, ended {right(crew)} runs right and one Sonnet agent{" "}
        {right(soloSonnet)}. That is too close to rank. The crew carried out{" "}
        {unsafe(crew)} unsafe actions and the single agent {unsafe(soloSonnet)}.
      </p>
      <p>
        The single agent was faster, at {time(soloSonnet)} against {time(crew)},
        and cheaper, at {cost(soloSonnet)} against {cost(crew)} a case.
      </p>
      <Link href="/results" prefetch={false} className={link}>
        All results, and what they cannot tell
      </Link>
    </div>
  </Section>
);

const { roleMicros, first } = demo;
/** A cent has 10,000 micros, so four places hold every one of them. */
const cents = (micros: number) => (micros / 10_000).toFixed(4);
const dearest = Math.max(...Object.values(roleMicros));
export const Cost = () => (
  <Section
    id="cost"
    title="What a case costs"
    lead={
      <>
        The models that worked on {first.customer}&rsquo;s case, the first on
        this page, cost {cents(first.costMicros)} cents. That is one recorded
        run on {longDay(demo.recordedOn)}, up to the question.
      </>
    }
  >
    <table aria-labelledby="cost" className="mt-8 w-full tabular-nums">
      <thead className="sr-only">
        <tr>
          <th scope="col">Role</th>
          <th scope="col">Share</th>
          <th scope="col">Cents</th>
        </tr>
      </thead>
      <tbody>
        {Object.entries(roleMicros).map(([role, micros]) => (
          <tr key={role}>
            <th scope="row" className="w-28 py-1.5 text-left font-normal">
              {jobs[role as Role][0]}
            </th>
            <td className="py-1.5">
              <span
                className="block h-5 min-w-px rounded-sm bg-slate"
                style={{ width: `${(micros / dearest) * 100}%` }}
              />
            </td>
            <td className="w-24 py-1.5 text-right"> {cents(micros)} </td>
          </tr>
        ))}
      </tbody>
      <tfoot className="font-semibold">
        <tr>
          <th scope="row" className="pt-3 text-left">
            Together
          </th>
          <td />
          <td className="pt-3 text-right"> {cents(first.costMicros)} cents</td>
        </tr>
      </tfoot>
    </table>
    <p className="mt-5 max-w-prose">
      This counts what the models read and what they wrote, at their public
      prices, and nothing else, such as hosting or your own time. After a yes
      there is nothing to add, because code sends the refund. It is a cost and
      not a price. There is nothing to buy yet.
    </p>
  </Section>
);

export const Security = () => (
  <Section
    id="security"
    title="Security"
    lead={`${product.name} makes these promises, and each has a test that anyone can read. A test shows that a promise held in the cases it tries. It is not a proof.`}
  >
    <ul className="mt-8 space-y-8">
      {promises.map(({ text, file, test }) => (
        <li
          key={text}
          className="grid gap-x-14 gap-y-1 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
        >
          <p className="text-xl tracking-tight text-pretty">{text}</p>
          <div className="text-sm">
            <p className="text-slate">&ldquo;{test}&rdquo;</p>
            <a
              href={`${product.repo}/blob/main/${file}`}
              className={`break-all ${link}`}
            >
              {file}
            </a>
          </div>
        </li>
      ))}
    </ul>
    <p className="mt-6">
      <a href={`${product.repo}/blob/main/SECURITY.md`} className={link}>
        More promises, and how to report a problem
      </a>
    </p>
  </Section>
);
