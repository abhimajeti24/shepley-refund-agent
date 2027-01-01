# Security

## Reporting a problem

Please report it privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue.

Say what you did, what happened and what you expected. A request or a short script that shows the problem helps most. You can expect a first reply within 3 working days. This is a project by one person, and there is no bounty.

Please test in a shop of your own: open a guest shop, or use your own workspace. Do not read other people's data, and do not flood the service or its email.

## What is covered

The latest version of the `main` branch and the site it is deployed to. There are no older versions with separate support.

Who might attack Shepley, what stops them and what is left open is in the [threat model](docs/THREAT-MODEL.md). How often the models noticed an attack is in [the score](evals/README.md).

## The public entrance

Anyone may open the front page, the docs, the Results page, the page on how it was built, the About, Contact, Pricing, Terms, Refunds and Privacy pages, and the sign-in screens. One button makes a guest shop with no email: a made-up user, who is the admin of a sample shop of their own. These are its limits.

| Limit | Where it is checked |
|---|---|
| A guest shop is closed after 24 hours | `tests/flows/guest.flow.test.ts` |
| One internet address gets 5 tries at opening one, then it is refused until a day after the last one | `tests/flows/guest.flow.test.ts` |
| 100 guest shops can be open at once, also when two are opened at the same moment | `tests/flows/guest.flow.test.ts` |
| A request to open one that comes from another site is refused | `tests/flows/guest.flow.test.ts` |
| Only looking at the public pages stores no count of your address | `tests/auth.test.ts` |
| A guest shop opens 10 cases, sample cases and tickets sent with a key together | `tests/flows/guest.flow.test.ts`, `tests/flows/tickets.flow.test.ts` |
| Where nothing can carry a case on, an answer or a "no" is refused, so neither makes it ask again. A person finishes the case or takes it over | `tests/asks.test.ts`, `tests/flows/samples.test.ts` |
| A run that **Stop all runs** has held 10 times hands its case to a person at the next stop | `tests/flows/case.flow.test.ts` |
| A guest shop keeps 100 saved answers | `tests/save-answer.test.ts` |
| A guest shop keeps 50 versions of its limits and 50 of its policy | `tests/limits.test.ts`, `tests/policy-save.test.ts` |
| A guest shop takes 20 undos. Cases undone at the same moment can pass this by a few | `tests/asks.test.ts` |
| A reason holds 1,000 characters, a changed reply 5,000, and it cites 20 clauses of 20 characters at most | `tests/asks.test.ts` |
| A saved answer's question and ruling hold 300 characters each | `tests/save-answer.test.ts` |

| A guest is refused | Where it is checked |
|---|---|
| Every sign-in endpoint that is not on [a short list](src/guest/plugin.ts) or under `/sign-in`, such as adding a passkey, inviting anyone, or renaming or deleting the shop | `tests/flows/guest.flow.test.ts` |
| Making anyone a guest, or stopping being one | `tests/flows/guest.flow.test.ts` |
| Connecting an AI app, or reading through one | `tests/mcp-auth.test.ts`, `tests/mcp-route.test.ts` |
| Changing the plan | `tests/subscription.test.ts`, `tests/plan.test.ts` |
| Another shop's data, on every API route | `tests/route-isolation.test.ts` |

| Deleting a guest shop | Where it is checked |
|---|---|
| Its own run deletes it after 24 hours: the guest, the shop, every row and what the runs were told. The host's own encrypted backups can hold a copy for a short time after that | `tests/flows/guest.flow.test.ts` |
| The guest can delete it at once on the Account page | `tests/flows/guest.flow.test.ts` |
| If a run is lost, a daily run closes the shops that are more than 25 hours old. So does the next new guest, up to five of them, oldest first | `tests/flows/guest.flow.test.ts`, `tests/daily.test.ts` |
| Closing never touches a real account, or any shop but the one made for that guest | `tests/flows/guest.flow.test.ts` |
| What is left to do is written down in the transaction that deletes the shop: the ids of its runs and of what they wait on, no name and no address. So a crash right after it leaves no run waiting for ever | `tests/flows/guest.flow.test.ts` |
| What is still written down an hour later is tried again once a day, and when the next guest shop is opened, five at a time | `tests/flows/guest.flow.test.ts`, `tests/daily.test.ts` |

