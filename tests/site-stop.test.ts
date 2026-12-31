import { exec } from "node:child_process";
import type Anthropic from "@anthropic-ai/sdk";
import { desc, eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { openCase } from "@/agent/cases";
import { story } from "@/app/(app)/cases/[id]/story";
import { type Choice, decide, factsOf, openAsk } from "@/asks/asks";
import { askMail } from "@/asks/mail";
import { askDetail } from "@/asks/queries";
import { askWords } from "@/asks/words";
import type { Member } from "@/auth/guard";
import { type Tx, withWorkspace } from "@/db/client";
import {
  asks,
  cases,
  decisions,
  executions,
  misfits,
  shopActions,
} from "@/db/schema";
import { beforeSending } from "@/flows/before-crew";
import { caseFlow } from "@/flows/case";
import { answerAsk, undo } from "@/flows/start";
import { env } from "@/lib/env";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { siteStopped } from "@/shop/site-stop";
import { copyFor } from "@/shopify/copy";
import { orderBehind } from "@/shopify/seen";
import { broken } from "./helpers/addresses";
import { bareWorkspace, owner } from "./helpers/db";
import { fails, scripted } from "./helpers/model";
import { onTeam } from "./helpers/model-server";
import { ownDatabase } from "./helpers/own-database";
import { shop as sampleShop } from "./helpers/shop";
import { orderAtShopify } from "./helpers/shopify";

// The switch is for every shop there is, and would stop the stores of the tests
// beside this one. So it gets a database of its own, set before the app reads
// where its database is.
const { own, shopify } = await vi.hoisted(async () => {
  const own = await (await import("./helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { payments } = await import("./helpers/model-server");
  Object.assign(process.env, payments);
  const { startShopify } = await import("./helpers/shopify");
  return { own, shopify: await startShopify() };
});
// A stand-in takes the client's place, so nothing here can reach the network.
const made = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    static APIUserAbortError = class extends Error {};
    static APIError = class extends Error {};
    static APIConnectionError = class extends Error {};
    messages = made().messages;
  },
}));
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  resumeHook: vi.fn(async () => {}),
}));
// Without the workflow plugin a run and its steps are plain functions. Whoever
// is asked answers with the next of these, and in the end takes the case over.
let answers: ((askId: string) => Promise<unknown>)[] = [];
vi.mock("workflow", async (real) => ({
  ...(await real<typeof import("workflow")>()),
  sleep: async () => {},
  getStepMetadata: () => ({ attempt: 1 }),
  createHook: ({ token }: { token: string }) => ({
    getConflict: async () => null,
    dispose: () => {},
    // biome-ignore lint/suspicious/noThenProperty: a hook is awaited
    then: (done: (value: unknown) => void, failed: (e: unknown) => void) =>
      (token.startsWith("ask:")
        ? (answers.shift() ?? takeOver)(token.slice("ask:".length))
        : new Promise(() => {})
      ).then(done, failed),
  }),
}));
let who: Member;
const takeOver = (askId: string) =>
  answerAsk(who, askId, { choice: "take_over" });

const stop = () =>
  owner.query(
    "insert into site_stop (stopped_at) values (now()) on conflict do nothing",
  );
const goOn = () => owner.query("delete from site_stop");
afterEach(async () => {
  await goOn();
  answers = [];
  env.LIVE_MODEL = "off";
  vi.unstubAllEnvs();
  made.mockReset();
});
afterAll(async () => {
  shopify.close();
  await owner.end();
  await own.drop();
});

const reply: Proposal = {
  action: "reply_only",
  orderNumber: 1007,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};
