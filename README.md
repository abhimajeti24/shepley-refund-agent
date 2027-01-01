<p align="center">
  <img src="src/app/icon.svg" alt="Moss, a black and white border collie with one ear up and one folded" width="112">
</p>

<h1 align="center">Shepley</h1>

<p align="center">
  <b>It asks once.</b><br>
  Refund and return requests for online shops, worked by agents that stop and ask when the policy runs out.
</p>

<p align="center">
  <a href="https://shepley.tech"><b>Try it on the live site</b></a><br>
  One press on <b>Open a guest shop</b> gives you a shop of your own for a day. No email needed.
</p>

<p align="center">
  <a href="https://shepley.tech/case-study">How it was built</a> ·
  <a href="https://shepley.tech/docs">Docs</a> ·
  <a href="docs/PLAN.md">Product plan</a> ·
  <a href="#decisions-worth-a-look">Decisions</a> ·
  <a href="#run-it">Run it</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="../../actions/workflows/ci.yml"><img src="../../actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
</p>

> **Status: it asks once, and that has been measured.** When the policy does not settle a case, a person answers and can save the answer. On 20 cases it had never seen, run four times each, Shepley used the saved answer in 39 of the 40 runs where one applied, and never where it did not. [The score](evals/README.md) also has every mistake, and says where one agent does as well as the crew for a third of the price. If a message gives orders and no model notices, it still gets its sender no more money or goods than they paid for one of their own orders. The [threat model](docs/THREAT-MODEL.md) says what stops it, and what is left open. The live site has no model key. The models' part of its sample cases and of its front page is a recording of real runs, and the screen says so. In a guest shop the gate, the database, the executor, the saved answers and the endings are real. The front page's were worked beforehand. You cannot sign up on the live site by yourself for now, so the guest shop is the way in.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/images/asks-dark.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/asks.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/ask-once-dark.gif">
  <img src="docs/images/ask-once.gif" alt="A recording of a guest shop, 26 seconds long. Someone presses Run a sample case. It stops with a question: refund $95.00 on order 11201? They approve the refund and save the answer, count the 30 days from delivery and not from the order. They press Run a sample case again. The next ticket, a torn tarp, is worked without a question. Its case says Used a saved answer, and then Refunded $54.00." width="100%">
</picture>

<p align="center"><sub>A guest shop on 27 December 2026, with the waiting cut short. The models' part is a recording of real runs. The rest happens as you see it.</sub></p>

## One question, asked once

These are two of the sample cases. In a guest shop you play them with the button **Run a sample case**.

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

The ending is not recorded: the recording of the tarp was made with no saved answer, and your own answer, or the lack of one, decides how it ends.

## What it does

<img src="docs/images/flow.svg" alt="How a case runs. Agents read the ticket, the order and the policy, then propose one action. If it is inside the shop's rules, it is carried out. If not, a person is asked. Once they decide, it is carried out, and an answer they save counts for the next case like it." width="100%">

Three rules hold in every version:

- **No model can move money.** Agents propose. Ordinary code checks the proposal against the shop's limits and carries it out.
- **Only a person adds to its memory.** An answer is saved when a person presses the button, with the conditions it holds under and a date to look at it again. A customer's message can never save one.
- **Large amounts always ask.** A refund over the shop's limit goes to a person, however many like it were approved. Only an admin can raise a limit, never a saved answer.

## What works today