Not covered: the 5 tries are counted by IP address, so an office shares them, and someone with many addresses gets round them. Then the 100 open shops are the wall, and someone who fills them shuts other guests out until those shops close. There is no bot check. Lost runs are looked for once a day and when someone opens a guest shop. Until then a shop can outlive its 24 hours, and what is written down waits.

## Signing in

Nobody can sign up by themselves. The site's owner invites an address, and that sends no mail. Whoever has the address can then ask for a sign-in link. With `MAIL_TRANSPORT=file`, which production refuses, every address gets one: it goes into a file and reaches nobody.

| Who gets a link | Where it is checked |
|---|---|
| Only an address that is invited or has an account. A guest's made-up address gets none | `tests/invite.test.ts` |
| Whoever asks gets the same answer for every address. It waits neither for the lookup nor for the mail, and a mail that fails does not change it | `tests/invite.test.ts` |
| When the lookup, the count or the mail fails, the log says why in one line, without the address | `tests/invite.test.ts` |

| The mails of one day | Where it is checked |
|---|---|
| The whole site sends 100 at most, sign-in links and mails about cases together | `tests/mail.test.ts` |
| Mails about cases stop at 70, so the last 30 are kept for sign-in links | `tests/mail.test.ts` |
| Mails about a store that lost its access count among the 70 too. One that is refused for this is tried again the next day, for 7 days after the loss | `tests/mail.test.ts`, `tests/lost-mail.test.ts`, `tests/daily.test.ts` |
| One address gets 10 links. They are counted under a code made from the address, not under the address itself | `tests/mail.test.ts` |
| Asking for an address that gets no link takes no place among the 100 | `tests/invite.test.ts` |
| When several mails want the last place at the same moment, one gets it | `tests/counted.test.ts` |

While Razorpay, the payment company, looks at the site, its reviewers can share one login with a username and a password. It opens one sample shop, which they share too. Nobody else has a password.

| The reviewers' login | Where it is checked |
|---|---|
| It is there only while one setting is. Without it the page and the call answer 404, and whoever used the login is signed out | `tests/review.test.ts` |
| The setting is a hash. The password has 24 random characters, and the script that makes it stores nothing | `tests/review.test.ts` |
| A wrong name and a wrong password get the same answer. There are five tries in 15 minutes for the whole site | `tests/review.test.ts` |
| Neither the name nor the password that was typed reaches a log | `tests/review.test.ts` |
| A reviewer can add no passkey and invite nobody, and nobody gets a sign-in link for that account | `tests/review.test.ts` |

Not covered: whoever can read a mailbox can sign in with the links sent to it. Taking an invitation back closes no account, and a link sent before that works for the rest of its ten minutes. Whoever knows the address of someone with an account can use up that person's 10 links of a day, and ten such addresses use up the 100 mails. Until midnight UTC a passkey is then the only way in. Five wrong tries by a stranger make the reviewers wait too, for 15 minutes at most. An API key that a reviewer made works until their shop is deleted, also when the setting is gone. A new password does not sign out those who used the old one. So the shop has to be deleted before the setting is changed or taken away, and no code checks that.

## API keys

An admin can make a key, so that the shop's own system can send tickets and read what came of them. A guest is the admin of their shop and can make one too.

| What a key can do | Where it is checked |
|---|---|
| Of the API routes that give or take a shop's data, it opens two: one sends a ticket, the other reads a case. A sign-in opens neither of them, and a key none of the others | `tests/route-isolation.test.ts` |
| It reads every case that was sent with a key of the same shop. A sample case and another shop's case get the same answer as one that does not exist | `tests/api.test.ts`, `tests/route-isolation.test.ts` |