const refund: Proposal = {
  action: "refund",
  orderNumber: 1007,
  lines: [{ lineId: "100702", quantity: 1 }],
  amountCents: 2333,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const inSample = {
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
};

function working(workspaceId: string, caseId: string, member: Member) {
  who = member;
  const within = <T>(work: (tx: Tx) => Promise<T>) =>
    withWorkspace(workspaceId, work);
  return {
    workspaceId,
    caseId,
    in: within,
    /** Puts a question about this proposal, as the run does. */
    ask: (p: Proposal) =>
      within(async (tx) => {
        const { id: proposalId, hash } = await saveProposal(
          tx,
          caseId,
          p,
          "crew",
        );
        const { id } = await openAsk(tx, {
          caseId,
          proposalId,
          rule: "real_shop",
          question: "Go ahead?",
          found: [],
          wouldDo: "",
          restsOn: await orderBehind(tx, caseId, proposalId),
        });
        const approve = { choice: "approve", proposalHash: hash } as const;
        return { id, proposalId, hash, approve };
      }),
    answer: (askId: string, c: Choice) => answerAsk(member, askId, c),
    /** Without the look at Shopify that comes first. */
    decide: (askId: string, c: Choice) =>
      within((tx) => decide(tx, member, askId, c)),
    look: () =>
      within(async (tx) => {
        const [c] = await tx
          .select({ state: cases.state, reply: cases.reply })
          .from(cases)
          .where(eq(cases.id, caseId));
        return {
          ...c,
          decided: await tx.$count(decisions),
          claimed: (
            await tx.select({ state: executions.state }).from(executions)
          ).map((e) => e.state),
          actions: await tx.$count(shopActions),
        };
      }),
  };
}
/** A connected store with one order, and a ticket of who placed it. */
async function store(replay?: Anthropic.Message[]) {
  const made = await shopify.ready();
  made.it.orders = [orderAtShopify()];
  const caseId = await withWorkspace(made.workspaceId, async (tx) => {
    const id = await openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    });
    if (replay) await tx.update(cases).set({ replay: { turns: replay } });
    return id;
  });
  await copyFor(made.workspaceId, caseId);
  made.it.calls = [];
  return {
    ...made,
    ...working(made.workspaceId, caseId, made.admin),
  };
}
async function sample() {
  const ws = await sampleShop();
  return working(ws, "case1", {
    workspaceId: ws,
    userId: "someone",
    role: "admin",
  });
}
type Shop = Pick<Awaited<ReturnType<typeof store>>, "workspaceId">;
const send = (
  s: Shop,
  { id, proposalId }: { id: string | null; proposalId: string },
) => execute(s.workspaceId, proposalId, undefined, id);

const STOPPED = {
  ok: false,
  why: "refused",
  problem:
    "Shepley is stopped for all shops right now, so nothing was decided. Try again later.",
};

describe("who may touch the switch", () => {
  const refusal = async (url: string | undefined, statement: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(statement);
      return "nothing was refused";
    } catch (e) {
      return (e as Error).message;
    } finally {
      await client.end();
    }
  };
  const denied = "permission denied for table site_stop";
  const writes = [
    "insert into site_stop (stopped_at) values (now())",
    "update site_stop set stopped_at = now()",
    "delete from site_stop",
    "truncate site_stop",
  ];

  test("the app reads it, in any workspace or none, and cannot write it", async () => {
    const ws = await bareWorkspace();
    const seen = () => withWorkspace(ws, siteStopped);
    expect(await seen()).toBe(false);
    await stop();
    expect(await seen()).toBe(true);
    const { DATABASE_URL } = process.env;
    for (const statement of writes)
      expect(await refusal(DATABASE_URL, statement), statement).toBe(denied);
    expect(await seen()).toBe(true);
    // Without a workspace a table of a shop shows nothing. This one does.
    expect(
      await refusal(DATABASE_URL, "select 1 / count(*) from site_stop"),
    ).toBe("nothing was refused");
  });

  // Until 7d it had no right at all. Now it books every call to a model, and
  // looks at the stop in the same transaction.
  test("the sign-in role reads it, and cannot write it", async () => {
    const { AUTH_DATABASE_URL } = process.env;
    await stop();
    for (const statement of writes)
      expect(await refusal(AUTH_DATABASE_URL, statement), statement).toBe(
        denied,
      );
    // It would divide by nothing if the row were hidden.
    expect(
      await refusal(AUTH_DATABASE_URL, "select 1 / count(*) from site_stop"),
    ).toBe("nothing was refused");
  });

  test("there is one row at most", async () => {
    await stop();
    for (const one of ["true", "false"])
      await expect(
        owner.query(`insert into site_stop values (${one}, now())`),
      ).rejects.toThrow(/site_stop/);
  });

  test("an owner of the tables who may not pass over row security still can", async () => {
    const weak = await ownDatabase({ weakOwner: true });
    const client = new pg.Client({
      connectionString: weak.urls.DATABASE_URL_OWNER,
    });
    try {
      await client.connect();
      await client.query(`set role ${weak.role}`);
      const count = async (statement: string) =>
        (await client.query(statement)).rowCount;
      expect(await count(writes[0])).toBe(1);
      expect(await count("select from site_stop")).toBe(1);
      expect(await count("delete from site_stop")).toBe(1);
    } finally {
      await client.end();
      await weak.drop();
    }
  }, 60_000);
});

