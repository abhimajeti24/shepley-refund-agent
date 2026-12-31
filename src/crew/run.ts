import Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { readCase } from "@/agent/cases";
import { costMicros, type ModelId, worstTurnMicros } from "@/agent/cost";
import {
  answerTo,
  type GaveUp,
  type ModelClient,
  type RunResult,
  tokensOf,
  unusable,
} from "@/agent/run";
import type { EarlierAction } from "@/agent/tools";
import { type Tx, withWorkspace } from "@/db/client";
import { caseEvents, cases } from "@/db/schema";
import { moneyInText } from "@/lib/format";
import { candidates, type Shown } from "@/memory/answers";
import type { Kind } from "@/memory/questions";
import { checkProposal, saveProposal } from "@/shop/actions";
import { bookOf } from "@/shop/book";
import type { Book } from "@/shop/policy";
import type { Currency } from "@/shop/store";
import type { CrewTurn } from "./call";
import type { Finding, IntakeForm, WorkerResult } from "./forms";
import {
  type Heard,
  type Journal,
  openJournal,
  RecordMismatch,
  SentBack,
  type SinceAsked,
} from "./journal";
import { crewModels, EFFORT, MAX_TOKENS } from "./models";
import { noted, SAVED_ANSWERS } from "./noted";
import { promptsFor, supervisorInputs, supervisorTools } from "./prompts";
import {
  ANSWER,
  check,
  crewVersion,
  intake,
  policy,
  records,
  resolve,
} from "./workers";

/** What the crew found that the gate needs. Code writes it on the run's outcome. */
export type CrewSignals = {
  /** The passage Intake flagged as steering. */
  steering: string | null;
  /** Blocking "fact" unknowns from each worker's latest result this round. */
  blocking: string[];
  /** What Intake understood. Null when nobody could read the message. */
  form: Pick<IntakeForm, "intent" | "orderNumbers"> | null;
  /** Judgement questions the crew left open, one of each kind: the draft's own, then Policy's. */
  open: { kind: Kind; what: string }[];
  /** Ids of the saved answers the draft rests on. */
  answers: string[];
  /** The problem, when the Checker disagreed twice. */
  checker: string | null;
  /** True when Intake gave up, so nobody looked for steering. */
  unread?: boolean;
};

// The single agent's caps, for every role together.
const MAX_TURNS = 12;
const MAX_TOOL_CALLS = 25;
const MAX_COST_MICROS = 600_000;
const MAX_MS = 180_000;
const REMINDER = "Finish with draft or ask_person.";
const STUCK = "I couldn't finish this one. What should happen?";
export const CANNOT_READ = "I couldn't read this message.";
const CACHE = { type: "ephemeral" } as const;
const model = crewModels.supervisor;
/** Every Supervisor request is this and the conversation so far. */
const askingUnder = (
  book: Book,
): Omit<Anthropic.MessageCreateParamsNonStreaming, "messages"> => ({
  model,
  max_tokens: MAX_TOKENS,
  // One breakpoint after the prompt, and one that moves with the conversation.
  system: [
    {
      type: "text",
      text: promptsFor(book).supervisor,
      cache_control: CACHE,
    },
  ],
  cache_control: CACHE,
  tools: supervisorTools,
  tool_choice: { type: "auto", disable_parallel_tool_use: true },
  output_config: { effort: EFFORT },
});

const mayHaveChanged = (order: number) =>
  `Order ${order} may have changed since you read it. Read it again before you draft.`;
/** What code says of an order, among what the workers found. */
const ours = (claim: string, order: number): Finding => ({
  claim,
  sourceId: String(order),
  quote: null,
});

/**
 * What a recorded reading of an order says was given back after the customer
 * wrote. No worker can see that from the days alone, and then asks for it twice.
 * Credit and what was sent again are known from the word of staff only, and that
 * can come long after they did it.
 */