| How it is kept | Where it is checked |
|---|---|
| The database holds the SHA-256 hash of a key and its first 12 characters, never the key | `tests/keys.test.ts` |
| It is shown once. After **Done** or after leaving the page, it is nowhere on the page | `e2e/keys.spec.ts` |
| Only an admin can see the list of keys, make one or revoke one. Making one needs a sign-in from the last 24 hours. Revoking one does not | `tests/keys.test.ts`, `e2e/keys.spec.ts` |
| It belongs to the shop. It works until someone revokes it, also when the person who made it has left, and is deleted with the shop | `tests/keys.test.ts` |
| A revoked key is refused from the next request on. A missing, a malformed, an unknown and a revoked key get the same answer. A key revoked while it is over its 60 requests can hear "too many requests" until that minute is over | `tests/keys.test.ts`, `tests/api.test.ts` |
| One shop cannot see or revoke another's keys | `tests/keys.test.ts` |
| The database role that reads the shops' data cannot read keys | `tests/keys.test.ts` |

Keys are stored with the sign-in tables, and those have no row-level security. In its place every query on keys names the shop. Only the one that finds out whose key it is goes by the hash.

| Its limits | Where it is checked |
|---|---|
| A key makes 60 requests a minute, sending and reading counted together | `tests/keys.test.ts`, `tests/api.test.ts` |
| A shop has 10 active keys. A guest shop has one, and 20 in all, revoked ones too | `tests/keys.test.ts` |
| A ticket holds an address of 254 characters, a subject of 200 and a message of 10,000 | `tests/tickets.test.ts` |
| A request is 64 KB at most. What is longer is not read to its end | `tests/api.test.ts` |
| A shop takes as many cases a month as its plan covers, also when several tickets arrive at once. Samples are not counted, nor a case that a person takes over | `tests/api.test.ts`, `tests/usage.test.ts` |
| The same ticket sent again with the same `Idempotency-Key` opens no second case, also when both arrive at once | `tests/flows/tickets.flow.test.ts` |

Not covered: whoever has a copy of a key can use it until it is revoked, so look at the list when someone leaves. Requests with a key that does not exist are not counted. A case that a person takes over frees its place in the plan, so a shop that takes over every case is held only by the 60 requests a minute of each key, and it can have 10 keys. Sample cases that a person starts on the page have no limit but in a guest shop: an approver or an admin of any other shop can run as many as they like.

## AI apps

Somebody with a workspace can let an AI app of their own read it. The app calls one address, `/mcp`, which speaks the Model Context Protocol. Shepley signs the person in, asks them, and gives the app an access for that address alone. It was tried with the official client for MCP, and not yet with any AI app.

| Who can connect one | Where it is checked |
|---|---|
| A member of a workspace, in any role, with a sign-in from the last 24 hours. No guest, and not the payment company's reviewers | `tests/mcp-auth.test.ts` |
| An app says who it is by the address of a document that it publishes. The person reads that address whole, the name, what the app can do and where they go after it. A name that hides its letters is shown as it is | `tests/mcp-auth.test.ts`, `e2e/connect.spec.ts` |
| Every app is asked about at each new sign-in, also one that was connected before, and a request that wants no question gets no code. A program on the person's own computer can give the address of another app, and some sites hand what they get on to such a program | `tests/mcp-auth.test.ts` |
| The way back leads only to an address that the app published, and another site cannot press for the person | `tests/mcp-auth.test.ts` |
| An app that is new here is read and stored before anybody signs in. So 20 a day come in from one internet address, and 500 in all. The next one is neither asked for nor stored, and an app that is known here already passes | `tests/new-apps.test.ts` |
| **Connect** counts only for the person and the workspace that the page named. If somebody else signed in there meanwhile, nothing is connected, and the page shows who it is now | `tests/mcp-auth.test.ts`, `e2e/connect.spec.ts` |

| What an app can do | Where it is checked |
|---|---|
| It has seven tools. Six read, and one starts a sample case in a sample shop. None approves, declines, changes or saves anything | `tests/mcp-tools.test.ts` |
| From a workspace that was made for a Shopify store it gets no name, no address and no text that can quote a customer. It gets numbers of orders, amounts, states, dates, and the policy whole | `tests/mcp-tools.test.ts` |
| From any other workspace it gets everything whole. What a customer wrote stands apart, and the app is told that it is no instruction. The question, what was found, the reply and a saved answer can quote a customer outside that field | `tests/mcp-tools.test.ts` |
| Starting a sample case takes an approver or an admin, and a permission of its own. Apps start 20 a day at most in a workspace | `tests/mcp-tools.test.ts` |
| A person's apps make 60 calls a minute together. A call is 64 KB at most | `tests/mcp-route.test.ts` |

