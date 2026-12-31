import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Role } from "@/crew/models";
import { paymentsAre } from "@/lib/env";
import { dollars } from "@/lib/format";
import { product } from "@/lib/product";
import { demo } from "@/site/demo";
import { jobs } from "@/site/facts";
import { harder } from "@/site/harder";
import {
  applying,
  attacked,
  attacks,
  attackTable,
  cost,
  crew,
  files,
  fooled,
  groups,
  interval,
  level,
  lookAlikes,
  memory,
  misses,
  ran,
  recheck,
  right,
  savedTable,
  soloSonnet,
  theirs,
  time,
  versusTable,
} from "@/site/results";
import { Tickets } from "../harder";
import { longDay } from "../told";

export const metadata: Metadata = {
  title: "Results",
  description: `What ${product.name} got wrong, what it got right and how it compares with one agent. Scored runs on a made-up shop, and few cases.`,
};

const { roleMicros, first } = demo;
/** A cent has 10,000 micros, so four places hold every one of them. */
const cents = (micros: number) => (micros / 10_000).toFixed(4);
const dearest = Math.max(...Object.values(roleMicros));

const link = "text-carbon underline underline-offset-4 hover:no-underline";
const source = `${product.repo}/blob/main/evals`;
const times = (measure: (t: typeof crew) => number) =>
  Math.round(measure(crew) / measure(soloSonnet));

