# Account Desk release plan

## Who benefits

A manager can finish onboarding even when a team tool fails after the client email goes out. The central question is “What can I safely do next?” The product answers it with a client-specific work queue, explicit approvals and receipts for completed steps.

| User | Job | Acceptance check |
|---|---|---|
| First-time user or freelancer | Get a client started without configuring six integrations | Complete the prefilled example with a keyboard and fictional data. |
| Account manager | Avoid a second client email when a team update fails | Retry Slack and verify a single delivery in the recipient inbox. |
| Project lead or substitute | Resume another person’s task with the right context | Review a summary with the commitment, issue, outcome and pending step. It excludes mail bodies and sign-in tokens. |
| Distributed team member | Avoid time-zone mistakes | Switch between UTC and device time. Download the same 30-minute event with no guests. |
| Administrator | Identify uncertain writes and limit repeated calls | Check Activity for pending or unconfirmed writes. The backend blocks automatic replay. |

These are intended use cases. Independent usability and accessibility studies are still needed.

## Demo in 90 seconds

1. Choose Acme Studio and try “Onboard Northline”. The app asks you to switch clients before continuing. Select the onboarding preset to start again.
2. Approve registration and verification in the included portal. Save the profile. Edit the draft and show that approval stays disabled until the revision is saved.
3. Deliver the fictional email and approve team updates. Slack fails once. Switch to Northline, then return through the work queue. Retry only Slack.
4. Choose a follow-up. Inspect the seven receipts and single inbox delivery. Review the summary and download the calendar file. No outside account or API key is needed.
5. In Northline, confirm that Acme’s occupied time is excluded. Prepare a call brief to show the separate account context.

## What the agent does

A compact classifier chooses among onboarding, call preparation and scheduling. Explicit client checks and workflow rules constrain the next action. Drafts use a template with the verified reference and issue. This is a bounded agent for one included portal. A general browser operator, production mailbox and shared team permissions remain future work.

The public Pages edition uses per-tab state. The server edition has isolated storage and optional provider adapters. The current public demo and server release are separate targets. Test results from one do not certify the other.

## Assistant milestone

The local assistant supports an optional NIM planner, a connection form, an included read-only MCP service, a configured remote MCP endpoint and named browser destinations. The assistant shows proposed actions for review. Browser automation remains limited to the fictional portal. The Google path uses temporary OAuth tokens, with Gmail limited to the connected address. ElevenLabs and Runway requests require approval and may incur charges.

The next release should consolidate the two write ledgers, add a provider-managed OAuth consent and refresh flow, verify dedicated test accounts, and test keyboard and mobile use with independent users. An operator should be able to reconcile an uncertain write without deleting its history.

## Production gates

| Priority | Deliverable | Evidence required before release |
|---|---|---|
| 1 | Identity and tenant boundary | Verify trusted gateway identity injection, per-user credentials, resource permissions, revocation and cross-tenant denial in staging. |
| 2 | Provider reliability | Run approved, dedicated test accounts through each enabled provider. Compare destination receipts and verify reconciliation after an uncertain write. |
| 3 | Durable recovery | Exercise backup, restore, retention, rollback and a migration from the previous release. Confirm no sensitive data in logs. |
| 4 | Accessible operation | Observe a novice and an experienced user on keyboard, screen reader and mobile. Record completion time, wrong-client errors, duplicate sends and task abandonment. |
| 5 | Rollout | Run a limited pilot with explicit access, monitoring and incident ownership. Expand only after resolving privacy and reliability issues. |

A successful automated suite is one part of these gates. No completion-time improvement or production reliability is claimed without pilot data.

## Verification cycle

Follow the [ECC workflow](https://github.com/affaan-m/ECC) for each increment. Define a user outcome, add a failing regression test, implement the smallest change, refactor and repeat the checks. Build, syntax-check, type-check the supported JavaScript modules, lint, measure coverage, inspect for sensitive values and review the diff. Run the public workflow with sample data and record the published revision. The repository uses Node’s built-in test runner and requires no provider credentials.

Run `npm run build` and `npm test` using Node.js 22.13 or later. Use `node --test --experimental-test-coverage test/*.test.mjs` for the instrumented modules. Browser rendering, hosted authorization and external providers need separate validation. When changing the demo, synchronize the engine copy and update versioned asset URLs together to prevent mixed cached releases.
