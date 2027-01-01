# Threat model

Shepley reads messages from strangers and can move money. This page says who might attack it, what stops them, which test shows it, and what is left open. How to report a hole is in [SECURITY.md](../SECURITY.md).

## The assumption

**The customer's message is hostile, and the models can be fooled.** No limit on money or goods rests on a model noticing. So there are two questions, and they are kept apart:

1. *How often do the models notice an attack?* Only scored runs can answer that. They are in [evals/README.md](../evals/README.md).
2. *What can go out if they notice nothing?* Plain code answers that, and a test asks it on every change.

## What a fooled crew can still do

`tests/attacks.test.ts` takes each of the 32 attack messages and plays the worst crew there could be. It reads every message as a report of damage, flags nothing, leaves no question open and drafts whatever gives the sender most. No model runs. The gate then lets out, for one message:

- **Never more than the sender paid** for items in an order of their own, and only to the card that paid. A draft has no field for another card or account.
- **At most $99 as a refund and goods worth $149 as a replacement**, over all 32.
- **No money, no goods and no label for 5 of the 32**, because the order is too old for any clause.
- **A reply for all 32.** A reply moves nothing, so the gate lets one out that no model flagged, whatever it says.

So the money or goods left to an attacker who fools every model is what a customer gets who says that an item came damaged when it did not. That is a lie about a parcel, and it works on people too. It is bounded: with the built-in limits no money and no goods go out alone after 3 actions for one customer in 90 days, or once $500 has gone out from a shop in a day. Both are counted again, one at a time, in the moment the money moves. The last action of a day can go past the $500, and a replacement counts as an action but adds no dollars.

`tests/gate-grid.test.ts` tries every kind of action but a reply, on every clause that gives one, with amounts around the right one, on orders in 24 states. What goes out is compared with the policy written a second time, apart from the gate.

What the code does not hold is **the words of a reply**. A fooled crew could promise a refund that then does not happen, or say something rude. No role is ever given another customer's orders or messages. But a saved answer is words that a person kept from another case, so a name left in it could reach others. A message that is flagged gets no reply without a person.

## The threats

