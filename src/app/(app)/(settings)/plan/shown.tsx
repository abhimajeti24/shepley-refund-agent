import { plans } from "@/billing/plans";
import type { Standing } from "@/billing/subscription";
import { month, type usage, whenFull } from "@/billing/usage";
import { day, moment, rupees } from "@/lib/format";
import { sheet } from "../../asks/screen";
import { note } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { PlanButtons } from "./plan-buttons";

/**
 * Who looks at the page. "off": on this copy nobody can change a plan. "stale":
 * an admin who signed in more than a day ago.
 */
export type Who = "admin" | "stale" | "member" | "guest" | "off";
const barred = {
  guest: "A guest shop stays on Sandbox.",
  off: "Plans can't be changed on this copy of Shepley.",
  member: "Only an admin can change the plan.",
};

/** The plan, what is used of it, and Team. */
export function Shown({
  workspace,
  who,
  standing,
  used,
  now,
  asked,
}: {
  /** Whose plan it is. */
  workspace: string;
  who: Who;
  standing: Standing;
  used: Awaited<ReturnType<typeof usage>>;
  now: Date;
  /** What came of asking Razorpay. */
  asked: "asking" | "answered" | "silent";
}) {
  const { plan, holds, status, url, ending } = standing;
  const { name, cases } = plans[holds];
  const total = used.closed + used.open;
  const change = asked === "asking" ? null : toChange(standing);
  const admin = who === "admin";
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
        {total >= cases && <p className="mt-3">{whenFull(holds, now, used)}</p>}
        <p className="mt-3 text-slate">
          A case counts when it closes without a person taking it over. Samples
          don't count. Cases open now count too, whenever they came.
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
              {asked === "silent" && plan === holds && standing.checkedAt && (
                <p className="mb-2">
                  {`Razorpay didn't answer. This is what it said on ${moment(standing.checkedAt)}.`}
                </p>
              )}
              {inWords(standing)}
            </>
          )}
        </output>
        {who !== "admin" && who !== "stale" && (
          <p className={`mt-4 py-3 ${note}`}>{barred[who]}</p>
        )}
        {who === "stale" && change && (
          <div className={`mt-4 py-1 ${note}`}>
            <SignInAgain what="plan" />
          </div>
        )}
        {asked !== "asking" && who !== "guest" && who !== "off" && (
          <PlanButtons
            workspace={workspace}
            state={`${status} ${holds} ${ending}`}
            change={admin ? change : null}
            payAt={admin && status === "created" ? url : null}
            goesOn={url !== null}
            silent={asked === "silent"}
            canAsk={
              who !== "member" && (asked === "silent" || status === "created")
            }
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

function toChange(s: Standing): Change | null {
  // Nobody knows what there is to end, and nothing starts beside it.
  if (s.plan !== s.holds) return null;
  if (!s.url) return "start";
  switch (s.status) {
    case "active":
      return s.endingKnown ? null : s.ending ? "end again" : "end";
    case "pending":
      return "end now";
    case "halted":
    case "paused":
      return "start";
    default:
      return "drop";
  }
}

/** What Razorpay said of Team, in words that stay true when it was long ago. */
function inWords(s: Standing): string | null {
  if (!s.url || !s.checkedAt) return null;
  if (s.plan !== s.holds)
    return `Razorpay last answered on ${moment(s.checkedAt)}. Team was on then, but nobody can tell whether it still is. So the plan is Sandbox until Razorpay answers.`;
  switch (s.status) {
    case "active": {
      const paid = s.until
        ? `Paid until ${day(s.until)} (UTC)`
        : "Paid for this month";
      if (s.endingKnown)
        return `${paid}, and not charged again. After that the plan is Sandbox, and Team can be started again.`;
      if (s.ending)
        return `${paid}. We asked Razorpay to end Team, but it didn't confirm. Ask again.`;
      return `${paid}, then charged again each month.`;
    }
    case "pending":
      return "Razorpay couldn't take this month's payment and is trying again. Team stays on meanwhile.";
    case "created":
      return "Team isn't paid yet, so the plan is Sandbox.";
    case "halted":
      return "Razorpay gave up on this month's payment, so the plan is Sandbox.";
    case "paused":
      return "Razorpay paused Team, so the plan is Sandbox.";
    // Its own word, and a new one may appear.
    default:
      return `Razorpay calls Team “${s.status}” now. The plan is Sandbox until it says “active”.`;
  }
}
