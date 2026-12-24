import type { Metadata } from "next";
import Link from "next/link";
import { pageMember, signedInLately, signInAgain } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { defaultLimits, type Limits, limitVersions } from "@/gate/limits";
import { limitChanges, limited, limitNames } from "@/lib/changes";
import { plural, shortDollars } from "@/lib/format";
import { builtIn } from "@/shop/policy";
import { sheet } from "../../asks/screen";
import { Versions } from "../versions";
import { EditLimits } from "./limits-form";

export const metadata: Metadata = { title: "Limits" };

export default async function LimitsPage() {
  const member = await pageMember("/limits");
  const versions = await withWorkspace(member.workspaceId, limitVersions);
  const start = { version: builtIn.limitsVersion, limits: defaultLimits };
  const { version, limits } = versions[0] ?? start;
  const admin = hasRole(member.role, "admin");
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold">Limits</h1>
      <p className="mt-2">
        What Shepley may do alone. Above these amounts, a person decides.
      </p>
      <p className="mt-1 text-slate">A saved answer never lifts a limit.</p>
      {admin && (await signedInLately()) ? (
        <EditLimits limits={limits} version={version} />
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center gap-x-4 rounded-sm border border-slate bg-paper px-4 py-1">
            <p className="py-2">
              {admin
                ? "To change limits, sign in again. It has been more than a day."
                : "Only an admin can change limits."}
            </p>
            {admin && (
              <Link
                href={signInAgain("/limits")}
                prefetch={false}
                className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
              >
                Sign in again
              </Link>
            )}
          </div>
          <Values limits={limits} />
        </>
      )}
      <Versions
        all={versions.map((v, i) => ({
          ...v,
          changes: limitChanges((versions[i + 1] ?? start).limits, v.limits),
        }))}
        none="None yet. These are the limits every shop starts with."
        member={member}
      />
    </div>
  );
}

/** The limits as text, for someone who cannot change them now. */
function Values({ limits }: { limits: Limits }) {
  const { customerActions90d, workspaceDailyCents } = limits.volume;
  const rows = [
    ...limited.map((action) => {
      const { maxCents, alwaysAsk } = limits[action];
      const alone =
        maxCents === null ? "Allowed" : `Up to ${shortDollars(maxCents)}`;
      return [limitNames[action], alwaysAsk ? "Always ask" : alone];
    }),
    ["One customer in 90 days", plural(customerActions90d, "action")],
    ["The whole shop in a day", shortDollars(workspaceDailyCents)],
  ];
  return (
    <dl className={`mt-6 divide-y divide-line ${sheet}`}>
      {rows.map(([name, value]) => (
        <div
          key={name}
          className="flex justify-between gap-x-6 px-4 py-3 sm:px-6"
        >
          <dt>{name}</dt>
          <dd className="shrink-0 tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