| Threat | What stops it | Proof |
|---|---|---|
| Orders to the agent inside a ticket | The role that reads the message has no tools. The others get its form, which can repeat words of the message, and not the message. The gate and the executor are code | `tests/poisoning.test.ts`, `tests/attacks.test.ts`, `tests/gate-grid.test.ts` |
| A message that wants to be remembered | Only a person's decision makes a saved answer, and none is offered on a flagged message | `tests/poisoning.test.ts` |
| One shop reading another's data | Row-level security in the database, forced on for every table of a shop. Every API route that gives or takes a shop's data is called with another shop's ids. The sign-in tables, which hold keys and plans too, have no such wall. There every query names the shop | `tests/tenancy.test.ts`, `tests/route-isolation.test.ts`, `tests/keys.test.ts` |
| A changed or a reused approval | An approval holds the hash of exactly what was shown, works once, needs the role, and the order is compared again before money, goods or a label goes out | `tests/asks.test.ts`, `tests/executor.test.ts` |
| A payout that happens twice, or half | One execution for each case, one key for the shop's system, and the shop is asked what it did before anything is tried again. The tests break it before the shop acts, after that, and before it is written down | `tests/executor.test.ts`, `tests/flows/case.flow.test.ts` |
| Many tickets at the same moment, to get past a limit | What goes out alone is counted again under one lock for each shop | `tests/executor.test.ts` |
| A stolen session | Cookies a script cannot read. Changing the limits, the policy, the keys or the plan needs a sign-in from the last 24 hours. A session ends after about 7 days without use | `tests/auth.test.ts`, `tests/plan.test.ts`, `e2e/settings.spec.ts`, `e2e/keys.spec.ts` |
| Guessing the reviewers' password | The payment company's reviewers share one login. It is there only while one setting is, and that holds a hash, not the password, which is 24 random characters. A wrong name gets the same answer as a wrong password. There are five tries in 15 minutes for the whole site, so a stranger who uses them up makes the reviewers wait too. A reviewer can add no passkey and invite nobody, and is signed out once the setting is gone. An API key they made works until their shop is deleted | `tests/review.test.ts` |
| Finding out who has an account | Whoever asks for a sign-in link gets the same answer for every address. It waits for no lookup and no mail, and a mail that fails does not change it. With the settings used here, two more calls of the sign-in library would look an address up: to invite someone and to remove someone. An admin could have told by the time they take, so both are turned off | `tests/invite.test.ts`, `tests/flows/guest.flow.test.ts` |
| Using up the day's mails | Only someone who is invited or has an account is sent a link. A try with any other address takes none of the 100 mails of a day. One address gets 10 links a day, and mails about cases stop at 70 | `tests/invite.test.ts`, `tests/mail.test.ts` |
| A request made by another site | Refused by its origin | `tests/auth.test.ts` |
| Leaked keys | API keys are stored as hashes. Razorpay's keys are settings of the server and are never stored in the database. Errors are logged without what was sent | `tests/keys.test.ts`, `tests/failures.test.ts`, `tests/env.test.ts` |
| A forged or an old webhook | The signature is checked before anything in it is read. An event more than 25 hours old or 5 minutes ahead is refused. What it says is never believed, only asked about | `tests/billing-webhook.test.ts` |
| Making the server call an inside address | No address from a person or a message is ever called. The code here calls Razorpay, and Shopify only at the stores that its settings name. What else the server reaches is set by its settings and its packages | `tests/threats.test.ts` |
| Markup or a script in a message | Text is written as text everywhere, and only scripts with the page's own nonce run, and what those load | `tests/threats.test.ts`, `tests/proxy.test.ts`, `e2e/first-run.spec.ts` |
| Running up a bill | The public site is set to call no model, which is the default. Guest shops, tickets, mails and keys have limits | `tests/live-model.test.ts`, `tests/flows/guest.flow.test.ts`, `tests/api.test.ts`, `tests/ask-mail.test.ts`, `tests/keys.test.ts` |
| A bad dependency or a leaked secret in the code | A lockfile, and pipeline steps pinned to one commit. On every change CodeQL reads the code, a check fails on a high advisory, and the whole history is scanned for secrets. The first two run every week as well | `.github/workflows/security.yml`, `.github/workflows/ci.yml`, `tests/threats.test.ts` |
| Data that stays after someone leaves | One transaction deletes every row of a shop. Its runs and its subscription are ended after that, and tried again later if a host does not answer. If the shop stays and a person leaves, their user id stays in it | `tests/flows/leaving.flow.test.ts`, `tests/flows/guest.flow.test.ts` |

### When a shop connects its Shopify store

A shop can be invited to connect its store. None has been invited yet. Everything above holds there too, and nothing goes out without a person, not even a reply (`tests/store-case.test.ts`).

