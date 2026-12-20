import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
} from "better-auth/plugins/organization/access";

/** Least to most. Each role can do everything the one before it can. */
export const ROLES = ["viewer", "approver", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const hasRole = (actual: Role, min: Role): boolean =>
  ROLES.indexOf(actual) >= ROLES.indexOf(min);

// What each role may do to the workspace itself: only admins manage people.
export const ac = createAccessControl(defaultStatements);
export const workspaceRoles = {
  viewer: ac.newRole({ organization: [] }),
  approver: ac.newRole({ organization: [] }),
  admin: ac.newRole(adminAc.statements),
};
