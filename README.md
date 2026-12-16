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

## Architecture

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
tool (`npm install --no-save --package-lock=false playwright`, then
`npx playwright install chromium firefox`). Run `npm run test:browser` and
`DESK_BROWSER=firefox npm run test:browser`; set `DESK_HEADED=1` for a visible
browser. The command builds in a temporary directory, starts its own loopback
server, and uses fictional data only. Chromium must support its OS sandbox;
do not turn it off to pass the test.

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