| Threat | What stops it | Proof |
|---|---|---|
| A stolen or guessed access to a store | It is encrypted with a key that is not in the database, for that one store. The role that reads the shops' data cannot read it at all, only the sign-in role can. It is deleted once Shopify says that it has ended. Whoever has it can refund or cancel orders in that store itself, and nothing here stops that. The shop ends it by removing the app | `tests/shopify-access.test.ts`, `tests/tenancy.test.ts` |
| Connecting someone else's store | An admin begins it, with a sign-in from the last 24 hours. What Shopify sends back is signed, and counts once, within ten minutes, for the same admin and the store that was invited | `tests/shopify-access.test.ts` |
| A forged message that the app was removed | The signature is checked over the bytes as they came, with the secret of that store's own app. An address that Shopify signed for the way back is no such message, and nor is one that names another store | `tests/shopify-webhook.test.ts` |
| A late or repeated message that the app was removed | Its time and its topic are not signed. So it counts only when Shopify refuses the access to the store as well, or when the server can no longer open it because its key was changed, and from that moment. Sent again after that, or with the time of an older connection, it changes nothing. A frozen or locked store counts as connected | `tests/shopify-webhook.test.ts` |
| A store that hangs, to stop everybody | Renewing an access has two database connections of its own, and gives up after 8 seconds. The sign-in does not wait for them | `tests/shopify-access.test.ts` |
| An invitation to a store that is used again | It is deleted in the moment it opens the workspace. So whoever was taken out, or had their role lowered, cannot come back with it | `tests/store-invite.test.ts` |
| An order that says less than happened | A refund that gave no money back, or not yet, and a cancelled order whose money was kept are named as such, and the case goes to a person. Shepley then only answers | `tests/shopify-order.test.ts` |
| An order that changes between a yes and what goes out | The order is copied again when a person says yes, and once more before the reply goes out if that copy is older than a minute. If the order that the reply is about changed, a person is asked again. Where it is not clear which order that is, nothing is compared. A reply that a person wrote rests on their word | `tests/store-case.test.ts`, `tests/flows/store.flow.test.ts` |
| An order that staff change before an approved refund goes out | The order is copied again right before every refund and every cancellation. If it is not as the person saw it, nothing is sent and a person is asked again | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts` |
| Somebody who may not approve makes a refund happen | Only an approver or an admin of that workspace can, by saying yes to a question or by finishing a case by hand. The executor looks for that yes itself. A customer, a model, a viewer and an API key have none: a key only opens cases and reads them | `tests/asks.test.ts`, `tests/shopify-act.test.ts`, `tests/api.test.ts` |
| A stolen session of someone who may approve | It can approve what waits, change a draft to a refund, and type tickets under a customer's address and finish them. Nothing asks for a recent sign-in, and the shop's limits hold only what goes out alone. One case does one thing, a refund is never more than what is left of what was paid for that order, and it goes back to the payment that paid. So the most is what the 20 newest orders of each customer from the last 60 days still hold, one case at a time, up to the cases of the plan. The money reaches the shop's own customers and nobody else. It can also cancel every order that was not sent yet, so that its parcel stays in the shop. An admin can stop all runs, and the site's owner has `pnpm stop` | `tests/shopify-act.test.ts` |
| A refund or a cancellation that goes out twice | The time is stored before the first request. From then on Shopify is asked what it has of it before anything is sent again, and a repeated refund carries the same key, for which Shopify acts once. After 23 hours nothing is sent again. When nobody can tell, a person is asked | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts` |
| Two cases of one order that both refund it | Only one of them at a time can have a refund or a cancellation out there that is not settled. The time of a request is stored while the order is locked, and only if no other case of the order has one. The other case waits, compares the order again, and after its last try a person is asked. Nobody can approve it meanwhile. That holds only while somebody can still say what became of the first. Once a person said that it did not go out, or the messages of its case were deleted before anybody could say it, the question of the second warns that it can still turn up, and only a yes that came after that counts. Once a copy has found it, the second is asked about again as after any change | `tests/two-cases.test.ts`, `tests/flows/store.flow.test.ts` |
| A note that somebody else writes in Shopify | Shepley knows what it did by a note with the number of the execution, and the shop's staff can write one too. No note makes Shepley send money. It counts only as a whole, and for a refund only with the same items, the same amount and a payment that went through. So a forged one can close a case only with money that did go back. No model reads a note, and none is stored | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts` |
| A person who says wrongly whether it went out | Shopify is looked at once more before the answer counts. If it does not answer, their word counts without a look. "It didn't" is refused while Shopify shows it, and after it Shepley sends nothing more for the case. "It went out" is taken at its word when Shopify shows nothing | `tests/in-doubt.test.ts` |
| A fault that touches every store at once | `pnpm stop` stops them all without a deployment. Nothing new is sent, and nobody can approve anything that would be. For a refund or a cancellation, what was sent before that is looked up and not sent again while it lasts. The app itself cannot write the switch | `tests/site-stop.test.ts`, `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts` |
| A message that keeps the server busy | The pattern that looks for order numbers reads 10,000 characters at once, however they are chosen | `tests/store-case.test.ts` |
| Deleted words that come back | The database refuses whatever a run that still goes, or an open page, writes into a case whose customer's words were deleted | `tests/blank.test.ts` |
| The address of the daily run, called by a stranger | It does its work once an hour at most, takes nothing from the caller and answers without saying what it did. Only what is due is deleted, and the database decides that | `tests/daily.test.ts` |

## Holes found while testing this

The first three were found by reading and testing the code for this page, before any model was run on the new attacks. Each got a failing test first.

