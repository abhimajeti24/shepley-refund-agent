"use server";

import { LimitsForm, previewLimits, saveLimits } from "@/gate/limits";
import {
  type Barred,
  previewSetting,
  type Saved,
  saveSetting,
} from "../save-setting";

export type Preview = Awaited<ReturnType<typeof previewLimits>>;

/** Saves the limits as a new version, if the one they were made from is still the newest. */
export async function saveLimitsAction(
  workspace: unknown,
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  return saveSetting("limits", LimitsForm, saveLimits, {
    workspace,
    next,
    basedOn,
  });
}

/** What these limits would have meant for recent drafts. */
export async function previewLimitsAction(
  workspace: unknown,
  next: unknown,
): Promise<Preview | Barred | null> {
  return previewSetting("limits", LimitsForm, previewLimits, {
    workspace,
    next,
  });
}
