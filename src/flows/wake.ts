import { resumeHook } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";

/** A run that already moved on has nothing to wake. */
export async function wake(token: string) {
  try {
    await resumeHook(token, {});
  } catch (e) {
    if (!HookNotFoundError.is(e)) throw e;
  }
}
