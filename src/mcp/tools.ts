import { z } from "zod";
import type { Member } from "@/auth/guard";
import { MCP } from "@/connect/scopes";
import { withWorkspace } from "@/db/client";
import { newestLimits, startingLimits } from "@/gate/limits";
import { CONNECT_FIRST, limitWords } from "@/lib/changes";
import { newestBook } from "@/shop/book";
import { builtIn } from "@/shop/policy";
import { currencyIn, storeOf } from "@/shop/store";

// What a connected app can ask for. Every tool reads, and none approves, declines
// or changes anything.

export type Tool = {
  title: string;
  /** For the model of the app, which picks a tool by it. */
  description: string;
  input: z.ZodObject;
  /** What is not named in here does not leave the server. */
  output: z.ZodObject;
  run(member: Member, input: unknown): Promise<Record<string, unknown>>;
};

/** An address of a page, for the person to open. */
const page = (path: string) => new URL(path, MCP).href;

const getPolicy: Tool = {
  title: "Policy and limits",
  description:
    "Reads the shop's policy and its limits: what Shepley may do alone, and above which amounts a person decides. Changes nothing.",
  input: z.object({}),
  output: z.object({
    policy_version: z
      .number()
      .describe("Cases name the version they ran under"),
    policy: z.string().describe("The whole policy, with numbered clauses"),
    policy_confirmed: z
      .boolean()
      .optional()
      .describe(
        "Whether an admin has confirmed the policy. Left out in a sample shop, which needs no yes",
      ),
    policy_page: z.url(),
    limits: z.array(
      z.object({
        name: z.string(),
        value: z.string().describe("What Shepley may do without a person"),
        note: z.string().optional(),
      }),
    ),
    limits_note: z
      .string()
      .optional()
      .describe("Why there is no list of limits yet"),
    limits_page: z.url(),
  }),
  run: (member) =>
    withWorkspace(member.workspaceId, async (tx) => {
      const { policyVersion, policy } = await newestBook(tx);
      const store = await storeOf(tx);
      const currency = currencyIn(store);
      const { version, limits } = await newestLimits(tx);
      const now =
        version === builtIn.limitsVersion ? startingLimits(currency) : limits;
      return {
        policy_version: policyVersion,
        policy,
        ...(store && { policy_confirmed: store.policyConfirmedAt !== null }),
        policy_page: page("/policy"),
        // As on the page: no limits before the store's currency is known.
        ...(store && !store.currency
          ? { limits: [], limits_note: CONNECT_FIRST }
          : { limits: limitWords(now, currency) }),
        limits_page: page("/limits"),
      };
    }),
};

export const tools: Record<string, Tool> = { get_policy: getPolicy };
