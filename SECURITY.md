# Security

## Reporting a problem

Please report it privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue.

Say what you did, what happened and what you expected. A request or a short script that shows the problem helps most. You can expect a first reply within a week. This is a project by one person, and there is no bounty.

Please test in a shop of your own: open a guest shop, or use your own workspace. Do not read other people's data, and do not flood the service or its email.

## What is covered

The latest version of the `main` branch and the site it is deployed to. There are no older versions with separate support.

## The public entrance

Anyone may open the front page, the Results and Privacy pages and the sign-in screens. One button makes a guest shop with no email: a made-up user, who is the admin of a sample shop of their own. These are its limits.

| Limit | Where it is checked |
|---|---|
| A guest shop is closed after 24 hours | `tests/flows/guest.flow.test.ts` |
| One internet address gets 5 tries at opening one, then it is refused until a day after the last one | `tests/flows/guest.flow.test.ts` |
| 100 guest shops can be open at once, also when two are opened at the same moment | `tests/flows/guest.flow.test.ts` |
| A request to open one that comes from another site is refused | `tests/flows/guest.flow.test.ts` |
| Only looking at the public pages stores no count of your address | `tests/auth.test.ts` |
| A shop runs 10 sample cases | `tests/flows/guest.flow.test.ts` |
| Where nothing can carry a case on, its question offers only taking over, so no answer makes it ask again | `tests/asks.test.ts`, `tests/flows/samples.test.ts` |
| A run that **Stop all runs** has held 10 times hands its case to a person at the next stop | `tests/flows/case.flow.test.ts` |
| A shop keeps 100 saved answers | `tests/save-answer.test.ts` |
| A shop keeps 50 versions of its limits and 50 of its policy | `tests/limits.test.ts`, `tests/policy-save.test.ts` |
| A shop takes 20 undos. Cases undone at the same moment can pass this by a few | `tests/asks.test.ts` |
| A reason holds 1,000 characters, a changed reply 5,000, and it cites 20 clauses of 20 characters at most | `tests/asks.test.ts` |
| A saved answer's question and ruling hold 300 characters each | `tests/save-answer.test.ts` |

| A guest is refused | Where it is checked |
|---|---|
| Every sign-in endpoint that is not on [a short list](src/guest/plugin.ts) or under `/sign-in`, such as adding a passkey, inviting anyone, or renaming or deleting the shop | `tests/flows/guest.flow.test.ts` |
| Making anyone a guest, or stopping being one | `tests/flows/guest.flow.test.ts` |
| Another shop's data, on every API route | `tests/route-isolation.test.ts` |

| Deleting a guest shop | Where it is checked |
|---|---|
| Its own run deletes it after 24 hours: the guest, the shop, every row and what the runs were told. The host's own encrypted backups can hold a copy for a short time after that | `tests/flows/guest.flow.test.ts` |
| The guest can delete it at once on the Account page | `tests/flows/guest.flow.test.ts` |
| If a run is lost, the next new guest closes up to five shops that are more than 25 hours old, oldest first | `tests/flows/guest.flow.test.ts` |
| Closing never touches a real account, or any shop but the one made for that guest | `tests/flows/guest.flow.test.ts` |

Not covered: the 5 tries are counted by IP address, so an office shares them, and someone with many addresses gets round them. Then the 100 open shops are the wall, and someone who fills them shuts other guests out until those shops close. There is no bot check. If closing stops right after the shop is deleted, a waiting run may never end, and what it was told stays with the host.

## What to expect from the design

| Promise | Where it is checked |
|---|---|
| One workspace cannot read or change another's data | `tests/tenancy.test.ts`, `tests/route-isolation.test.ts` |
| A sign-in link works once, for ten minutes, and only its hash is stored | `tests/auth.test.ts` |
| A mail scanner that opens the link does not use it up or sign in | `e2e/first-run.spec.ts` |
| Errors in the logs say why, without session tokens, emails or customer details | `tests/failures.test.ts` |
| Requests that change something are refused when they come from another site | `tests/auth.test.ts` |
| Scripts without the page's nonce do not run | `tests/proxy.test.ts`, `e2e/first-run.spec.ts` |
| A customer's message cannot save an answer, change one or pass for one, and no answer is offered for saving on a message flagged as trying to steer | `tests/poisoning.test.ts` |
| Only an approver or an admin can save, edit, confirm or stop an answer | `tests/save-answer.test.ts`, `e2e/answers.spec.ts` |
| Only an admin can save limits or the policy. The function that writes checks it, not only the screen | `tests/limits.test.ts`, `tests/policy-save.test.ts` |
| Saving limits or the policy needs a sign-in from the last 24 hours | `tests/auth.test.ts`, `e2e/settings.spec.ts` |
| The app cannot change or delete a saved version of the limits or the policy: the database refuses | `tests/tenancy.test.ts` |
| A draft that names a clause the shop wrote itself goes to a person, unless it only sends a reply | `tests/gate.test.ts` |
| A customer's message cannot write a clause into the policy | `tests/poisoning.test.ts` |
| A case keeps the policy it opened under. The gate reads the newest limits, also for a case already open, and again right before an action goes out that no person approved | `tests/flows/case.flow.test.ts` |
| The app cannot change or delete a saved answer's words, actions or conditions: the database refuses | `tests/answers.test.ts`, `tests/tenancy.test.ts` |
| One workspace cannot see, use or change another's saved answers | `tests/tenancy.test.ts`, `tests/save-answer.test.ts` |
| A saved answer does not get past a flagged message, the Checker's objection or an earlier "no". Nor, unless the draft only sends a reply, past a limit, a clause the shop wrote itself, a missing fact or unusual volume | `tests/gate.test.ts` |
| After a person's "no" on a case, a saved answer cannot let another action through on a question that is still open. Only a reply can go out alone | `tests/gate.test.ts` |
| On a question the policy never mentions, a saved answer can only send a reply. It cannot move money or goods | `tests/answers.test.ts`, `tests/gate.test.ts` |
| An answer that was stopped, marked wrong or not looked at for 180 days is not used. Nor is one on a case whose policy version it was neither given under nor confirmed for. This is checked again right before an action goes out that no person approved | `tests/answers.test.ts`, `tests/gate.test.ts`, `tests/save-answer.test.ts`, `tests/flows/case.flow.test.ts` |
| No secret is committed | Gitleaks scans the full history on every change |

What the gate cannot see: it reads only the clauses a draft names. A draft that follows a shop's own clause but names a built-in one is judged as a built-in draft, and can go out alone within the limits. A reply may rest on an own clause and go out alone, so a clause can change what customers are told. That is why only an admin can write one.

If you find a way around any of these, that is exactly the report we want.
