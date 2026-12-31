import { plans, teamIsFor } from "@/billing/plans";
import type { Standing } from "@/billing/subscription";
import { month, type usage, whenFull } from "@/billing/usage";
import { day, moment, rupees } from "@/lib/format";
import { contact } from "@/site/contact";
import { aiLimit, whoGetsAi } from "@/site/docs";
import { sheet } from "../../asks/screen";
import { note } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { PlanButtons } from "./plan-buttons";

/**
 * Who looks at the page. "off": on this copy nobody can change a plan.
 * "reviewer": nobody in this shop can while payments are real. "stale": an admin
 * who signed in more than a day ago.
 */
export type Who = "admin" | "stale" | "member" | "guest" | "reviewer" | "off";
const barred = {
  guest: "A guest shop stays on Sandbox.",
  reviewer: "The reviewers' shop stays on Sandbox.",
  off: "Plans can't be changed on this copy of Shepley.",
  member: "Only an admin can change the plan.",
};

const startsAgain = (noStore: boolean) =>
  `Team can be started again${noStore ? " once a store is connected" : ""}.`;

/** The plan, what is used of it, and Team. */
export function Shown({
  workspace,
  who,
  standing,
  used,
  samples,
  noStore,
  now,
  payments,
  model,
  asked,
}: {
  /** Whose plan it is. */
  workspace: string;
  who: Who;
  standing: Standing;
  used: Awaited<ReturnType<typeof usage>>;
  /** Whether this workspace has a sample shop. One of a store has none. */
  samples: boolean;
  /** Whether Team is not for this shop, as its store is not connected. */
  noStore: boolean;
  now: Date;
  /** Whether whoever pays does so with real money. */
  payments: "test" | "live";
  /** Whether a model works tickets on this copy, for whom it may. */
  model: boolean;
  /** What came of asking Razorpay. */
  asked: "asking" | "answered" | "silent";
}) {
  const { plan, holds, status, url, ending } = standing;
  const { name, cases } = plans[holds];
  const total = used.closed + used.open;
  const change = asked === "asking" ? null : toChange(standing, noStore);
  const again = startsAgain(noStore);
  const admin = who === "admin";
  const silent = asked === "silent";
  /** Whoever could have Team here, and has no other sentence that says why not. */
  const could = ["admin", "stale", "member"].includes(who);
  /** The paid month has ended, and Razorpay has not said what came after. */
  const over =
    status === "active" && standing.until !== null && standing.until < now;
  return (
    <>
      <section
        aria-labelledby="holds"
        className={`mt-6 px-4 py-5 sm:px-6 ${sheet}`}
      >
        <h2 id="holds" className="text-xl font-semibold">
          Current plan: {name}
        </h2>
        <p id="used" className="mt-3 tabular-nums">
          {`${total} of ${cases} cases used in ${month(now).name} (UTC)`}
        </p>
        <meter
          aria-labelledby="used"
          max={cases}
          value={Math.min(total, cases)}
          className="gauge mt-2 block h-3 w-full"
        />
        {total >= cases && (
          <p className="mt-3">{whenFull(holds, now, used, !noStore)}</p>
        )}
        <p className="mt-3 text-slate">
          A case counts when it closes without a person taking it over.{" "}
          {samples && "Samples don't count. "}Cases open now count too, whenever
          they came.
        </p>
      </section>
      <section aria-labelledby="team" className="mt-8">
        <h2
          id="team"
          tabIndex={-1}
          className="text-xl font-semibold focus:outline-none"
        >
          Team
        </h2>
        <p className="mt-2">
          {`${rupees(plans.team.paise)} a month for ${plans.team.cases} cases a month.`}
        </p>
        {/* Told when it changes, as when someone comes back from paying. */}
        <output className="mt-2 block">
          {asked === "asking" ? (
            "Asking Razorpay…"
          ) : (
            <>
              {/* What holds after too long a silence says when that began. */}
              {silent && plan === holds && standing.checkedAt && (
                <p className="mb-2">
                  {`Razorpay didn't answer. ${over ? "It last did" : "This is what it said"} on ${moment(standing.checkedAt)}.`}
                </p>
              )}
              {inWords(standing, over, silent, again)}
              {noStore && could && <p className="mt-2">{teamIsFor}</p>}
            </>
          )}
        </output>
        {/* There is no button to end it then. */}
        {asked !== "asking" && plan !== holds && (
          <p className="mt-2">
            Razorpay may still charge for Team. To end it before Razorpay
            answers, write to{" "}
            <a
              href={`mailto:${contact.email}`}
              className="-my-2.5 inline-block py-2.5 break-all text-carbon underline underline-offset-4 hover:no-underline"
            >
              {contact.email}
            </a>
            .
          </p>
        )}
        {who in barred && (
          <p className={`mt-4 py-3 ${note}`}>
            {barred[who as keyof typeof barred]}
          </p>
        )}
        {who === "stale" && change && (
          <div className={`mt-4 py-1 ${note}`}>
            <SignInAgain what="plan" />
          </div>
        )}
        {asked !== "asking" && could && (
          <PlanButtons
            workspace={workspace}
            state={`${status} ${holds} ${ending}`}
            change={admin ? change : null}
            payAt={admin && status === "created" && !noStore ? url : null}
            payments={payments}
            ai={
              model
                ? `${whoGetsAi} ${aiLimit}`
                : "No AI model is connected on this site yet, so for now a person of your shop works on every ticket."
            }
            goesOn={url !== null}
            ending={
              change === "end now"
                ? `This month isn't paid, so ending it takes Team away at once. ${again}`
                : `${over ? "If Razorpay charged another month, ending it keeps Team to the end of that one" : "Ending it keeps Team to the end of the paid month"}. After that the plan is Sandbox, and ${again}`
            }
            same={
              silent
                ? "Still no answer."
                : status === "created"
                  ? "Razorpay says it isn't paid yet."
                  : "Razorpay says the same as before."
            }
            canAsk={who !== "member" && (silent || change === "drop")}
          />
        )}
      </section>
    </>
  );
}