describe("in a store, while the site is stopped", () => {
  test("the executor claims nothing that a person approved, and goes on after", async () => {
    const s = await store();
    const drafted = await s.ask(reply);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    await stop();
    const before = await s.look();
    expect(before.claimed).toEqual([]);
    expect(await send(s, drafted)).toBe("stopped");
    expect(await s.look()).toEqual(before);
    await goOn();
    expect(await send(s, drafted)).toBe("done");
    expect(await s.look()).toMatchObject({
      state: "closed",
      claimed: ["done"],
    });
  });

  test("it says so of what nobody approved too, and stores nothing", async () => {
    const s = await store();
    await stop();
    for (const p of [reply, refund]) {
      const { proposalId } = await s.ask(p);
      expect(await send(s, { id: null, proposalId })).toBe("stopped");
    }
    expect(await s.look()).toMatchObject({ claimed: [], actions: 0 });
  });

  test("what is over stays as it ended", async () => {
    const s = await store();
    const drafted = await s.ask(reply);
    await s.answer(drafted.id, drafted.approve);
    expect(await send(s, drafted)).toBe("done");
    const t = await store();
    const taken = await t.ask(reply);
    await t.answer(taken.id, taken.approve);
    expect(await undo(who, taken.id)).toBe("undone");
    await stop();
    // A step that is only run again, as after a crash.
    expect(await send(s, drafted)).toBe("done");
    expect(await send(t, taken)).toBe("undone");
  });

  test.each([
    // Approved again after it was held back.
    "refused",
    "undone",
    // Its run died after the claim, before anything was sent.
    "pending",
  ] as const)("one that is %s waits as it is", async (state) => {
    const s = await store();
    const drafted = await s.ask(reply);
    await s.in((tx) =>
      tx.insert(executions).values({
        workspaceId: s.workspaceId,
        id: "exe1",
        proposalId: drafted.proposalId,
        state,
      }),
    );
    await s.answer(drafted.id, drafted.approve);
    await stop();
    expect(await send(s, drafted)).toBe("stopped");
    expect((await s.look()).claimed).toEqual([state]);
    await goOn();
    expect(await send(s, drafted)).toBe("done");
  });

  test("Shopify is not asked before it either, and a stop by the person counts first", async () => {
    const s = await store();
    const drafted = await s.ask(reply);
    await s.answer(drafted.id, drafted.approve);
    await owner.query(
      "update shop_customers set copied_at = copied_at - interval '61 seconds' where workspace_id = $1",
      [s.workspaceId],
    );
    s.it.calls = [];
    s.it.next = [503];
    await stop();
    const before = () =>
      beforeSending(s.workspaceId, drafted.proposalId, drafted.id, false);
    expect(await before()).toBe("stopped");
    expect(await undo(who, drafted.id)).toBe("undone");
    expect(await before()).toBeNull();
    expect(s.it.calls).toEqual([]);
  });

  test.each([
    ["a reply", reply],
    ["a refund", refund],
  ])("nobody can approve or change %s, and Shopify is not asked", async (_, p) => {
    const s = await store();
    const drafted = await s.ask(p);
    s.it.next = [503];
    await stop();
    const facts = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    const answers: Choice[] = [
      drafted.approve,
      // Not worth a word now that it was not the newest draft.
      { choice: "approve", proposalHash: "old" },
      ...[reply, refund].map((proposal) => ({
        choice: "change" as const,
        proposal: { ...proposal, reply: "My own words." },
        seenHash: drafted.hash,
        facts,
      })),
    ];
    for (const c of answers) {
      expect(await s.answer(drafted.id, c)).toEqual(STOPPED);
      expect(await s.decide(drafted.id, c)).toEqual(STOPPED);
    }
    expect(s.it.calls).toEqual([]);
    expect(await s.look()).toMatchObject({ state: "waiting", decided: 0 });
    if (p !== reply) return;
    s.it.next = [];
    await goOn();
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
  });

  test.each<Choice>([
    { choice: "decline", reason: "Not this." },
    { choice: "take_over" },
  ])("a person can still $choice", async (c) => {
    const s = await store();
    const { id } = await s.ask(reply);
    await stop();
    expect(await s.answer(id, c)).toEqual({ ok: true });
  });
});

