# Shepley

**It asks once.** Shepley works the refund and return requests of an online shop. When the shop's policy covers a case, it acts. When the policy runs out, it asks a person, then remembers the answer for the next case like it.

> **Status: foundation.** Sign-in, separate workspaces, roles and a sample shop work today. The agents that work the tickets come next. [The plan](docs/PLAN.md) covers the whole product, phase by phase.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/stack-dark.png">
  <img src="docs/images/stack.png" alt="Stack diagram. The browser reaches Next.js on Vercel over HTTPS. Next.js queries Neon Postgres through Drizzle. Better Auth handles sign-in with its own database role and sends links through Resend. GitHub Actions runs TypeScript, Biome, Vitest, Playwright and Gitleaks on every change." width="100%">
</picture>

## What works today

- **Two ways in, no passwords.** A link by email that works once and lasts ten minutes, or a passkey.
- **A workspace for each shop**, with three roles: viewer, approver and admin.
- **A sample shop**, "Tarn & Field": 40 products, 400 customers and 1,200 orders, including the awkward ones that make returns hard, such as late parcels and final-sale items.

## Decisions worth a look

**The database keeps shops apart, not the code.** Row-level security is forced on every shop table, the app's database role has no way around it, and foreign keys include the workspace. A query that forgets its filter returns nothing instead of someone else's orders. See [`drizzle/0001_row_security.sql`](drizzle/0001_row_security.sql) and [`tests/tenancy.test.ts`](tests/tenancy.test.ts).

**A new API route cannot skip the isolation test.** [`tests/route-isolation.test.ts`](tests/route-isolation.test.ts) finds every route file by itself, signs in as one shop and asks for another shop's records. Add a route without listing it there and the suite fails.

**Sign-in has its own database role.** It can reach the sign-in tables and nothing else. The app's role can reach the shop tables, and cannot read sessions or tokens.

**Removed means removed.** Your role is read from the database on every request, so taking someone out of a workspace works from their next click.

**Injected scripts do not run.** Every page has a Content Security Policy with a fresh nonce per request. A browser test plants a script and checks that nothing happens.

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
