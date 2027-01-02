import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { type Ending, endings } from "@/asks/endings";
import { newestCases, openAsks } from "@/asks/queries";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { plans } from "@/billing/plans";
import { standing } from "@/billing/subscription";
import { month, usage } from "@/billing/usage";
import { Icon } from "@/components/icons";
import { withWorkspace } from "@/db/client";
import { money, plural } from "@/lib/format";
import { listAnswers } from "@/memory/queries";
import { setUp } from "@/shop/ready";
import { currencyIn, storeOf } from "@/shop/store";
import { waited } from "../asks/screen";
import { Live } from "../cases/[id]/live";
import { StateWord } from "../cases/state";
import { FirstSteps } from "../shop/first-steps";

export const metadata: Metadata = { title: "Home" };

const link =
  "inline-flex min-h-11 items-center text-carbon underline-offset-4 hover:underline";

/** What needs a person, what Shepley did, and what it goes by. */
export default async function Home() {
  const member = await pageMember("/home");
  const now = new Date();
  const [found, plan] = await Promise.all([
    withWorkspace(member.workspaceId, async (tx) => {
      const store = await storeOf(tx);
      return {
        store,
        open: await openAsks(tx),
        latest: await newestCases(tx, { most: 6 }),
        ended: await endings(tx, now),
        answers: await listAnswers(tx, now),
        used: await usage(tx, now),
        setup: await setUp(tx, store),
      };
    }),
    standing(member.workspaceId, now),
  ]);
  const { store, open, latest, ended, answers, used, setup } = found;
  const inUse = answers.filter((a) => !a.stops.length);
  const { name } = month(now);
  const most = plans[plan.holds].cases;
  const counted = used.closed + used.open;
  const closed = ended.alone + ended.remembered + ended.person;

  return (
    <>
      <Live every={10_000} />
      <h1 className="text-3xl font-semibold tracking-tight text-balance">
        {open.length
          ? `${plural(open.length, "case")} ${open.length === 1 ? "needs" : "need"} you.`
          : "Nothing needs you."}
      </h1>
      <p className="mt-1.5 text-lg text-slate">
        {closed
          ? `Shepley closed ${plural(closed, "case")} in ${name}.`
          : latest.length
            ? `No case has closed in ${name} yet.`
            : "Shepley has worked no case here yet."}
      </p>
      <FirstSteps of={setup} admin={hasRole(member.role, "admin")} />
      {!latest.length && setup.ready && <Start samples={!store} />}

      <div className="mt-8 grid gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="grid min-w-0 content-start gap-y-10">
          {open.length > 0 && (
            <section aria-labelledby="waiting">
              <Title id="waiting" href="/asks" more="All asks">
                Waiting on you
              </Title>
              <ul className="sheet divide-y divide-line">
                {open.slice(0, 5).map((a) => (
                  <li key={a.id}>
                    <Link
                      href={`/asks/${a.id}`}
                      prefetch={false}
                      className="group flex items-center gap-x-4 px-4 py-4 transition-colors hover:bg-sheet focus-visible:-outline-offset-2 sm:px-5"
                    >
                      <span
                        aria-hidden
                        className="grid size-9 shrink-0 place-items-center rounded-sm bg-canary text-on-fill"
                      >
                        <Icon name="asks" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-lg leading-6 font-semibold text-pretty">
                          {a.question}
                        </span>
                        <span className="block truncate text-slate tabular-nums">
                          {a.customer}, waiting {waited(a.createdAt)}
                        </span>
                      </span>
                      <Icon
                        name="next"
                        className="size-5 text-carbon transition-transform group-hover:translate-x-0.5"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {latest.length > 0 && (
            <section aria-labelledby="latest">
              <Title id="latest" href="/cases" more="All cases">
                Latest cases
              </Title>
              <ul className="sheet divide-y divide-line">
                {latest.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/cases/${c.id}`}
                      prefetch={false}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3 transition-colors hover:bg-sheet focus-visible:-outline-offset-2 sm:grid-cols-[minmax(0,1fr)_7.5rem_5.5rem] sm:px-5"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">
                          {c.customer}
                        </span>
                        <span className="block truncate text-sm text-slate">
                          {c.subject}
                        </span>
                      </span>
                      <span>
                        <StateWord state={c.state} />
                      </span>
                      <span className="text-right tabular-nums max-sm:hidden">
                        {c.amountCents !== null &&
                          money(c.amountCents, currencyIn(store))}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="grid min-w-0 content-start gap-y-8 max-xl:sm:grid-cols-2 max-xl:sm:gap-x-12">
          {latest.length > 0 && <Endings ended={ended} month={name} />}
          {latest.length > 0 && (
            <section aria-labelledby="goes-by">
              <h2 id="goes-by" className="font-semibold">
                Answers Shepley goes by
              </h2>
              {inUse.length ? (
                <ul className="mt-2">
                  {inUse
                    .toSorted((a, b) => b.uses - a.uses)
                    .slice(0, 3)
                    .map((a) => (
                      <li key={a.id}>
                        <Link
                          href={`/answers/${a.id}`}
                          prefetch={false}
                          className="group flex gap-x-3 py-2"
                        >
                          <span
                            aria-hidden
                            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-sm bg-pink text-on-fill"
                          >
                            <Icon name="answers" className="size-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="line-clamp-2 underline-offset-4 group-hover:underline">
                              {a.ruling}
                            </span>
                            <span className="text-sm text-slate">
                              {a.uses
                                ? `Used in ${plural(a.uses, "case")}`
                                : "Not used yet"}
                            </span>
                          </span>
                        </Link>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="mt-1 text-slate">
                  None yet. Approve a judgement question, and you can save your
                  answer for the next case like it.
                </p>
              )}
            </section>
          )}
          <section aria-labelledby="plan">
            <h2 id="plan" className="font-semibold">
              {plans[plan.holds].name} plan
            </h2>
            <p id="counted" className="mt-1 text-slate tabular-nums">
              {counted} of {most} cases used in {name}
              {!store && ". Samples don't count."}
            </p>
            <meter
              aria-labelledby="counted"
              max={most}
              value={Math.min(counted, most)}
              className="gauge mt-2 block h-2.5 w-full"
            />
            <Link href="/plan" prefetch={false} className={link}>
              See the plan
            </Link>
          </section>
        </div>
      </div>
    </>
  );
}

/** A heading with the way to all of it. */
const Title = ({
  id,
  href,
  more,
  children,
}: {
  id: string;
  href: "/asks" | "/cases";
  more: string;
  children: ReactNode;
}) => (
  <div className="flex items-center justify-between gap-x-4">
    <h2 id={id} className="text-lg font-semibold">
      {children}
    </h2>
    <Link href={href} prefetch={false} className={link}>
      {more}
    </Link>
  </div>
);

/** Before the first case. */
const Start = ({ samples }: { samples: boolean }) => (
  <section aria-labelledby="start" className="sheet mt-8 px-4 py-6 sm:px-6">
    <h2 id="start" className="text-xl font-semibold">
      See one case from start to end
    </h2>
    <p className="mt-2 max-w-prose">
      {samples
        ? "A sample customer writes about a torn tent that came late. Shepley looks up the order, reads the policy, and asks you where the policy is silent. Save your answer, and the next case like it closes by itself."
        : "Type in what a customer wrote. Shepley looks up the order, reads your policy, and asks you before anything goes out."}
    </p>
    <Link
      href={samples ? "/asks" : "/cases"}
      prefetch={false}
      className="mt-5 inline-flex min-h-11 items-center gap-x-2 rounded-sm bg-carbon px-4 font-semibold text-on-carbon transition-colors hover:bg-carbon/90"
    >
      {samples ? "Go to the sample case" : "Go to Cases"}
      <Icon name="next" />
    </Link>
  </section>
);

// Pink is for what was remembered, here too. Each has its word and its number
// below the bar, so the colour is never what tells them apart.
const parts: Record<Ending, { word: string; fill: string }> = {
  alone: { word: "The policy settled it", fill: "bg-carbon ring-ink/15" },
  remembered: {
    word: "A saved answer settled it",
    fill: "bg-pink ring-ink/15",
  },
  person: { word: "A person decided", fill: "bg-slate ring-ink/15" },
  taken_over: { word: "A person took it over", fill: "bg-paper ring-slate" },
};

/** One bar for the whole month, in parts, with the numbers under it. */
function Endings({
  ended,
  month,
}: {
  ended: Record<Ending, number>;
  month: string;
}) {
  const all = (Object.keys(parts) as Ending[]).map((key) => ({
    ...parts[key],
    key,
    n: ended[key],
  }));
  const some = all.filter(({ n }) => n > 0);
  return (
    <section aria-labelledby="ended">
      <h2 id="ended" className="font-semibold">
        How cases ended in {month}
      </h2>
      {some.length > 0 && (
        <div aria-hidden className="mt-3 flex h-3 gap-x-0.5">
          {some.map(({ key, word, fill, n }) => (
            <span
              key={key}
              title={`${word}: ${n}`}
              style={{ flexGrow: n }}
              className={`basis-0 ring-1 ring-inset first:rounded-l-full last:rounded-r-full ${fill}`}
            />
          ))}
        </div>
      )}
      <dl className="mt-2">
        {all.map(({ key, word, fill, n }) => (
          <div key={key} className="flex items-center gap-x-2.5 py-1">
            <span
              aria-hidden
              className={`size-2.5 rounded-full ring-1 ring-inset ${fill}`}
            />
            <dt className="flex-1">{word}</dt>
            <dd
              className={`tabular-nums ${n ? "font-semibold" : "text-slate"}`}
            >
              {n}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