function givenSince(content: string, order: number, currency: Currency) {
  const { earlierActions } = JSON.parse(content) as {
    earlierActions?: EarlierAction[];
  };
  const since = (earlierActions ?? []).filter((a) => a.afterMessage);
  const sum = (kind: EarlierAction["kind"]) =>
    since.reduce((n, a) => n + (a.kind === kind ? (a.amountCents ?? 0) : 0), 0);
  const refunded = sum("refund");
  const credit = sum("store_credit");
  const words = [
    ...(credit
      ? [
          `${moneyInText(credit, currency)} of store credit for order ${order} was given`,
        ]
      : []),
    ...since
      .flatMap((a) => a.items ?? [])
      .map((item) => `${item} of order ${order} was replaced`),
  ];
  return [
    ...(refunded
      ? [
          `${moneyInText(refunded, currency)} of order ${order} was refunded after the customer wrote`,
        ]
      : []),
    ...words.map(
      (what) =>
        `After the customer wrote, a person at the shop said that ${what}`,
    ),
  ].map((what) =>
    ours(`${what}, so it can be what this message asked for.`, order),
  );
}

/** What the workers get when Intake could not read the message. */
const unread: IntakeForm = {
  intent: "other",
  orderNumbers: [],
  claims: [],
  requestedOutcome: "unclear",
  steering: { flagged: false, passage: null },
};

/** Stops the round where it is, and a person gets the case. */
class Stop extends Error {
  constructor(
    readonly why: GaveUp,
    readonly question = STUCK,
  ) {
    super(why);
  }
}

type Inputs = {
  [K in keyof typeof supervisorInputs]: z.infer<(typeof supervisorInputs)[K]>;
};
/** What a draft rests on before there is one. */
const nothing: Pick<Inputs["draft"], "open" | "answers"> = {
  open: null,
  answers: [],
};
type Said = {
  content: string;
  isError: boolean;
  /**
   * What code adds to a report of Records, as JSON. The Supervisor reads it among
   * the findings. It stands apart, as it is written for the crew and can be older
   * than a question: what a person reads of refunds comes from the rows, see
   * `withRefunds` in src/flows/case.ts. And it is text, since the database would
   * sort its keys.
   */
  ours?: string;
};
/** A tool's result as the Supervisor reads it. */
const inFull = ({ content, isError, ours }: Said) => {
  if (!ours) return { content, isError };
  const report = JSON.parse(content) as WorkerResult;
  const findings = [...report.findings, ...JSON.parse(ours)];
  return { content: JSON.stringify({ ...report, findings }), isError };
};
/** One of Records' reads, as recorded. */
type OrderRead = {
  name: string;
  input: { orderNumber: number };
  content: string;
  isError: boolean;
};
type Ended = {
  state: "working" | "waiting";
  gaveUp: GaveUp | null;
  proposalId: string | null;
};
/** A round that ended gives the run's result, or the answer of a person who sent it back. */
type RoundEnd = RunResult | Heard;

/**
 * Works one case with the crew until a draft is saved or a person has it.
 * Code runs Intake, then the Supervisor delegates to the workers. Every draft
 * passes the shop's own checks and then the Checker before it is saved;
 * carrying it out is the gate's and the executor's job.
 * Every call goes through the journal, so a rerun gets the recorded ones back,
 * sends the same requests and pays only for the rest. A finished run gives
 * its outcome again, and a person's "no, because" carries the Supervisor's
 * conversation on.
 * Throws when something broke, such as the API, or the caller's signal ended
 * it. The case then stays working.
 */
