import { refresh } from "next/cache";
import { headers } from "next/headers";
import { AuthError, requireMember } from "@/auth/guard";
import { currentMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { Icon } from "@/components/icons";
import { withWorkspace } from "@/db/client";
import { stopAll } from "@/flows/start";
import { stopped } from "@/shop/stop";

/**
 * Stops or resumes all runs. Bound to what the button said, so two clicks agree,
 * and to the workspace it was drawn for, which is only compared. After a sign-in
 * to another one, a press changes nothing and brings that one's page.
 */
async function setRuns(workspace: string, stop: boolean) {
  "use server";
  try {
    const member = await requireMember(await headers(), "admin");
    if (member.workspaceId === workspace) await stopAll(member, stop);
  } catch (e) {
    // Someone no longer an admin sees the notice instead, after the refresh.
    if (!(e instanceof AuthError)) throw e;
  }
  refresh();
}

/**
 * In the header of every app screen. Admins stop every action at once, and
 * resume; everyone else is told while runs are stopped. A plain form, so it
 * works before any script has loaded.
 */
export async function StopAll() {
  const member = await currentMember();
  if (!member) return null;
  const paused = await withWorkspace(member.workspaceId, stopped);
  if (!hasRole(member.role, "admin"))
    return paused ? (
      <p className="mb-2 basis-full rounded-sm bg-canary px-3 py-2 text-on-fill lg:mt-auto lg:mb-0 lg:basis-auto">
        Runs are stopped. Nothing goes out until an admin resumes them.
      </p>
    ) : null;
  return (
    <form
      action={setRuns.bind(null, member.workspaceId, !paused)}
      className="my-2 shrink-0 lg:mt-auto lg:mb-0"
    >
      <button
        type="submit"
        className={`flex min-h-11 cursor-pointer items-center gap-x-2 rounded-sm px-3 transition-colors lg:w-full ${
          paused
            ? "bg-canary font-semibold text-on-fill hover:bg-canary/85"
            : "border border-edge bg-paper hover:border-red hover:text-red"
        }`}
      >
        <Icon name="stop" className="size-5 max-sm:hidden" />
        {paused ? "Runs stopped. Resume" : "Stop all runs"}
      </button>
    </form>
  );
}
