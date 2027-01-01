import { env } from "@/lib/env";

/** What a token of an app is made for: the one address that takes it. */
export const MCP = `${new URL(env.BETTER_AUTH_URL).origin}/mcp`;

/** Read what the workspace's own pages show. */
export const READ = "shepley:read";
/** Start a sample case, in a sample shop. */
export const SAMPLES = "shepley:samples";

const words: [scope: string, does: string][] = [
  [
    READ,
    "Read what waits for an answer, the cases, the policy with its limits and the saved answers",
  ],
  [SAMPLES, "Start a sample case, only in a sample shop"],
  ["offline_access", "Stay connected after you sign out"],
];
/** What these let an app do, for the person who is asked or who looks it up. */
export const canDo = (scopes: string[]) =>
  words.flatMap(([scope, does]) => (scopes.includes(scope) ? [does] : []));