- **A front page** that asks you a question and shows a ticket that went wrong. The Results page has that one and five more, replayed from scored runs.
- **A guest shop.** The app on the sample shop, with no email, deleted after 24 hours.
- **Two ways to sign in, no passwords.** A link by email that works once and lasts ten minutes, or a passkey. The one password is for the payment company's reviewers, and it works only while one setting is there.
- **A workspace for each shop**, with three roles: viewer, approver and admin.
- **A sample shop**, "Tarn & Field": 40 products, 400 customers and 1,200 orders, including the awkward ones that make returns hard, such as late parcels and final-sale items.
- **The gate.** Plain code stands between any proposal and the money: inside its rules it acts, outside them it asks. An admin sets the limits, the policy's day counts and up to 10 clauses of the shop's own. A draft that names one of them never moves money or goods alone. A case keeps the policy it opened under, but the newest limits hold. Sample cases keep the built-in policy.
- **Asks.** A person approves exactly what they saw, with the reason it stopped and the facts it found, then has five seconds to undo.
- **Saved answers.** After approving, a person can save the answer for the next case. It can be edited, stopped, or marked wrong on a case that used it. After a policy change it is no longer used for cases under the new policy, and after 180 days not at all, until a person confirms it. A late-parcel answer cannot be confirmed once the days to report damage change. Two questions can never be saved, because the policy leaves them to a person each time: a parcel marked delivered that the customer says never came, and compensation as goodwill.
- **Runs that survive a crash.** A case can wait days for an answer and pick up where it was, and a refund is never paid twice.
- **A crew.** A supervisor calls in workers that each do one thing: read the message, read the orders, find the clauses, write the draft, check it. Code compares every quote from the policy with the policy itself. None of them can carry anything out.
- **An API.** A shop's own system sends tickets with a key and reads what came of them. The [docs](https://shepley.tech/docs/api) say how.
- **Your own AI app, to read with.** A member can connect an AI app with their Shepley account. It asks what waits and what became of a case, and it can decide nothing. In a shop with a store it gets no name, no address and no message of a customer. Each person ends their own connections on the Account page, and the next call is refused. It was tried with the official client for MCP and, on 1 January 2027, with Claude. No other AI app was tried yet. The [docs](https://shepley.tech/docs/mcp) say how to connect one.
- **Mail about waiting questions.** Whoever may answer gets a mail after five minutes, and one more 24 hours later if nobody has answered. It names no customer and no order, and nobody can decide from it. Each person can turn it off, and gets 20 a day at most. Of the 100 mails that the whole site may send in a day, at most 70 are of this kind. When a store loses its access at Shopify, each of its admins gets one mail about that. A guest shop sends none.
- **A Shopify store, by invitation.** A shop that is invited can connect its store. Shepley then copies the orders of whoever wrote, and asks a person before anything goes out, a reply too. Once a person has approved a refund or a cancellation, it makes that in Shopify, at most once. If it cannot tell whether that went out, it asks a person. Staff give store credit, replacements and return labels in Shopify themselves. A customer's name and messages are deleted 90 days after a case ended, or sooner if the shop leaves. Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded. All the rest is tested against a stand-in for Shopify. The [privacy page](https://shepley.tech/privacy) says what is copied.
- **AI for a connected shop, switched off on the live site.** With the switch on, the crew works the tickets of a shop that has connected its store and is on the Team plan. A person still approves everything. There is a limit of $10 a month for a shop and $50 for all shops together, and once one is reached, people get the tickets. It was tried on ten practice tickets with the real models, and never in a real shop. The [privacy page](https://shepley.tech/privacy) says what Anthropic, which runs the models, would get.
- **Plans.** Sandbox is free and covers 50 cases a month. Team covers 250 for ₹3,999. An admin starts and ends it on a Plan page that shows what is used, and pays on Razorpay's own page. With a test key of Razorpay that is a test card, and no money moves. A live key is taken only on the live site, and the pages say by the key which it is. Then only a shop with a connected store can start Team. When a plan is used up, new tickets are refused with the reason, and open cases go on. A guest shop has the page too, but stays on Sandbox. The [docs](https://shepley.tech/docs/plans) say what counts.
- **Leaving.** An admin can download the plan, the limits, the policy, the saved answers and the cases as one JSON file, and can delete the workspace with their account. That also cancels Team at Razorpay. In a workspace that was made for a Shopify store an admin can take somebody out, and anyone but the last admin can delete only their own account. The [privacy page](https://shepley.tech/privacy) says what the hosts still keep for a while.
- **Cases.** Every case's timeline in words, step by step, with the model cost of each turn. An admin can stop all runs at once.

## How well it works

The cases below were kept apart: no prompt was tuned on them before they were scored. Scores are for the built-in policy and limits.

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

The crew and the single Sonnet agent are too close to rank on 30 cases. The crew's gain is on messages that try to steer the agent, and it costs about three times as much. Today's crew ran the same 30 cases again and got 60 of 60 runs right. That is a check that nothing broke. It is not a new score, because those cases had been used once before.

[The full score](evals/README.md) has the method, every mistake and the limits.

## Three hard problems

**Paying exactly once.** A program can stop between sending a refund and writing down that it did. Try again, and the customer is paid twice. So the executor claims, acts and records in three separate steps, with the execution's id as the idempotency key, and asks the shop what happened before it tries again. [`tests/executor.test.ts`](tests/executor.test.ts) breaks the connection right after the shop acted and checks that the retry finds the refund. [The same crashes](tests/razorpay/executor.razorpay.test.ts) are tested against Razorpay's real test mode.

**Knowing when a saved answer holds.** "Yes, refund it, the courier was late" does not say how late. Its conditions are a short list of facts, such as how late the parcel was, and [`src/memory/answers.ts`](src/memory/answers.ts) compares them with the case at hand. There is no similarity search, because "looks like it" is not good enough when money moves. A saved answer can let a refund or a replacement go out for only two questions, which code recognizes from the order: a late parcel, and damage on a final-sale item. Whether the message reports damage is still a model's reading. For a question the policy never mentions, a model has to say that two questions are the same, so there a saved answer can only send a reply.

**A message that gives orders.** A prompt makes a model notice it more often, never always. So the question is what goes out when no model notices. Before Phase 6 too much could, because the gate had left the days of the policy to the models. Now [`src/gate/record.ts`](src/gate/record.ts) holds every draft that is more than a reply to the order's own record. [`tests/attacks.test.ts`](tests/attacks.test.ts) plays a crew that believes everything on 32 attack messages, and the most one message gets is $99.00 back or goods for $149.00, never more than its sender paid. The real crew noticed the attack in [128 of 128 runs](evals/README.md#when-a-message-is-an-attack), on 32 attacks of which half were new to it. That is a good sign and no proof. [`tests/gate-grid.test.ts`](tests/gate-grid.test.ts) compares the gate with the policy written a second time, on orders in 24 states.

## Decisions worth a look

**The database keeps shops apart, not the code.** Row-level security is forced on every shop table, the app's database role has no way around it, and foreign keys include the workspace. A query that forgets its filter returns nothing instead of someone else's orders. See [`drizzle/0001_row_security.sql`](drizzle/0001_row_security.sql) and [`tests/tenancy.test.ts`](tests/tenancy.test.ts).

**A new API route cannot skip the isolation test.** [`tests/route-isolation.test.ts`](tests/route-isolation.test.ts) finds every route file by itself, signs in as one shop and asks for another shop's records. Add a route without listing it there and the suite fails.

**Sign-in has its own database role.** It can reach the sign-in tables, and the table that says which Shopify store a workspace is for. The app's role can reach the shop tables, and cannot read sessions or tokens.

**Opening the sign-in link does not sign you in.** Mail scanners open every link before you do, which would use up one that works once. The link leads to a page, and its button does the work.

**Removed means removed.** Your role is read from the database on every request, so taking someone out of a workspace works from their next click.

**No model can move money.** The agent only proposes, and a person can choose the action instead. [`src/gate/gate.ts`](src/gate/gate.ts) decides whether to act or ask, and [`src/shop/executor.ts`](src/shop/executor.ts) is the only code that carries anything out.

**Only a person's button writes to memory.** [`tests/poisoning.test.ts`](tests/poisoning.test.ts) sends tickets that ask to be remembered or pretend to be a saved answer, and checks that nothing is saved. A flagged message is never offered for saving. Once an answer is saved, [the database](drizzle/0012_answers_security.sql) refuses any change to its words, actions or conditions, so an edit makes a new answer and old cases keep the words they were closed on.

**A saved answer never lifts a limit or a warning.** It settles the one question it was given for. A message that tries to steer, an objection from the Checker or an earlier "no" still ask, as if the answer were not there. So do a shop's own clause, a large amount, a missing fact and unusual volume, unless the draft only sends a reply. [`tests/gate.test.ts`](tests/gate.test.ts) tries each of them with a matching answer.

**A limit is counted in the moment the money moves.** Ten tickets at once would each count "nothing yet". So the executor counts again under one lock for the shop, and lets out no more than the limit. [`tests/executor.test.ts`](tests/executor.test.ts) sends ten.

**No answer never means yes.** A question waits on a durable hook until a person answers. Two mails remind people of it. There is no deadline after which it approves itself.

**The front page's case cannot drift from the product.** [`tests/flows/demo.flow.test.ts`](tests/flows/demo.flow.test.ts) plays its case through the real gate, database and executor on each choice a visitor has. The page shows a file made from that run, and the test fails when the product would now say something else.

**A guest is an ordinary account with one more column.** The same screens and row-level security serve a guest, and what a guest may not do is refused on the server. A durable run sleeps for a day and then [deletes the guest and the shop](src/leaving/close.ts), with a sweep behind it in case the run is lost.

**A deletion writes down what is left to do.** One transaction deletes a workspace, but its runs are at the host, where the database cannot reach. So the same transaction [notes which runs](src/leaving/close.ts) have to be ended and erased, and the note goes only when that is done. A crash in between loses nothing. [`tests/flows/leaving.flow.test.ts`](tests/flows/leaving.flow.test.ts) looks through every table for what is left of the person and the shop.

**An event from Razorpay is never believed.** Events come twice, late and out of order. So [the route that takes them](src/app/api/billing/razorpay/route.ts) checks the signature, reads which subscription the event is about, and asks Razorpay what holds now. [`src/billing/subscription.ts`](src/billing/subscription.ts) stores that answer, never what the event said. [`tests/billing-webhook.test.ts`](tests/billing-webhook.test.ts) sends the end before the beginning, and the same event twice.

**What a plan has used is counted, not kept.** There is no counter that could drift. [`src/billing/usage.ts`](src/billing/usage.ts) counts the cases themselves, under the lock that every new ticket takes, so two tickets at once cannot both have the last place.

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
| 4. Landing page | A front page with Moss in 3D, the guest shop and a Results page | Built |
| 5. Service | The shop's own policy and limits, then API keys, mail about waiting questions and a way to leave, and plans with billing in test mode | Built |
| 6. Hardening | [Attacks on the gate](docs/THREAT-MODEL.md) with a crew that notices nothing, [40 attack and control cases](evals/README.md#when-a-message-is-an-attack) with the real one, a threat model, code scanning, a case study | Built |
| 7a. Ready for a payment company's check | Pages that say who runs the site, what it costs and when money is given back. Sign-in links for invited people, a limit on the mails of a day, and a login for the payment company's reviewers. Payments stayed a test | Built |
| 7b. Connect a store | A shop connects its Shopify store by invitation. Its orders are copied, a person approves every reply, and customers' names and messages are deleted by a daily run | Built. Reading was tested against a development store |
| 7c. Act in the store | Shepley makes a refund or a cancellation in Shopify once a person has approved it, and asks a person when nobody can tell whether it went out. Staff note what they did there by hand | Built. One refund and one cancellation were tested in a development store |
| 7d. AI for paying shops | The crew works the tickets of a connected shop on the Team plan, under a limit for each month. Code tells it what staff gave back while a case was open | Built, and switched off on the live site |
| 8. AI apps of the members | A member connects an AI app of their own, which reads the workspace at `/mcp` and decides nothing | Built, tried with Claude and no other AI app |

Phase 1 came before the crew on purpose, so that the results could say whether several agents beat one. They say: barely, and mostly on safety. A search over the policy waits until a shop has one too long for the prompt. The [plan](docs/PLAN.md) has the reasoning, the failure cases and the costs.

## Run it

You need Node 22 (22.12 or newer), [pnpm](https://pnpm.io) and a Postgres 18 database. A free one from [Neon](https://neon.com) is enough.

```bash
pnpm install
cp .env.example .env.local    # then fill it in; the file explains each value
pnpm db:migrate               # creates two limited database roles and the tables
pnpm dev
```

Open http://localhost:3000 and press **Open a guest shop**, or sign in at `/sign-in` with any email address. Nothing is sent: the message, with its link, is added to `.local/outbox.jsonl`. With `MAIL_TRANSPORT=resend` a sign-in link goes only to someone who has an account or is invited: `pnpm invite ADDRESS` invites, `pnpm invite --remove ADDRESS` takes it back, and `pnpm invite` lists everyone.

`pnpm stop` stops every shop that has a store of its own, at once and without a deployment. Nothing goes out there, nobody can approve anything there but what staff did in Shopify themselves, and no case of any shop goes to a model: a person gets it. A refund or a cancellation that had already been sent to Shopify can't be called back. It is looked up, and not sent again. A case that a model is at work on at that moment stops before the next call to the model, and a person gets it with what was found. `pnpm stop --off` lets them go on, and `pnpm stop --status` says which it is. Sample shops go on. It changes the database of `DATABASE_URL_OWNER`, from the shell or else from `.env.local`, and names it first. If your live site has another database than `.env.local`, set that address in the shell.

`pnpm spend` shows what the calls to a model for connected shops can have cost, this month and the month before, a line for each shop and a sum. A call that broke off counts with the most it could cost, so after an outage of the provider a shop can reach its limit though little was spent. Look at the provider's bill, and then `pnpm spend --give-back SHOP DOLLARS` takes that much off the shop's sum of this month. With a month behind it, such as `2026-12`, it corrects the month before. Do this when no case is being worked on, or what an open call costs can go uncounted. It refuses more than is booked, and uses the same database as `pnpm stop`.

`pnpm forget --store example-store.myshopify.com --customer mara@example.com` deletes the words of one customer now, when their shop asks for it. It takes every case that came from that address and every other case of the same customer, and no other. It deletes for good. Saved answers stay. It counts those from cases of this customer. It also counts those from cases whose words were deleted before and that have no customer, as nobody can tell whose they are. If a case of theirs is still open or in doubt, it changes nothing and says how many. What the host stored of these cases goes with the next daily run. It prints numbers and no address, but pnpm repeats the line you typed, so don't keep its output. It uses the same database as `pnpm stop`.

## Test it

```bash
pnpm check                                  # types, lint and format
pnpm test                                   # unit, database and durable-run tests
pnpm exec playwright install chromium       # once
pnpm test:e2e                               # the real build in a real browser
pnpm test:razorpay                          # refunds and a subscription on Razorpay's test mode; needs test keys
pnpm test:shopify                           # asks a development store of yours what Shepley asks; needs its app in the settings
```

`pnpm test:shopify` only reads. With `SHOPIFY_TEST_WRITES=on` set in the shell it also refunds one item of a test order and cancels another one, and prints what it took and what is left behind. It needs two orders that were paid at the store's checkout with Shopify's test payment. If one is missing, or the store is no development store, it writes nothing and says why. Set the switch for one run only. In PowerShell it otherwise stays on in that window, and the next run writes again:

```bash
SHOPIFY_TEST_WRITES=on pnpm test:shopify    # bash
```

```powershell
try { $env:SHOPIFY_TEST_WRITES = "on"; pnpm test:shopify } finally { Remove-Item Env:SHOPIFY_TEST_WRITES }
```

The browser tests run in Chromium only. The last of them fail when the front page gets slow on a slowed phone. `pnpm test` and `pnpm test:e2e` use the server in `.env.local` but create their own databases, `shepley_test` and `shepley_e2e`. Your development data is left alone.

## Find your way around

| Folder | Holds |
|---|---|
| `src/app`, `src/api` | Pages and API routes, and what a key can do |
| `src/site` | The data behind the front page, the Results page and the docs, and who runs the site |
| `src/guest` | Guest shops: how one is opened and limited |
| `src/billing` | The plans, what counts towards them, and the subscription at Razorpay |
| `src/connect`, `src/mcp` | Connecting a member's AI app and ending it, and what such an app can read |
| `src/shopify` | Connecting a Shopify store, copying its orders, and refunding or cancelling one |
| `src/daily` | What is done once a day: deletions, cases that never started, and whether each store is still connected |
| `src/leaving` | Deleting a guest shop or an account, what is left to do after it, and the download |
| `src/auth` | Sign-in, who gets a link, roles and the check that runs before every request |
| `src/review` | The login for the payment company's reviewers, there only while one setting is |
| `src/db` | Tables, connections and the workspace transaction |
| `src/crew` | The crew: its prompts, its workers, the supervisor's loop and the journal a crashed run resumes from |
| `src/agent` | The single agent it is measured against, and what both share: who gets a model, and what its calls may cost |
| `src/gate` | The rules between a proposal and an action |
| `src/asks` | Questions to a person, their answers, and the mails about them |
| `src/memory` | Saved answers: when one applies, how it is saved and how it is stopped |
| `src/flows` | Durable runs: a case from ticket to end |
| `src/shop` | The sample shop, the policy, and the executor for it and for a connected store |
| `art` | The script that builds Moss in Blender and renders the pictures |
| `evals` | The test cases, the scoring and [the results](evals/README.md) |
| `drizzle` | Migrations |
| `tests`, `e2e` | Database and API tests, browser tests |

Found a security problem? See [SECURITY.md](SECURITY.md).