export async function runCrew(opts: {
  workspaceId: string;
  caseId: string;
  now: Date;
  client: ModelClient;
  signal?: AbortSignal;
  /** Looks what changed on a draft's order since a person was asked about it. */
  sinceAsked?: SinceAsked;
}): Promise<RunResult> {
  const { workspaceId, caseId, now, client } = opts;
  const limit = AbortSignal.timeout(MAX_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, limit]) : limit;

  const { ticket, book } = await withWorkspace(workspaceId, async (tx) => {
    const ticket = await readCase(tx, caseId);
    // Nobody has worked it yet, though a person can have sent it back already.
    if (ticket.events.every((e) => e.kind === "decision"))
      await tx
        .update(cases)
        .set({ agentVersion: crewVersion })
        .where(eq(cases.id, caseId));
    // A case's versions never change, so a rerun gets the same book. Only a
    // store's name can, when it is connected again: calls to come then say it.
    return { ticket, book: await bookOf(tx, caseId) };
  });
  const j = await openJournal(workspaceId, caseId, opts.sinceAsked);
  const result = {
    turns: 0,
    toolCalls: 0,
    refusedProposals: 0,
    agentVersion: crewVersion,
  };
  const over = j.finished();
  // ponytail: a finished run is not replayed, so it reports no counts, only what the case cost.
  if (over)
    return {
      ...over,
      ...result,
      costMicros: ticket.events.reduce((n, e) => n + e.costMicros, 0),
    };
  if (ticket.state !== "working")
    throw new Error(`This case is ${ticket.state}, so it cannot run`);

  // The budget starts again each time a person sends the case back.
  let spentBefore = 0;
  const afford = (m: ModelId, promptTokens: number) => {
    const worst = worstTurnMicros(m, promptTokens, MAX_TOKENS);
    if (j.spentMicros() - spentBefore + worst > MAX_COST_MICROS)
      throw new Stop("cost_cap");
  };
  const toolCall = () => {
    if (result.toolCalls >= MAX_TOOL_CALLS) throw new Stop("tool_cap");
    result.toolCalls++;
  };
  const ordersRead = new Set<number>();
  // All that code says of each order, the newest last. It holds until Records
  // reads the order again: then what that reading shows takes the place of it.
  const byCode = new Map<number, Finding[]>();
  const withOurs = (list: Finding[]) => [
    ...list,
    ...[...byCode.values()].flat(),
  ];
  const sure = (n: number) =>
    (byCode.get(n) ?? []).filter((f) => f.claim !== mayHaveChanged(n));
  // The orders that Records read since it was last asked.
  const justRead = new Set<number>();
  // The workers' calls pass the caps here, replayed or not, so a rerun stops
  // where the first run stopped. Their only tool calls are Records' reads.
  const w: Journal = {
    ...j,
    async next(kind, run) {
      if (kind === "tool_result") toolCall();
      const data = await j.next(kind, run);
      const { name, input, content, isError } = data as Partial<OrderRead>;
      if (name === "get_order" && input) {
        const n = input.orderNumber;
        if (!isError && content) {
          ordersRead.add(n);
          justRead.add(n);
          byCode.set(n, givenSince(content, n, book.currency));
        }
        // That it is there no more is news as well, and takes nothing back that
        // was given.
        else byCode.set(n, sure(n));
      }
      return data;
    },
    beforeCall: afford,
  };

  // The Supervisor's conversation, rebuilt call by call on a rerun.
  const chars = (value: unknown) => JSON.stringify(value).length;
  const asking = askingUnder(book);
  const messages: Anthropic.MessageParam[] = [];
  let promptTokens = chars(asking);
  const say = (content: Anthropic.MessageParam["content"]) => {
    messages.push({ role: "user", content });
    promptTokens += chars(content);
  };
  let pending: Anthropic.ToolUseBlock[] = [];
  let answers: Anthropic.ToolResultBlockParam[] = [];
  const asked = new Set<string>();
  let reminded = false;
  const found: string[] = [];

  let form: IntakeForm | null = null;
  let steering: string | null = null;
  let neverRead = false;
  const fromRecords: Finding[] = [];
  const findings: Finding[] = [];
  // This round's. A person's answer settles what the last round found.
  let blocking = { records: [] as string[], policy: [] as string[] };
  let open: CrewSignals["open"] = [];
  let latest: Pick<Inputs["draft"], "open" | "answers"> = nothing;
  let problem: string | null = null;
  let disagreed = 0;
  let personSaid: string | null = null;

  /**
   * Ends the round. If a person has sent the case back from here since, their
   * answer is what the Supervisor hears next.
   */
  const end = async (
    finish: (tx: Tx) => Promise<Ended>,
    checker: string | null = null,
  ): Promise<RoundEnd> => {
    const answer = await j.heard();
    if (answer !== null) return answer;
    const questions = latest.open ? [latest.open, ...open] : open;
    const signals: CrewSignals = {
      steering,
      blocking: [...blocking.records, ...blocking.policy],
      form:
        form && !neverRead
          ? { intent: form.intent, orderNumbers: form.orderNumbers }
          : null,
      open: questions.filter(
        (q, i) => questions.findIndex((o) => o.kind === q.kind) === i,
      ),
      answers: latest.answers,
      checker,
      ...(neverRead && { unread: true }),
    };
    const { policyVersion, limitsVersion } = book;
    const ended = await withWorkspace(workspaceId, async (tx) => {
      const ended = await finish(tx);
      await j.record(
        "outcome",
        { ...ended, signals, policyVersion, limitsVersion },
        tx,
      );
      return ended;
    });
    return { ...ended, ...result, costMicros: j.spentMicros() };
  };
  const waits = (ask: object, gaveUp: GaveUp | null) =>
    end(async (tx) => {
      await tx
        .update(cases)
        .set({ state: "waiting", ask })
        .where(and(eq(cases.id, caseId), eq(cases.state, "working")));
      return { state: "waiting", gaveUp, proposalId: null };
    });
  const giveUp = (gaveUp: GaveUp, question: string) =>
    waits({ reason: gaveUp, question, found, wouldDo: "" }, gaveUp);

  // A person's answer goes to whatever the Supervisor left open, and the
  // round starts afresh.
  const resume = ({ content: text, compared }: Heard) => {
    say(
      pending.length || answers.length
        ? [...answers, ...pending.map((c) => answerTo(c.id, { content: text }))]
        : text,
    );
    if (compared !== undefined) {
      const { orderNumber = 0, lines = [] } = compared ?? {};
      const others = [...ordersRead].filter((n) => n !== orderNumber);
      // A message of its own to the Supervisor. The others get findings.
      const news = [
        ...(lines.length
          ? [
              `Since you read order ${orderNumber}, this changed:\n${lines.join("\n")}`,
            ]
          : []),
        ...others.map(mayHaveChanged),
      ];
      if (news.length) say(news.join("\n\n"));
      if (lines.length)
        byCode.set(orderNumber, [
          ...(byCode.get(orderNumber) ?? []),
          ...lines.map((line) =>
            ours(`After the reading above: ${line}`, orderNumber),
          ),
        ]);
      for (const n of others)
        byCode.set(n, [...sure(n), ours(mayHaveChanged(n), n)]);
    }
    pending = [];
    answers = [];
    asked.clear();
    reminded = false;
    Object.assign(result, { turns: 0, toolCalls: 0, refusedProposals: 0 });
    spentBefore = j.spentMicros();
    blocking = { records: [], policy: [] };
    open = [];
    latest = nothing;
    personSaid = text;
    problem = null;
    disagreed = 0;
  };

  const value = async <T>(work: Promise<{ value: T } | { gaveUp: GaveUp }>) => {
    const done = await work;
    if ("gaveUp" in done) throw new Stop(done.gaveUp);
    return done.value;
  };
  const heard = (r: WorkerResult, from: "records" | "policy"): Said => {
    if (from === "records") fromRecords.push(...r.findings);
    findings.push(...r.findings);
    // The worker's latest blocking facts replace its earlier ones, even if it
    // was asked something else.
    blocking[from] = [];
    for (const u of r.unknowns)
      if (u.kind === "fact") {
        if (u.blocking) blocking[from].push(u.what);
      } else if (from === "policy") open.push({ kind: u.kind, what: u.what });
    return { content: JSON.stringify(r), isError: false };
  };

  const draft = async ({
    goal,
    ...rests
  }: Inputs["draft"]): Promise<Said | { ended: RoundEnd }> => {
    // Policy's findings name an answer by its source, so either form may come back.
    const answers = rests.answers.map((id) =>
      id.startsWith(ANSWER) ? id.slice(ANSWER.length) : id,
    );
    latest = { open: rests.open, answers };
    const { claims, requestedOutcome } = form ?? unread;
    const drafted = await value(
      resolve(
        w,
        client,
        {
          now,
          claims,
          requestedOutcome,
          findings: withOurs(findings),
          goal,
          problem,
        },
        signal,
        book,
      ),
    );
    // What the shop's system said is recorded, so a rerun goes the same way
    // whatever changed in the shop since.
    const checked = await j.next<Said>("tool_result", async () => {
      const c = await withWorkspace(workspaceId, (tx) =>
        checkProposal(tx, caseId, drafted),
      );
      const said: Said = c.ok
        ? { content: "The shop's system allows this draft.", isError: false }
        : { content: c.problem, isError: true };
      return { data: { role: "supervisor", name: "checkProposal", ...said } };
    });
    if (checked.isError) {
      result.refusedProposals++;
      return { content: checked.content, isError: true };
    }
    const verdict = await value(
      check(
        w,
        client,
        {
          now,
          draft: drafted,
          claims,
          requestedOutcome,
          findings: withOurs(findings),
          open: rests.open,
          personSaid,
        },
        signal,
        book,
      ),
    );
    if (!verdict.agree && ++disagreed < 2) {
      problem = verdict.problem;
      return {
        content: `The Checker disagreed: ${verdict.problem}`,
        isError: true,
      };
    }
    // Agreed, or still disputed after a second draft: saved either way, and
    // the gate puts what is disputed to a person.
    const ended = await end(async (tx) => {
      const { id } = await saveProposal(tx, caseId, drafted, "crew");
      return { state: "working", gaveUp: null, proposalId: id };
    }, verdict.problem);
    return { ended };
  };

  const use = async (
    call: Anthropic.ToolUseBlock,
  ): Promise<Said | { ended: RoundEnd }> => {
    if (!Object.hasOwn(supervisorInputs, call.name))
      return { content: `No such tool: ${call.name}.`, isError: true };
    const schema = supervisorInputs[call.name as keyof Inputs];
    const parsed = schema.safeParse(call.input);
    if (!parsed.success)
      return {
        content: `Bad input. ${z.prettifyError(parsed.error)}`,
        isError: true,
      };
    const { intent, requestedOutcome } = form ?? unread;
    switch (call.name) {
      case "records": {
        const input = parsed.data as Inputs["records"];
        const a = { workspaceId, caseId, now, ...input };
        justRead.clear();
        const r = await value(records(w, client, a, signal, book));
        const also = [...justRead].flatMap((n) => byCode.get(n) ?? []);
        return {
          ...heard(r, "records"),
          ...(also.length && { ours: JSON.stringify(also) }),
        };
      }
      case "policy": {
        const { goal } = parsed.data as Inputs["policy"];
        // Code matches the answers, and the list is recorded, so a rerun hands
        // over the same one. Not one of the tool calls a case may make.
        const saved = await j.next<Said>("tool_result", async () => {
          const list = await withWorkspace(workspaceId, (tx) =>
            candidates(
              tx,
              caseId,
              [...ordersRead],
              neverRead ? null : intent,
              now,
              book,
            ),
          );
          const said = { content: JSON.stringify(list), isError: false };
          return { data: { role: "policy", name: SAVED_ANSWERS, ...said } };
        });
        const a = {
          now,
          intent,
          requestedOutcome,
          findings: withOurs(fromRecords),
          goal,
          savedAnswers: JSON.parse(saved.content) as Shown[],
        };
        return heard(await value(policy(w, client, a, signal, book)), "policy");
      }
      case "draft":
        return draft(parsed.data as Inputs["draft"]);
      default: // ask_person
        return { ended: await waits(parsed.data, null) };
    }
  };

  // One round: the Supervisor's turns and tools, until a draft is saved, a
  // person is asked, or a Stop.
  const round = async (): Promise<RoundEnd> => {
    while (true) {
      if (!pending.length) {
        if (result.turns >= MAX_TURNS) throw new Stop("turn_cap");
        afford(model, promptTokens);
        result.turns++;
        const turn = await j.next<CrewTurn>("model_turn", async () => {
          signal.throwIfAborted();
          const answer = await client.messages.create(
            { ...asking, messages },
            { signal },
          );
          const { content, stop_reason: stopReason, usage } = answer;
          const data: CrewTurn = {
            role: "supervisor",
            model: answer.model,
            content,
            stopReason,
            usage,
          };
          return { data, costMicros: costMicros(model, usage) };
        });
        // Recorded for another role: the crew's code changed while the case was open.
        if (turn.role !== "supervisor") throw new Stop("no_decision");
        if (turn.model !== model)
          throw new Error(`Asked ${model}, but ${turn.model} answered`);
        promptTokens = tokensOf(turn.usage);
        const stop = turn.stopReason && unusable[turn.stopReason];
        if (stop) throw new Stop(stop);
        // Exactly as received. An empty answer is left out, because the API
        // refuses empty messages.
        if (turn.content.length)
          messages.push({ role: "assistant", content: turn.content });
        pending = turn.content.filter((block) => block.type === "tool_use");
        answers = [];
        if (!pending.length) {
          if (reminded) throw new Stop("no_decision");
          reminded = true;
          say(REMINDER);
          continue;
        }
      }

      while (pending.length) {
        const call = pending[0];
        const key = `${call.name} ${JSON.stringify(call.input)}`;
        if (asked.has(key)) throw new Stop("looped");
        asked.add(key);
        toolCall();
        const done = await use(call);
        // The round ended on this call, which stays open until a person answers.
        if ("ended" in done) return done.ended;
        // Recorded after the tool's own calls, so a rerun rebuilds the same conversation.
        const said = await j.next<Said>("tool_result", async () => ({
          data: { role: "supervisor", id: call.id, name: call.name, ...done },
        }));
        found.push(...noted({ role: "supervisor", name: call.name, ...said }));
        pending.shift();
        answers.push(answerTo(call.id, inFull(said)));
      }
      say(answers);
      answers = [];
    }
  };

  // Intake reads the ticket once. The Supervisor gets the form with the
  // flag but not the passage, so no steering text reaches it.
  const read = async (): Promise<RoundEnd> => {
    const r = await intake(w, client, ticket, signal, book);
    form = "value" in r ? r.value : unread;
    const { flagged, passage } = form.steering;
    steering = flagged ? (passage ?? "") : null;
    const day = `Today is ${now.toISOString().slice(0, 10)}.`;
    // First, even when a person said no before Intake was done.
    const start = (content: string) => {
      messages.unshift({ role: "user", content });
      promptTokens += chars(content);
    };
    if ("gaveUp" in r) {
      start(`${day}\n\nIntake could not read the message.`);
      neverRead = true;
      throw new Stop(r.gaveUp, CANNOT_READ);
    }
    const seen = { ...form, steering: { flagged } };
    start(
      `${day}\n\nThe form Intake filled in, as JSON:\n${JSON.stringify(seen)}`,
    );
    return round();
  };

  // Our own time ran out, and that is what stopped the call.
  const outOfTime = (e: unknown) =>
    limit.aborted &&
    signal.reason === limit.reason &&
    (e === limit.reason ||
      e instanceof Anthropic.APIUserAbortError ||
      // The SDK lets this one through when the answer's body is cut off.
      (e instanceof Error && e.name === "AbortError"));

  while (true) {
    let ended: RoundEnd;
    try {
      ended = await (form ? round() : read());
    } catch (e) {
      if (e instanceof SentBack) ended = e.answer;
      else if (e instanceof Stop) ended = await giveUp(e.why, e.question);
      else if (e instanceof RecordMismatch)
        ended = await giveUp("no_decision", STUCK);
      else if (outOfTime(e)) ended = await giveUp("time_cap", STUCK);
      else {
        // A no to what broke, such as an answer from another model, is heard.
        const answer = await j.heard();
        if (answer === null) throw e;
        ended = answer;
      }
    }
    if (!("content" in ended)) return ended;
    resume(ended);
  }
}

/** What crew-0579281e recorded: one gap in the policy, and no form or answers. */
type Recorded = Omit<CrewSignals, "form" | "open" | "answers"> &
  Partial<CrewSignals> & {
    policyGap?: {
      rule: "policy_silent" | "policy_conflict";
      what: string;
    } | null;
  };

/** The crew's signals on the case's latest outcome. Null for the single agent. */
export async function crewSignals(
  tx: Tx,
  caseId: string,
): Promise<CrewSignals | null> {
  const [latest] = await tx
    .select({ data: caseEvents.data })
    .from(caseEvents)
    .where(and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "outcome")))
    .orderBy(desc(caseEvents.seq))
    .limit(1);
  return signalsIn(latest?.data);
}

/** The signals an outcome holds. */
export function signalsIn(outcome: unknown): CrewSignals | null {
  const recorded = (outcome as { signals?: Recorded } | null | undefined)
    ?.signals;
  if (!recorded) return null;
  const { policyGap: gap, ...signals } = recorded;
  return {
    form: null,
    open: gap ? [{ kind: gap.rule, what: gap.what }] : [],
    answers: [],
    ...signals,
  };
}