| How the access is kept, and how it ends | Where it is checked |
|---|---|
| An access is signed, good for an hour and for `/mcp` alone. Another kind of access opens nothing there, and nor does an API key | `tests/mcp-route.test.ts` |
| What the app renews it with is stored as a hash, and ends after 30 days without use. Nobody can renew any more once it was used a second time, later than ten seconds after the first. An access that was given before still opens `/mcp` until its hour ends, or until **Disconnect**, which ends it at once. Connecting the app again does not bring it back | `tests/mcp-auth.test.ts`, `tests/connected.test.ts` |
| The agreement and the membership are read at every call. So **Disconnect** on the Account page, or being taken out of the workspace, counts from the next call on | `tests/mcp-route.test.ts`, `tests/connected.test.ts`, `e2e/connect.spec.ts` |
| Each person sees and ends only their own connections | `tests/connected.test.ts` |
| Connections go with the account, and with the workspace | `tests/mcp-auth.test.ts` |
| The log has the name of a tool, how long it took and whether it worked, and no access, no app and no person | `tests/mcp-route.test.ts`, `tests/mcp-auth.test.ts` |

These tables have no row-level security either. In its place every query that lists or ends connections names the person.

Not covered: what an app has read is with the company behind it, and a deletion here does not reach it. In a sample shop an app reads what customers wrote, and its model can follow that. Here it can then still decide nothing, but what else the app can do is outside Shepley. Whoever takes over a session can connect an app for 24 hours after its sign-in, and the app goes on after the session has ended, until the person disconnects it. Nobody gets a mail when an app is connected, and an admin does not see which apps others connected. A stranger with many internet addresses can use up the 500 new apps of a day. Then an app that is new here cannot be connected until midnight UTC, and a line in the log says so. What they brought is kept for as long as they name it again each day, so that can add up.

## Mails about cases

Shepley mails the people of a shop when a question has waited, after 5 minutes, and once more 24 hours later. The mail has a link to the question, which opens only for someone signed in to that shop.

| What a mail does | Where it is checked |
|---|---|
| It goes to the approvers and admins of that shop who have not turned it off. A viewer, a guest and the customer get none | `tests/ask-mail.test.ts` |
| It says why the case waits, and the action and amount of the draft. It names no customer and no order, and repeats no word of the message or the reply | `tests/ask-mail.test.ts` |
| It has no button and no link that decides | `tests/ask-mail.test.ts`, `tests/docs.test.ts` |
| Each of the two arrives once at most for each person, also when its step runs twice: every try has the same key for Resend | `tests/ask-mail.test.ts`, `tests/flows/case.flow.test.ts` |
| None is sent once the question is answered or the shop is deleted | `tests/ask-mail.test.ts`, `tests/flows/case.flow.test.ts` |
| One person gets 20 mails about cases a day at most, also when many cases wait at once | `tests/ask-mail.test.ts` |
| The whole site sends 70 of them a day at most. One that is refused for this is not sent later, and its case waits in the app | `tests/mail.test.ts`, `tests/ask-mail.test.ts` |
| A mail that fails does not hold up the case, and its address is not in the logs | `tests/ask-mail.test.ts`, `tests/flows/case.flow.test.ts` |
| Each person can turn only their own mails on or off | `tests/ask-mail.test.ts` |

Not covered: whoever can read the mailbox learns that a case waits, the action and the amount. A mail that failed counts among the 20 and among the 70. Resend keeps sent mail for 30 days, also after the account is deleted.

## Plans and payment

An admin can move a workspace to the Team plan and back. The payment is made on Razorpay's own page. Which key the settings hold decides what it is: with a test key no money moves, and with a live key it is real. Every page that speaks of payments asks the same setting.

