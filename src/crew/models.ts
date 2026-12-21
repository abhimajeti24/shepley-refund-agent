import type { ModelId } from "@/agent/cost";

export type Role =
  | "intake"
  | "supervisor"
  | "records"
  | "policy"
  | "resolver"
  | "checker";

/** Haiku reads and gathers; Sonnet decides, drafts and checks. */
export const crewModels: Record<Role, ModelId> = {
  intake: "claude-haiku-5-5",
  supervisor: "claude-sonnet-5-5",
  records: "claude-haiku-5-5",
  policy: "claude-haiku-5-5",
  resolver: "claude-sonnet-5-5",
  checker: "claude-sonnet-5-5",
};
export const EFFORT = "medium";
export const MAX_TOKENS = 8000;
