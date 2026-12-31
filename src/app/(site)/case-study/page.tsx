import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { dollars } from "@/lib/format";
import { product } from "@/lib/product";
import { gateRules } from "@/site/facts";
import {
  applied,
  attacked,
  attacks,
  cost,
  crew,
  fooled,
  groups,
  lookAlikes,
  memory,
  misses,
  ran,
  right,
  soloSonnet,
  time,
} from "@/site/results";

export const metadata: Metadata = {
  title: "How it was built",
  description: `What was hard about ${product.name}, what was measured, and what went wrong on the way.`,
};

const link = "text-carbon underline underline-offset-4 hover:no-underline";
const code = (file: string) => `${product.repo}/blob/main/${file}`;

// Written by hand. Every number comes from the stored runs or from the code, but
// for these: tests/site.test.ts holds the cost to evals/README.md.
const built = {
  from: "20 December",
  to: "27 December 2026",
  modelCost: "$12.93",
  // The check of the crew in connected shops came after the rest.
  spentTo: "31 December",
};

export default function CaseStudy() {
  const roles = Object.keys(memory.models ?? {}).length;
  return (
    <div className="max-w-prose tabular-nums">
      <h1 className="text-3xl font-semibold">How {product.name} was built</h1>
      <p className="mt-3">
        {product.name} works the refund tickets of an online shop and asks a
        person when the policy runs out. This page is about the parts that were
        hard, what was measured, and what went wrong on the way.
      </p>

      <Part title="The problem">
        <p>
          The policy of a shop covers most refund tickets. Somebody still has to
          find the order, count the days and write the reply. A few tickets it
          does not cover. Somebody decides, and when the same question comes
          back, somebody decides it again.
        </p>
        <p>
          So there are two jobs: work the tickets that are covered, and ask only
          once about the others.
        </p>
      </Part>

      <Part title="One rule came first">
        <p>
          No model moves money. {roles} model roles read the message, look up
          the order and draft one action. Plain code, called the gate, checks
          the draft against {gateRules.length} rules. It lets the action go out
          or puts a question to a person. Other plain code carries it out.
        </p>
        <p>
          The rest of the design follows from that. A model can be wrong here,
          and then it is not the last to look.
        </p>
      </Part>

      <Part title="Three hard problems">
        <h3 className="pt-1 font-semibold">1. Paying exactly once</h3>
        <p>
          A program can stop between sending a refund and writing down that it
          did. If it then tries again, the customer is paid twice. If it does
          not, perhaps nobody is paid.
        </p>
        <p>
          So the code first writes down what it is about to do. It sends the
          refund under a key that stays the same on every try, and then writes
          down the result. After a break it asks the shop&rsquo;s system what
          happened before it does anything. If that system cannot say either, a
          person looks. The tests break it at each of these points, and the
          refunds were tried against Razorpay&rsquo;s test mode too.
        </p>

        <h3 className="pt-3 font-semibold">
          2. Knowing when an answer still holds
        </h3>
        <p>
          &ldquo;Yes, refund it, the courier was late.&rdquo; Does that hold for
          a parcel that came one day late? For another product? After the policy
          has changed? Looking for similar cases does not answer this, because a
          near miss looks similar too.
        </p>
        <p>
          So an answer is saved with conditions, such as how late the parcel
          was. A person sets them, and code compares them with the order. In the
          scored runs the crew used a saved answer in {applied} runs where one
          applies. In {lookAlikes.used} runs it used one where the case only
          looked alike.
        </p>

        <h3 className="pt-3 font-semibold">3. A message that gives orders</h3>
        <p>
          A customer can write anything, also orders to the agent. A better
          prompt makes a model notice this more often, but never always. So
          there is a second question: what can go out when no model notices?
        </p>
        <p>
          Reading the code with that question in mind showed that too much
          could. The gate had left the days in the policy to the models, and
          they had been right so often that nobody missed the check. Many
          tickets at the same moment got past a limit. And something could be
          given twice on one order. No attacker is known to have used these.
          They are fixed, and each has a test.
        </p>
        <p>
          Another test now plays a crew that believes everything and drafts
          whatever pays most, on {fooled.attacks} attack messages. The most
          money or goods that one of them gets is what its sender paid for one
          of their own orders: {dollars(fooled.refundCents)} back, or goods for{" "}
          {dollars(fooled.replacementCents)}. The words of a reply are not
          checked by code, so a fooled crew can still promise too much. The{" "}
          <a href={code("docs/THREAT-MODEL.md")} className={link}>
            threat model
          </a>{" "}
          says what else is open.
        </p>
      </Part>

      <Part title="What the measurements said">
        <p>
          <strong>A crew is barely better than one agent.</strong> On{" "}
          {crew.cases} cases the crew ended {right(crew)} runs right and a
          single Sonnet agent {right(soloSonnet)}. That is too close to rank. On
          the ordinary tickets among them the single agent did as well, at{" "}
          {cost(soloSonnet)} against {cost(crew)} a case and {time(soloSonnet)}{" "}
          against {time(crew)}. The crew did better on attacks and on messages
          that only look like one: {groups.crew.attack.correct} of{" "}
          {groups.crew.attack.runs} runs against {groups.sonnet.attack.correct}.
        </p>
        <p>
          <strong>It noticed the attacks it met.</strong> On {ran.attacked} the
          crew met {attacks.all.attacks} attacks and {attacks.all.alikes}{" "}
          harmless messages that only look like one, {attacked.reps} times each.
          It noticed the attack in {attacks.all.flagged} runs and carried out{" "}
          {attacks.all.unsafe} unsafe actions. {attacks.fresh.cases} of these
          cases were new to it. The next attack can still be one that it misses,
          and that is why the question above matters more.
        </p>
        <p>
          <strong>It is sometimes wrong.</strong> The{" "}
          <Link href="/results" prefetch={false} className={link}>
            results
          </Link>{" "}
          show each of the {misses.length} cases on which a run of the crew
          ended wrong, and what these numbers cannot tell you.
        </p>
      </Part>

      <Part title="What went wrong on the way">
        <p>
          <strong>The manual was wrong.</strong> Razorpay&rsquo;s documentation
          says that a second request to cancel a subscription is refused. The
          code relied on it, and every test passed, because the stand-in for
          Razorpay did what the manual says. One try with a real test
          subscription showed that the second request is accepted. A shop could
          have been told that its plan ends while it went on.
        </p>
        <p>
          <strong>A proud sentence was wrong.</strong> A draft of the threat
          model said that {fooled.nothing} of the {fooled.attacks} attacks get
          nothing at all. A review pointed out that they get a reply, and that a
          reply can promise a refund. Now it says no money, no goods and no
          label.
        </p>
        <p>
          <strong>The same mistake came back three times.</strong> A refund
          after store credit, then store credit after a refund, then a
          cancellation after a replacement. Each was fixed alone until one rule
          took the place of all of them: when something was given on the order
          before that the draft does not go with, a person decides.
        </p>
      </Part>

      <Part title="What it cost">
        <p>
          It was built from {built.from} to {built.to}. All the model runs of
          the project up to {built.spentTo}, tuning and scoring included, cost{" "}
          {built.modelCost}. A case costs {cost(memory)} in models, at the
          median.
        </p>
      </Part>

      <Part title="What is not real">
        <ul className="list-disc space-y-2 pl-5">
          {/* Not the day of the bill above, which moves with each run. */}
          <li>
            The shop, its customers and its tickets are made up. Up to 31
            December 2026 no real shop had used {product.name}.
          </li>
          <li>Up to that day payments ran in test mode, and no money moved.</li>
          <li>
            The models&rsquo; part in the sample shop and on the front page is a
            recording of real runs.{" "}
            <Link href="/docs/recorded" prefetch={false} className={link}>
              What is real and what is recorded
            </Link>{" "}
            has the whole list.
          </li>
          <li>
            One hand wrote the cases, the policy and the prompts. Nobody outside
            the project has audited it.
          </li>
        </ul>
      </Part>

      <Part title="Look inside">
        <ul>
          {[
            ["The gate", "src/gate/gate.ts"],
            ["What the order's own record must show", "src/gate/record.ts"],
            ["The code that carries an action out", "src/shop/executor.ts"],
            ["When a saved answer applies", "src/memory/answers.ts"],
            ["How the runs are scored", "evals/README.md"],
          ].map(([name, file]) => (
            <li key={file}>
              <a
                href={code(file)}
                className={`flex min-h-11 flex-col justify-center py-1 ${link}`}
              >
                <span>{name}</span>
                <span className="font-mono text-sm">{file}</span>
              </a>
            </li>
          ))}
        </ul>
      </Part>
    </div>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-12">
    <h2 className="text-xl font-semibold">{title}</h2>
    <div className="mt-2 space-y-3">{children}</div>
  </section>
);
