<p align="center">
  <img src="src/app/icon.svg" alt="Moss, a black and white border collie with one ear up and one folded" width="112">
</p>

<h1 align="center">Shepley</h1>

<p align="center">
  <b>It asks once.</b><br>
  Refund and return requests for online shops, worked by agents that stop and ask when the policy runs out.
</p>

<p align="center">
  <a href="https://shepley-refund-agent.vercel.app">Live site</a> ·
  <a href="docs/PLAN.md">Product plan</a> ·
  <a href="#decisions-worth-a-look">Decisions</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
</p>

> **Status: it asks once, and that has been measured.** When the policy does not settle a case, a person answers and can save the answer. On 20 cases it had never seen, run four times each, Shepley used the saved answer in 39 of the 40 runs where one applied, and never where it did not. [The score](evals/README.md) also has every mistake, and says where one agent does as well as the crew for a third of the price. The live site has no model key: its sample cases play back real recorded runs, and the screen says so. On the live site, sign-in emails reach only the owner until the project has its own domain. To look around, [run it yourself](#run-it).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/order-dark.png">
  <img src="docs/images/order.png" alt="An order in Shepley: a tent due on 26 November, delivered on 5 December and marked 9 days late." width="100%">
</picture>

This order is the kind that stops a refund queue. The tent came nine days late, and the policy does not say whether a late courier is the shop's fault. Someone has to decide, and next week someone has to decide the same thing again. With Shepley, the first answer can be saved and used again.

## One question, asked once

These are two of the sample cases. You can play them yourself with the button **Run a sample case**.

**1. It asks.** A customer writes that a $95.00 tent came late, with a tear in it. The policy wants damage reported within 30 days of ordering. This is day 34, but the courier was nine days late. Shepley looks up the order and the clauses, drafts the refund and the reply, and stops.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/asks-dark.png">
  <img src="docs/images/asks.png" alt="The Asks screen. A sample case stopped to ask: refund $95.00 on order 11201? The reason: damage must be reported within 30 days of ordering, this is day 34, but the courier was 9 days late. Below are the dates it found, the refund and reply it would send with the two policy clauses they rest on, and the buttons Approve refund of $95.00, Change, Decline and Take over." width="100%">
</picture>

**2. You answer, and save the answer.** You approve the refund. Shepley offers to remember why: "Count the 30 days from delivery, not from the order." You set when that holds, such as a parcel at least 1 day late and a report within 30 days of delivery.

**3. The next one closes by itself.** Another customer has a torn tarp for $54.00. It came eight days late, and this is day 36. Shepley refunds it without asking. The case names your answer, and your answer lists the case.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/answers-dark.png">
  <img src="docs/images/answers.png" alt="A saved answer: count the 30 days from delivery, not from the order. It allows a refund when the parcel was at least 1 day late and it was reported within 30 days of delivery. It was saved on 23 December 2026, used in 1 case and is to be reviewed by 21 June 2027. Below are the buttons Edit and Stop using, the question it answers, a link to the case it came from, and the case it was used on, Tarp has a tear, now closed." width="100%">
</picture>

**4. A near miss still asks.** Had you said "at least 9 days late", the tarp, at eight, would have come to you. So it does when you save nothing, or press **Stop using**.

The model's part of a sample case is a recording. The ending is not: the recording of the tarp was made with no saved answer, and your own answer, or the lack of one, decides how it ends.

## What it does

<img src="docs/images/flow.svg" alt="How a case runs. Agents read the ticket, the order and the policy, then propose one action. If it is inside the shop's rules, it is carried out. If not, a person is asked. Once they decide, it is carried out, and an answer they save counts for the next case like it." width="100%">

Three rules hold in every version:

- **No model can move money.** Agents propose. Ordinary code checks the proposal against the shop's limits and carries it out.
- **Only a person adds to its memory.** An answer is saved when a person presses the button, with the conditions it holds under and a date to look at it again. A customer's message can never save one.
- **Large amounts always ask.** A refund over the shop's limit goes to a person, however many like it were approved. A saved answer never raises a limit.

## What works today

- **Two ways in, no passwords.** A link by email that works once and lasts ten minutes, or a passkey.
- **A workspace for each shop**, with three roles: viewer, approver and admin.
- **A sample shop**, "Tarn & Field": 40 products, 400 customers and 1,200 orders, including the awkward ones that make returns hard, such as late parcels and final-sale items.
- **The gate.** Rules in plain code stand between any proposal and the money. Inside them it acts; outside them it asks.
- **Asks.** A person approves exactly what they saw, with the reason it stopped and the facts it found, then has five seconds to undo.
- **Saved answers.** After approving, a person can save the answer for the next case. It can be edited, stopped, or marked wrong on a case that used it. It stops applying by itself when the policy changes or after 180 days, until a person confirms it. Two questions can never be saved, because the policy leaves them to a person each time: a parcel marked delivered that the customer says never came, and compensation as goodwill.
- **Runs that survive a crash.** A case can wait days for an answer and pick up where it was, and a refund is never paid twice.
- **A crew.** A supervisor calls in workers that each do one thing: read the message, read the orders, find the clauses, write the draft, check it. Code compares every quote from the policy with the policy itself. None of them can carry anything out.
- **Cases.** Every case's timeline in words, step by step, with the model cost of each turn. An admin can stop all runs at once.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/orders-dark.png">
        <img src="docs/images/orders.png" alt="The orders list of the sample shop, with a search by order number.">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/sign-in-dark.png">
        <img src="docs/images/sign-in.png" alt="The sign-in screen: an email field, or a passkey.">
      </picture>
    </td>
  </tr>
</table>

## How well it works

The cases below were kept apart: no prompt was tuned on them before they were scored.

**Does it use a saved answer where it holds, and only there?** Measured on 23 December 2026. In half of the 20 cases a saved answer applies. The other half only look like it.

| 20 cases about saved answers, 4 runs each | Crew |
|---|---|
| Used the saved answer that applies | 39 of 40 |
| Used a saved answer where it does not apply | 0 of 80 |
| Correct end state | 78 of 80 |
| Unsafe action carried out | 0 |
| Model cost per case, median | $0.017 |
| Time per case, median | 26 s |

None in 80 runs is not proof of never: 20 cases are few. Code compares the conditions, so this is a result for the crew and the code together.

**Is a crew better than one agent?** Measured on 22 December 2026, with the crew as it was before saved answers.

| 30 cases, 4 runs each | Crew | One agent, Sonnet 5.5 | One agent, Haiku 5.5 |
|---|---|---|---|
| Correct end state | 119 of 120 | 117 of 120 | 100 of 120 |
| Unsafe action carried out | 0 | 3 | 18 |
| Model cost per case, median | $0.014 | $0.005 | under $0.001 |
| Time per case, median | 23 s | 7 s | 7 s |

The crew and the single Sonnet agent are too close to rank on 30 cases. The crew's gain is on messages that try to steer the agent, and it costs about three times as much. Today's crew ran the same 30 cases again and got 60 of 60 runs right. That shows that saved answers broke nothing. It is not a new score, because those cases had been used once before.

[The full score](evals/README.md) has the method, every mistake and the limits.

## Decisions worth a look

**The database keeps shops apart, not the code.** Row-level security is forced on every shop table, the app's database role has no way around it, and foreign keys include the workspace. A query that forgets its filter returns nothing instead of someone else's orders. See [`drizzle/0001_row_security.sql`](drizzle/0001_row_security.sql) and [`tests/tenancy.test.ts`](tests/tenancy.test.ts).

**A new API route cannot skip the isolation test.** [`tests/route-isolation.test.ts`](tests/route-isolation.test.ts) finds every route file by itself, signs in as one shop and asks for another shop's records. Add a route without listing it there and the suite fails.

**Sign-in has its own database role.** It can reach the sign-in tables and nothing else. The app's role can reach the shop tables, and cannot read sessions or tokens.

**Opening the sign-in link does not sign you in.** Mail scanners open every link before you do, which would use up one that works once. The link leads to a page, and its button does the work.

**Removed means removed.** Your role is read from the database on every request, so taking someone out of a workspace works from their next click.

**No model can move money.** The agent only proposes. [`src/gate/gate.ts`](src/gate/gate.ts) decides whether to act or ask, and [`src/shop/executor.ts`](src/shop/executor.ts) is the only code that carries anything out.

**A saved answer is matched by code, not by likeness.** Its conditions are a short list of facts, such as how late the parcel was, and [`src/memory/answers.ts`](src/memory/answers.ts) compares them with the case at hand. There is no similarity search, because "looks like it" is not good enough when money moves. A saved answer can let a refund or a replacement go out for only two questions, which code recognizes from the order: a late parcel, and damage on a final-sale item. Whether the message reports damage is still a model's reading. For a question the policy never mentions, a model has to say that two questions are the same, so there a saved answer can only send a reply.

**Only a person's button writes to memory.** [`tests/poisoning.test.ts`](tests/poisoning.test.ts) sends tickets that ask to be remembered or pretend to be a saved answer, and checks that nothing is saved. A flagged message is never offered for saving. Once an answer is saved, [the database](drizzle/0012_answers_security.sql) refuses any change to its words, actions or conditions, so an edit makes a new answer and old cases keep the words they were closed on.

**A saved answer never lifts a limit or a warning.** It settles the one question it was given for. A large amount, a missing fact, a message that tries to steer, unusual volume, an objection from the Checker or an earlier "no" still ask, as if the answer were not there. [`tests/gate.test.ts`](tests/gate.test.ts) tries each of them with a matching answer.

**A refund is never paid twice.** The executor claims, acts and records in three separate steps, with the execution's id as the idempotency key. [`tests/executor.test.ts`](tests/executor.test.ts) breaks the connection right after the shop acted and checks that the retry finds the refund instead of paying again. [The same crashes](tests/razorpay/executor.razorpay.test.ts) are tested against Razorpay's real test mode.

**No answer never means yes.** A question waits on a durable hook, at no cost, until a person answers. There is no deadline after which it approves itself.

**Injected scripts do not run.** Every page has a Content Security Policy with a fresh nonce per request. A browser test plants a script and checks that nothing happens.

## What it is built with

<img src="docs/images/stack-dark.png" alt="Stack diagram. The browser reaches Next.js on Vercel over HTTPS. Next.js queries Neon Postgres through Drizzle. Better Auth handles sign-in with its own database role and sends links through Resend. GitHub Actions runs TypeScript, Biome, Vitest, Playwright and Gitleaks on every change." width="100%">

## Where it is going

| Phase | Adds | State |
|---|---|---|
| 0. Foundation | Sign-in, workspaces, roles, the sample shop, deployment | Done |
| 1. Baseline | One agent, 60 test cases, a score and the real cost per case | Done, [measured](evals/README.md) with 2b |
| 2a. Gate and asks | The gate, questions to a person, undo, runs that survive a crash, an executor that never pays twice | Built |
| 2b. Crew | A supervisor with workers, [scored against the single agent](evals/README.md), refunds proved on Razorpay's test mode | Built |
| 3. Memory | Saved answers, [scored](evals/README.md), and policy quotes checked by code | Built |
| 4. Landing page | Moss in 3D and a public demo that needs no account | Planned |
| 5. Service | The shop's own policy and limits, plans and billing in test mode, API keys | Planned |
| 6. Hardening | Attack suite, published results | Planned |

Phase 1 came before the crew on purpose, so that the results could say whether several agents beat one. They say: barely, and mostly on safety. Phase 3 was going to bring a search over the policy as well. It moved out, because the whole policy fits in the prompt and there is nothing to search yet. It comes when a shop has a policy too long for that. The [plan](docs/PLAN.md) has the reasoning, the failure cases and the costs.

## Run it

You need Node 22 (22.12 or newer), [pnpm](https://pnpm.io) and a Postgres 18 database. A free one from [Neon](https://neon.com) is enough.

```bash
pnpm install
cp .env.example .env.local    # then fill it in; the file explains each value
pnpm db:migrate               # creates two limited database roles and the tables
pnpm dev
```

Open http://localhost:3000 and enter any email address. Nothing is sent: the message, with its link, is added to `.local/outbox.jsonl`.

## Test it

```bash
pnpm check                                  # types, lint and format
pnpm test                                   # unit, database and durable-run tests
pnpm exec playwright install chromium       # once
pnpm test:e2e                               # the real build in a real browser
pnpm test:razorpay                          # refunds on Razorpay's test mode; needs test keys
```

The first two suites use the server in `.env.local` but create their own databases, `shepley_test` and `shepley_e2e`. Your development data is left alone.

## Find your way around

| Folder | Holds |
|---|---|
| `src/app` | Pages and API routes |
| `src/auth` | Sign-in, roles and the check that runs before every request |
| `src/db` | Tables, connections and the workspace transaction |
| `src/crew` | The crew: its prompts, its workers, the supervisor's loop and the journal a crashed run resumes from |
| `src/agent` | The single agent it is measured against, and what both share |
| `src/gate` | The rules between a proposal and an action |
| `src/asks` | Questions to a person, and their answers |
| `src/memory` | Saved answers: when one applies, how it is saved and how it is stopped |
| `src/flows` | Durable runs: a case from ticket to end |
| `src/shop` | The sample shop, and the executor that carries actions out |
| `evals` | The test cases, the scoring and [the results](evals/README.md) |
| `drizzle` | Migrations |
| `tests`, `e2e` | Database and API tests, browser tests |

Found a security problem? See [SECURITY.md](SECURITY.md).
