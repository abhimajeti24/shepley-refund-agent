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
| No secret is committed | Gitleaks scans the full history on every change |

If you find a way around any of these, that is exactly the report we want.
