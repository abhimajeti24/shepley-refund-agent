"use server";

import { PolicyForm, savePolicy, whatStops } from "@/shop/policy-save";
import {
  type Barred,
  previewSetting,
  type Saved,
  saveSetting,
} from "../save-setting";

export type Stops = Awaited<ReturnType<typeof whatStops>>;

/** Saves the policy as a new version, if the one it was made from is still the newest. */
export async function savePolicyAction(
  workspace: unknown,
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  return saveSetting("policy", PolicyForm, savePolicy, {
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
  return previewSetting("policy", PolicyForm, whatStops, { workspace, next });
}