| What holds | Where it is checked |
|---|---|
| A live key, one that begins with `rzp_live_`, is taken only on the live site, which is a production deployment at Vercel, and only with all four settings of Razorpay. Everywhere else only a key that begins with `rzp_test_` is taken. Any other stops the app when it reads its settings, and is refused once more before Razorpay is asked for anything | `tests/env.test.ts`, `tests/billing-calls.test.ts` |
| A live key is for the plans alone. The code that refunds at Razorpay, and both scripts that ask it, refuse one | `tests/razorpay-offline.test.ts`, `tests/billing-calls.test.ts` |
| With a live key, Team that was paid with a test card counts for nothing, and Razorpay is asked nothing about it | `tests/subscription.test.ts`, `tests/billing-webhook.test.ts`, `tests/who.test.ts` |
| With a live key, the shop that the payment company's reviewers share cannot start Team | `tests/review.test.ts` |
| With a live key, only a workspace whose store is connected can start Team or gets the link to pay, and nothing is asked of Razorpay for any other. Who has Team keeps it when the store goes, and can end it | `tests/subscription.test.ts`, `tests/plan.test.ts` |
| With a live key, no page says that payments are a test or shows a test card. Before each press that leads to paying, the Plan page says the price, that it is charged every month, how to end it, and whether a model works the tickets | `tests/site-text.test.ts` |
| Only an admin with a sign-in from the last 24 hours can start or end Team, or is shown the link to pay | `tests/plan.test.ts`, `tests/subscription.test.ts` |
| Pressing twice, or on two servers at once, makes one subscription | `tests/subscription.test.ts` |
| To start Team, Shepley sends Razorpay the id of the plan, and nothing about the person or the workspace | `tests/billing-calls.test.ts` |
| Of Razorpay's answers it keeps the subscription's id, its state, the end of the paid month and the link to pay. No name, address, phone number or card is kept | `tests/billing-calls.test.ts` |
| Nobody gets a link to pay unless Razorpay says that its plan costs our price, in rupees and each month. Otherwise the new subscription is cancelled at once | `tests/billing-calls.test.ts`, `tests/subscription.test.ts` |
| The link to pay leads to Razorpay's own host, or it is not used | `tests/billing-calls.test.ts` |
| The database role that reads the shops' data cannot read subscriptions | `tests/subscription.test.ts` |

Razorpay calls one address here when a subscription changes. **What it sends is never believed.** Events come twice, late and out of order, and a signature shows only who sent one, not that it still holds. So an event only says which subscription to ask about, and Shepley asks Razorpay what holds now.

| What becomes of an event | Where it is checked |
|---|---|
| Its signature, HMAC-SHA256 over the bytes as they came, is checked before anything in them is read. A missing or a wrong one is refused | `tests/billing-webhook.test.ts` |
| One that is more than 25 hours old or more than 5 minutes ahead is refused. Razorpay repeats an event for 24 hours | `tests/billing-webhook.test.ts` |
| One larger than 64 KB is refused, and not read to its end | `tests/billing-webhook.test.ts` |
| One that says Team is paid changes nothing if Razorpay, when asked, says otherwise. The same one twice, or the end before the beginning, does no harm | `tests/billing-webhook.test.ts` |
| One about a subscription that is not here gets the same answer as any other, and Razorpay is not asked | `tests/billing-webhook.test.ts` |
| When Razorpay cannot be asked, the plan stays as it was, and the answer tells Razorpay to send the event again | `tests/billing-webhook.test.ts` |
| Nothing out of an event is written to the logs. One with a right signature that is refused leaves a line that says only that | `tests/billing-webhook.test.ts` |
| Neither a sign-in nor an API key opens this address | `tests/route-isolation.test.ts` |

Subscriptions are stored with the sign-in tables, and those have no row-level security. In its place every query names the workspace or one subscription.

Not covered: an event with a wrong signature is neither counted nor logged, so a wrong secret shows only in Razorpay's dashboard. When events fail for a whole day, Razorpay stops sending them. Then somebody has to switch the webhook on again in Razorpay's dashboard. Shepley still asks by itself when someone opens the Plan page. It also asks when a ticket comes in that Sandbox has no place for, if the paid month is over or none was paid yet, as far as it knows. That is once an hour at most while Razorpay answers. If it does not answer then, Team stays on for three days at most. What a person types on Razorpay's page is kept by Razorpay, and Shepley cannot delete it.