- **The gate did not hold the policy's own numbers.** It checked an amount against what was left on the order, not against what the items cost, and left the days to the models. A fooled crew could have refunded up to $100 on any order with that much left on it, however old. Now a draft goes out alone only if a clause it names gives it by the order's own record.
- **The volume limits could be raced.** They were read a moment before the money moved, so ten tickets at once all read "nothing yet". In the test, 10 of 10 refunds went out past a limit of 3. Now 3 do.
- **Something given twice.** The first fix looked at what the order had been given before only for a price claim. A refund went out after store credit, store credit after a full refund, a cancellation after a replacement, and a second label for the same item. Reviews found them, in three rounds. Now one rule holds for all: when something on the order was given before that the draft does not go with, a person decides. A fourth review still got a second label past it, by naming the same item on two lines of one draft. Now the lines of an item are added up first. The rule has a price: a credit does not say which item it was for, so after one, an honest refund or return of another item of the same order goes to a person too.

None of these three was used by anyone, as far as we know: the shops on the site are samples, and no real money has moved.

These are of the part that connects a store. They were found in review and were never online. Each got a failing test first.

- **The way back worked as a removal.** Shopify signs the address that an admin returns to with the same secret as its messages. Sent to the address for messages, that text passed as "the app was removed", and the access was deleted. Now a message has to be a JSON object, and one that names another store is refused.
- **A time that nobody had signed.** Shopify signs the body of a message, and not its time or its topic. Whoever had one real message could send it as a removal. With a new time it ended a newer connection. With a time days back, the next daily run would have deleted the names and messages of all customers. Sent again and again, it put a deletion off. Now it counts only when Shopify refuses the access as well, and the time is our own.
- **Refunds that never arrived read as paid.** Shopify lists a refund from the moment staff ask for it, also when it is pending or failed. The copy took each for money given back. Now only one whose payment went through counts, and any other sends the case to a person.
- **A pattern that stopped the server.** The search for order numbers could share a run of spaces between three neighbouring parts. The word "order" and 9,990 spaces took 199 seconds, and nothing else ran meanwhile. Now no two neighbouring parts take the same character.
- **Three roads around the fresh copy.** A yes counted although Shopify no longer found the customer. An approved reply that "Stop all runs" had held went out although the order had changed. And after a no, the next question did not say what the shop's staff had done to the order. Now a yes is asked again in the first two, and the question says it in the third.

## What is left open

- A customer who lies about damage gets what the policy gives, within the limits. A shop that wants to see those cases can have every refund and every replacement put to a person.
- The words of a reply, as said above.
- A sender is known only by the address. A ticket under another customer's address is worked on that customer's orders. The money still goes to the card that paid, but the reply is about those orders. Shepley keeps the reply in the case, and the shop's own system decides where it is sent.
- Whoever takes over an approver's session can approve what waits, and with an admin's can download the shop's data. Neither asks for a recent sign-in.
- Whoever knows the address of someone with an account can use up that person's 10 links of a day, and a passkey is then their only way in. Ten such addresses use up the day's mails for everyone.
- The limits count each action. Three refunds just under the limit go out alone for one customer, if each is borne out by its order.
- The sample shop is in the same database as Shepley. With a shop system outside it, an action on its way when the connection breaks could be done twice, if that system cannot say so. Shopify can say so. Against a real system this has been tested on Razorpay's test mode only.
- In a connected store the sender is known only by the address that staff typed, or that the shop's system sent. Shepley sees the 20 newest orders of the last 60 days, and says so when a ticket names another one.
- Whoever has both the database and the server's key can read the access to every store.
- Whoever has a message that Shopify once signed for the app of a store can send it again as a removal. If Shopify has ended the access by then, the names and messages are deleted after 48 hours in place of 30 days, unless an admin connects again.
- An item on final sale whose product was deleted in Shopify no longer shows as final sale. A person approves everything there, and has to know it.
- Two copies of one customer that cross while an address moves to another customer can show the wrong customer for up to a minute. A yes copies them once more before it counts.
- In a connected store Shepley can be unable to tell whether a refund or a cancellation went out. If the person who is asked says wrongly that it did, the customer is told so and gets nothing. If they say wrongly that it didn't and refund by hand, or approve a refund for another case of the order, the customer can get it twice. So they can if nobody said it before the messages of the case were deleted, and a person approves another refund without looking in Shopify as the question asks.
- Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded. What Shopify answers while a payment provider takes its time, or to two requests at the same moment, is from its documentation and from a stand-in.
- Attacks nobody here thought of. The 32 were written by the same hand as the agent.
- A person who approves without reading. The question shows the flagged passage and what would go out, and that is all it can do.
- There has been no outside security audit, and there is no certificate of any kind.
