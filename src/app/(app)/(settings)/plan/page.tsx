import type { Metadata } from "next";
import { Suspense } from "react";
import type { Member } from "@/auth/guard";
import { pageMember, signedInLately } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { billing } from "@/billing/razorpay";
import {
  noStoreForTeam,
  standing,
  staysOnSandbox,
  syncHere,
} from "@/billing/subscription";
import { usage } from "@/billing/usage";
import { withWorkspace } from "@/db/client";
import { modelOn, paymentsAre } from "@/lib/env";
import { storeOf } from "@/shop/store";
import { Shown } from "./shown";

export const metadata: Metadata = { title: "Plan" };

export default async function PlanPage() {
  const member = await pageMember("/plan");
  const known = await look(member);
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold">Plan</h1>
      {/* With real payments, what they are stands before each press. */}
      {paymentsAre() === "test" && (
        <p className="mt-2">
          This is a test. Razorpay runs in test mode, and no money moves.
        </p>
      )}
      <Suspense
        // Nothing of one workspace is carried into another.
        key={member.workspaceId}
        fallback={<Shown {...known} asked="asking" />}
      >
        <Asked member={member} known={known} />
      </Suspense>
    </div>
  );
}

/** All that the page shows, by what we have ourselves. */
async function look(member: Member) {
  const now = new Date();
  const { workspaceId } = member;
  const [plan, { used, store }, fresh] = await Promise.all([
    standing(workspaceId, now),
    withWorkspace(workspaceId, async (tx) => ({
      used: await usage(tx, now),
      store: await storeOf(tx),
    })),
    signedInLately(),
  ]);
  const who = member.guest
    ? "guest"
    : !billing.ready
      ? "off"
      : staysOnSandbox(workspaceId)
        ? "reviewer"
        : !hasRole(member.role, "admin")
          ? "member"
          : fresh
            ? "admin"
            : "stale";
  return {
    workspace: workspaceId,
    who,
    standing: plan,
    used,
    samples: store === null,
    noStore: noStoreForTeam(store),
    now,
    payments: paymentsAre(),
    model: modelOn(),
  } as const;
}

/** The same once Razorpay was asked, which takes up to 8 seconds. */
async function Asked({
  member,
  known,
}: {
  member: Member;
  known: Awaited<ReturnType<typeof look>>;
}) {
  // Nothing goes on that could have changed.
  if (!known.standing.url || !billing.ready)
    return <Shown {...known} asked="answered" />;
  const answered = await syncHere(member.workspaceId);
  return (
    <Shown {...(await look(member))} asked={answered ? "answered" : "silent"} />
  );
}
