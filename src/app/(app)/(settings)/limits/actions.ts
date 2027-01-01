"use server";

import type { Tx } from "@/db/client";
import { LimitsForm, previewLimits, saveLimits } from "@/gate/limits";
import { CONNECT_FIRST } from "@/lib/changes";
import { currencyIn, storeOf } from "@/shop/store";
import {
  type Barred,
  previewSetting,
  type Saved,
  saveSetting,
} from "../save-setting";

export type Preview = Awaited<ReturnType<typeof previewLimits>>;

/** The most of each amount depends on what the shop sells in. */
async function formOf(tx: Tx) {
  const store = await storeOf(tx);
  if (store && !store.currency) return CONNECT_FIRST;
  return LimitsForm(currencyIn(store));
}

/** Saves the limits as a new version, if the one they were made from is still the newest. */
export async function saveLimitsAction(
  workspace: unknown,
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  return saveSetting("limits", formOf, saveLimits, {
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
  return previewSetting("limits", formOf, previewLimits, {
    workspace,
    next,
  });
}