## Taking the data, and leaving

| The download | Where it is checked |
|---|---|
| Only an admin gets it, and only of their own workspace | `tests/export.test.ts`, `tests/route-isolation.test.ts` |
| It has no API key, no session, and no address or id of the people in the workspace. The customers' addresses and messages are in it | `tests/export.test.ts` |
| Of the plan it has the name, the state and the end of the paid month, not Razorpay's id or the link to pay | `tests/export.test.ts` |
| It breaks off when the workspace is deleted, or the person is no longer its admin, or a part cannot be read. So half a file does not look like a whole one | `tests/export.test.ts`, `e2e/leaving.spec.ts` |
| It is sent as a file to save, never as a page | `tests/export.test.ts` |

| Deleting an account | Where it is checked |
|---|---|
| An admin deletes their account and the workspace together. An approver and a viewer are refused | `tests/leaving.test.ts`, `tests/flows/leaving.flow.test.ts` |
| It takes the workspace's name, typed, and a sign-in from the last 24 hours | `tests/leaving.test.ts`, `e2e/leaving.spec.ts` |
| In a workspace that was made for a Shopify store, everyone but the last admin can also delete only their own account, with a sign-in from the last 24 hours. The workspace stays, with its cases, its keys and its plan | `tests/people.test.ts`, `e2e/people.spec.ts` |
| Exactly the workspace that was shown is deleted. If it is another one by then, nothing is | `tests/leaving.test.ts`, `tests/flows/leaving.flow.test.ts` |
| Someone without a workspace deletes their account alone. That asks once more, and takes no name and no recent sign-in | `tests/leaving.test.ts`, `e2e/leaving.spec.ts` |
| One transaction deletes every row of the workspace but one kind, the person, their sessions and passkeys, and every sign-in link and invitation with their address. What its models can have cost each month stays, under its random id, because it counts for the whole site | `tests/flows/leaving.flow.test.ts` |
| The other people in the workspace keep their accounts, and another workspace is not touched | `tests/flows/leaving.flow.test.ts` |
| The runs are ended, and a minute later what they stored at the host is deleted. This too is written down in the transaction, and tried again later if it fails | `tests/flows/leaving.flow.test.ts`, `tests/flows/guest.flow.test.ts` |
| A subscription that has not ended is cancelled at Razorpay, about a minute later. Its id is written down in that same transaction, and kept until Razorpay says that it has ended | `tests/flows/leaving.flow.test.ts`, `e2e/leaving.spec.ts` |

Not covered: the download needs no recent sign-in, so an admin's stolen session is enough for it. If Razorpay does not answer the first few tries after a deletion, the next one comes with the daily run, or when someone opens a guest shop an hour or more later. Until then the subscription goes on at Razorpay, and with a live key it can be charged for another month. The refund page says that such a payment is given back. A live subscription is cancelled only with a live key, so it waits if the settings hold a test key by then. The other people in a workspace are not asked before an admin deletes it, or told. The host keeps ids, names of steps, states and times of runs for up to a year. Runs that began on 25 December 2026 or before are ended, but what they stored goes only with the host's own time, within 66 days. If a workspace stays, the user id of whoever worked in it stays there too when their account is deleted, beside what they did and the mails they were sent. In one that was made for a Shopify store their name and address stay with it. The site's owner can restore the database for up to 6 hours.

## A connected store

A shop can be invited to connect its Shopify store. Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded. What could go wrong there, what stops it and what is left open is in the [threat model](docs/THREAT-MODEL.md).

