import Link from "next/link";
import { most as mostOfLimits } from "@/gate/bounds";
import { defaultLimits } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import {
  dayCounts,
  dayNames,
  limited,
  limitNames,
  shopDayNote,
} from "@/lib/changes";
import { plural, shortDollars } from "@/lib/format";

import { most } from "@/shop/clause";
import { builtInDays } from "@/shop/policy";
import { countedFrom, signInHours, volumeDays } from "@/site/docs";
import { DocsPage, link, metadataOf } from "../parts";

export const metadata = metadataOf("/docs/limits");

type Row = [name: string, start: string, most: string, note?: string];
const { volume, ...actions } = defaultLimits;
const amounts: Row[] = limited.flatMap((action): Row[] => {
  const { maxCents } = actions[action];
  if (maxCents === null) return [];
  const row: Row = [
    limitNames[action],
    shortDollars(maxCents),
    shortDollars(mostOfLimits.actionCents),
  ];
  if (action === "replacement")
    row.push("Counts what was paid for the items sent again.");
  return [row];
});
const totals: Row[] = [
  [
    "The whole shop in a day",
    shortDollars(volume.workspaceDailyCents),
    shortDollars(mostOfLimits.dayCents),
    `${shopDayNote} A day starts at midnight UTC.`,
  ],
  [
    `One customer in ${plural(volumeDays, "day")}`,
    plural(volume.customerActions90d, "action"),
    plural(mostOfLimits.customerActions, "action"),
  ],
];
const days: Row[] = dayCounts.map((key) => [
  dayNames[key],
  plural(builtInDays[key], "day"),
  plural(most.days, "day"),
  countedFrom[key],
]);

export default function Limits() {
  return (
    <DocsPage
      href="/docs/limits"
      lead={
        <p>
          An admin sets how much may go out without a person, and parts of the
          returns policy. The rules themselves stay as they are.
        </p>
      }
      parts={[
        {
          id: "change",
          title: "What you can change",
          body: (
            <>
              <p>
                Above an amount, a person decides. An amount equal to it is
                still inside the limit.
              </p>
              <Numbers name="Limit" rows={amounts} />
              <p>
                Each of these, and return labels too, can also be set to{" "}
                <strong>Always ask</strong>. Then a person sees every one,
                whatever it is worth. Return labels move no money, so they have
                no amount.
              </p>
              <p>
                Once this much has gone out, a person decides about the next
                refund, store credit, replacement or cancellation:
              </p>
              <Numbers name="In all" rows={totals} />
              <p>These are the numbers in the policy:</p>
              <Numbers name="Policy" rows={days} />
            </>
          ),
        },
        {
          id: "clauses",
          title: "Clauses of your own",
          body: (
            <>
              <p>
                You can add up to {most.clauses} clauses, each of up to{" "}
                {most.characters} characters. The agents read them with the rest
                of the policy.
              </p>
              <p>
                A draft that names one of your clauses and does more than reply
                always goes to a person. No limit and no saved answer changes
                that. A reply can rest on your clause and go out alone.
              </p>
              <p>
                Code sees only the clauses that a draft names. A draft that
                follows your clause but names only built-in ones is not stopped
                for it, and can go out alone.
              </p>
            </>
          ),
        },
        {
          id: "fixed",
          title: "What is fixed, and why",
          body: (
            <dl className="space-y-4">
              <div>
                <dt className="font-semibold">
                  The wording of the built-in clauses
                </dt>
                <dd>
                  The code goes by their numbers, and the{" "}
                  <Link href="/results" prefetch={false} className={link}>
                    published results
                  </Link>{" "}
                  were measured with them.
                </dd>
              </div>
              <div>
                <dt className="font-semibold">The rules and their order</dt>
                <dd>
                  They stand between a model and the money. You set the numbers
                  in them, but no setting takes a rule away.{" "}
                  <Link
                    href="/docs/decides#rules"
                    prefetch={false}
                    className={link}
                  >
                    See the rules
                  </Link>
                </dd>
              </div>
              <div>
                <dt className="font-semibold">Replies</dt>
                <dd>
                  A reply has no limit and no Always ask, because it moves
                  neither money nor goods.
                </dd>
              </div>
            </dl>
          ),
        },
        {
          id: "versions",
          title: "Versions, and open cases",
          body: (
            <>
              <p>
                Each save makes a new version. The list of versions says who
                saved it, when, and what changed. A saved version cannot be
                changed or deleted. A guest shop can save {guestLimits.versions}{" "}
                versions of its limits and as many of its policy.
              </p>
              <p>
                An open case keeps the policy it was opened under. So the
                clauses a draft names still say the same when a person reads
                them. Sample cases always keep the built-in policy, because they
                are recordings made with it.
              </p>
              <p>
                New limits hold at once, for open cases too. So a limit you
                lower also stops what was about to go out without a person.
              </p>
              <p>
                After a change of the policy, a saved answer no longer counts
                for cases under the new policy until a person confirms it. An
                answer about a late parcel cannot be confirmed once the days for
                reporting damage have changed.
              </p>
            </>
          ),
        },
        {
          id: "who",
          title: "Who can change them",
          body: (
            <p>
              Only an admin, and only with a sign-in from the last {signInHours}{" "}
              hours. In a guest shop you are the admin.
            </p>
          ),
        },
      ]}
    />
  );
}

/** What each number starts at and how far it goes. Fits a phone as it is. */
const Numbers = ({ name, rows }: { name: string; rows: Row[] }) => (
  <div className="-mx-4 max-w-prose border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x">
    <table className="w-full text-left">
      <thead>
        <tr className="border-b border-line text-sm">
          <th scope="col" className="px-4 py-2">
            {name}
          </th>
          <th scope="col" className="py-2 pr-4 text-right whitespace-nowrap">
            Starts at
          </th>
          <th scope="col" className="py-2 pr-4 text-right whitespace-nowrap">
            At most
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map(([what, start, highest, note]) => (
          <tr key={what} className="align-top">
            <th scope="row" className="px-4 py-2.5 font-normal">
              {what}
              {note && (
                <span className="block text-sm text-slate"> {note}</span>
              )}
            </th>
            <td className="py-2.5 pr-4 text-right whitespace-nowrap">
              {start}
            </td>
            <td className="py-2.5 pr-4 text-right whitespace-nowrap">
              {highest}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