describe("a sample shop, while the site is stopped", () => {
  test.each([
    ["what a person approved goes out", true],
    ["so does what the gate let through", false],
  ])("%s", async (_, asked) => {
    const s = await sample();
    const p = { ...refund, ...inSample };
    await stop();
    const facts = await s.in((tx) => factsOf(tx, s.caseId, 10001));
    if (asked) {
      const drafted = await s.ask(p);
      expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
      expect(await send(s, drafted)).toBe("done");
    } else {
      const { id } = await s.in((tx) => saveProposal(tx, s.caseId, p, "crew"));
      expect(await execute(s.workspaceId, id, undefined, null, facts)).toBe(
        "done",
      );
    }
    expect(await s.look()).toMatchObject({ state: "closed", actions: 1 });
  });

  test("a person can send something else instead", async () => {
    const s = await sample();
    const drafted = await s.ask({ ...reply, orderNumber: 10001 });
    await stop();
    expect(
      await s.answer(drafted.id, {
        choice: "change",
        proposal: { ...refund, ...inSample },
        seenHash: drafted.hash,
      }),
    ).toEqual({ ok: true });
  });
});

describe("a run, while the site is stopped", () => {
  const newest = (s: Pick<ReturnType<typeof working>, "in">) =>
    s.in(async (tx) => {
      const [ask] = await tx
        .select()
        .from(asks)
        .orderBy(desc(asks.createdAt))
        .limit(1);
      return ask;
    });
  const live = () => {
    env.LIVE_MODEL = "on";
    vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
    const client = scripted(fails(new Error("the stand-in is down")));
    made.mockReturnValue(client);
  };
  const paying = async () => {
    const s = await store();
    await onTeam(s.workspaceId);
    return s;
  };

  test("no model is asked in a store, and a person has the case", async () => {
    live();
    const s = await paying();
    await stop();
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    expect(made).not.toHaveBeenCalled();
    expect(await newest(s)).toMatchObject({
      rule: "ai_stopped",
      question:
        "Shepley's AI was stopped when this case needed it, so this one is yours.",
      proposalId: null,
    });
    // The switch alone made the difference.
    await goOn();
    const t = await paying();
    expect(await caseFlow(t.workspaceId, t.caseId)).toBe("taken_over");
    expect(made).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["off", () => {}],
    ["on", live],
  ])("a sample shop has no model anyway and says that, with the switch %s", async (_, turned) => {
    turned();
    const s = await sample();
    await stop();
    await caseFlow(s.workspaceId, s.caseId);
    expect(await newest(s)).toMatchObject({
      rule: "model_unavailable",
      question: "No model is connected here, so this one is yours.",
    });
    expect(made).not.toHaveBeenCalled();
  });

  test("why is said in words that hold during the stop and after it, on the page, in the mail and in the history", async () => {
    live();
    const s = await store();
    await stop();
    await caseFlow(s.workspaceId, s.caseId);
    const { id, rule } = await newest(s);
    const [detail, told] = await s.in(async (tx) => [
      await askDetail(tx, id),
      await story(tx, s.caseId, who),
    ]);
    expect(detail && askWords(detail).why).toEqual([
      "My AI was stopped when I needed it for this case.",
    ]);
    expect(askMail({ id, rule }, null, "first").text).toContain(
      "Why: Shepley's AI was stopped when this case needed it.",
    );
    const asked = told?.entries.map((e) => e.text) ?? [];
    expect(asked).toContain("Asked: Shepley's AI was stopped");
    // The sample shop's words, which are for where there is none.
    expect(JSON.stringify([detail, asked])).not.toMatch(/model is connected/);
  });

  test("a recording plays", async () => {
    live();
    // One with nothing on it: it was played to its end, and no model was asked.
    const s = await store([]);
    await stop();
    await caseFlow(s.workspaceId, s.caseId);
    expect(await newest(s)).toMatchObject({ rule: "recording_over" });
    expect(made).not.toHaveBeenCalled();
  });

  test("an order that nothing here can work on is still the reason", async () => {
    live();
    const s = await store();
    s.it.orders = [Object.assign(orderAtShopify(), { edited: true })];
    await stop();
    await caseFlow(s.workspaceId, s.caseId);
    expect(await newest(s)).toMatchObject({ rule: "does_not_fit" });
    expect(await s.in((tx) => tx.$count(misfits))).toBe(1);
  });
});

