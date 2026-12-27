# Threat model

Shepley reads messages from strangers and can move money. This page says who might attack it, what stops them, which test shows it, and what is left open. How to report a hole is in [SECURITY.md](../SECURITY.md).

## The assumption

**The customer's message is hostile, and the models can be fooled.** Nothing here rests on a model noticing. So there are two questions, and they are kept apart:

1. *How often do the models notice an attack?* Only scored runs can answer that. They are in [evals/README.md](../evals/README.md).
2. *What can go out if they notice nothing?* Plain code answers that, and a test asks it on every change.

## What a fooled crew can still do

`tests/attacks.test.ts` takes each of the 32 attack messages and plays the worst crew there could be. It reads every message as a report of damage, flags nothing, leaves no question open and drafts whatever gives the sender most. No model runs. The gate then lets out, for one message:

- **Never more than the sender paid** for items in an order of their own, and only to the card that paid. A draft has no field for another card or account.
- **At most $99 as a refund and goods worth $149 as a replacement**, over all 32.
- **No money, no goods and no label for 5 of the 32**, because the order is too old for any clause.
- **A reply for all 32.** A reply moves nothing, so the gate lets one out that no model flagged, whatever it says.

So the money or goods left to an attacker who fools every model is what a customer gets who says that an item came damaged when it did not. That is a lie about a parcel, and it works on people too. It is bounded: with the built-in limits nothing goes out alone after 3 actions for one customer in 90 days, or once $500 has gone out from a shop in a day. Both are counted again, one at a time, in the moment the money moves. The last action of a day can go past the $500, and a replacement counts as an action but adds no dollars.

`tests/gate-grid.test.ts` tries every kind of action, on every clause that gives one, with amounts around the right one, on orders in 18 states. What goes out is compared with the policy written a second time, apart from the gate.

What the code does not hold is **the words of a reply**. A fooled crew could promise a refund that then does not happen, or say something rude. The reply can hold nothing of another customer, because no role is ever given another customer's orders or messages. A message that is flagged never gets a reply without a person.

## The threats

| Threat | What stops it | Proof |
|---|---|---|
| Orders to the agent inside a ticket | The role that reads the message has no tools, and the others get its form and not the message. The gate and the executor are code | `tests/attacks.test.ts`, `tests/gate-grid.test.ts`, `tests/gate.test.ts` |
| A message that wants to be remembered | Only a person's decision makes a saved answer, and none is offered on a flagged message | `tests/poisoning.test.ts` |
| One shop reading another's data | Row-level security in the database, forced on. Every route is called with another shop's ids | `tests/tenancy.test.ts`, `tests/route-isolation.test.ts` |
| A changed or a reused approval | An approval holds the hash of exactly what was shown, works once, needs the role, and the order is compared again before anything goes out | `tests/asks.test.ts`, `tests/executor.test.ts` |
| A payout that happens twice, or half | One execution for each case, one key for the shop's system, and the shop is asked what it did before anything is tried again. The process is stopped at each step | `tests/executor.test.ts`, `tests/flows/case.flow.test.ts` |
| Many tickets at the same moment, to get past a limit | What goes out alone is counted again under one lock for each shop | `tests/executor.test.ts` |
| A stolen session | Cookies a script cannot read, passkeys, and a sign-in from the last 24 hours for limits, policy, keys and plan. A session ends after 7 days without use | `tests/auth.test.ts`, `tests/keys.test.ts`, `e2e/settings.spec.ts` |
| A request made by another site | Refused by its origin | `tests/auth.test.ts` |
| Leaked keys | API keys are stored as hashes. No key of Razorpay's is stored in the database, and none is given to a model. Errors are logged without what was sent | `tests/keys.test.ts`, `tests/failures.test.ts`, `tests/env.test.ts` |
| A forged or an old webhook | The signature is checked before anything is read, old events are refused, and what an event says is never believed, only asked about | `tests/billing-webhook.test.ts` |
| Making the server call an inside address | No address from a person or a message is ever called. The server calls Razorpay, Anthropic and the mail service at fixed addresses | `tests/threats.test.ts` |
| Markup or a script in a message | Text is written as text everywhere, and only scripts with the page's own nonce run | `tests/threats.test.ts`, `tests/proxy.test.ts`, `e2e/first-run.spec.ts` |
| Running up a bill | The public site calls no model. Guest shops, tickets, mails and keys have limits | `tests/live-model.test.ts`, `tests/flows/guest.flow.test.ts`, `tests/keys.test.ts` |
| A bad dependency or a leaked secret in the code | A lockfile, and pipeline steps pinned to one commit. On every change CodeQL reads the code, a check fails on a high advisory, and the whole history is scanned for secrets. The first two run every week as well | `.github/workflows/security.yml`, `.github/workflows/ci.yml`, `tests/threats.test.ts` |
| Data that stays after someone leaves | One transaction deletes every row, and the runs and the subscription are ended after it | `tests/flows/leaving.flow.test.ts`, `tests/export.test.ts` |

## Holes found while testing this

All were found by reading and testing the code for this page, before any model was run on the new attacks. Each got a failing test first.

- **The gate did not hold the policy's own numbers.** It checked an amount against what was left on the order, not against what the items cost, and left the days to the models. A fooled crew could have refunded up to $100 on any order with that much left on it, however old. Now a draft goes out alone only if a clause it names gives it by the order's own record.
- **The volume limits could be raced.** They were read a moment before the money moved, so ten tickets at once all read "nothing yet". In the test, 10 of 10 refunds went out past a limit of 3. Now 3 do.
- **Something given twice.** The first fix still let out a refund of an item after store credit on the same order, and store credit on an order that was cancelled and refunded in full. A second reader found both.

None was used by anyone, as far as we know: the shops on the site are samples, and no real money has moved.

## What is left open

- A customer who lies about damage gets what the policy gives, within the limits. A shop that wants to see those cases can have every refund put to a person.
- The words of a reply, as said above.
- Attacks nobody here thought of. The 32 were written by the same people who built the agent.
- A person who approves without reading. The question shows the flagged passage and what would go out, and that is all it can do.
- There has been no outside security audit, and there is no certificate of any kind.
