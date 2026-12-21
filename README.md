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

> **Status: everything around the agent is built; the agent has not met a real model yet.** Sign-in, separate workspaces, roles, a sample shop, the gate, questions to a person and the code that carries actions out work today. Sample cases play scripted model answers, and the screen says so. On the live site, sign-in emails reach only the owner until the project has its own domain. To look around, [run it yourself](#run-it).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/order-dark.png">
  <img src="docs/images/order.png" alt="An order in Shepley: a tent due on 26 November, delivered on 5 December and marked 9 days late." width="100%">
</picture>

This order is the kind that stops a refund queue. The tent came nine days late, and the policy does not say whether a late courier is the shop's fault. Someone has to decide, and next week someone has to decide the same thing again.

## What it will do

<img src="docs/images/flow.svg" alt="How a case will run. Agents read the ticket, the order and the policy, then propose one action. If it is inside the shop's rules, it is carried out. If not, a person is asked. Once they decide, it is carried out and the answer is remembered for the next case like it." width="100%">

Three rules hold in every version:

- **No model can move money.** Agents propose. Ordinary code checks the proposal against the shop's limits and carries it out.
- **Only people add to its memory.** An answer is saved with a scope and an end date, and a customer's message can never become one.
- **Large amounts always ask.** A refund over the shop's limit goes to a person, however many like it were approved. A saved answer never raises a limit.

## What works today

- **Two ways in, no passwords.** A link by email that works once and lasts ten minutes, or a passkey.
- **A workspace for each shop**, with three roles: viewer, approver and admin.
- **A sample shop**, "Tarn & Field": 40 products, 400 customers and 1,200 orders, including the awkward ones that make returns hard, such as late parcels and final-sale items.
- **The gate.** Rules in plain code stand between any proposal and the money. Inside them it acts; outside them it asks.
- **Asks.** A person approves exactly what they saw, with the reason it stopped and the facts it found, then has five seconds to undo.
- **Runs that survive a crash.** A case can wait days for an answer and pick up where it was, and a refund is never paid twice.
- **Cases.** Every case's timeline in words, with the model cost of each turn. An admin can stop all runs at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/asks-dark.png">
  <img src="docs/images/asks.png" alt="The Asks screen. A sample case stopped to ask: refund $84.00 on order 11201? The reason: damage must be reported within 30 days, this is day 34, but the courier was 9 days late. Below are the facts, what it would do, and the buttons Approve refund of $84.00, Change, Decline and Take over." width="100%">
</picture>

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

## Decisions worth a look

**The database keeps shops apart, not the code.** Row-level security is forced on every shop table, the app's database role has no way around it, and foreign keys include the workspace. A query that forgets its filter returns nothing instead of someone else's orders. See [`drizzle/0001_row_security.sql`](drizzle/0001_row_security.sql) and [`tests/tenancy.test.ts`](tests/tenancy.test.ts).

**A new API route cannot skip the isolation test.** [`tests/route-isolation.test.ts`](tests/route-isolation.test.ts) finds every route file by itself, signs in as one shop and asks for another shop's records. Add a route without listing it there and the suite fails.

**Sign-in has its own database role.** It can reach the sign-in tables and nothing else. The app's role can reach the shop tables, and cannot read sessions or tokens.

**Opening the sign-in link does not sign you in.** Mail scanners open every link before you do, which would use up one that works once. The link leads to a page, and its button does the work.

**Removed means removed.** Your role is read from the database on every request, so taking someone out of a workspace works from their next click.

**No model can move money.** The agent only proposes. [`src/gate/gate.ts`](src/gate/gate.ts) decides whether to act or ask, and [`src/shop/executor.ts`](src/shop/executor.ts) is the only code that carries anything out.

**A refund is never paid twice.** The executor claims, acts and records in three separate steps, with the execution's id as the idempotency key. [`tests/executor.test.ts`](tests/executor.test.ts) breaks the connection right after the shop acted and checks that the retry finds the refund instead of paying again.

**No answer never means yes.** A question waits on a durable hook, at no cost, until a person answers. There is no deadline after which it approves itself.

**Injected scripts do not run.** Every page has a Content Security Policy with a fresh nonce per request. A browser test plants a script and checks that nothing happens.

## What it is built with

<img src="docs/images/stack-dark.png" alt="Stack diagram. The browser reaches Next.js on Vercel over HTTPS. Next.js queries Neon Postgres through Drizzle. Better Auth handles sign-in with its own database role and sends links through Resend. GitHub Actions runs TypeScript, Biome, Vitest, Playwright and Gitleaks on every change." width="100%">

## Where it is going

| Phase | Adds | State |
|---|---|---|
| 0. Foundation | Sign-in, workspaces, roles, the sample shop, deployment | Done |
| 1. Baseline | One agent, 60 test cases, a score and the real cost per case | Built, waiting to be measured |
| 2a. Gate and asks | The gate, questions to a person, undo, runs that survive a crash, an executor that never pays twice | Built |
| 2b. Crew | A supervisor with workers, scored against the single agent | Planned |
| 3. Memory | Policy search with checked citations, saved answers | Planned |
| 4. Landing page | Moss in 3D and a public demo that needs no account | Planned |
| 5. Service | Limits, plans and billing in test mode, API keys | Planned |
| 6. Hardening | Attack suite, published results | Planned |

Phase 1 comes before the crew on purpose. If several agents do not beat one, the results will say so. The [plan](docs/PLAN.md) has the reasoning, the failure cases and the costs.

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
```

Both suites use the server in `.env.local` but create their own databases, `shepley_test` and `shepley_e2e`. Your development data is left alone.

## Find your way around

| Folder | Holds |
|---|---|
| `src/app` | Pages and API routes |
| `src/auth` | Sign-in, roles and the check that runs before every request |
| `src/db` | Tables, connections and the workspace transaction |
| `src/agent` | The agent: its tools, its loop and its prompt |
| `src/gate` | The rules between a proposal and an action |
| `src/asks` | Questions to a person, and their answers |
| `src/flows` | Durable runs: a case from ticket to end |
| `src/shop` | The sample shop, and the executor that carries actions out |
| `drizzle` | Migrations |
| `tests`, `e2e` | Database and API tests, browser tests |

Found a security problem? See [SECURITY.md](SECURITY.md).
