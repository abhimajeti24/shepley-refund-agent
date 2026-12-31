import { env } from "@/lib/env";

/** What a token of an app is made for: the one address that takes it. */
export const MCP = `${new URL(env.BETTER_AUTH_URL).origin}/mcp`;

/** Read what the workspace's own pages show. */
export const READ = "shepley:read";
/** Start a sample case, in a sample shop. */
export const SAMPLES = "shepley:samples";