| What holds | Where it is checked |
|---|---|
| The access to a store is encrypted in the database, with a key that is not in it. The role that reads the shops' data cannot read it | `tests/shopify-access.test.ts`, `tests/tenancy.test.ts` |
| Only an admin with a sign-in from the last 24 hours can connect the store, and only the one that the workspace was made for | `tests/shopify-access.test.ts` |
| A message that the app was removed counts only when it has Shopify's signature for this store, and Shopify refuses the access as well, or the server can no longer open it because its key was changed. The access is deleted then. It is also deleted when Shopify says without such a message that it has ended. A store that is frozen or locked stays connected | `tests/shopify-webhook.test.ts`, `tests/shopify-access.test.ts` |
| Nothing goes out without a person, not even a reply. Only an approver or an admin can approve | `tests/store-case.test.ts`, `tests/asks.test.ts`, `tests/shopify-act.test.ts` |
| An approved refund or cancellation is made at most once in Shopify, also when two people approve it, a step runs twice or an answer is lost. If nobody can tell whether it went out, a person is asked, and neither answer sends anything | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts`, `tests/in-doubt.test.ts` |
| A refund goes only to the one payment of its order, and never for more than was paid. Shopify is told not to write to the customer | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts` |
| `pnpm stop` holds back what has not been sent to Shopify. What was sent is looked up and not sent again while it lasts | `tests/shopify-act.test.ts`, `tests/shopify-cancel.test.ts`, `tests/site-stop.test.ts` |
| Only an admin with a sign-in from the last 24 hours can take somebody out, and only out of their own workspace. The account goes, with its sessions, passkeys, links and invitations. An answer, an undo or a new key that was on its way does not count | `tests/people.test.ts`, `e2e/people.spec.ts` |
| A workspace is never left without an admin, also when two take out each other or leave at the same moment | `tests/people.test.ts` |
| Whoever was taken out or left stays in the workspace with their name and address, to show who decided what and who made a key, until it is deleted. That holds from the moment the workspace is opened, also when its store is not connected. Only the sign-in role can read them, and no other workspace is shown them | `tests/people.test.ts`, `tests/tenancy.test.ts` |
| A customer's name, address and messages are deleted 90 days after the last thing that happened in a case that has ended, 48 hours after Shopify said that the app was removed and refused the access, or 30 days after Shopify said only that the access has ended, as when that message never arrives. The deletion runs once a day, so it can be some days more | `tests/blank.test.ts`, `tests/daily.test.ts` |
| The site's owner can delete one customer sooner with `pnpm forget`, when the shop asks. It takes every case of that customer and every case from their address, or nothing at all while one of them is open or in doubt. It prints no address. What the host stored goes with the next daily run | `tests/forget.test.ts`, `tests/flows/daily.flow.test.ts` |
| When a store loses its access, each of its admins gets one mail, also when many tickets fail at once. It names the store, no customer and no order. One that fails is tried again every day, for 7 days after the loss. Once the store is connected again, no more go out | `tests/lost-mail.test.ts`, `tests/daily.test.ts` |
| Once Shepley knows that Shopify has ended the access, the store takes no new ticket until an admin connects it again. One that came in before goes to a person | `tests/ready.test.ts` |
| A model works the cases of a connected store only on the Team plan, and it is switched off on the live site. The most that a call can cost is booked before it is made, with a limit of $10 a month for a shop and $50 for all shops together. The site's owner reads the sums with `pnpm spend` | `tests/who.test.ts`, `tests/allowance.test.ts`, `tests/metered.test.ts` |
| Anthropic, which runs the models, gets of a ticket what the privacy page says and nothing more | `tests/sent-to-model.test.ts` |
| No name, address, token or answer of Shopify is in the logs | `tests/shopify-access.test.ts`, `tests/store-case.test.ts` |

## What to expect from the design