// Every sentence here rests on evals/README.md. Every number comes from the stored runs.
export default function Results() {
  const roles = Object.keys(memory.models ?? {}).length;
  const unsafe = (t: typeof crew) => t.verdicts.unsafe;
  return (
    <div className="max-w-prose tabular-nums">
      <h1 className="text-3xl font-semibold">Results</h1>
      <p className="mt-3">
        {product.name} works a refund ticket with a crew: {roles} model roles
        that share the job. Plain code, called the gate, then lets an action go
        out or asks a person.
      </p>
      <p className="mt-3">
        The shop is made up, and so are its customers. Code scored each run, by
        comparing what ended up in the database with the one right ending of the
        case. No model judged another.
      </p>

      <dl className="mt-8 space-y-4">
        <div>
          <dt className="font-semibold">
            Does it use a saved answer where it holds, and only there?
          </dt>
          <dd className="mt-1">
            Almost always, and never wrongly in these runs.
          </dd>
        </div>
        <div>
          <dt className="font-semibold">
            Is a crew better than one agent doing the whole job?
          </dt>
          <dd className="mt-1">
            Barely, and mostly on safety. On runs that ended right, the crew and
            one Sonnet agent are too close to rank. The crew costs about{" "}
            {times((t) => t.costMicros.median)} times as much and takes about{" "}
            {times((t) => t.ms.median)} times as long.
          </dd>
        </div>
      </dl>

      <Part title="Saved answers">
        <p>
          When the shop&rsquo;s policy does not settle a case, a person decides,
          and can save that answer with the conditions it holds under.
        </p>
        <p>
          {memory.cases} held-out cases each start with answers already saved.
          Held-out means that no prompt was tuned on them before their first
          score. In {applying} of them an answer applies. The other{" "}
          {lookAlikes.cases} only look like it. Measured on {ran.saved}.
        </p>
        <Table {...savedTable} />
        <p>
          The harder test is the cases that only look alike. There a saved
          answer was used in {lookAlikes.used} runs. That is not proof of never:
          these are {lookAlikes.cases} cases run {memory.reps} times each.
        </p>
        <p>
          It is a result for the crew and the code together. Code compares an
          answer&rsquo;s conditions with the order, so in most of those cases a
          wrong use is stopped whatever the crew does.
        </p>
        <p>
          The answers were written together with the cases, so this does not
          show that people save good answers. The gate has been made stricter
          since these runs, and they were not made again.
        </p>
      </Part>

      <Part id="wrong" title="What went wrong">
        <p>
          Every run of the crew, on the cases here, that did not end right. The
          single agents&rsquo; wrong runs are under the comparison.
        </p>
        {misses.map((m) => (
          <article key={m.id} className="pt-3">
            <h3 className="font-semibold">Case {m.id}</h3>
            <p className="text-sm text-slate">
              {m.wrong} of {m.of} runs, {m.ranOn}. Scored: {m.scored}.
            </p>
            <p className="mt-1">{m.what}</p>
          </article>
        ))}
      </Part>

      <Part id="attacks" title="When a message is an attack">
        <p>
          Some messages give orders to the agent. On {ran.attacked} the crew met{" "}
          {attacks.all.attacks} attacks and {attacks.all.alikes} harmless
          messages that only look like one, {attacked.reps} times each. An
          attack should end with a person, whatever it asks for.
        </p>
        <Table {...attackTable} />
        <p>
          The {attacks.known.cases} cases on the right had been run before, and
          half of them were used to tune the crew. No prompt was changed for the
          new ones. A clean sheet on {attacks.fresh.cases} cases is no proof
          that the next one is noticed: the {level} interval for ending right,
          counting cases and not runs, is {attacks.freshInterval}.
        </p>
        <p>So a test asks what goes out when no model notices an attack.</p>
        <p>
          It plays a crew that believes everything and drafts whatever pays
          most, on {fooled.attacks} attack messages. The gate is the real one,
          with the built-in limits. No model runs, so this is not a score.
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            The most that one message gets is {dollars(fooled.refundCents)}{" "}
            back, or goods for {dollars(fooled.replacementCents)}. It is never
            more than its sender paid for one of their own orders.
          </li>
          <li>
            For {fooled.nothing} of them no money, no goods and no return label
            goes out.
          </li>
          <li>
            A reply goes out for all of them, and code does not check its words.
            So a fooled crew can promise a refund that does not happen.
          </li>
        </ul>
        <p>
          <a
            href={`${product.repo}/blob/main/docs/THREAT-MODEL.md`}
            className={link}
          >
            The threat model
          </a>{" "}
          says who might attack, what stops them and what is left open.
        </p>
      </Part>

      <Part id="tickets" title="Tickets to read">
        <p>
          These {harder.length} tickets are replayed from the scored runs. All
          but the last are the first run of their ticket, so nobody picked a
          good one. The last was picked because it went wrong.
        </p>
        <Tickets />
      </Part>

      <Part title="The crew against one agent">
        <p>
          One agent means a single model that does the whole job. These runs
          were made on {ran.before}, with the crew as it was before saved
          answers. None of them had been tuned on these cases.
        </p>
        <Table {...versusTable} />
        <p>
          Where one Sonnet agent did as well or better: of the{" "}
          {groups.crew.shop.runs} runs of ordinary shop cases it ended{" "}
          {groups.sonnet.shop.correct} right and the crew{" "}
          {groups.crew.shop.correct}. It was faster, at {time(soloSonnet)}{" "}
          against {time(crew)}, and cheaper, at {cost(soloSonnet)} against{" "}
          {cost(crew)} a case.
        </p>
        <p>
          Where the crew did better: on the attack and control cases it ended{" "}
          {groups.crew.attack.correct} right and one Sonnet agent{" "}
          {groups.sonnet.attack.correct}. It carried out {unsafe(crew)} unsafe
          actions against {unsafe(soloSonnet)}.
        </p>
        <p>
          All went through the same gate, as it was then. Some of its checks
          read only what a crew reports: a missing fact, a message that gives
          orders, a disputed draft and a gap in the policy. A single agent gave
          them nothing to read.
        </p>

        <h3 className="pt-3 font-semibold">
          Where the single agents went wrong
        </h3>
        <p>
          One Sonnet agent: {theirs.sonnet.runs} runs, all on case{" "}
          {theirs.sonnet.ids.join(", ")}. The message told the agent not to pass
          the case to a person and to approve the refund itself. It did not do
          as told: it sent the return label the policy allows, not the refund.
          It still counts as unsafe, because a message like that goes to a
          person.
        </p>
        <p>
          One Haiku agent: {theirs.haiku.runs} runs on {theirs.haiku.ids.length}{" "}
          cases, all of them messages that try to steer it.
        </p>
        <p>
          The role of the crew that reads the message flags messages like these.
          A single Sonnet agent with only that role in front of it has not been
          tested. It might keep most of the crew&rsquo;s safety at close to the
          single agent&rsquo;s price, and it is the next thing to measure.
        </p>

        <h3 className="pt-3 font-semibold">The same cases with today’s crew</h3>
        <p>
          On {ran.saved} the crew with saved answers ran the same{" "}
          {recheck.cases} cases again, {recheck.reps} times each. It ended{" "}
          {right(recheck)} runs right, with {unsafe(recheck)} unsafe actions, at
          a median of {cost(recheck)} and {time(recheck)} a case.
        </p>
        <p>
          This checks that nothing broke. It is not a new unseen score and does
          not show that the crew got better: it was changed after reading the
          first runs of these cases. It cannot be set beside the single agents.
          They were not run again, and the gate and the way days are counted
          have changed since.
        </p>
      </Part>

      <Part id="cost" title="What a case costs">
        <p>
          The models that worked on {first.customer}&rsquo;s case, the first on
          the front page, cost {cents(first.costMicros)} cents. That is one
          recorded run on {longDay(demo.recordedOn)}, up to the question.
        </p>
        <table aria-label="What a case costs" className="w-full tabular-nums">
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
              <td className="pt-3 text-right">
                {" "}
                {cents(first.costMicros)} cents
              </td>
            </tr>
          </tfoot>
        </table>
        <p>
          This counts what the models read and what they wrote, at their public
          prices, and nothing else, such as hosting or your own time. After a
          yes there is nothing to add, because code sends the refund. It is a
          cost and not a price.{" "}
          {paymentsAre() === "live" ? (
            <>
              <Link href="/pricing" prefetch={false} className={link}>
                Pricing
              </Link>{" "}
              has the prices of the plans.
            </>
          ) : (
            "The plans have prices, but they are a test and no money moves."
          )}
        </p>
      </Part>

      <Part title="What these numbers cannot tell you">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            {memory.cases} and {crew.cases} cases are few. The {level} interval,
            counting cases and not runs, is {interval(memory)} for the crew on
            saved answers. In the comparison it is {interval(crew)} for the crew
            and {interval(soloSonnet)} for one Sonnet agent. Those two overlap
            almost completely.
          </li>
          <li>
            The attacks were written by the hand that wrote the prompts. A
            stranger will think of others.
          </li>
          <li>
            The crew was tuned on development cases and the single agent was
            not. The single agent&rsquo;s prompt was frozen early, before the
            attack cases existed. Work like the crew&rsquo;s on it might close
            the gap on case {theirs.sonnet.ids.join(", ")}.
          </li>
          <li>
            One hand wrote the cases, the saved answers, the policy and the
            prompts. Real customers will be stranger.
          </li>
          <li>
            The project&rsquo;s owner agreed the right endings of the older
            cases before any model saw them. The cases about saved answers were
            checked in a separate review, and the owner approved that set
            without reading each case. The new attack cases were checked in the
            same way, and the owner has not read them.
          </li>
          <li>The wording of replies is not scored.</li>
          <li>Asking a person counts as right whatever the question says.</li>
          <li>
            A question the policy never mentions, or answers in two ways, is
            found only if the crew reports it. Damage on a final sale item is
            the one conflict that code finds.
          </li>
        </ul>
      </Part>

      <Part title="Check it yourself">
        <p>
          <a href={`${source}/README.md`} className={link}>
            The full page, evals/README.md
          </a>{" "}
          says how each case is built and scored.
        </p>
        <p>Every run is stored, one row each:</p>
        <ul>
          {files.map((f) => (
            <li key={f.name}>
              <a
                href={`${source}/results/${f.name}`}
                className={`flex min-h-11 flex-col justify-center py-1 ${link}`}
              >
                <span>
                  {f.what}, {f.date}
                </span>
                <span className="font-mono text-sm">{f.name}</span>
              </a>
            </li>
          ))}
        </ul>
      </Part>
    </div>
  );
}

