"use server";

import { refresh } from "next/cache";
import { withWorkspace } from "@/db/client";
import { logError } from "@/lib/log";
import {
  confirmPolicy,
  PolicyForm,
  savePolicy,
  whatStops,
} from "@/shop/policy-save";
import {
  admin,
  type Barred,
  previewSetting,
  type Saved,
  saveSetting,
} from "../save-setting";

const formOf = async () => PolicyForm;
export type Stops = Awaited<ReturnType<typeof whatStops>>;

/** Saves the policy as a new version, if the one it was made from is still the newest. */
export async function savePolicyAction(
  workspace: unknown,
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  return saveSetting("policy", formOf, savePolicy, {
    workspace,
    next,
    basedOn,
  });
}

/** Which saved answers this policy would stop. */
export async function whatStopsAction(
  workspace: unknown,
  next: unknown,
): Promise<Stops | Barred | null> {
  return previewSetting("policy", formOf, whatStops, { workspace, next });
}

/** An admin says that the version they read is their store's policy. */
export async function confirmPolicyAction(
  workspace: unknown,
  version: unknown,
): Promise<Awaited<ReturnType<typeof confirmPolicy>> | Barred | "failed"> {
  const member = await admin(workspace);
  if (typeof member === "string") return member;
  try {
    const result = await withWorkspace(member.workspaceId, (tx) =>
      confirmPolicy(tx, member, Number(version)),
    );
    // Both times the page shows something else than what holds now.
    refresh();
    return result;
  } catch (e) {
    logError("confirm the policy", e);
    return "failed";
  }
}
