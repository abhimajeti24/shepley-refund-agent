// What the settings that a shop saves in versions have in common.

import type { Role } from "@/auth/roles";

/** What someone is in a workspace. */
export const roleWords: Record<Role, string> = {
  viewer: "Viewer",
  approver: "Approver",
  admin: "Admin",
};

/** Each as a sentence names it. */
export const named = { limits: "limits", policy: "the policy" } as const;
/** Also the name of its page. */
export type Setting = keyof typeof named;

/** Said in place of the limits until the store is connected. */
export const CONNECT_FIRST =
  "Connect Shopify first. Limits are in your store's currency.";

/** The box that says who can change it. */
export const note = "rounded-sm border border-slate bg-paper px-4";

export const each = <K extends string, V>(
  keys: readonly K[],
  of: (key: K) => V,
) => Object.fromEntries(keys.map((key) => [key, of(key)])) as Record<K, V>;

/** What fields hold, with what is saved now wherever they still hold what was. */
export const taken = <K extends string, V>(
  held: Record<K, V>,
  was: Record<K, V>,
  is: Record<K, V>,
) =>
  each(Object.keys(is) as K[], (k) => (held[k] === was[k] ? is[k] : held[k]));