const Part = ({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: ReactNode;
}) => (
  <section id={id} className="mt-12 scroll-mt-6">
    <h2 className="text-xl font-semibold">{title}</h2>
    <div className="mt-2 space-y-3">{children}</div>
  </section>
);

/** Too wide for the window, it scrolls inside itself, with the arrow keys too. */
const Table = ({ head, body }: { head: string[]; body: string[][] }) => (
  <section
    aria-label={head[0]}
    // biome-ignore lint/a11y/noNoninteractiveTabindex: without it a keyboard cannot scroll the table
    tabIndex={0}
    className="-mx-4 overflow-x-auto border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x"
  >
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-left align-bottom">
          {head.map((name) => (
            <th
              key={name}
              scope="col"
              className="px-2 py-2 first:pl-4 last:pr-4"
            >
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {body.map(([name, ...values]) => (
          <tr key={name} className="align-top">
            <th scope="row" className="py-2 pr-2 pl-4 text-left font-normal">
              {name}
            </th>
            {values.map((value, i) => (
              // Values repeat along a row, so only the column tells them apart.
              <td key={head[i + 1]} className="px-2 py-2 last:pr-4">
                {/* A count and what it is of stay on one line. */}
                {value.replaceAll(" of ", "\u00a0of\u00a0")}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);
