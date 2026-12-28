import type { Metadata } from "next";
import Link from "next/link";
import { nameOf } from "@/auth/names";
import { pageMember, signedInLately } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { policyChanges } from "@/lib/changes";
import { day } from "@/lib/format";
import { partsOf, writePolicy } from "@/shop/policy";
import { savedPolicies, startingPolicy } from "@/shop/policy-save";
import { storeOf } from "@/shop/store";
import { sheet } from "../../asks/screen";
import { note } from "../setting";
import { KeepOpen, SignInAgain } from "../sign-in-again";
import { Versions } from "../versions";
import { ConfirmPolicy } from "./confirm-policy";
import { EditPolicy } from "./policy-form";

export const metadata: Metadata = { title: "Policy" };

const link = "text-carbon underline underline-offset-4 hover:no-underline";

export default async function PolicyPage() {
  const member = await pageMember("/policy");
  const { versions, store } = await withWorkspace(
    member.workspaceId,
    async (tx) => ({
      versions: await savedPolicies(tx),
      store: await storeOf(tx),
    }),
  );
  const { version, policy } = versions[0] ?? startingPolicy;
  const admin = hasRole(member.role, "admin");
  const by = store?.policyConfirmedBy;
  const who = by && (by === member.userId ? "you" : await nameOf(by, member));
  const confirmed =
    store?.policyConfirmedAt &&
    `Confirmed by ${who || "someone"} on ${day(store.policyConfirmedAt)}.`;
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold">Policy</h1>
      <p className="mt-2">
        What Shepley reads before it decides. Where it runs out, a person
        decides.
      </p>
      {store && (admin || confirmed) && (
        <ConfirmPolicy
          key={`${member.workspaceId}-confirm`}
          workspace={member.workspaceId}
          version={version}
          confirmed={confirmed || null}
        />
      )}
      {admin ? (
        <a
          href="#change"
          className={`inline-flex min-h-11 items-center ${link}`}
        >
          Change the policy
        </a>
      ) : (
        <p className={`mt-6 py-3 ${note}`}>
          Only an admin can change the policy.
          {store && !confirmed && " No admin has confirmed it yet."}
        </p>
      )}
      <section aria-labelledby="in-use" className={admin ? "mt-4" : "mt-8"}>
        <h2 id="in-use" className="text-lg font-semibold tabular-nums">
          Version {version}, in use
        </h2>
        {versions.length > 0 && (
          <div className="mt-1 text-slate">
            {!store && (
              <p>
                Sample cases are recordings made under the built-in policy, so
                they keep to it.
              </p>
            )}
            <p>
              The published results were measured with the built-in policy.{" "}
              <Link href="/results" prefetch={false} className={link}>
                See the results
              </Link>
            </p>
          </div>
        )}
        <div className={`mt-3 divide-y divide-line ${sheet}`}>
          {partsOf(writePolicy(policy.days, policy.clauses)).map((part) => (
            <section
              key={part.number}
              aria-labelledby={`part-${part.number}`}
              className="px-4 py-5 sm:px-6"
            >
              <h3 id={`part-${part.number}`} className={`font-semibold ${row}`}>
                <span>{part.number}</span> <span>{part.words}</span>
              </h3>
              <ul className="mt-2 grid gap-2">
                {part.clauses.map((clause) => (
                  <li key={clause.number} className={row}>
                    <span className="text-slate">{clause.number}</span>{" "}
                    <span className="min-w-0 break-words">{clause.words}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>
      {admin && (
        <section
          id="change"
          aria-labelledby="change-title"
          className="mt-10 scroll-mt-6"
        >
          <h2 id="change-title" className="text-lg font-semibold">
            Change the policy
          </h2>
          <KeepOpen
            // What was typed for one shop is not carried into another.
            key={member.workspaceId}
            fresh={await signedInLately()}
            form={
              <EditPolicy
                workspace={member.workspaceId}
                policy={policy}
                version={version}
              />
            }
            instead={
              <div className={`mt-3 py-1 ${note}`}>
                <SignInAgain what="policy" />
              </div>
            }
          />
        </section>
      )}
      <Versions
        all={versions.map((v, i) => ({
          ...v,
          changes: policyChanges(
            (versions[i + 1] ?? startingPolicy).policy,
            v.policy,
          ),
        }))}
        none="None yet. This is the policy every shop starts with."
        member={member}
      />
    </div>
  );
}

/** A number in a column of its own, and the words beside it. */
const row = "grid grid-cols-[2.25rem_minmax(0,1fr)] tabular-nums";
