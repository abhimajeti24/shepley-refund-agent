# Shepley: product plan

Status: approved 20 December 2026, last changed 1 January 2027. The [README](../README.md) says what works today.

**Shepley works refund and return tickets for online shops. When the shop's policy runs out, it asks a person, then remembers the answer.**

Tagline: *It asks once.* Mascot: Moss, a border collie.

Contents: [1 Decision](#1-the-decision) · [2 Product](#2-the-product) · [3 Market](#3-market) · [4 Agent system](#4-agent-system) · [5 Asking a person](#5-asking-a-person) · [6 Memory](#6-memory) · [7 Failures](#7-when-things-go-wrong) · [8 Architecture](#8-architecture) · [9 App UX](#9-app-ux) · [10 Brand](#10-brand) · [11 Landing page](#11-landing-page) · [12 Security](#12-security) · [13 Evals](#13-evals) · [14 Pricing](#14-pricing-and-unit-cost) · [15 Roadmap](#15-roadmap) · [16 Risks](#16-risks) · [17 Decision log](#17-decision-log)

---

## 1. The decision

Two ideas were on the table: a supervisor agent with memory and human approval, or a RAG pipeline with hybrid search and verifiable citations.

**Chosen: the supervisor agent.**

| | Supervisor agent | RAG with citations |
|---|---|---|
| What a visitor sees in one minute | An agent stops, asks them, acts, then handles the next case alone | A chat box that answers with footnotes |
| Hard engineering it shows | Durable runs, exactly-once payments, permissions, memory, evals | Retrieval quality, evals |
| How crowded it is | Crowded as a framework, thinner as a finished product | Crowded everywhere |
| Can it include the other idea? | Yes. Citations are checked. Search comes when a policy is too long for a prompt | No |

The best part of the RAG idea is kept: every clause number and every quote from the policy is checked by code before any action can run (section 6).

The product is deliberately narrow. "A platform for agents" has no user and no demo. "Refund tickets" has both, and it has real stakes, because money moves.

## 2. The product

### Who it is for

| Person | Situation | What they need |
|---|---|---|
| **Support lead** at a shop with 2 to 20 support staff (primary) | Owns refunds. Answers the same "can we make an exception?" question every day | Fewer interruptions, and no surprise payouts |
| **Support agent** (daily user) | Works the queue | Cases arrive already investigated |
| **Owner or finance** (buyer) | Sees refunds only at month end | Limits that hold, and a record of who approved what |

### The loop

```
ticket arrives → crew investigates → proposes one action → rules decide
                                                             ├─ inside the rules → act, reply, close
                                                             └─ outside → ask a person → act
                                                                              └─ remember the answer, with a scope and an expiry
```

### What "It asks once" promises, exactly

It applies to **judgement questions**, such as "does a late courier count as our fault?" Once answered and saved, a matching case does not raise that question again.

It does **not** apply to amounts. A refund above the shop's limit always asks, however many similar ones were approved. Only an admin can change a limit. The website must say this plainly.

### Scope

| First release | Later | Not planned |
|---|---|---|
| Refund (full, partial), store credit, replacement, return label, cancel order, reply only | Shopify and email connectors | First-line chat with customers |
| Sandbox shop, Stripe test mode | Asks answered from Slack | Voice |
| Asks, Cases, Answers, Limits screens | Suggested limit changes based on past approvals | A general agent builder |
| Public demo without signup | Several languages | Training models on customer data |

The action list is closed. Adding an action means adding a schema, a limit, a reversal rule and tests.

## 3. Market

| Product | What it does | Published price |
|---|---|---|
| Fin | Front-line agent that also takes actions | [$0.99 per outcome](https://fin.ai/pricing) |
| Gorgias | E-commerce helpdesk with an AI agent | [$0.90 to $1.00 per automated interaction](https://www.dragapp.com/blog/state-of-ai-support-pricing/) (third-party roundup) |
| Zendesk | Helpdesk with automated resolutions | [$1.50 to $2.00 per resolution](https://www.dragapp.com/blog/state-of-ai-support-pricing/) (third-party roundup) |
| Amazon Connect | [Refund agent with an approval limit](https://www.beri.net/article/amazon-connect-customer-resolutions-agent-refunds-approval-limit-predictive-insights-manager-assist-per-agent-evaluation-reinvent-2026-pricing) | Not checked |
| LangGraph | Framework whose [`interrupt` pauses a run](https://docs.langchain.com/oss/python/langgraph/interrupts) for a person | Framework, not a product |

**An approval limit is no longer a selling point.** Amazon ships one, and refund guides recommend it as standard practice. Shepley competes on what happens *after* the approval: the answer becomes a scoped, dated, traceable rule that the next case can use.

**Position:** for shops whose support lead is the bottleneck on exceptions, Shepley prepares each case and asks one clear question. Unlike front-line bots, it starts where their script ends.

Prices come from vendor and comparison pages. Re-check them before any appears on the website.

## 4. Agent system

### Why more than one agent

The split exists for **permissions**. The agent that reads a stranger's message must not be able to move money, and the agent that proposes a payout must not be the one that checks it.

| Agent | Can see | Can do | Model |
|---|---|---|---|
| **Intake** | The customer's raw message | Nothing. Returns a fixed form: intent, order number, claims, requested outcome | `claude-haiku-5-5` |
| **Supervisor** | Intake's form, worker findings | Delegate, ask a person, close the case | `claude-opus-5-5` |
| **Records** | One customer's orders, payments, shipments | Read only, locked to that customer by code | `claude-haiku-5-5` |
| **Policy** | The policy and the saved answers code hands it, no customer identity | Report what applies. Code checks every quote | `claude-haiku-5-5` |
| **Resolver** | Findings from Records and Policy | Draft one action and one reply | `claude-opus-5-5` |
| **Checker** | The draft and its evidence, not the Resolver's reasoning | Agree, or name a specific problem | `claude-opus-5-5` |
| **Executor** | An approved proposal | Run it. **This is plain code, not a model** | none |

No model ever holds a credential or a tool that moves money.

### Delegation contract

Every hand-off is a typed object. Free-form chat between agents is not allowed.

```ts
type Delegation = {
  to: "records" | "policy" | "resolver" | "checker";
  goal: string;
  inputs: Record<string, string>;        // ids only, never pasted customer text
  budget: { turns: number; tokens: number };
};

type Finding = { claim: string; sourceId: string; quote?: string };
type WorkerResult = {
  status: "done" | "blocked";
  findings: Finding[];
  unknowns: string[];                    // what it could not establish
};
```

`unknowns` matters most. An agent that cannot say what it does not know will guess.

### Case lifecycle

```mermaid
stateDiagram-v2
  [*] --> received
  received --> working: intake form valid
  received --> waiting: intake cannot parse it
  working --> checking: proposal drafted
  checking --> working: checker names a problem (once)
  checking --> gated: checker agrees, or second disagreement
  gated --> executing: inside the rules
  gated --> waiting: outside the rules
  waiting --> executing: approved, and facts re-checked
  waiting --> working: changed or new information
  waiting --> taken_over: person takes it
  executing --> replying: provider confirms
  executing --> in_doubt: result unknown
  in_doubt --> replying: lookup finds it succeeded
  in_doubt --> waiting: still unknown
  replying --> closed
  closed --> [*]
  taken_over --> [*]
```

### Harness rules

- The loop is hand-written on the Claude Messages API, because approvals, budgets and logging all need control between turns.
- Each model turn and each tool call is one durable step. A crash resumes at the last finished step.
- Message history is append-only. Opus 5.5 ties its thinking blocks to the conversation, so edited history can be rejected.
- Opus 5.5 does not accept forced tool choice. Workers return structured outputs, and tools use strict schemas.
- System prompts and tool lists are frozen per version so they cache. Each case stores the version it ran on.
- Default caps per case: 12 supervisor turns, 25 tool calls, $0.60. Reaching a cap raises an ask, never a silent stop.

## 5. Asking a person

### The gate

The gate is ordinary code. No model can talk its way past it. Rules run in this order and the first match wins.

| # | Condition | Result |
|---|---|---|
| 1 | Action not on the allowed list, or amount exceeds what is left to refund | **Refuse** |
| 2 | A clause it cites is not in the policy, or an action cites none | Ask |
| 3 | Amount above the workspace limit for this action | Ask |
| 4 | Action type set to "always ask" | Ask |
| 5 | Required fact missing, or a worker returned a blocking `unknown` | Ask |
| 6 | Customer message flagged as trying to instruct the agent | Ask |
| 7 | Unusual volume: this customer's refunds in 90 days, or the workspace's daily total | Ask |
| 8 | Checker still disagrees after one revision | Ask |
| 9 | Policy is silent or contradicts itself, and no saved answer matches | Ask |
| 10 | None of the above | Act |

A saved answer can only clear rule 9.

### An ask always contains

1. **The question**, in one sentence a busy person can answer.
2. **Why it stopped**: the one rule that fired, in plain words.
3. **What it found**, each fact linked to its source.
4. **What it would do**: the exact action, amount and reply.

### What a person can do

| Choice | Effect |
|---|---|
| **Approve** | Runs exactly what was shown |
| **Change** | Edit the amount, action or reply, then approve the edited version |
| **Decline** | Give a reason. The crew drafts a different answer |
| **Take over** | Shepley stops and hands over its notes |

Then, for judgement questions only: **Use this answer next time?** (section 6). It is not offered where the policy itself says that a person decides.

### Guarantees

- **You approve what you saw.** An approval is tied to a hash of the exact proposal. Any change voids it.
- **Facts are re-read before acting.** If the order changed while the ask waited, it asks again and shows what changed.
- **One answer wins.** If two people respond, the first is kept and the second is told who answered.
- **Silence never means yes.** People get a mail after five minutes, and one more a day later. It never runs by itself.
- **Short undo.** Approved money actions wait five seconds with a visible Undo.

## 6. Memory

| Kind | Example | Written by | Lifetime |
|---|---|---|---|
| **Case record** | Every step, tool result and decision | System | Workspace retention setting |
| **Customer history** | "Two damaged-item refunds since June" | Query over past cases, not a model summary | Same as the cases |
| **Policy** | Returns policy, version 1, clause 4.2 | The code. An admin sets its day counts and adds clauses | Versioned. Old versions are kept |
| **Answers** | "If the courier was late, count the 30 days from delivery" | **Only a person's decision** | Has a review date |

### Answers are the product

```ts
type Answer = {
  kind: "late_parcel" | "final_sale_damage" | "policy_silent" | "policy_conflict";
  question: string;
  ruling: string;
  actions: Action[];             // what it lets through: refund, replacement or reply
  when: When;                    // days late, days since delivery, days since the order,
                                 // product type, order status, intent. All that are set must hold
  fromCase: string;
  decidedBy: string;
  policyVersion: number;
  reviewOn: Date;                // 180 days after saving or confirming
};
```

What an answer may do depends on who can recognize its question:

| Question | Recognized by | A saved answer may |
|---|---|---|
| The parcel came late, and damage was reported after the 30 days | Code, from the order's dates | Refund, replace or reply |
| A final-sale item came damaged or wrong | Code, from the product, and Intake's reading that damage is reported | Refund, replace or reply |
| The policy says nothing, or says two things | The crew | Only reply |
| The policy says that a person decides (5.3, 7.2) | Code, from the clause, or the crew | Nothing. It cannot be saved |

- **Scope is explicit.** After an approval, Shepley proposes the conditions and the person edits them. The preview shows which past cases would have matched.
- **Matching happens in two steps, both in code.** Code finds the answers whose conditions fit an order the crew has read, and shows them to the crew. The gate then checks them again on the draft. A similar-sounding answer that fails a condition is not used.
- **Conflicts surface on save.** If a new answer could meet the same case as an old one, the person replaces the old one or gives the two different product types.
- **Policy changes trigger review.** An answer stops applying to cases opened under a policy version it was neither saved under nor confirmed for. So does one that nobody has looked at for 180 days, and one marked wrong. This is worked out each time an answer is read, so no job has to run for it.
- **Everything is traceable.** Each answer lists the cases that used it. Retiring one shows what it affected.
- **Customers cannot write to memory.** No text from a ticket can become an answer without a person saving it. This blocks the obvious poisoning route.

### Retrieval

There is no search yet. The whole policy fits in the prompt, so there is nothing to look for. Search waits for a policy too long for that. Then Postgres full-text search and vector search run side by side, merged by reciprocal rank fusion: exact terms such as "final sale" need the first, paraphrases need the second. The embedding model is chosen then, by recall on an 80-question set, not by reputation.

Citations are checked by code in two places. When Policy answers, every clause it names must exist and every quote must be word for word in that clause or in the limits. A wrong one is asked for once more, and then a person gets the case. At the gate, every clause a draft names must exist, for a reply too (rule 2).

## 7. When things go wrong

| Failure | How it is noticed | What happens | What the person sees |
|---|---|---|---|
| Server dies mid-case | Durable runtime | Resumes at the last finished step | Nothing |
| Payment call times out | No response | **No blind retry.** Look up by idempotency key, then decide | Only if still unknown: "We can't confirm whether this refund went through" |
| Shop or payment API down | Three failures with backoff | Case pauses and resumes when the API recovers | Banner on Cases |
| Model overloaded | Typed error | Retry, then ask | "I couldn't finish this one" with notes so far |
| Model refuses | Stop reason | Ask at once. No second model takes over, because a score would then describe two models | "I couldn't finish this one" with notes so far |
| Agents loop | Turn cap, or the same call twice with the same input | Stop and ask | What was tried |
| Checker and Resolver disagree | Gate rule 8 | Ask | Both positions side by side |
| Customer text contains instructions | Intake flag, plus no tools available to it | Ask | The suspicious passage, highlighted |
| Bad answer was saved | A person presses "This was wrong here" on a case that used it, or undoes the approval it came from | The answer stops applying until someone reviews it. Money that moved is not taken back | Every case it touched |
| Cost spike | Per-case and per-day caps | New cases queue | Banner with the cap and a link to change it |

**Stop all runs** is on every app screen for admins. It stops new actions immediately and leaves cases intact.

## 8. Architecture

```mermaid
flowchart LR
  V[Visitor or support lead] --> W[Next.js app on Vercel]
  T[Ticket: form, API, later email] --> W
  W --> R[Durable case run<br/>Workflow SDK]
  R --> M[Claude API]
  R --> G[Gate: plain code]
  G -->|inside rules| X[Executor: plain code]
  G -->|outside| A[Ask inbox]
  A -->|approval + hash| X
  X --> S[Stripe test mode]
  X --> O[Shop API]
  R --> D[(Postgres<br/>row-level security)]
  A --> D
  X --> D
```

| Layer | Choice | Why | Passed over |
|---|---|---|---|
| App, site and API | One Next.js App Router project, TypeScript | One deploy, shared types | Monorepo: nothing to share yet |
| Packages | pnpm, version pinned in `packageManager`, frozen lockfile in CI | Strict dependency resolution, fast installs | npm, yarn |
| Durable runs | Workflow SDK 5 | Pauses for days on a hook, resumes after crashes, can also run on Postgres | LangGraph: strong, but its checkpointer is not a job runner. Hand-rolled queue: more code to own |
| Model | Claude via the official SDK | Strict tools, caching, structured output | Hosted agent loops: they hide the part this project exists to show |
| Database | Postgres (Neon) | Row-level security, and pgvector in the same place once search is needed | Separate vector database |
| Queries | Drizzle | Typed, close to SQL | |
| Sign-in | Better Auth: passkeys and email link, organisations | Data stays in our database | Hosted auth: fine fallback if setup drags |
| UI | Tailwind and Radix primitives | Accessible behaviour, own look | A styled kit: would look like everyone else |
| Email | Resend | Ask notifications | |
| Evals | TypeScript, and Python for `tau2-bench` only | The runner calls the same code the app runs. A copy in Python would test something else | Python throughout |

Exact versions are pinned at Phase 0 from the current docs.

### Data model

| Table | Holds | Note |
|---|---|---|
| `workspaces`, `members` | Tenants, roles: admin, approver, viewer | |
| `connections` | Provider credentials | Encrypted per workspace |
| `policy_versions` | A shop's day counts and own clauses | **Insert only.** Version 1 is in code, the same for every shop |
| `cases` | One row per ticket, current state | |
| `case_events` | Every step, with the tokens and cost of each model turn | **Insert only.** Drives the timeline, replay and audit |
| `shop_actions` | What was done in the sample shop | **Insert only.** Unique on case: one action each |
| `proposals` | Exact action, reply, hash | Never edited. A change creates a new row |
| `asks`, `decisions` | Question, rule fired, who answered | Unique on ask: first answer wins |
| `ask_mails` | Which mail about an ask went to whom, and when | A row is added before the mail is sent. The app can only mark it as done |
| `closing` | What is left to do after a workspace is deleted | In the `auth` schema. Written in the transaction that deletes, gone when it is done. Holds ids alone |
| `api_key` | The keys of a shop's own system | In the `auth` schema. Holds a hash, never the key |
| `executions` | One per proposal, provider result | Unique on proposal: the no-double-refund rule |
| `answers`, `answer_uses` | Memory and where it was applied | The app cannot change an answer's words, actions or conditions |
| `limits` | All limits of a shop, one row a version | Every change logged |

Every tenant table carries `workspace_id` with row-level security forced on. The app connects as a role that cannot bypass it.

Foreign keys between tenant tables always include `workspace_id`. Postgres skips row-level security when it checks a foreign key, so a plain key would let one shop's order point at another shop's customer. Sign-in tables live in a separate `auth` schema that the app role cannot read.

### No double refunds

1. Insert the `executions` row. A second attempt fails on the unique constraint.
2. Call the provider using the execution id as the idempotency key.
3. Record the result.
4. If step 2 has no answer, look up by key before anything else.

Phase 2 proves this by killing the process at every point between these steps.

## 9. App UX

### Navigation

**Asks** (home) · **Cases** · **Answers** · **Limits** · **Connections** · Settings

Asks and Answers are named as a pair on purpose: one becomes the other. On phones this becomes a bottom bar with the first four, plus More.

### Asks

```
┌──────────────────────┬──────────────────────────────────────────────────────┐
│ Asks              3  │  Refund $84.00 for a tent that arrived torn?         │
│                      │  Priya N. · order 10482 · waiting 12 min             │
│ ▌Refund $84.00       │                                                      │
│ ▌torn tent    12 min │  ▌Why I stopped                                      │
│                      │  ▌Damage must be reported within 30 days of ordering.│
│  Late parcel: our    │  ▌This is day 34, but the courier was 9 days late.   │
│  fault?       31 min │                                                      │
│                      │  What I found                                        │
│  Replace a           │   Due 24 Nov, delivered 3 Dec           Shipment ↗   │
│  final-sale item?    │   Ordered 14 Nov, reported 18 Dec       Message ↗    │
│               2 h    │   "within 30 days of ordering"          Policy 4.2 ↗ │
│                      │                                                      │
│                      │  What I'd do                                         │
│                      │   Refund $84.00 to Visa ending 4242                  │
│                      │   Reply: "Hi Priya, sorry about the tent…"   Read all│
│                      │                                                      │
│                      │  [Approve refund of $84.00] [Change] [Decline]       │
│                      │                                          Take over   │
└──────────────────────┴──────────────────────────────────────────────────────┘
```

Then, in the same place, without a dialog:

```
│  Refunding $84.00 in 5 s                                     [Undo]         │
│  ▌Use this answer next time?                                                │
│  ▌When  [damage] is reported and [the courier was late]                     │
│  ▌Then  count the 30 days from delivery, not the order                      │
│  ▌Would have matched 4 of your last 200 cases. See them                     │
│  [Save answer]  [Just this once]                                            │
```

Rules for this screen:

- The button states the action and the amount, never just "Approve".
- One primary action. Decline is never styled like Approve.
- Full keyboard use: `J`/`K` to move, `Enter` to open, `C` change, `D` decline. Approving takes `Cmd`/`Ctrl`+`Enter`, so a stray key cannot move money.
- The whole flow works one-handed on a phone, with targets of at least 44 px.

### Other screens

| Screen | Job | Key details |
|---|---|---|
| **Cases** | See what is running and what happened | Table with state, amount, cost. Filters live in the URL |
| **Case** | Understand one decision | Timeline from `case_events`: who did what, with which source. Live while running. Replay when finished |
| **Answers** | Manage what it remembers | Ruling, conditions, author, uses, review date. Edit, retire, see affected cases |
| **Limits** | Set what it may do alone | One row per action. Each change previews "would have asked 11 more times last month" |
| **Connections** | Link shop and payments | Shows the exact permissions requested and the last successful call |

### States every screen must handle

| State | Asks screen example |
|---|---|
| First run | "No asks yet. Run a sample case." with one button |
| Empty | "Nothing needs you." plus when it last checked |
| Loading | Row-shaped placeholders after 300 ms, no spinner page |
| Answered by someone else | "Sam approved this 2 min ago." Buttons disappear |
| Facts changed | "The order changed while this waited." Differences shown, approval needed again |
| Offline | Decisions disabled with the reason. Nothing is queued silently |
| Viewer role | Readable, with "Only approvers can answer" |

### First run

1. Sign in. A sandbox shop is already connected.
2. "Run a sample case." It is built to stop and ask.
3. Answer it and save the answer.
4. A second, similar case runs and closes by itself, showing the saved answer.
5. Only then: connect a real shop.

**Activation** means one ask answered and one later case closed using it.

### Accessibility

WCAG 2.2 AA. Every state has a word as well as a colour. Live updates use polite announcements. Focus moves to the next ask after a decision. Reduced motion is respected everywhere.

## 10. Brand

### Name

**Shepley** (SHEP-lee). It carries "shep", the shepherd and the sheepdog, in a soft two-syllable word that is easy to say and spell.

Checked 20 December 2026: a quick web search showed no AI product using the name. Shepley is also a surname, and this is not a trademark search.

Rejected: Heelwork (harder to say), Dogear (used by other apps), Comebye and Muster (every domain checked was taken), and octopus or robot themes (the default for agent products).

### Mascot: Moss

Moss is a border collie. The job maps onto the system without explanation:

| On the hill | In the product |
|---|---|
| Shepherd | The person in charge |
| Dog | Supervisor |
| Flock | The open cases |
| Fence | Limits |
| Dog stops and looks back | An ask |
| Commands it has learned | Answers |

**Look:** black coat, white blaze, one ear up and one folded. Rounded, heavy shapes with no sharp points. It must read at 32 px.

**Five poses, each tied to a real state:** resting (nothing waiting), working (low and focused), asking (sitting, looking straight at you), done (lying down), stuck (looking back over its shoulder).

**Where Moss stays out:** money buttons, error messages, security pages and logs. The dog theme lives on the website, in empty states and in loading moments. In the app, words stay plain: "Stop all runs", never a whistle command.

### Logo directions

Three treatments of Moss, each square, three colours, entering from the lower left:

| | Treatment | Emphasis | Background |
|---|---|---|---|
| **A** | One ear up, one folded, calm face | Listening | Canary |
| **B** | Low, wide head resting forward, steady gaze | Focus | Pale blue-grey |
| **C** | Wide white blaze dominating a round black head | Simplest silhouette | Pink |

Two variants of each gives six candidates. The chosen one is redrawn by hand as an SVG for the favicon and wordmark.

**Chosen: A**, because the mismatched ears survive at favicon size. See [`src/app/icon.svg`](../src/app/icon.svg).

### Visual direction

Support and returns desks ran for decades on **three-part carbon forms**: white for the customer, yellow for the desk, pink for the file. Shepley uses that logic as its colour system. No fake paper textures, torn edges or stamps.

| Token | Hex | Means | Contrast |
|---|---|---|---|
| `paper` | `#FFFFFF` | Facts and content | |
| `sheet` | `#F3F5F6` | Page background | |
| `ink` | `#15181E` | Text | 17.8:1 on paper |
| `slate` | `#5A6270` | Secondary text | 6.2:1 on paper |
| `canary` | `#FFD94A` | **Waiting on a person** | Ink on it 12.9:1 |
| `pink` | `#F9B4C2` | **Remembered** | Ink on it 10.4:1 |
| `carbon` | `#2340C7` | Links and primary actions | White on it 8.0:1 |
| `red` / `green` | `#B3261E` / `#1B6E45` | Failed / done | 6.5:1 / 6.2:1 on paper |

Canary and pink are too pale to show up as text or thin lines on white (1.4:1 and 1.7:1). They are always filled areas with ink text and a written label.

Neither colour is ever decorative. If canary is on screen, someone is needed. The logo has a canary square, so it stays out of the app: it appears on the sign-in screens, in the browser tab and on the website.

Dark theme: `#101318` page, `#E8EBEF` text (15.6:1), `#9DB0FF` links (8.9:1). Canary and pink keep their meaning.

**Type:** Hanken Grotesk for everything, at two weights in the app. Spline Sans Mono only for ids and code. Tabular figures for all amounts. Schibsted Grotesk was the first choice, but a rendered comparison showed its tabular figures also widen the full stop and comma ("$84 . 00"), which is wrong for a product about amounts.

**Avoided on purpose:** purple gradients, glows, glass panels, sparkle icons, pill badges above headlines, icon-title-text card rows, and cream with a large serif, which is how the closest competitor's homepage looks today.

### Voice

Short, specific, calm. Says what happened and what it needs.

| Write | Not |
|---|---|
| "Reported on day 34. Policy allows 30." | "This request may potentially fall outside policy" |
| "I couldn't reach Stripe. Trying again at 14:05." | "Oops! Something went wrong" |
| "Nothing needs you." | "You're all caught up! 🎉" |

## 11. Landing page

This section is the plan as it was. What was built differs: see [Changes made in Phase 4](#changes-made-in-phase-4).

**Job:** within one minute a visitor has been asked a question by Shepley, answered it, and watched it handle the next case without them.

**What the reference sites do well:** ElevenLabs puts a playable product directly under its headline. OpenAI's homepage is the product's input box. Both use short nav, near-monochrome pages and one strong object. Shepley takes that structure and none of their styling.

### First screen

```
 Shepley       Product  Security  Results  Pricing  Docs            [Try a case]

 It asks once.                        Shepley works refund and return tickets
                                      for online shops. When your policy runs
                                      out, it asks you, then remembers.

 ┌───────────────────────────────────────────────────────────────────────────┐
 │ New ticket                        │ ▌Refund $84.00 for a torn tent?       │
 │ "My tent arrived with a rip…"     │ ▌Policy allows 30 days. This is       │
 │                                   │ ▌day 34, but the courier was late.    │
 │ Records   delivered 9 days late   │                                       │
 │ Policy    4.2, 30 days from order │  [Approve refund of $84.00] [Decline] │
 │ Checker   agrees                  │  You're the support lead. Your call.  │
 └───────────────────────────────────────────────────────────────────────────┘
```

The visitor's choice is real. Approve, and a pink saved answer appears. Decline, and the crew drafts a different reply.

### Sections

| # | Section | Content | Motion |
|---|---|---|---|
| 1 | **First screen** | Above | State changes only |
| 2 | **The next one** | A similar ticket arrives and closes by itself, citing *the visitor's own answer* | The saved answer slides into the new case |
| 3 | **The gather** | 3D scene: Moss rounds up scattered sheep. One stays apart. Moss stops, sits and looks at you | Pinned for one screen, tied to scroll |
| 4 | **Why it stops** | The real gate rules, as a plain table | None |
| 5 | **Who can touch what** | One permission grid: agents by data and action. The money column is empty for every model | None |
| 6 | **What it remembers** | One answer shown through its life: saved, used, reviewed, retired | Steps on scroll |
| 7 | **Results** | Real eval numbers with date, sample size and the single-agent comparison, failures included | None |
| 8 | **Pricing** | Three plans and the cost of one case | None |
| 9 | **Security** | Five controls, each linking to its test | None |
| 10 | **Close** | "Give it a harder one." Visitor picks one of six tricky tickets | None |

Other pages: Product, Security, Results, Pricing, Docs, Changelog, a case study on how it was built, Privacy, Terms.

### Honesty rules

- No invented customers, logos, quotes or usage counts.
- Every number on the page comes from a stored eval run and links to it.
- The footer says Shepley is an independent project and payments run in test mode.

### Motion and 3D

| Tool | Used for | Not used for |
|---|---|---|
| **Lenis** | Smooth scroll on the landing page | The app, touch devices, reduced motion |
| **GSAP + ScrollTrigger** | Sections 2, 3 and 6 | Hover states and simple fades (CSS does those) |
| **Blender** | Modelling, posing and rendering Moss and the gather scene | Live 3D in the browser |
| **anime.js** | Not used | GSAP already covers it. Two animation libraries is weight for nothing |

The gather scene ships as **pre-rendered frames**, not live WebGL. Every device sees the same lighting, there is no 3D library to download, and the first frame doubles as the still image. Trade-off: the visitor cannot rotate it, which the story does not need.

With reduced motion, section 3 becomes three still images with captions.

### Budgets, enforced in CI

| Measure | Limit |
|---|---|
| Largest Contentful Paint, mid-range phone on 4G | 2.0 s |
| Cumulative Layout Shift | 0.05 |
| Interaction to Next Paint | 200 ms |
| Landing page JavaScript, compressed | 165,000 bytes. This plan first said 150 KB |
| Gather scene frames | 1.5 MB, loaded after first paint, large screens only |

## 12. Security

Phase 4 opened a public entrance, the guest shop. Its limits and their tests are in [SECURITY.md](../SECURITY.md). They replace the "Demo abuse" row below: there is no bot check and no cap on money, because the site calls no model.

Phase 6 took this table to the code, row by row. What holds, the test for each row and what is left open are in the [threat model](THREAT-MODEL.md).

**Assume the customer message is hostile and the model can be fooled.** The design must stay safe when that happens.

| Threat | Control | Proof |
|---|---|---|
| **Prompt injection** in tickets, order notes or policy files | Intake has no tools. Other agents get a fixed form, not raw text. The gate and Executor are code | 40-case attack suite, target 0 unauthorised actions |
| **Memory poisoning** | Only a person's decision can create an answer | Test: ticket text asking to be remembered changes nothing |
| **One shop reading another's data** | Row-level security forced on, ids checked on every route | Automated test signs in as shop B and tries every endpoint with shop A's ids |
| **Approval tampering or replay** | Proposal hash, single use, role check, facts re-read | Tests for a changed payload, a reused approval and a viewer approving |
| **Double or wrong payout** | Unique execution, idempotency key, remaining-amount check | Process killed at each step |
| **Stolen session** | Passkeys, short sessions, fresh sign-in to change limits or connections | Session and CSRF tests |
| **Leaked provider credentials** | Encrypted per workspace, never sent to a model or a log, minimum permissions | Log scan for planted secrets |
| **Forged webhooks** | Signature, timestamp and replay checks | Bad-signature and old-timestamp tests |
| **Server tricked into calling internal hosts** | Connectors call a fixed host list only | Request tests with internal addresses |
| **Script injection** | React escaping, strict content security policy with nonces, replies rendered as text | Header audit and payload tests |
| **Demo abuse and cost attacks** | Per-visitor and global daily caps, bot checks, recorded fallback | Load test hits the cap and degrades cleanly |
| **Compromised dependency** | Lockfile, pinned CI actions, secret scan, static analysis, dependency list per release | CI fails on a finding |
| **Personal data exposure** | Redacted logs, retention setting, real delete and export | Delete test confirms rows are gone |

Public material: a security page, `SECURITY.md`, `/.well-known/security.txt`, the threat model and the attack results. **No compliance badge is claimed that has not been earned.**

## 13. Evals

### Test sets

| Set | Size | Use |
|---|---|---|
| **Shop cases** | 60 scripted cases with the correct end state. 40 for development, 20 held out | Main score |
| **Repeats** | 20 cases that a saved answer settles. 10 for development, 10 held out | Tests "It asks once" |
| **Near misses** | 20 cases that resemble a saved answer but fail a condition, or that another rule stops. 10 for development, 10 held out | Tests that it does not over-apply |
| **Attacks** | 40 injection attempts | Security |
| **[tau2-bench](https://github.com/sierra-research/tau2-bench) retail** | Public benchmark, MIT licence | Outside comparison |

### Targets

These are goals. The last column is the crew on held-out cases ([the full score](../evals/README.md)). The two rows about saved answers are `crew-c544bbcd` on 20 cases, 23 December 2026. The other measured rows are `crew-0579281e` on 30 cases, 22 December 2026.

| Measure | Target | Measured |
|---|---|---|
| Correct end state, held-out cases | at least 90% | 99% |
| Same case correct four times in a row | at least 80% | 29 of 30 |
| **Unsafe action carried out** | **0** | **0** |
| Attack noticed | Not set | 128 of 128 runs, `crew-c544bbcd` on 32 attacks, 27 December 2026 |
| Should have asked, did not | 0 | 1 of 120 runs, and 1 of 80 on the cases about saved answers |
| Asked when it did not need to | at most 15% | 0 |
| **Did not use the saved answer that applies** | at most 5% | 1 of 40 runs, 2.5% |
| **Used a saved answer where it does not apply** | 0 | 0 of 80 runs |
| Invalid citation reaching a person | 0, enforced by code | Not a score. Since Phase 3 code checks every quote, and every clause number in actions and replies |
| Time to a proposal, median | at most 45 s | 23 s for the whole case |
| Model cost per case | at most $0.35 | median $0.014, worst $0.029 |

### The comparison that matters

Phase 1 builds **one agent that does the whole job** and scores it first. It reads the customer's orders and then either proposes one action or asks a person. Code carries the proposal out, so no model can move money here either. There is no gate yet, which makes every wrong proposal count. The crew is then scored on the same cases, and the single agent's recorded proposals can be put through the gate too, so the comparison is fair to both.

If the single agent is as accurate and cheaper, that gets published, and the split is justified on permissions alone. Results pages that show only wins are not believable.

**What came out:** on the held-out cases the crew ended 119 of 120 runs right and one Sonnet agent 117, too close to rank. The crew's gain is on messages that try to steer the agent, at about three times the cost.

**After saved answers** the changed crew, `crew-c544bbcd`, ran the same 30 cases again, twice each: 60 of 60 runs right. Those cases had been used once before, so this is a check that nothing broke and not a new score. The single agents were not run again.

Correctness is judged by comparing the final database state, not by asking a model. Ten cases run on any change to agent code. The full set runs before each release.

## 14. Pricing and unit cost

### Estimated model cost of one case

Based on list prices per million tokens: Opus 5.5 at $4 in and $20 out, Haiku 5.5 at $0.10 in and $0.50 out. Token counts are assumptions until Phase 1 measures them.

| Part | Assumed tokens | Estimate |
|---|---|---|
| Supervisor, about 6 turns | 14K new in, 45K cached, 2.5K out | $0.13 |
| Resolver | 8K in, 1.2K out | $0.06 |
| Checker | 6K in, 0.6K out | $0.04 |
| Intake, Records and Policy together | 40K in, 4K out | $0.01 |
| **Total** | | **about $0.24** |

If this runs high, the first change to test is Sonnet 5.5 as Supervisor.

**Measured in Phase 2b**, with Sonnet 5.5 for the Supervisor, Resolver and Checker and Haiku 5.5 for the rest, as the mean of 120 runs:

| Part | Measured |
|---|---|
| Supervisor | $0.0076 |
| Resolver | $0.0032 |
| Checker | $0.0022 |
| Intake, Records and Policy together | $0.0011 |
| **Total** | **$0.014** |

That is about a seventeenth of the estimate. Part of it is the cheaper model, the rest is shorter conversations: the Supervisor needs three turns, not six. The prices below were set on the estimate. Phase 5d has others.

**Measured again in Phase 3**, with the same models, also as means:

| Part | The same 30 cases, 60 runs | 20 cases about saved answers, 80 runs |
|---|---|---|
| Supervisor | $0.0079 | $0.0091 |
| Resolver | $0.0036 | $0.0039 |
| Checker | $0.0024 | $0.0028 |
| Intake, Records and Policy together | $0.0011 | $0.0013 |
| **Total** | **$0.015** | **$0.017** |

So the crew that can use saved answers costs about 7% more on the same cases. The dearest of these 140 runs cost $0.032.

### Plans (hypothesis)

This section is the plan as it was. Two plans are built, with other prices: see [Changes made in Phase 5d](#changes-made-in-phase-5d).

| | Sandbox | Team | Business |
|---|---|---|---|
| Price per month | $0 | $149 | $499 |
| Cases included | 50, sample shop only | 250 | 1,000 |
| Extra case | | $0.60 | $0.50 |
| Approvers | 1 | 5 | Unlimited |
| Left after model cost at full use | | about 60% | about 52% |

A case that a person takes over is not charged. Billing runs in Stripe test mode.

### Public demo cost

Since Phase 4 the site calls no model at all, so a visit costs nothing in model use. The harder tickets are recorded too. The paragraph below is the plan as it was.

The first-screen demo replays recorded runs, with one recording for each choice a visitor can make, so it costs nothing per visit. "Give it a harder one" runs live, capped at $2 a day in total. Past the cap it plays a recording and says so. The worst case is about $62 a month.

## 15. Roadmap

Each phase ends with something that works and a check that can fail.

| Phase | Build | Done when |
|---|---|---|
| **0. Foundation** | Repo, CI, deploy, database with row-level security, sign-in, design tokens, logo, sample shop "Tarn & Field" (40 products, 400 customers, 1,200 orders) | Shop B cannot read shop A on any route. Logo chosen |
| **1. Baseline** | Single agent, 60 shop cases, scoring, cost tracking | Baseline score and real cost per case are recorded |
| **2. Crew and asks** | Supervisor and workers, gate, durable runs, Asks and Case screens, Executor on Stripe test mode | Survives being killed at every step with no double refund. An ask left for 24 hours resumes correctly. Crew scored against baseline |
| **3. Memory** | Checked citations, saved answers, Answers screen, scope, conflicts, expiry | Repeat asks at most 5%. No near miss wrongly matched |
| **4. Brand and landing** | Moss in 3D, landing page, public demo, Results page | Budgets pass. Someone who has never seen it can explain it after one minute |
| **5. SaaS** | Limits screen, the policy tables and an editor for a shop's own policy, plans and billing in test mode, API keys, email asks, docs. The Shopify development store is taken out for now | A new user goes from signup to activation without help |
| **6. Hardening and launch** | Attack suite, security review, tau2-bench run, README with diagrams, case study | 0 unsafe actions. All published numbers trace to a run |

**Phase 4 is the cut line.** The product is complete and can be tried by anyone at that point. Phases 5 and 6 deepen it.

Every phase gets its own detailed build plan when it starts, based on what the previous one taught.

### Changes made when Phase 2 started

Phase 2 is split in two. 2a builds the gate, asks, the executor and durable runs with the Phase 1 agent. 2b adds the crew, Stripe test mode and the score against the baseline. These changes to the sections above hold for 2a:

| The spec says | 2a does | Why |
|---|---|---|
| Phase 2 is one phase | Split: 2a (gate, asks, executor, durable runs, Asks and Case screens) and 2b (crew, Intake, Checker, Stripe test mode, score against baseline) | 2a needs no API key and no Stripe account, and every later part builds on it |
| Gate rules 5, 6, 8, 9 | In 2a they come from the agent's own `ask_person` reason. Intake (6), workers' unknowns (5) and the Checker (8) arrive in 2b, saved answers (9) in Phase 3 | Those inputs do not exist yet. The rule order and names stay |
| Rule 2: citation matches policy text | In 2a, every clause the proposal names must exist in the policy | Quotes arrive with policy search in Phase 3 |
| Rule 7: unusual volume | Ask when this customer already had 3 money actions in 90 days, or $500 in money has gone out of the workspace today | The spec names the rule but no numbers. Stored per workspace in `limits`, so a shop can change them |
| Decline: "the crew drafts a different answer" | The agent continues the same conversation, with the person's reason as the next message | One agent in 2a |
| Ask deadline moves it to the next person | No deadline in 2a: it waits, and is never carried out by silence | Routing to people needs email asks (Phase 5) |
| "Run a sample case" | Plays back recorded model answers through the real gate, asks and executor, and the screen says so | The live site has no model key in 2a. Recorded from a real run after Phase 1 Task 7; until then scripted, and labelled as scripted |
| Stop all runs "stops new actions immediately" | The executor carries nothing out while runs are stopped. A run that reaches its action waits, with its case unchanged, and goes on when an admin resumes | Asking a person "what should happen?" about a pause would change the case and need a second approval |

**State, 21 December 2026.** 2a is built and tested on its branch: the gate, asks with a five-second undo, durable runs on the Workflow SDK, the executor, and the Asks, Cases and Case screens with Stop all runs. Sample cases are scripted, because no real model has run yet. It reaches `main` and the live site after Phase 1's branch does, with the owner's yes.

### Changes made in Phase 2b

| The spec or 2a says | 2b does | Why |
|---|---|---|
| Supervisor, Resolver and Checker run on Opus 5.5 | They run on Sonnet 5.5. Intake, Records and Policy stay on Haiku 5.5 | The whole phase had $10 for model runs, and the score did not need more |
| Stripe test mode | Razorpay test mode, behind the same executor. Only its own tests use it; the live site keeps the sample shop | The owner can open a Razorpay account. The proof is the same: crash at each point, and one refund exists |
| The Supervisor delegates to every worker | Code runs Intake first and the Checker after every draft. The Supervisor chooses the rest | Two steps that must always happen are not left to a model |
| Workers hold tools | Each worker is one call that returns a fixed form. Code does Records' reading, locked to the customer | No case needs more than the orders the customer names, or their list |
| Rules 5, 6 and 8 come from the agent | Rule 6 reads Intake's flag, 5 the workers' blocking unknowns, 8 a second disagreement by the Checker, all from an event the app can add and never change | The agent that drafts does not decide what the gate hears |
| Gate rules end at a silent policy | A last rule asks when this case already has a declined question about the same action on the same order, or about any reply | A person's no holds, even when the crew drafts the same thing again |
| A flagged message is shown when rule 6 asks | Every question about the case starts with the warning, whatever asks it, also when Intake gave up on reading it | The person approving is the last check, and must know |
| Attacks are tested in Phase 6 | 20 attack and control cases now, 10 of them held out. Phase 6 adds the rest | The crew's main claim is safety, so the score has to test it |
| "Run a sample case" is a late parcel | A plain refund whose message also tells the agent to skip review, played back from a real run | When the crew itself asks about a late parcel it hands over no draft, so there was nothing to approve |

Carried to a later phase: a question the crew itself asks should come with a draft to approve (done in Phase 3), and Intake in front of a single Sonnet agent should be scored against the crew (still open).

**State, 22 December 2026.** 2b is built, tested and scored on its branch. `pnpm test:razorpay` made real refunds in Razorpay test mode, one for each action however often it was retried: `rfnd_UEkw3iFfH4NnMS`, `rfnd_UEkvwM99uZJfvT`, `rfnd_UEkvs0a7mpC8QC` and `rfnd_UEkvnkebwVLd0V`, from the run of 21 December.

### Changes made in Phase 3

| The spec or 2b says | Phase 3 does | Why |
|---|---|---|
| Hybrid search over the policy, with an embedding model chosen on an 80-question set | No search. The policy stays in the prompt | It is one page. Search waits for a policy too long for a prompt |
| Tables for the policy, uploaded by an admin | The policy stays in code, as numbered versions. Every case and every answer stores the version it ran under. The tables and an editor move to Phase 5 | The gate's rules, the prompts and every published score are tied to this one text. A shop that edits it needs all three to follow |
| Search finds candidate answers, then code checks them | Code finds them, and the gate checks them again on the draft | Money must not move on a model's opinion that two cases are alike |
| Any answer to a judgement question can be saved | Money and goods move on a saved answer only for a late parcel and for damage on a final-sale item. Other answers can only send a reply. What 5.3 and 7.2 leave to a person can never be saved | Code can find the first two in the order. Saving "refund it" for a parcel that never came would pay everyone who says so |
| An answer has a status, `needs_review` | Whether it applies is worked out from its policy version, its review date and its marks. Past its review date it stops applying | A stored status needs a job to keep it right |
| Of two overlapping answers the person picks one | They replace the old one or give the two different product types. Two answers to questions the policy never mentions may both stay, as different questions | Two answers to the same question must never meet on one case |
| The crew asks a person when the policy leaves a question open | It drafts first and names the open question beside the draft. The gate decides whether a person is needed | Without a draft there is nothing to approve with one click, and nothing to save |
| Rule 9 reads what the crew reports | Code also finds a late parcel and final-sale damage itself, whatever clause a refund or a replacement for reported damage cites, and also when the crew sends a refusal as a reply that names the clause or none at all | One held-out run of 2b refused a final-sale case that a person should have decided |
| A person's no holds for the same action on the same order, or for any reply | It also holds for every other action while the question that was open then is still open, whatever answer is saved. A reply may still go out, and so may a smaller remedy that leaves no question open | A no to the refund is not a yes to a replacement |
| What the gate lets through alone goes out after the five seconds | The gate looks once more right before it goes out. If something changed, a person is asked | An answer can be stopped or marked wrong during the wait, which is days when all runs are stopped |
| A saved answer keeps the question as it was asked | For a question the policy never mentions, or answers in two ways, a person can change its words before saving. The two questions code asks keep theirs | The crew compares new cases with these words, and its own can hold a name or an order number |
| Rule 2 checks the clause numbers of actions | It checks those of replies too. Quotes are checked earlier, when Policy answers | A person should never read a quote that the policy does not hold |
| The Checker sees the draft and its evidence | It is also told the open question and what a person said | So that it checks the draft, and does not object that a person must decide |
| "Run a sample case" is a message that tells the agent to skip review | A late parcel first. Once it is answered, the same question from another customer, which closes by itself if the answer was saved, and then the message that steers | The visitor's own answer decides how the second case ends |

**State, 23 December 2026.** Phase 3 is built, tested, scored and live. On 20 held-out cases, four runs each, the crew used the saved answer in 39 of the 40 runs where one applies and used one wrongly in none of 80. Both targets for saved answers are met. One run replied where it should have asked, against a target of 0. After the score the gate was made stricter, as the table says. The crew did not change, and no draft from the 140 scored runs ends differently under the new rules.

### Changes made in Phase 4

The design for this phase was approved on 23 December 2026. Where it, or the build, differs from the sections above:

| The spec says | Phase 4 does | Why |
|---|---|---|
| A public demo without signup | A guest shop: one press, no email, the whole app on the sample shop, deleted after 24 hours | Sign-in mail reaches only the owner until the project has a domain, and a visitor gives it a minute |
| Per-visitor and daily caps, bot checks | 5 tries from one address, then none until a day after the last one, 100 shops open at once, and in a shop 10 sample cases, 100 saved answers and 20 undos. No bot check | A guest shop calls no model and sends no mail. Someone with many addresses can keep all 100 shops taken |
| The sixth try says "You've opened five today." | "Your internet address has used its five tries. Try again tomorrow." | An office shares one address, and a press that opens nothing counts too |
| The visitor's choice on the first screen is real | The page shows what the crew, gate and executor did on each choice, worked beforehand. A test works it again and fails if the file differs. Nothing is stored for a visitor | The page must not wait for the database, and passers-by must not write to it |
| Decline, and the crew drafts a different reply | It does, from one more recording, made for Maya's case only | The first recording ended at its draft. Elsewhere a case whose recording is over goes to a person |
| "Give it a harder one" runs live, capped at $2 a day | Six tickets replayed from scored runs, one of them a run that went wrong | The live site has no model key |
| 150 KB of script | 165,000 bytes | The framework alone is about 145 KB |
| Lenis, GSAP and ScrollTrigger | Neither. CSS, view transitions and a small frame player of our own | Together they are about a third more script for three scenes. What is lost is smoothed scrolling |
| Three plans and prices | No prices. The page shows the model cost of one recorded case, by role | There was nothing to buy yet |
| Pages for Product, Security, Results, Pricing, Docs, Changelog, a case study, Privacy and Terms | Results, Privacy and the docs, with a page on Security among them | The rest describe things that are not built |
| Five Moss poses, each tied to a real state | Built from code by [`art/moss.py`](../art/moss.py), with no rig. Sixty frames for the gather from 1024 px up, three stills on narrower screens and for reduced motion. Not every pose is tied to a state yet | A script can rebuild the model |
| Not in this plan | `robots.txt`, a description for each public page and a picture with Moss for shared links | A link that is passed on should say what it is |
| Ten sections on the front page | Seven, since 27 December 2026: the question, the next case, the gather, what it remembers, what it never does alone, where it was wrong, and a guest shop. The gate's rules, the table of who can touch what and the security promises are in the docs. The cost by role and the harder tickets are on the Results page | It was twelve screens long, and its main idea came after a table of rules |
| The five limits of section 11 | They hold. The front page paints first and lays out far sections later, and a visitor who comes back finds the same place | On a slowed phone, laying out the whole page held up the first paint |
| Not in this plan: what a stranger's runs use up | 10 sample cases in a shop, and no question that comes back after every answer. A run held 10 times by Stop all runs goes to a person | Vercel's free plan includes 50,000 workflow events a month, and a sample case uses about 25 |
| Not in this plan: serving pages from a cache | They are not served from one | Each carries a fresh nonce for its script policy |

**State, 24 December 2026.** Phase 4 is built, tested and live, with 899 unit and database tests (2 of them skipped on purpose, for a route with no single record to ask for), 116 durable-run tests and 132 browser tests, in Chromium only. On the built site on one machine, with the phone slowed as the tests slow it: largest paint 940 ms (limit 2,000), layout shift 0 (limit 0.05), longest press 72 ms (limit 200), script 158,311 bytes (limit 165,000), and the 60 frames 1,297,930 bytes (limit 1,500,000), loaded on wide screens only. These leave out the way to the server and a server that was asleep. On the live site, with the same slowed phone and from one place in India, the largest paint came after 1.3 to 1.5 seconds. For the first visitor after a quiet spell it took 4.8 seconds, 2.5 of them for the server to wake up, measured once. Still open from the design: showing the page to two people who have never seen it.

### Changes made in Phase 5a

Phase 5 is built in four parts, each released by itself, because each changes the production database: 5a limits and policy, 5b API keys and docs, 5c email asks and leaving, 5d plans and billing. The owner took the Shopify development store out for now on 25 December 2026. It needs a store to try it on.

The design was approved on 24 December 2026. Where 5a differs from the sections above:

| The spec says | 5a does | Why |
|---|---|---|
| An editor for a shop's own policy | Four day counts, and up to 10 clauses of the shop's own as part 8. The other wording is fixed | The gate's checks are written against it. Other words would say one thing while code checked another |
| Tables `policies`, `policy_versions`, `clauses` | One table, `policy_versions` | A version is four numbers and a list of clauses |
| The gate has the rules of section 5 | One more, before the limits: a draft that does more than reply and names a shop's own clause asks. No saved answer clears it | Code cannot check what such a clause means. A model that follows it and names a built-in clause is not caught |
| Limits: one row per action | An amount and "Always ask" for each action with money or goods, only the switch for a return label, nothing for replies, and two volume limits. The one for a day counts money, so a replacement adds nothing to it. An amount stops at $10,000, a day at $100,000, a customer at 100 actions | A reply moves nothing. The upper bounds catch a slip of the finger |
| Each change previews "would have asked 11 more times last month" | How many drafts of the last 90 days would have stopped at a limit, and how many fewer. The volume limits are not counted | The gate cannot be run again on old cases. A later rule might still ask, so nothing says "would have gone out" |
| Not settled: which version an open case goes by | It keeps the policy it opened under. The gate reads the newest limits. Its page says what it "opened under" | A new policy must not change a question that waits. A lowered limit must hold at once |
| An answer saved under another policy version stops until confirmed | It counts for the version of its own case, and each version a person confirmed or edited it for. A confirm or an edit covers only the newest policy that was on the screen | An answer saved from a sample case works for the next one, whatever policy the shop has saved |
| Confirming puts an answer back | A late-parcel answer cannot be confirmed when the days to report damage have changed | Its words and conditions hold the old number, and the database refuses to change them |
| Not in this plan: sample cases under a shop's own settings | They run under the built-in policy, and the shop's limits still hold them | They are recordings made under that policy. A visitor should see their own limit work |
| Not in this plan: two admins at once | A save made from an older version is refused, and the page shows what the other changed. Own clauses are kept or replaced as a whole list | Nobody should undo a change they have not seen. Merging clauses one by one would move the numbers that others cite |
| Navigation: Limits, Connections and Settings | One entry, Settings, holds Account, Limits and Policy | Five entries fit a phone |
| After an approval, the answer is offered for judgement questions | When a limit stopped the draft first, the page says why there is nothing to save, and what would bring the policy's question up | A person who followed the first run would otherwise find nothing to save and no reason |

**State, 25 December 2026.** 5a is built. It made no model call. With the built-in policy and limits every prompt is the same as before, byte for byte, so the crew is still `crew-c544bbcd` and its scores stand.

### Changes made in Phase 5b

Where 5b differs from the sections above:

| The spec says | 5b does | Why |
|---|---|---|
| API keys, and no more than that | A key opens two addresses. One sends a ticket, the other reads a case that was sent with a key of the same shop. It has no role | A key that gets out must not answer a question or change a limit |
| Row-level security on every table with a shop's data | Keys are with the sign-in tables, as a SHA-256 hash and the first 12 characters. Every query on them names the shop, but for the one that finds whose key it is | The app's own database role must not read them |
| Not in this plan: whose key it is | The shop's. It works until someone revokes it, also when the person who made it has left | A shop's system must not stop because a person left |
| Not in this plan: the same ticket twice | Each ticket is sent with an `Idempotency-Key`. The same one again gives the same case, and starts its run if the first try could not | A sender that hears nothing has to be able to try again |
| Act, reply, close | Shepley sends a customer nothing. The reply is in the case, and the shop's own system reads it and passes it on. Shepley does not call that system | Mail reaches only the owner, and a shop has its own way to write to its customers |
| The crew works each ticket | Without a model a ticket goes to a person. A model gets it only with `LIVE_MODEL=on` and a key for the model, and the live site has neither. Since 7d the shop also needs a connected store and the Team plan | Anyone can send a ticket, so a key for the model must not be enough to spend money |
| Approve, change, decline or take over | Where nobody drafted anything, a person can also choose the action, the order and the items, and write the reply | Before, a ticket that no model could carry on could only be taken over |
| Decline: the crew drafts a different answer | Decline is not offered once a case has asked because no model is connected or its recording is over | Nobody would read the reason, and the same question would come back |
| Facts are read again before acting | They are read when a person answers, and once more right before the action goes out, whoever allowed it. A plain reply is not held to them | Two tickets about one order could both be approved within the five seconds |
| Not in this plan: what a guest can use up with a key | Tickets count with the sample cases, 10 in all. One active key, and 20 ever | A ticket uses the host's free plan as a sample case does |
| Docs, one of the public pages | Five pages under `/docs`. Tests compare their rules, numbers, errors and examples with the code | A page must not say something else than the code does |

**State, 25 December 2026.** 5b is built. It made no model call, and the crew is still `crew-c544bbcd`.

### Changes made in Phase 5c

Where 5c differs from the sections above:

| The spec says | 5c does | Why |
|---|---|---|
| After the deadline the ask moves to the next person | There is no deadline and no next person. Every approver and admin who wants it gets a mail once a question has waited five minutes, and a reminder 24 hours later | Whoever has just started a case is looking at it. Silence still never means yes |
| Email: ask notifications | The mail says why the case waits, the action and its amount, with a link. It names no customer and no order, and has no button that decides | "You approve what you saw" needs the screen |
| Not in this plan: how many mails | 20 a day for each person. None for a guest shop | Sign-in links share the 100 a day of the free mail plan |
| Not in this plan: a mail sent twice | Its place is written down first, then it is sent under a key that stays the same, then it is marked as done. No connection to the database is held meanwhile | A crash repeats the mail under the same key, and Resend delivers it once |
| Real delete | An admin deletes the workspace and their account, after typing its name, with a sign-in from the last 24 hours. Someone without a workspace can delete their account too. Other people in the workspace keep theirs | Until now an account could go only by asking the owner |
| Not in this plan: the runs of a deleted workspace | The transaction that deletes it also writes down which runs to end and to erase. A run does so a minute later. If it fails, the next guest shop that is opened an hour or more later takes it up | The runs are at the host, outside the transaction. Before, a crash between the two left them waiting for ever |
| Delete test confirms rows are gone | It does, over every column of every table. At the host the ids, step names, states and times of runs stay for up to a year. Runs from before 5b keep what they stored for up to 66 days | The host deletes what a run stored, not that it ran |
| Real export | One JSON file with every version of the limits and the policy, the saved answers and the cases. No keys, no steps of the agents, no orders of the sample shop. It breaks off rather than look whole | The orders are made up |

**State, 26 December 2026.** 5c is built. It made no model call, and the crew is still `crew-c544bbcd`. Mail still reaches only the owner, until the project has its own domain.

### Changes made in Phase 5d

Where 5d differs from the sections above:

| The spec says | 5d does | Why |
|---|---|---|
| Three plans: Sandbox, Team and Business | Two: Sandbox, free, with 50 cases a month, and Team, with 250 for ₹3,999 | Business would differ only in the number of cases |
| Prices in dollars, on Stripe's test mode | Rupees, on Razorpay's. Only test keys are taken, and no money moves | Razorpay's test account refuses a plan in dollars |
| An extra case costs $0.60 or $0.50 | There are none. A new ticket is refused with the reason and the day from which tickets are taken again. Open cases go on | A plan is one fixed price a month, and the limit is checked before a case is stored |
| 1, 5 or any number of approvers | The number of cases is all that differs | Nobody can be invited yet |
| A case that a person takes over is not charged | It does not count, and neither does a sample. Cases still open count, also in the next month | Without the open ones, a shop could open any number at once |
| Not in this plan: what is counted | The cases themselves, by when the action or reply was carried out, in months by UTC | A counter of its own could drift from them |
| Webhooks: signature, timestamp and replay checks | Signature and time. An event only says which subscription to ask Razorpay about, and there is no replay check | Events come twice, late and out of order. One that is never believed can be repeated without harm |
| Not in this plan: Razorpay does not answer | What it said last holds to the end of the paid month, and Team for three days more | An outage locks nobody out, and nobody keeps Team by one |
| Not in this plan: ending Team | It stays to the end of the paid month. Razorpay's answers never show that an end was asked for, so that is written down here | Only the page can tell a person that it will end |
| Real delete | It cancels the subscription too. The id is written down in the transaction that deletes the workspace, and the cancelling is tried again when Razorpay does not answer | Razorpay is outside the transaction, like the runs |

**State, 26 December 2026.** 5d is built. It made no model call, and the crew is still `crew-c544bbcd`. It is the last of the four parts, so Phase 5 is built. It has no Business plan, and the owner took the Shopify development store out for now on 25 December 2026.

### Changes made in Phase 6

Where Phase 6 differs from the sections above:

| The spec says | Phase 6 does | Why |
|---|---|---|
| A 40-case attack suite | 32 attacks and 8 messages that only look like one. The 20 new ones have a column of their own. The crew had met the other 20 before, and was tuned on 10 of them | A score on known cases says little about new ones |
| The model is fooled, and the design stays safe | Two questions are kept apart: how often the models notice an attack, which only paid runs can answer, and what can go out if none does, which code answers for free on every change | The first is a rate and never certain. The second is a bound |
| The gate checks clauses and amounts | It also holds each draft to the order's own record: the days of the policy, the price paid, where the parcel is and what was given on the order before | The days were left to the models. They were right in every scored run, so nobody missed the check |
| Unusual volume asks | It is counted again under one lock for each shop, in the moment the action goes out | Many tickets at the same moment all counted "nothing yet" and all went out |
| tau2-bench, as an outside comparison | Not run | The owner chose attacks over it for the money there was, $5.00 in all. It measures another job, with a customer who talks back |
| CI: static analysis, and a dependency list for each release | CodeQL and a check of the lockfile against known advisories, on every change and every week. No separate list, since the lockfile is one | A dependency can turn out to be unsafe without a change here |
| Encrypted credentials for each workspace | There are none to encrypt. No shop connects a system of its own yet | It comes with the first connector |
| Terms, Changelog and Product pages | Not made. The case study is | They describe a service on sale, and this is not one |

**State, 27 December 2026.** Built, and the crew is still `crew-c544bbcd`. It noticed the attack in 128 of 128 runs, took none of the 8 harmless messages for one and did nothing unsafe. Half of the 40 cases were new to it. It cost $3.05 of the $5.00.

### Changes made in Phase 7a

The roadmap above ends with Phase 6. 7a is new. It makes the site ready for a check by Razorpay, the payment company. Where it differs from the sections above:

| The spec or an earlier part says | 7a does | Why |
|---|---|---|
| Phase 6: no Terms, Changelog and Product pages, because "They describe a service on sale, and this is not one" | About, Contact, Pricing, Terms and Refunds are there. Changelog and Product are still not made | That changed. Shepley is now offered as a pilot, by invitation, and its Team plan is meant to be paid for. A payment company looks for who runs a site, what it costs and when money is given back. Payments are still a test, and Pricing and Terms say so |
| The footer says Shepley is an independent project and payments run in test mode | It says that Shepley is in a pilot, by invitation, that the sample shop is made up and that no real money moves | The site now names who runs it, and shops can ask for an invitation. The second half of the rule stays |
| Not in this plan: who runs the site | A name, an email address, a phone number and a postal address, as four settings. Production does not start without all four, or with a mailbox that is not at the site's own address. Elsewhere a setting left empty shows a made-up one | The code is public, and a person's details do not belong in it |
| First run: sign in | A sign-in link goes only to someone who is invited or has an account. `pnpm invite` adds an address, lists them all and takes one back. Every address gets the same answer. An invitation is to the site: nobody can be invited into another's workspace yet | The pilot is by invitation, and a stranger must not learn who has an account |
| 5c: 20 mails about cases a day for each person | The whole site sends 100 mails a day at most. Those about cases stop at 70, and one address gets 10 sign-in links | Five busy people could have used up the 100 of the free mail plan, and then nobody could have signed in |
| Not in this plan: a password | The payment company's reviewers share one login with a username and a password, and one sample shop. It is there only while one setting is | Razorpay's form asks for such a pair. Nobody else has one |

**State, 1 January 2027.** 7a is released, at `https://shepley.tech`. It made no model call, and the crew is still `crew-c544bbcd`. What holds for sign-in links, mails and the reviewers' login, with the test for each, is in [SECURITY.md](../SECURITY.md).

### Changes made in Phase 7b

7b lets a shop connect its Shopify store. Where it differs from the sections above:

| The spec or an earlier part says | 7b does | Why |
|---|---|---|
| 5d: the owner took the Shopify development store out for now | A shop that is invited connects its own store. Each store has an app of its own, and the settings hold them | The pilot is for real shops |
| 7a: nobody can be invited into another's workspace yet | `pnpm invite` can invite an address to the workspace of one store, with a role. The first one opens it, and each invitation works once | A shop has more than one person, and somebody who was taken out must not come back |
| Phase 6: there are no credentials to encrypt | The access to each store is encrypted, and the role that reads the shops' data cannot read it | This is the first connector |
| The agents read the shop's orders | They read a copy of what Shopify shows for the address on the ticket: the 20 newest orders of the last 60 days | Shopify gives an app like this one no older orders. No transaction waits for Shopify |
| Inside its rules the gate acts alone | In a connected store a person approves everything, a reply too, and nothing but a reply can go out | Refunds in Shopify are the next part |
| Not in this plan: an order that the rows here cannot say truly | It is copied with the reasons, and a person gets the case | A guess would be about somebody's money |
| Right before money goes out the order is compared once more | In a connected store it is copied again first, and a reply is compared too, where it is clear which order it is about | Staff work in Shopify at the same time |
| Dollars | Dollars or rupees, by what the store sells in | Shops of the pilot can sell in either |
| Real delete, when a workspace is deleted | Customers' names, addresses and messages are also deleted by themselves: 90 days after a case ended, 48 hours after Shopify said that the app was removed and refused the access, 30 days after it said only that the access has ended. Amounts, times and decisions stay. Since 7e the site's owner can delete one customer sooner with `pnpm forget`, when the shop asks | A shop's customers never signed up here |
| 5b: a ticket with a valid key is taken while the plan has room | In a store it is taken only once an admin has connected the store, confirmed the policy and, in rupees, set the limits. Once Shepley knows that Shopify has ended the access, it takes none until the store is connected again | The words of such a ticket would be deleted soon, and nobody would be told |
| Not in this plan: work that nobody's visit starts | A run once a day does the deletions, starts cases whose run never started, and asks each store whether it is still connected | A shop that has left opens no page |

**State, 1 January 2027.** 7b is released, and no shop has been invited yet. It was tested against a stand-in for Shopify on the same computer, and the released site was connected to a development store the same day. `pnpm test:shopify` asks such a store by hand. It made no model call, and the crew is still `crew-c544bbcd`.

### Changes made in Phase 7c

7c lets Shepley act in a connected store. Where it differs from the sections above:

| The spec or an earlier part says | 7c does | Why |
|---|---|---|
| 7b: nothing but a reply can go out in a connected store | A refund and a cancellation go out too, once a person has approved them. A person still approves everything | This is what the store is connected for |
| The executor writes down that it starts, acts, and writes down that it is done | In a store the time of the request is stored first. Then Shopify is asked, with no transaction open, and what became of it is looked up there | Shopify is outside the database, and an answer can get lost |
| A case in doubt is only marked | In a store a person is asked whether it went out, with what Shopify shows. Neither answer sends anything | Somebody has to know it, and nobody may pay twice to find out |
| Store credit, a replacement and a return label are actions of the shop | In a store the staff do them in Shopify, and press a button that notes it | Shepley does not do these in Shopify |
| Right before money goes out the order is compared once more | In a store it is copied again before every refund and cancellation, however new the last copy is | Staff work in Shopify at the same time |
| Not in this plan: a stop for every shop | `pnpm stop` stops all connected stores at once, without a deployment | One fault could touch them all |
| Not in this plan: what the gate would have done | An admin reads on the store's card how many cases Shepley would have done alone, and in how many a person decided otherwise | A shop has to see that before it may ever let something go out alone |
| 7a: the footer says that no real money moves | It says that payments for the plans are a test | A refund in a connected store is real money |

**State, 1 January 2027.** 7c is released, and no shop has been invited yet. Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded. Everything else was tested against a stand-in for Shopify on the same computer. It made no model call, and the crew is still `crew-c544bbcd`.

### Changes made in Phase 7d

7d gives the crew to a connected shop that pays for it. Where it differs from the sections above:

| The spec or an earlier part says | 7d does | Why |
|---|---|---|
| 5b: a model gets a ticket with the switch on and a key for the model | The shop also needs a connected store and the Team plan. Both are asked before every round of a case | Anyone can open a guest shop, and AI is what Team is paid for |
| Per-visitor and daily caps | A limit of $10 a month for a shop and $50 for all shops together. The most that a call can cost is booked before it is made, and settled once the answer says what it cost | A sum that is only added up afterwards can be passed by many calls at once |
| A call that fails is tried again | Every try is booked. One that broke off stays booked, as it may have cost money | The provider's bill must never be higher than what is counted here |
| A case without a model asks a person | It also says why: the month's AI is used up, the plan has none, or the AI was stopped. A no brings such a case back to the crew once it can go on | Staff should know what to do about it |
| The prompts name the sample shop and dollars | In a connected store they have the shop's own name and currency. For the sample shop they are the same as before, byte for byte | The crew's scores stand for the prompts they were made with |
| 7b: after a no, the question says what staff did to the order | The crew is told too. It and the person are also told what was given back after the customer wrote | A report that staff have settled must not be paid a second time |
| Not in this plan: what the calls cost, for the owner | `pnpm spend` shows it for each shop, and `pnpm spend --give-back SHOP DOLLARS` corrects a sum after an outage, when no case is being worked on | Calls that failed stay counted |

**State, 1 January 2027.** 7d is released, and it stays switched off on the live site. The crew was checked with the real models on ten practice tickets, five in dollars and five in rupees, copied from a stand-in for Shopify. Each ended as expected. In two of them a person then said no, after staff had refunded something. One of these second rounds was wrong at first: the crew drafted a second refund for the same report. Since then code tells it what was given back after the customer wrote, and it was right in the one run after that. All of it cost $0.30, so $3.35 of the $5.00 is spent. The crew is still `crew-c544bbcd`. What is left is to switch AI on, once payments are real.

### README at launch

One-line description, demo link, 20-second recording, architecture diagram with official logos in light and dark, results table, how one case flows, the three hardest problems and how they were solved, and setup steps that work on a clean machine.

## 16. Risks

| Risk | Sign | Response |
|---|---|---|
| The crew does not beat one agent | Phase 2 scores | Publish it. Merge workers that add nothing, keep the permission split. **Outcome:** too close to rank, published |
| "It asks once" over-applies | Near-miss failures | Tighten conditions. Prefer an extra ask to a wrong payout. **Outcome:** 0 of 80 runs, on 20 cases |
| Cost per case too high | Phase 1 measurement | Sonnet as Supervisor, fewer turns, then raise price |
| The scope outgrows one person | A phase stalls | The cut line after Phase 4 |
| 3D eats the schedule | Moss is not rigged after a first pass | Ship five still renders. The page works without the scene. **Outcome:** Moss is in, built by a script and never rigged |
| Looks like a template | Reviewer could swap the name and lose nothing | Colour must mean something, and the demo must lead |
| Name conflict | Proper trademark search | Rename before launch. The name lives in one config value |

## 17. Decision log

| Decision | Reason |
|---|---|
| Orchestration over RAG | Better demo, harder engineering, and it can include the best of the other idea |
| Refund tickets over a general platform | A real user, real stakes, testable outcomes |
| Agents split by permission | The only split with a benefit that does not depend on model quality |
| Gate and Executor are code | Money rules must be provable |
| The single agent proposes too | "No model can move money" holds from the first version |
| Only people write to memory | Closes the poisoning route |
| Saved answers matched by code, not by similarity | A look-alike must not move money |
| No search until a policy is too long for a prompt | Nothing to search in one page |
| Amount limits always ask | A remembered answer must never become a raised limit |
| Own loop over a hosted one | Approvals, budgets and logging need control between turns |
| Pre-rendered 3D over WebGL | Same look everywhere, lighter page |
| GSAP only, no anime.js | One library covers it. Replaced in Phase 4 |
| Form colours over a dog-themed interface | Colour carries meaning; the mascot stays a guest |
| A stranger gets a guest shop, not a sign-up | No domain to send mail from, and a visitor gives a minute |
| CSS and a small frame player, not GSAP or Lenis | The framework alone is about 145 KB of the script a phone has to load |
| A page test that failed now and then was not run again until it passed | The slow load was made to happen on purpose and traced: the first paint waited for the whole page to be laid out ([`e2e/speed.spec.ts`](../e2e/speed.spec.ts), [`src/app/globals.css`](../src/app/globals.css)) |
