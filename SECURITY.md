# Security

## Reporting a problem

Please report it privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue.

Say what you did, what happened and what you expected. A request or a short script that shows the problem helps most. You can expect a first reply within a week. This is a project by one person, and there is no bounty.

Please use your own workspace for testing. Do not read other people's data, and do not flood the service or its email.

## What is covered

The latest version of the `main` branch and the site it is deployed to. There are no older versions with separate support.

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
| The app cannot change or delete a saved answer's words, actions or conditions: the database refuses | `tests/answers.test.ts`, `tests/tenancy.test.ts` |
| One workspace cannot see, use or change another's saved answers | `tests/tenancy.test.ts`, `tests/save-answer.test.ts` |
| A saved answer does not get past a limit, a missing fact, a flagged message, unusual volume, the Checker's objection or an earlier "no" | `tests/gate.test.ts` |
| After a person's "no" on a case, a saved answer cannot let another action through on a question that is still open. Only a reply can go out alone | `tests/gate.test.ts` |
| On a question the policy never mentions, a saved answer can only send a reply. It cannot move money or goods | `tests/answers.test.ts`, `tests/gate.test.ts` |
| An answer that was stopped, marked wrong, not looked at for 180 days or saved under another policy is not used. This is checked again right before an action goes out that no person approved | `tests/answers.test.ts`, `tests/flows/case.flow.test.ts` |
| No secret is committed | Gitleaks scans the full history on every change |

If you find a way around any of these, that is exactly the report we want.