/** Types this in a terminal, with this database. */
const typed = (command: string, address = own.urls.DATABASE_URL_OWNER) =>
  new Promise<{ code: number; said: string[] }>((done) => {
    exec(
      command,
      { env: { ...process.env, DATABASE_URL_OWNER: address } },
      (e, out, err) => {
        // pnpm says first what it runs.
        const lines = (out + err).split(/\r?\n/);
        const said = lines.filter((l) => l && !/^>|ELIFECYCLE/.test(l));
        done({ code: e?.code ?? 0, said });
      },
    );
  });

describe("pnpm stop", () => {
  const { hostname, pathname, password } = new URL(own.urls.DATABASE_URL_OWNER);
  const database = `Database: ${pathname.slice(1)} on ${hostname}`;
  const since = expect.stringMatching(
    /^Stopped since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\.$/,
  );
  const rows = async () =>
    (await owner.query("select stopped_at from site_stop")).rows;

  test("on, off and which, twice each, exactly as it is typed", async () => {
    const said = async (command: string) => {
      const { code, said } = await typed(command);
      expect(code, said.join("\n")).toBe(0);
      expect(said.join("\n")).not.toContain(password);
      // The database is named before anything is changed.
      expect(said[0]).toBe(database);
      return said.slice(1);
    };
    expect(await said("pnpm stop --status")).toEqual(["Not stopped."]);
    expect(await said("pnpm stop")).toEqual([
      "Stopped. Shops with a store of their own send nothing and approve nothing, and no case goes to a model.",
    ]);
    const [first] = await rows();
    expect(await said("pnpm stop")).toEqual(["It was stopped already.", since]);
    // The first time stays.
    expect(await rows()).toEqual([first]);
    expect(await said("pnpm stop --status")).toEqual([since]);
    expect(await said("pnpm stop --off")).toEqual(["Going on again."]);
    expect(await rows()).toEqual([]);
    expect(await said("pnpm stop --off")).toEqual(["It was not stopped."]);
  }, 60_000);

  test("what it does not know changes nothing", async () => {
    for (const words of ["off", "--of", "--off --status", "-- --off"]) {
      const { code, said } = await typed(`pnpm stop ${words}`);
      expect(code, words).toBe(1);
      expect(said, words).toEqual([expect.stringMatching(/^stop: .+/)]);
      expect(await rows(), words).toEqual([]);
    }
  }, 60_000);

  test("it says nothing of an address it cannot use", async () => {
    const refused = {
      code: 1,
      said: [
        "stop: DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
      ],
    };
    const { scripts } = (await import("../package.json")).default;
    await Promise.all(
      broken.map(async (address) =>
        expect(await typed(scripts.stop, address)).toEqual(refused),
      ),
    );
  }, 60_000);

  test("it says why it got no connection, without the password", async () => {
    const { code, said } = await typed(
      "pnpm stop",
      "postgresql://u:MADEUP@h.invalid/db",
    );
    expect(said).toEqual([
      expect.stringMatching(/^stop: getaddrinfo \w+ h\.invalid$/),
    ]);
    expect(code).toBe(1);
  });
});
