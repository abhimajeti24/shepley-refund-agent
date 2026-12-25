import type Anthropic from "@anthropic-ai/sdk";
import { eq } from "drizzle-orm";
import { afterEach, expect, test, vi } from "vitest";
import { decide } from "@/asks/asks";
import { withWorkspace } from "@/db/client";
import { asks, cases } from "@/db/schema";
import { caseFlow } from "@/flows/case";
import { env } from "@/lib/env";
import { fails, scripted } from "./helpers/model";
import { shop } from "./helpers/shop";

// A stand-in takes the client's place, so nothing here can reach the network.
const made = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    static APIUserAbortError = class extends Error {};
    messages = made().messages;
  },
}));

// Without the workflow plugin a run and its steps are plain functions. Whoever
// is asked takes the case over, which ends the run.
vi.mock("workflow", () => ({
  sleep: async () => {},
  getStepMetadata: () => ({ attempt: 1 }),
  createHook: ({ token }: { token: string }) => ({
    getConflict: async () => null,
    dispose: () => {},
    // biome-ignore lint/suspicious/noThenProperty: a hook is awaited
    then: (done: (value: unknown) => void, failed: (e: unknown) => void) =>
      takeOver(token.slice("ask:".length)).then(done, failed),
  }),
}));
let ws = "";
const takeOver = (askId: string) =>
  withWorkspace(ws, (tx) =>
    decide(tx, { userId: "u1", workspaceId: ws, role: "approver" }, askId, {
      choice: "take_over",
    }),
  );

afterEach(() => {
  env.LIVE_MODEL = "off";
  vi.unstubAllEnvs();
  made.mockReset();
});

/** Runs case1 to its end, and gives the rule of its one ask. */
async function run(replay?: Anthropic.Message[]) {
  ws = await shop();
  if (replay)
    await withWorkspace(ws, (tx) =>
      tx
        .update(cases)
        .set({ replay: { turns: replay } })
        .where(eq(cases.id, "case1")),
    );
  expect(await caseFlow(ws, "case1")).toBe("taken_over");
  const asked = await withWorkspace(ws, (tx) => tx.select().from(asks));
  expect(asked).toHaveLength(1);
  return asked[0].rule;
}
const down = () => scripted(fails(new Error("the stand-in is down")));

test("tests start with the switch off, whatever .env.local says", () =>
  expect(env.LIVE_MODEL).toBe("off"));

test.each([
  ["a key alone", "off", "made-up"],
  ["the switch alone", "on", ""],
  ["neither", "off", ""],
] as const)("%s makes no client: a person is asked", async (_, live, key) => {
  env.LIVE_MODEL = live;
  vi.stubEnv("ANTHROPIC_API_KEY", key);
  expect(await run()).toBe("model_unavailable");
  expect(made).not.toHaveBeenCalled();
});

test("the switch and a key: the model is asked", async () => {
  env.LIVE_MODEL = "on";
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  const client = down();
  made.mockReturnValue(client);
  expect(await run()).toBe("broken");
  expect(made).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(client.requests)).toContain("Please help.");
});

test("a recording never makes a client, whatever the switch says", async () => {
  env.LIVE_MODEL = "on";
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  expect(await run([])).toBe("recording_over");
  expect(made).not.toHaveBeenCalled();
});