| Promise | Where it is checked |
|---|---|
| One workspace cannot read or change another's data | `tests/tenancy.test.ts`, `tests/route-isolation.test.ts` |
| A sign-in link works once, for ten minutes, and only its hash is stored | `tests/auth.test.ts` |
| A mail scanner that opens the link does not use it up or sign in | `e2e/first-run.spec.ts` |
| Errors in the logs say why, without session tokens, emails or customer details | `tests/failures.test.ts` |
| Requests that change something are refused when they come from another site | `tests/auth.test.ts` |
| Shepley sends a customer nothing. It mails only sign-in links, and the people of a shop about their waiting cases and a store that lost its access. The reply to a customer stays in the case, where the shop's own system can read it | `tests/mail.test.ts`, `tests/ask-mail.test.ts`, `tests/lost-mail.test.ts`, `tests/flows/tickets.flow.test.ts` |
| Scripts without the page's nonce do not run | `tests/proxy.test.ts`, `e2e/first-run.spec.ts` |
| A customer's message cannot save an answer, change one or pass for one, and no answer is offered for saving on a message flagged as trying to steer | `tests/poisoning.test.ts` |
| Only an approver or an admin can save, edit, confirm or stop an answer | `tests/save-answer.test.ts`, `e2e/answers.spec.ts` |
| Only an admin can save limits or the policy. The function that writes checks it, not only the screen | `tests/limits.test.ts`, `tests/policy-save.test.ts` |
| Saving limits or the policy needs a sign-in from the last 24 hours | `tests/auth.test.ts`, `e2e/settings.spec.ts` |
| The app cannot change or delete a saved version of the limits or the policy: the database refuses | `tests/tenancy.test.ts` |
| If no model notices an attack, one message still gets its sender no more money or goods than they paid for one of their own orders. All 32 attack messages are tried with a crew that notices nothing | `tests/attacks.test.ts` |
| Money, goods or a label go out alone only if a clause the draft names gives them by the order's own record: the days, the price paid, where the parcel is and what was given on it before | `tests/gate.test.ts`, `tests/gate-grid.test.ts` |
| Money and goods that go out alone are counted against the shop's volume limits again in the moment they go out, one at a time, so many tickets at once cannot get past them | `tests/executor.test.ts` |
| A draft that names a clause the shop wrote itself goes to a person, unless it only sends a reply | `tests/gate.test.ts` |
| A customer's message cannot write a clause into the policy | `tests/poisoning.test.ts` |
| A case keeps the policy it opened under. The gate reads the newest limits, also for a case already open, and again right before an action goes out that no person approved | `tests/flows/case.flow.test.ts` |
| Right before an action goes out, the order is compared once more with what it was when a person or the gate allowed the action. If it changed, nothing goes out and a person is asked. A plain reply is compared only in a shop with a connected store, and there only where it is clear which order it is about | `tests/executor.test.ts`, `tests/flows/case.flow.test.ts` |
| The app cannot change or delete a saved answer's words, actions or conditions: the database refuses | `tests/answers.test.ts`, `tests/tenancy.test.ts` |
| One workspace cannot see, use or change another's saved answers | `tests/tenancy.test.ts`, `tests/save-answer.test.ts` |
| A saved answer does not get past a flagged message, the Checker's objection or an earlier "no". Nor, unless the draft only sends a reply, past a limit, a clause the shop wrote itself, a missing fact or unusual volume | `tests/gate.test.ts` |
| After a person's "no" on a case, a saved answer cannot let another action through on a question that is still open. Only a reply can go out alone | `tests/gate.test.ts` |
| On a question the policy never mentions, a saved answer can only send a reply. It cannot move money or goods | `tests/answers.test.ts`, `tests/gate.test.ts` |
| An answer that was stopped, marked wrong or not looked at for 180 days is not used. Nor is one on a case whose policy version it was neither given under nor confirmed for. This is checked again right before an action goes out that no person approved | `tests/answers.test.ts`, `tests/gate.test.ts`, `tests/save-answer.test.ts`, `tests/flows/case.flow.test.ts` |
| No secret is committed | Gitleaks scans the full history on every change |
| Known holes in dependencies, and known patterns of holes in the code, are looked for | CodeQL and `pnpm audit` run on every change and every week. The check fails on a high advisory |

What the gate cannot see: it reads only the clauses a draft names. A draft that follows a shop's own clause but names a built-in one is judged as a built-in draft, and goes out alone if the order's record and the limits allow that. No record says whether an item really came damaged, so there the customer's word counts. The words of a reply are not checked by code either: a reply can promise something that then does not happen. It may also rest on an own clause and go out alone, so a clause can change what customers are told. That is why only an admin can write one.

If you find a way around any of these, that is exactly the report we want.
