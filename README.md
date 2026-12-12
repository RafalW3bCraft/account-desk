# Account Desk

A browser-using account manager for Agent Stack 48, Specialized AI Agents track. Give the desk a request, inspect the evidence for one client, and walk an onboarding task through registration, confirmation, delivery, and follow-up.

[Try the interactive demo](https://rafalw3bcraft.github.io/account-desk/) · No login or keys. Pick Acme Studio, build the suggested plan and follow the approval prompts. Edit and save a message, recover the Slack interruption and choose a time. Expand the recipient inbox and activity log to verify delivery. Use Reset demo to start again.

The GitHub Pages edition in `docs/` runs the same classifier and transition engine as the server with a simplified form and per-tab storage. It has no live connections. Copy `src/agent.mjs` to `docs/agent.js` after changing the engine. A test checks byte equality. The server edition below adds a portal iframe, SQLite persistence and optional provider adapters.

Read the [release plan and judge walkthrough](ROADMAP.md). The public demo now prioritizes interrupted handoffs. Use the time-zone selector to review an appointment in device time. The handoff panel exports a text summary and a private calendar file without guests. Files stay on your device until you share or import them.

## Local AI assistant

[Set up the assistant](ASSISTANT.md) for NVIDIA NIM chat, Google OAuth, ElevenLabs, Runway and MCP. The assistant is available on the local Node server. Start with the included read-only MCP server and offline planner, then enable provider credentials in the local Connections form. Leave real credentials out of the public demo.

## Run

Requires Node.js 22.13 or later with built-in SQLite. The demo uses no npm dependencies or API keys.

```sh
npm start
```

Open http://127.0.0.1:5173. Run `npm test` for the automated suite and `npm run build` to produce the hosted Worker bundle. The local server stores demo state in `.local/desk.sqlite`. A separate browser profile receives its own workspace. Local identity is for loopback development. The hosted Worker uses the platform's authenticated visitor ID and D1.

## Try the onboarding run

1. Select Acme Studio, keep the suggested request, and press **Build plan**. The offline text classifier also accepts requests for a call brief or a calendar follow-up.
2. Authorize the browser registration on the included portal. Open the verification message in the demo mailbox. Verify the account, save the profile and prepare a draft.
3. Review the recipient and message. Change the text, try to approve it before saving, then save the revision and approve delivery. Inspect the delivered email in the demo inbox.
4. Sync team records. The demo deliberately interrupts the first Slack update. Retry Slack and inspect Activity. There should be exactly one delivery receipt.
5. Book a follow-up. Switch to Northline to check that its mailbox and portal are separate. A second browser profile also gets separate records.
6. Use the portal's **Sign out** button followed by **Send sign-in link** to test returning-user sign-in. Confirm the sign-in email in Mailbox. The original account reference persists.

## Which integrations are real?

| Surface | How it works |
|---|---|
| Browser | The agent submits an HTML form in the project-owned portal iframe. Registration, verification, passwordless sign-in, and profile changes persist in the database. It supports this portal's forms. |
| Demo mailbox and calendar | Fully local delivery to a fictional recipient and a UTC working-hours calendar with cross-client conflict checks. |
| Demo evidence and team records | Seeded client notes, GitHub issue and Slack update. Simulated writes generate individual receipts and exercise partial failure recovery. |
| Hosted Gmail | With visitor consent, search up to three demo-subject messages, create a draft addressed to self, or explicitly send the reviewed content to self. Each provider write is recorded separately. |
| Hosted GitHub | Read a selected issue by repository and number. |
| Hosted Google Calendar | Check the chosen interval in the user's primary calendar and create a private 30-minute event without guests after an explicit click. |
| Optional local Slack, Notion, ElevenLabs | Read recent channel messages or page paragraphs, post a reviewed briefing, append a paragraph, or generate one spoken briefing using credentials configured on your computer. |

### Optional local connections

Use a dedicated test workspace. Set `DESK_LOCAL_INTEGRATIONS=1` when starting the loopback server and set only the environment variables for the integrations you need. These credentials are read by the server. Never add them to git.

| Integration | Environment |
|---|---|
| Slack | `SLACK_BOT_TOKEN` and `DESK_ACME_SLACK_CHANNEL` or `DESK_NORTH_SLACK_CHANNEL` |
| Notion | `NOTION_TOKEN` and `DESK_ACME_NOTION_PAGE` or `DESK_NORTH_NOTION_PAGE` |
| ElevenLabs | `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` |

Each local connection exposes a fixed destination. The Connections screen previews the exact briefing and target. Voice generation uses the developer's ElevenLabs credits. The demo path requires none of these settings. For hosted Gmail, GitHub and Calendar, use the deployed site's visitor connections. Local adapters are for a single developer on their own computer.

## Architecture

- `src/agent.mjs` contains the small multinomial Naive Bayes intent classifier, allowed workflow transitions, fixture evidence, and UTC slot calculation. Draft generation uses templates grounded in the selected client's facts.
- `src/server.mjs` serves the HTTP API. All state is keyed by visitor and client. Version checks detect stale edits. A unique calendar index prevents a user booking the same demo slot twice.
- `web/` contains the task room, account switcher, separate portal form, mailbox, connections, and activity receipts. The same-origin browser agent acts only on the included portal. A general third-party browser worker is a future milestone.
- `drizzle/` contains ordered SQL migrations. `scripts/dev.mjs` adapts Node SQLite to the Worker storage interface.
- Live connector calls go through explicit server-side action handlers. An operation ledger claims each write before calling the provider. An uncertain write stays pending reconciliation. Check the provider before retrying. Portal email and web content cannot alter connector destinations.

## Verification and next milestones

The tests cover verification expiry, returning sign-in, draft revision checks, duplicate sends, partial failure recovery, user and client isolation, calendar conflicts and provider contracts. The repeatable live browser journey uses the demo fixtures. Automated tests with a stubbed adapter do not establish provider authorization or delivery.

For the next iteration, validate the hosted connectors using dedicated test accounts, collect independent usability feedback, expand client membership and onboarding settings, and support provider-side reconciliation.

## Security and release boundaries

The Pages demo uses synthetic data and runs in the current tab. Enter sample text only. Clearing the demo removes both client records in that tab. The server edition is still a prototype. Use a disposable test workspace until the release checks below pass.

- **Local development.** Use the default loopback address. The local server issues an eight-hour, HttpOnly, SameSite=Strict session on the homepage. It ignores caller-supplied user IDs. A session timeout starts a new workspace on reload. Existing anonymous cookies from older versions do not carry over. Session expiry does not erase underlying records. Keep the local database private.
- **Hosted identity.** Deploy behind an authenticated gateway that strips untrusted identity headers and sets the authenticated visitor ID itself. Never expose the Worker directly to untrusted traffic. Confirm the gateway behavior before connecting live data.
- **Write controls.** The backend checks the client, current revision and specific approval. Slack, Notion and voice approvals include the current mapped destination. Gmail is limited to a self-test. Activity displays counts for pending, unconfirmed and confirmed writes. A missing receipt blocks automated replay. The live endpoint accepts up to 20 requests per authenticated owner per UTC minute across both clients. This application limit supplements gateway controls. Apply all ordered migrations in `drizzle/` before deploying the Worker. Reconcile unknown writes with the provider before taking further action.
- **Data handling.** The activity view keeps the 200 most recent entries per client, with separate receipts. Drafts, demo messages and provider results can remain in SQLite or D1. Use test data, restrict database access and keep secrets in runtime configuration.

### Release checks still needed

1. Verify authenticated identity, connection ownership and tenant boundaries in a staging deployment. Exercise revocation, expiration and rate limits.
2. Test each enabled provider with dedicated accounts. Confirm real receipts, duplicate prevention and recovery after a timeout. Add an operator reconciliation workflow.
3. Establish retention, backup and restore procedures. Validate monitoring and rollback without logging message contents or credentials.
4. Test with independent account managers, keyboard-only navigation, screen readers and mobile browsers. Record reproducible issues and rerun the full suite after fixes.
