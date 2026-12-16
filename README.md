# Account Desk

Prepare a handoff from recent GitHub changes, review the evidence, then follow through on email and calendar commitments. The operator chooses what leaves each account.

[Open the public project handoff](https://rafalw3bcraft.github.io/account-desk/) · [Private setup](ASSISTANT.md) · [Release gates](ROADMAP.md)

## Public handoff

Enter a public GitHub repository. The page requests the last five commits and up to twenty recent open issues or pull requests, excludes pull requests from the issue list, and shows up to five issues. Each entry links to its source. A rule ranks priority labels first, then bugs, unassigned issues and other issues. If there are no issues in the returned items, the handoff suggests confirming release scope for the latest commit. With a missing source it recommends recovering that information. Accepting a recommendation adds it to the note. Changing repositories blocks export until the source matches again. Edit the note and copy or download it. No keys, private data or server-side account are needed. Empty, partial and unavailable results have separate messages. GitHub rate limits apply.

## Use it with an agent

Account Desk can serve public project activity directly over MCP. Run `node live/stdio.mjs` from an MCP client, or use the owner’s private ChatGPT app on Sites. Both tools accept a public repository as `owner/name`. Use `project_handoff` for recent commits, ranked issues and a source-linked next step. Use `open_issues` to prioritize issues alone. Neither tool receives any workspace credentials. See the [connection guide](ASSISTANT.md) for permissions and the optional Wellknown directory.

## Private workspace

Use Node.js 22.13 or later on a personal computer. There are no npm packages to install.

```sh
git clone https://github.com/RafalW3bCraft/account-desk.git
cd account-desk
npm start
```

Open http://127.0.0.1:5173/ or enable automatic browser launch with `DESK_OPEN=1`. The local process binds to IPv4 loopback and uses SQLite. Never publish the local port or use it on a shared host. A hosted deployment needs a trusted identity gateway, D1 and the declared visitor connections.

Open **Connections** to set up provider access. The **Browser** panel opens trusted provider pages for user-controlled sign-in and registration. Use **GitHub** to read activity, then **Prepare a briefing** to place the result in an editable prompt. The assistant previews its Nemotron 3.5 recommendation for each task. You can override the model, reuse a prompt or prepare a follow-up from the last 15 replies in this tab. Only **Ask NVIDIA** sends that prompt to NVIDIA. A model can suggest a next screen and text. It has no execution authority. You supply the recipient and approve the actual content. You can also use each connected tool without a model.

Gmail supports search, draft creation and sending to one address. Calendar checks your primary calendar, proposes open times and creates a private 30-minute event without invitations. Team actions use a configured Slack channel or Notion page. The media panel supports ElevenLabs speech and Runway video jobs. Configured MCP tools require explicit review. Registration and sign-in links open the real provider in another tab. The operator controls authentication and any consent.

## Conversation-first workspace

The assistant opens as a temporary conversation with a collapsible sidebar for new tasks, searchable saved chats, recent agent tasks, workspace tools, connections and settings. Chats are held in the browser only until you choose **Save chat**; saved chats can be reopened or deleted from the sidebar or Settings. Memory, skills and provider keys remain separate controls.

Describe an outcome in the composer. Without a model, Account Desk plans a bounded task: it reads sources in parallel where independent, cites every source with its ID, account and revision, prepares editable drafts or notes, and asks for explicit approval before each write. Approvals are bound to the exact account, target, content, revision and expiry. If a proposal changes or a slot is taken, the affected step is held, the change is explained, only dependent steps are replanned, and fresh approval is required. If a write outcome is uncertain, automatic replay stays blocked until you verify it at the provider.

The composer keeps your text on recoverable failures and provides **Cancel**, **Retry**, **Edit prompt**, **Regenerate**, **Follow up** and saved-task resume. **Ask NVIDIA** remains a separate, explicit action for open-ended questions; the planner, source reads and approvals work without a model.

## Architecture

- `live/registry.js` defines the typed tool registry: available accounts, input and output schemas, permissions, read/write/compute classification, sensitivity, limits, timeouts and verification methods.
- `live/agent.js` implements the deterministic planner and persisted task state machine (`agent_tasks`, `agent_steps`, `agent_evidence`, `agent_artifacts`). Source bodies and page contents are not retained; tasks keep identifiers, titles, revisions, short citation excerpts and reviewed artifacts until expiry (7 days) or deletion.
- `live/conversations.js` stores opt-in saved chats; `live/audit.js` keeps a bounded owner-scoped audit log with no prompts, message bodies or credentials.
- `live/oauth.mjs` provides local Google OAuth Authorization Code with PKCE and single-use state. Tokens live in `.local/oauth-google.json` with mode 0600, outside SQLite and browser storage.
- `live/browser-runner.mjs` is an optional local-only isolated Playwright runner with an origin allowlist, no imported cookies, Chromium OS sandbox enabled, blocked popups/downloads/cross-origin requests, password and consequential-control refusal, reviewed click/fill steps, step history and headed manual sign-in takeover.
- `live/codelab.mjs` runs Python and JavaScript only inside a fresh bubblewrap guest with no network namespace, no host mounts beyond read-only runtimes and the session directory, a cleared environment, bounded CPU/memory/file size, a wall-clock timeout, output caps and file cleanup. There is no unsandboxed fallback and it is unavailable in the hosted build.
- `live/app.js`, `live/index.html` and `live/styles.css` implement the workspace. Provider keys stay in tab memory until cleared, expired or navigated away. The server processes them transiently on relevant requests.
- `live/worker.js` validates the origin, identity, action, destination and receipt before returning an outcome. It limits requests per visitor and binds approval to the payload, a single-use nonce and a five-minute review period. A pending or uncertain write blocks replay. User confirmation of completion is distinguished from provider confirmation.
- `live/mcp.js` handles discovery, tool listing and read-only public activity for the web app, private plugin and stdio entry point.
- `live/providers.js` supplies bounded HTTP response handling and a Streamable HTTP MCP client. `live/start.mjs` supplies the single-user Node server and direct provider adapters.
- `npm run build` creates the Worker in `dist/server/index.js` with the hosting manifest and ordered SQL migrations. Only the live interface ships in that build. The earlier prototype and historical checks are outside the live entry points.
- `docs/` is the public GitHub Pages project handoff. It has no authority to call the private service.

This is a release candidate. See the release gates for unresolved operating and provider requirements.

## Fictional Cedar practice workspace

Run `npm run practice` and open `http://127.0.0.1:5173/`. In the assistant,
choose **Use Cedar example** (or type a Cedar renewal follow-up), then choose
**Prepare fictional follow-up**. Review the cited mail, proposal and organizer
availability. The two previews are separate: approving one does not approve
or save the other. Simulate an occupied slot or proposal change to hold affected
previews, refresh them, and review the new versions. Download saved outputs by
receipt, or use **Find saved practice tasks** after a reload or restart.

Practice is local-only and uses `.local/practice.sqlite`, separate from the
ordinary workspace. It rejects live provider calls. A saved draft or note is a
fixture artifact, not a real Gmail draft, note, booking, invitation, or send.
Practice does not store prompts, but edited preview text and saved artifacts are
retained; do not enter real client or account details. Delete tasks in the UI.
Tasks become inaccessible after 24 hours and expired rows are deleted when
listing or creating practice tasks. SQLite deletion is not secure disk erasure.

Run `node --test test/practice.test.mjs` for SQLite and compiled Worker checks.
On a development host that can bind loopback, install Playwright as a local test
tool (`npm install --no-save --package-lock=false playwright axe-core`, then
`npx playwright install chromium firefox`). Run:

```sh
npm test                          # unit, integration, migration and Worker checks
npm run test:browser              # Cedar practice workflow
npm run test:browser:connected    # local connected follow-up fixture and restart
npm run test:browser:workspace    # full workspace, agent, memory, skills, MCP, drafts, Code lab, browser runner
npm run test:browser:all          # all three Chromium workflows
DESK_BROWSER=firefox npm run test:browser:workspace
npm run check:clean               # fresh build, loopback boot and practice status
```

Set `DESK_HEADED=1` for a visible browser. Browser tests build in a temporary directory, start their own loopback server, and use fictional data only. Chromium must support its OS sandbox; do not turn it off to pass tests. Playwright is an optional local tool, not a runtime dependency; the hosted build has no privileged execution.

## Local integrations and safety controls

- **Gmail**: search and pagination, thread reads with Unicode/multipart handling and inert HTML fallback, attachment metadata and explicit 2 MB downloads, draft list/reopen/update/delete/send with concurrent-edit hashing and read-back verification, and threaded replies with `In-Reply-To`/`References`.
- **Calendar**: seven-day free/busy with DST-aware local wall times, conflict rechecks, and private event create/update/cancel. Only events created through Account Desk can be changed or cancelled here; no guests are invited.
- **Drive, Docs and Sheets**: search, bounded Docs/Sheets reads, revision-aware note append, exact single-occurrence text replacement, literal cell replacement, verified row appends, safe document creation and reviewed sharing without an invitation email. Invitations, sharing, sending and destructive actions remain separate approvals.
- **Browser runner**: open a page in an isolated browser, inspect accessible elements, run bounded navigations, and propose reviewed clicks or fills. Submit/purchase/delete/account controls, password fields, verification codes, downloads, popups and off-allowlist requests are blocked. Manual sign-in takeover requires a visible (headed) session.
- **Code lab**: local-only Python and JavaScript execution with stdin/stdout, diagnostics, visible diffs before reruns, downloadable result and session files, cancellation and session cleanup. Requires `bwrap` (bubblewrap); without it no code runs.
- **Named MCP servers**: add, edit, enable, disable, discover, reconnect, revoke and remove owner-scoped HTTPS servers with allowlisted tool names. Administrator environment servers stay read-only in the UI.
- **Providers**: Slack channel reads and optional message search, Notion block reads and optional page search, ElevenLabs voices/speech, Runway balance/video/status/cancel. External messages and paid generation always require approval; no provider success is fabricated.

## Google OAuth onboarding (local)

Set `DESK_GOOGLE_CLIENT_ID` (and `DESK_GOOGLE_CLIENT_SECRET` for a confidential client) before starting the local server. Register `http://127.0.0.1:5173/oauth/google/callback` as an authorized redirect URI in your Google Cloud OAuth client (override with `DESK_OAUTH_REDIRECT`). Open **Connections** and choose **Connect Google account**; the flow uses PKCE (`S256`), a single-use state value and least-privilege scopes for Gmail read/compose/send, Drive read/file, Docs, Sheets and Calendar read/events. Tokens are stored only in `.local/oauth-google.json` (mode 0600) and refreshed when needed. **Disconnect and revoke** revokes the token at Google and deletes the local file. Override scopes with `DESK_GOOGLE_SCOPES` if your workflow needs less. A short-lived access token can still be pasted for a single tab; it takes precedence until cleared.

## Retention and deletion

Saved chats expire after 90 days and can be deleted individually or all at once. Agent tasks expire after 7 days and can be deleted with their evidence and artifacts; receipts remain. Memory expires on its chosen schedule and can be exported or cleared. Practice tasks expire after 24 hours. Audit events are capped at 500 per owner. Code lab sessions are removed on close or after one hour; browser sessions close after 15 minutes idle. SQLite deletion is not secure disk erasure.

### Memory

The **Memory** view stores only entries you explicitly save, with optional
expiry and labels. Search, edit, preview, export and clear controls are in
that view. Selected memory is added to the composer only after you choose
**Use in composer**. See `ASSISTANT.md` for scope and retention details.

### Skills

The **Skills** view lists reviewed built-in manifests and personal templates,
with requested permissions, tools, destinations and examples. Skills are
metadata only; no downloaded or personal script is executed. See `ASSISTANT.md`.

To exercise the local connected Inbox → Drive → Calendar follow-up with a
fictional provider and a real browser, run
`DESK_BROWSER_SCENARIO=connected npm run test:browser`. It starts a disposable
local server, blocks external requests, checks that a changed proposal prevents
a draft write, saves a fixture draft after fresh review, and reopens the saved
checkpoint after a server restart. Set `DESK_BROWSER=firefox` to repeat with
Firefox. No real credentials are required. These commands need loopback access
and installed Playwright browsers; syntax checks alone do not verify them.

## Event materials

The Fireworks Ultra-fast Buildathon submission package (overview, provenance, reproducible setup, demo recordings, limitations and submission gates) is in [submission/README.md](submission/README.md). It has not been submitted.
