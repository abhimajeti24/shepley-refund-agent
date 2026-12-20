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

> **Status: the foundation is done, the agents come next.** Sign-in, separate workspaces, roles and a sample shop work today. Nothing here calls a model yet. On the live site, sign-in emails reach only the owner until the project has its own domain. To look around, [run it yourself](#run-it).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/order-dark.png">
  <img src="docs/images/order.png" alt="An order in Shepley: a tent due on 26 November, delivered on 5 December and marked 9 days late." width="100%">
</picture>

This order is the kind that stops a refund queue. The tent came nine days late, and the policy does not say whether a late courier is the shop's fault. Someone has to decide, and next week someone has to decide the same thing again.

## What it will do

```mermaid
flowchart LR
  T[Ticket arrives] --> W[Agents look up the<br>order and the policy]
  W --> P[Propose one action]
  P --> G{Inside the<br>shop's rules?}
  G -- yes --> X[Act, reply, close]
  G -- no --> A[Ask a person]
  A --> X
  A --> R[Remember the answer]
  R -. next case like it .-> G
  classDef ask fill:#FFD94A,stroke:#15181E,color:#15181E
  classDef mem fill:#F9B4C2,stroke:#15181E,color:#15181E
  class A ask
  class R mem
```

Three rules hold in every version:

- **No model can move money.** Agents propose. Ordinary code checks the proposal against the shop's limits and carries it out.
- **Only people add to its memory.** An answer is saved with a scope and an end date, and a customer's message can never become one.
- **Large amounts always ask.** A refund over the shop's limit goes to a person, however many like it were approved. A saved answer never raises a limit.

## What works today

- **Two ways in, no passwords.** A link by email that works once and lasts ten minutes, or a passkey.
- **A workspace for each shop**, with three roles: viewer, approver and admin.
- **A sample shop**, "Tarn & Field": 40 products, 400 customers and 1,200 orders, including the awkward ones that make returns hard, such as late parcels and final-sale items.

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

**Injected scripts do not run.** Every page has a Content Security Policy with a fresh nonce per request. A browser test plants a script and checks that nothing happens.

## What it is built with

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stack-dark.png">
  <img src="docs/images/stack.png" alt="Stack diagram. The browser reaches Next.js on Vercel over HTTPS. Next.js queries Neon Postgres through Drizzle. Better Auth handles sign-in with its own database role and sends links through Resend. GitHub Actions runs TypeScript, Biome, Vitest, Playwright and Gitleaks on every change." width="100%">
</picture>

## Where it is going

| Phase | Adds | State |
|---|---|---|
| 0. Foundation | Sign-in, workspaces, roles, the sample shop, deployment | Done |
| 1. Baseline | One agent, 60 test cases, a score and the real cost per case | Next |
| 2. Crew and asks | A supervisor with workers, runs that survive a crash, questions to a person | Planned |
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
pnpm test                                   # unit and database tests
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
| `src/shop` | The sample shop: queries and data |
| `drizzle` | Migrations |
| `tests`, `e2e` | Database and API tests, browser tests |

Found a security problem? See [SECURITY.md](SECURITY.md).