/** What an admin can do about Team in this state. */
export type Change =
  | "start"
  /** Not paid: it is as if it had never been there. */
  | "drop"
  | "end"
  /** Razorpay did not confirm the first time. */
  | "end again"
  /** No month is paid. */
  | "end now";

function toChange(s: Standing, noStore: boolean): Change | null {
  // Nobody knows what there is to end, and nothing starts beside it.
  if (s.plan !== s.holds) return null;
  if (!s.url) return noStore ? null : "start";
  switch (s.status) {
    case "active":
      return s.endingKnown ? null : s.ending ? "end again" : "end";
    case "pending":
      return "end now";
    case "halted":
    case "paused":
      // A new start would have ended it at Razorpay.
      return noStore ? "drop" : "start";
    default:
      return "drop";
  }
}

/** What Razorpay said of Team, in words that stay true when it was long ago. */
function inWords(
  s: Standing,
  over: boolean,
  silent: boolean,
  again: string,
): string | null {
  if (!s.url || !s.checkedAt) return null;
  if (s.plan !== s.holds)
    return `Razorpay last answered on ${moment(s.checkedAt)}. Team was on then, but nobody can tell whether it still is. So the plan is Sandbox until Razorpay answers.`;
  switch (s.status) {
    case "active": {
      const asked = (who: string) =>
        `We asked ${who} to end Team, but it didn't confirm. Until it does, Team can be charged again, so ask again to end it.`;
      if (s.until && over)
        return [
          `The paid month ended on ${day(s.until)} (UTC)${s.endingKnown ? ", and Team isn't charged again" : ""}.`,
          s.endingKnown
            ? "Razorpay hasn't said yet that it is over."
            : `Razorpay hasn't said yet what came after.${s.ending ? ` ${asked("it")}` : ""}`,
          silent
            ? "Team stays on until it answers, for three days at most."
            : "Team stays on meanwhile.",
        ].join(" ");
      const paid = s.until
        ? `Paid until ${day(s.until)} (UTC)`
        : "Paid for this month";
      if (s.endingKnown)
        return `${paid}, and not charged again. After that the plan is Sandbox, and ${again}`;
      if (s.ending) return `${paid}. ${asked("Razorpay")}`;
      return `${paid}, then charged again each month.`;
    }
    case "pending":
      return "Razorpay couldn't take this month's payment and is trying again. Team stays on meanwhile.";
    case "created":
      return "Team isn't paid yet, so the plan is Sandbox.";
    case "authenticated":
      return "The way to pay is set up at Razorpay, but the first payment isn't taken yet. The plan is Sandbox until it is.";
    case "halted":
      return "Razorpay gave up on this month's payment, so the plan is Sandbox.";
    case "paused":
      return "Razorpay paused Team, so the plan is Sandbox.";
    // Its own word, and a new one may appear.
    default:
      return `Razorpay calls Team “${s.status}” now. The plan is Sandbox until it says “active”.`;
  }
}
