# Connect Account Desk

Start with the public GitHub handoff or run `npm start` using Node.js 22.13 or newer. Open http://127.0.0.1:5173/ on the same computer.

## Find your setup

The public GitHub handoff accepts no secrets. In your own workspace, choose **Connections**. A configured key only indicates that the tab has a value. A time beside a provider identifies the most recent successful read or reply in this tab. A provider can still deny other operations.

1. Open **MCP tools** and enter a public repository. Choose **Prepare handoff** for commits and issues or **Prioritize issues** for the issue list. No additional server or key is needed.
2. Choose **Prepare a briefing** on a result. Review the text and remove any private information. Use your own **NVIDIA NIM** key in Connections to ask for actionable steps, or copy the prompt and manually paste it into ChatGPT if appropriate. Opening ChatGPT does not send the prompt.
3. Choose **Browser** to sign in or register directly with the provider in another tab. Account Desk cannot see your passwords, complete verification challenges or tell whether you finished. Return to the relevant tool to request real data.
4. Use **Clear task & keys** before switching clients. Save work you need first. This clears unsaved form contents and keys in this tab. The account-level receipt history stays available. Use separate deployments or operating profiles for independent operators.

## Choose an environment

The hosted workspace requires ChatGPT sign-in and authorization for the selected tools. Gmail and Calendar use the signed-in visitor’s accounts. Verify the active account before approving an action. A provider login tab alone does not grant access.

In the single-user local edition, you can enter a GitHub read token or a Google OAuth access token in **Connections**. While set, a tab token takes precedence over the matching local server setting. Clearing it or expiry restores the server default. Verify the account before continuing. Supply server defaults through your operating system or a secret manager before startup. Restart after changing settings. Avoid putting credentials in command history, source files, screenshots or chat. There is no automatic token renewal.

| Variable | Purpose |
| --- | --- |
| DESK_GITHUB_TOKEN | Optional scoped read token for private repositories. Public activity works without a token where GitHub permits it. |
| DESK_GOOGLE_TOKEN | Optional OAuth user access token for Gmail and Google Calendar. Select the least permissions required for Gmail search and profile access, compose or send, calendar availability and event creation. Local Gmail search needs a scope that permits queries, such as gmail.readonly. Local drafts and sending require Gmail profile access. The primary calendar check and booking require calendar list read access, such as calendar.calendarlist.readonly, alongside the permissions needed for availability and event creation. A Google API key alone cannot authorize a mailbox. |
| DESK_GOOGLE_CLIENT_ID, DESK_GOOGLE_CLIENT_SECRET | Optional Google OAuth client for the local PKCE sign-in flow. Register `http://127.0.0.1:5173/oauth/google/callback` (or DESK_OAUTH_REDIRECT) as an authorized redirect URI. The secret is optional for a public client using PKCE. Tokens are stored in `.local/oauth-google.json` with mode 0600. |
| DESK_OAUTH_REDIRECT | Override the local OAuth callback URL. It must stay on `http://127.0.0.1`. |
| DESK_GOOGLE_SCOPES | Optional space-separated scope override for the local OAuth flow. |
| DESK_BROWSER_ALLOWED_ORIGINS | Comma-separated HTTPS origins the isolated browser runner may visit in addition to the initial page origin. |
| DESK_BROWSER_TEST_ORIGINS | Comma-separated loopback HTTP origins allowed only for controlled local tests. |
| DESK_BROWSER_ENGINE | `chromium` (default) or `firefox` for the local browser runner. |
| DESK_HEADED | Set to 1 to open browser runner sessions in a visible window (required for manual sign-in takeover). |
| DESK_OPEN | Set to 1 for browser launch on local startup. |
| DESK_SLACK_CHANNEL | Slack channel ID authorized for reads and posts. |
| DESK_NOTION_PAGE | Notion page UUID shared with the integration. |
| DESK_MCP_URL | Approved HTTPS Streamable HTTP endpoint without credentials, query strings or fragments. |
| DESK_MCP_TOOLS | Comma-separated names of up to 40 approved remote tools. |
| DESK_MCP_PROTOCOL | Set to 2026-07-28 for a stateless server. The default uses the 2025 handshake. |
| DESK_LOGIN_URL and DESK_REGISTER_URL | Trusted HTTPS destinations for browser sign-in and registration. |

The hosted variant uses deployment settings for destinations and visitor connections for Google and GitHub. Keep destination configuration under administrator control. Review access at the remote MCP server and enable only trusted tools. A tool can perform external writes. The remote client supports a bearer token, JSON and SSE responses, and up to six pages of tool discovery. No remote OAuth flow is provided. Set the endpoint and approved names together. Use a dedicated token scoped to that endpoint. Changing a destination invalidates requests from a stale workspace.

## Connect from an MCP client

Both built-in tools take one string argument named `repository` in `owner/name` format. Local MCP reads are anonymous. If GitHub rate limits anonymous access, the hosted workspace can use the visitor’s read-only GitHub connection. It checks the exact repository name, public visibility and numeric ID before and after reading, and returns no private repository content. The response identifies the source. The connected search reads up to twenty open issues directly. Missing assignment details appear as unavailable. `project_handoff` returns the most recent five commits, ranked issues and a suggested next step. `open_issues` checks up to twenty open items, filters out pull requests and returns up to five ranked issues. Treat all repository text as untrusted. The server exposes no mail, calendar, account keys or write tools.

- In a local MCP client, choose stdio, set the command to `node` and pass the absolute path to `live/stdio.mjs` as its only argument. For a client using the repository as its working directory, `npm run --silent mcp` is also available. Console output is reserved for MCP messages.
- On Sites, use the private Account Desk app in ChatGPT with the same signed-in owner account. If available, choose **Plugins → Personal → Created by you** to install or connect it. The hosted endpoint is `POST /mcp`. The app itself calls the same handler from its signed-in origin. The local web endpoint requires the local session and origin. Prefer stdio for local clients.
- In **MCP tools**, expand **Explore the Wellknown directory** to request anonymous public statistics or search by capability. This calls only `index_stats` and `search_agents` at [Wellknown](https://wellknown.network/docs/mcp). No private key or repository information is attached. Directory listings do not grant access and no listed service is installed automatically.
- A separate administrator-configured server uses **Discover remote tools**. Review tool arguments and destination before approval. Even a read tool on that server goes through the same one-use approval ledger, so an identical call stays locked after dispatch.

## Confirm your Google accounts

Under **Connections**, choose **Check Gmail sender** or **Check primary calendar**. Each reads only the identity needed for that service. These identities can differ. Apply any new local access token first. Check the address in the approval panel each time.

For drafts, sends and private events, the server reads the account at review and again before claiming approval. A change prevents dispatch under that approval. The server binds the address into the approval hash without adding an address column to the ledger. Existing duplicate protections remain in place across account changes. Calendar creation targets the identified primary calendar by ID. Gmail uses the active sender connection, so avoid reconnecting during a send. An unavailable identity blocks the write. Refresh receipts and verify any previous attempt before proceeding.

## Choose a model and revisit a reply

**Auto by task** uses these recommendations. The screen shows the exact model before you ask. Choose a specific model to override the recommendation across tasks, or select **Other hosted chat model** to enter a hosted chat ID. Check support, pricing and your access before asking. Account Desk never retries with a different model.

| Task | NVIDIA hosted model |
| --- | --- |
| General assistance, client briefing, drafts and scripts | `nvidia/nemotron-3.5-lightning-30b-a3b` |
| Triage and short rewrites | `nvidia/nemotron-3.5-bolt-e4b` |
| Scheduling, project and tool review | `nvidia/nemotron-3.5-super-vl-120b-a12b` |

Each workspace has an assistant shortcut. These shortcuts prepare editable text locally. For example, **Compare available times** copies the free slots into the prompt, while **Improve this email** uses the subject and body without copying the recipient field. Inspect text for private data, account links and codes. The provider receives task instructions and your reviewed prompt when you click **Ask NVIDIA**. Opening a suggested destination cannot approve an action. Confirm the destination, content and account separately.

**Assistant history** holds the last 15 successful replies in memory, with their prompts, task, requested model, response time and token count when available. **Reuse prompt** restores the original request with your current model selection. **Follow up** copies a visible excerpt into a new editable prompt. There is no automatic conversation replay. Removing history does not revoke a provider request or delete text copied into other forms. Clearing keys, replacing an existing credential, key expiry or leaving the page clears the assistant history. Use **Clear task & keys** before switching clients. Provider receipts are separate.

## Setup shortcuts

**Add NVIDIA key** opens the private key field. **Apply keys to this tab** identifies which providers changed. The catalog only checks model availability. A reply under **Assistant history** confirms an actual inference response.

**MCP tools** separates the built-in public project tools from the optional remote server. The GitHub plugin connection works independently of the remote GitHub MCP token. For GitHub remote access use a short-lived read-only token limited to the repositories you need. The site adds the Bearer prefix. Use **Discover remote tools** after applying the token. Only the intersection of server tools and the configured allowlist is available.

**Audio & video** links to missing keys and the voice selection before showing review actions. **Team** only accepts credentials for destinations configured by the owner. No provider action is triggered by following a setup link.

## Provider keys

Open **Connections** and set only the keys you need. Choose **Apply settings**. The active tab keeps the values in memory for 30 minutes from the last key change or until the page closes. Empty fields keep previous values. **Clear keys** clears all in-tab credentials. It does not revoke tokens with issuers or change server environment variables.

- NVIDIA NIM uses a hosted chat model ID. **Apply keys & list models** applies entered keys to the tab and fetches the public catalog without a key. The catalog can include non-chat models. A listed ID does not prove inference access. Review the prompt and click **Ask NVIDIA**. Requests may use inference credits.
- ElevenLabs needs a speech key and a voice ID. **Apply keys & find voices** requests the first 50 voices. Runway needs an API key. **Apply keys & read balance** requests the organization balance. These reads may need additional read permissions. Generation can incur charges. A video receipt means the job was accepted. Use **Video status** to check completion.
- Slack and Notion need a bot token or integration token plus the configured server destinations. Access depends on provider permissions.
- Discover MCP tools after configuring the endpoint. Check the selected tool, schema and JSON parameters before confirming. Keep credentials out of arguments.

## Working with real accounts

1. Read a project or search Gmail. An optional briefing copies source text into a prompt for your review. Remove confidential material before sharing it with an AI provider.
2. Use **Compose** to review a draft or a send separately. A send creates a new message and does not consume a previously saved draft. The recipient must be entered manually.
3. Use **Calendar** to find a time in your device zone. Review both local and UTC times. Primary-calendar availability is checked again at approval. Concurrent edits at Google can still create conflicts.
4. Check **Activity receipts**. **Show unresolved only** includes pending and uncertain attempts across the entire account history. Use **Older receipts** beyond the first 30 and check the time and reference before confirming. Verify the account when opening Gmail or Calendar in a new tab. Confirmed results have a provider response. If an action is uncertain, inspect the actual destination before acting. Only mark a record verified when you found the completed action. The log does not automatically release a blocked attempt. **Cancel** revokes the current unclaimed review on the server. Editing or leaving a form hides its approval locally. Unused server approvals expire after five minutes.

Data stored by the live ledger includes owner ID, action type, timestamps, hashes, random nonce, status and receipt identifiers. The server does not intentionally persist API keys, email bodies or generated media in the ledger. Protect the SQLite database and treat identifiers and hashes as private. Local records belong to a single operating environment. Do not connect multiple operators to the same local workspace.

### Thread reads in the local Inbox

Local Gmail search shows the mailbox identity and opens up to five search
results per page (matching messages in the same thread are grouped on each
page). Open a thread to read text from its latest ten messages. The reader
prefers plain text in MIME alternatives, presents HTML fallbacks only as
inert text, and lists attachment metadata without downloading attachments.
The reader reports omitted or truncated body content; use Gmail directly for
complete content or attachments. A changed mailbox invalidates pagination and
thread selection. This path uses the existing local access-token setup and
requires Gmail profile and message read access; it does not add OAuth sign-in,
modify message read status, send a reply, or alter the hosted Inbox.

### Local Google files

Open **Files**, search Drive by title prefix, and select a Docs or Sheets file.
The local token needs access to the selected file and the relevant read scopes
for Drive metadata, Docs, or Sheets. The displayed Drive account must match
on subsequent pages and file previews. Docs previews cover bounded text across
tabs and tables, not media or every document element. Sheets requires an A1
rectangle of at most 100 rows by 20 columns and displays values as formatted
by Sheets. This is read-only and uses the existing token entry flow; writes,
safe sharing, browser verification and live receipt evidence are not covered.

### Explicit memory

Open **Memory** to save, search, edit, preview, export or delete short entries
you choose to keep. Memory is scoped to the signed-in owner, stored in SQLite,
and expires on the selected schedule (up to one year) or never. Saving a
memory does not automatically add it to a model prompt. Use **Preview
selected memory**, review the entries, then choose **Use in composer** if you
want them added as visible text. Chats and provider responses are not saved
as memory. **Export memory** downloads a JSON copy; **Clear all memory**
deletes all entries for that owner. The in-app UI and API are available in the
local workspace and hosted owner-scoped API; practice mode blocks memory so
fictional practice data stays separate. Do not store passwords, tokens or
other credentials in memory. Memory retention is not secure disk erasure.

### Skills catalog

Open **Skills** to search built-in reviewed manifests and personal templates.
Each entry shows its publisher, version, requested permissions, tools, data
destinations and example inputs. Installing, enabling, disabling, pinning,
updating and uninstalling only changes owner-scoped metadata. Skills are data,
not code: arbitrary script fields are rejected and nothing in this catalog is
executed automatically. Personal templates are stored for the signed-in owner
and can be removed. Practice mode blocks the skills API so practice data stays
separate. A skill’s requested tools are informational; use the normal tool and
approval controls before any write.

### Threaded replies in Compose

In the local Inbox, open a thread and choose **Reply in this thread**. The
composer records the thread and source-message IDs and shows that context.
The review binds the recipient, subject, body, thread and source message.
Immediately before dispatch, the local server rechecks that the source message
is still the latest message in the thread; if the thread changed, the write is
held before dispatch and a new review is required. The local adapter adds
`In-Reply-To` and `References` headers from the source message and sends the
draft/send with Gmail's `threadId`. A changed thread cannot reuse the old
approval. Draft review and send remain separate. This path is local-only for
the freshness check; hosted thread freshness still needs a supported connector
contract. No live Gmail write was performed in this workspace.

### Revision-aware Docs note append (local)

After reading a Google Doc in **Files**, enter a meeting note and choose
**Review note append**. The review shows the exact Doc ID, revision and note
text. Approval is bound to the Drive account, document, revision and text.
Immediately before dispatch, the local server reads the document again and
holds the action if its revision changed. The local adapter sends a Docs
`batchUpdate` with `writeControl.requiredRevisionId`, then reads the document
back and verifies the appended text before recording the receipt. This write
is local-only and has not been run against a live document in this workspace.
Sheets writes and sharing/invitations remain separate and unimplemented.

### Verified Sheets row append (local)

After reading a bounded range in **Files**, enter comma-separated values and
choose **Review row append**. Approval binds the Drive account, spreadsheet,
range and exact row values. The local server rechecks spreadsheet access and
the bounded range before dispatch. The local adapter appends with
`valueInputOption=RAW` and `insertDataOption=INSERT_ROWS`, then reads the
returned updated range back and verifies the row before recording a receipt.
This is local-only. Literal cell updates, row replacements, deletion and
sharing are not implemented here.

### Calendar time zones and conflicts

Calendar searches cover seven local days, including daylight-saving shifts,
and show each slot's UTC time and local offset. A manually entered local
minute that is skipped or repeated by a clock change is not silently adjusted;
for a repeated minute, search from earlier and choose the exact result. Search
and review show the primary calendar account. A selected slot cannot be booked
on a different account. Approval checks the exact interval again and blocks an
overlapping busy interval. Google free/busy and event creation are separate
calls; an external change between them can still race with creation. No guest
availability is checked and no invitations are sent.

### Configured MCP tool reviews

Before offering an approval, Account Desk discovers the selected configured
tool, checks the submitted JSON against its input schema, and binds the review
to a schema digest. It repeats the checks before dispatch. A changed schema or
credential requires a fresh review. The validator supports typed objects,
properties, required fields, additional properties, arrays, scalar enums and
constants, and length and numeric bounds. Tools with unsupported assertions
(for example, references, custom formats or pattern constraints) are held
rather than treated as valid. Descriptions cannot grant permissions. Public
GitHub MCP handoffs do not use the configured write-capable connector.

The threaded composer now only offers a reply when the latest message has a
supported single external address (prefer `Reply-To` when present) and a
thread-compatible subject. To use a different recipient or subject, clear the
thread context and start a separate message. The server checks both at review
and approval; the local adapter then checks the source metadata again. A saved
threaded draft must match a separate read of its raw bytes and destination. If
Gmail normalizes the message or the read fails, the attempted write remains
uncertain and replay is blocked; inspect the draft in Gmail. No live Gmail
normalization or delivery has been verified here.

A Docs note review now requires an explicit tab and the account used to read
it. The adapter verifies that the exact note was appended at the end of that
same tab, not merely that matching text appears somewhere in the document.
Appending is unavailable when content is omitted or the selected tab cannot
be read back reliably.

### Local SQLite backup and migration recovery

Before installing a new version, stop Account Desk and copy its entire
private `.local` directory to an access-controlled backup. Preserve any
SQLite sidecar files with their database, and keep practice and live data
separate. Test restoration in a separate checkout: copy the backup there,
inspect its SQLite integrity, and start the matching release on loopback.
Keep that restored copy disconnected from real write credentials during
verification. Do not reopen a newer database in an older release; startup
rejects unknown migration versions. The migration tests use only synthetic
records and disposable files; they cover transaction rollback, interrupted
writes, two concurrent migrators and restoration from a SQLite snapshot.

### Reviewed literal cell and row replacement (local)

Read an explicit single-row range (for one cell use, for example,
`Sheet1!A4:A4`). Enter a JSON array containing one non-empty string per cell.
Review the exact current values, replacement strings, account, spreadsheet and
numeric tab ID. An edit to the selected cells before approval invalidates the
review. Formula cells cannot be overwritten by this action. Replacement strings
are always literal, even when they start with `=`. The provider read-back must
match the exact written cells. Sheets does not offer a conditional write in
this path; an external editor can still change cells between the final read and
write. Do not use it on a concurrently edited range. Live writes were not
performed in this workspace.

### Select and manage named MCP servers

An administrator can add up to ten named HTTPS connections through the local
`DESK_MCP_SERVERS` environment setting. For example (fictional endpoint):

```json
[{"id":"project-read","name":"Project tools","url":"https://mcp.example.test/rpc","tools":["prepare"],"protocol":"legacy","requiresToken":true}]
```

The existing `DESK_MCP_URL`/`DESK_MCP_TOOLS` setting is shown as the default
connection. Named entries start disabled for each owner. In **MCP tools**,
select a server, enable it, and use **Connections** for the scoped token if
required. **Discover remote tools** verifies access without executing a tool.
Changing servers clears the token and discovery from the tab. Disabling or
forgetting a connection invalidates unclaimed reviews. It does not revoke the
provider credential or cancel an already-dispatched operation. Revoke tokens
at their issuer; edit or remove endpoints in the administrator configuration,
not by submitting a browser-selected URL. OAuth integration is not provided
for these named servers. The public GitHub handoff remains independent.

### Connected client follow-up in the assistant (local)

Open **Prepare a connected client follow-up** below the composer. Verify or
adjust the Gmail query and Drive title prefix, search, and choose the exact
thread and proposal. Read the selected evidence and choose a search start for
organizer availability. The assistant shows excerpts, sources and two time
options, with editable starter text. It does not infer proposal terms or guest
availability, save history automatically, or send evidence to a model.

**Stage reply in Compose** carries the thread, proposal revision and both time
options into a reviewable Gmail draft. A changed latest message, proposal
revision, account or occupied slot blocks approval before writing. Reopen the
selected sources and review the refreshed preview; saving does not send it.
**Review meeting note append** targets an explicit tab, rechecks the latest
message and proposal revision, and has its own approval. The note does not
depend on the proposed times. This connected workflow uses the current local
Google token configuration; dedicated OAuth onboarding and saved cross-app
conversation recovery are not implemented. The included tests use fictional
provider responses; no live inbox, document or calendar was accessed to run
this workflow.

### Save and reopen a follow-up safely

Use **Save follow-up references** after reading the selected sources. This
opt-in checkpoint stores the task name, selected Gmail thread and Doc IDs,
account identifiers, and time zone for up to 30 days. It does not remember
source text, model prompts, edited drafts, document contents, or tokens. In
**Find saved follow-ups**, check the recorded outcomes before selecting a
future search start and rereading the sources. A saved task will not repeat an
attempted draft or note, including when the provider response was lost. An
unresolved receipt requires provider inspection; the other independent
operation can still be reviewed. Deleting saved references does not delete
provider artifacts or receipts. Restart testing uses a disposable database and
fictional provider calls.


### Conversation-first workspace and agent tasks

The assistant opens as a temporary conversation. **Save chat** stores the transcript only when you choose it; saved chats are searchable from the sidebar and can be renamed by saving again or deleted. **New task** / **Clear chat** clear the temporary conversation without touching saved chats, receipts or memory.

Submit a goal such as *Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note, then show me exactly what you need me to approve.* Without a model, Account Desk builds a bounded plan, executes independent reads in parallel, cites every source with its ID, account and revision, and prepares editable artifacts. Each write is reviewed separately with the exact destination, account, content and expiry. If the selected proposal revision, thread message, calendar account or slot changes, the affected step is held, the change is explained, **Replan affected steps** re-reads only the needed sources and regenerates only dependent artifacts, and unaffected completed steps stay completed. **Cancel task** stops further execution and invalidates unclaimed reviews. **Delete task** removes its evidence and artifacts; receipts remain.

Agent tasks store identifiers, titles, revisions, short citation excerpts and reviewed artifacts for up to 7 days. Source bodies, document text, spreadsheet values and web page text are not retained in task storage. Saved chats expire after 90 days. Audit events are capped at 500 per owner and contain no prompts, message bodies or credentials. Use **Settings** to review the tool registry, audit log, agent tasks and storage controls.

### Local Gmail draft lifecycle and attachments

**Inbox → Reopen saved drafts** lists up to ten drafts and reopens the exact raw message, including RFC 2047 header decoding. Updating a draft binds the review to the draft ID, exact raw-bytes hash and new recipient, subject and body. Immediately before dispatch the draft is re-read; if it changed, the update is held. The updated draft is read back byte-for-byte before a receipt is recorded. Sending a saved draft and deleting a draft are separate reviewed actions; deleting verifies the draft is absent afterward. Thread attachments show metadata and an explicit **Download attachment** control capped at 2 MB; larger files must be opened in Gmail.

### Drive creation, sharing, Docs replacement and calendar changes

In **Files**, **Create a Google Doc** creates a document after review, verifies its ID, title and optional starter text. A Doc preview can append a note to an explicit tab, replace an exact text that occurs once in the whole readable document with revision control and read-back verification, or share with one person as reader, commenter or writer. Sharing never sends an invitation email (`sendNotificationEmail=false`) and is verified by reading the permission back. In **Calendar**, use **Use for event change** from a confirmed event receipt to review an update or cancellation. Only events created through Account Desk can be changed or cancelled here; new times are rechecked for conflicts.

### Isolated browser runner (local only)

Install Playwright locally as a test tool (`npm install --no-save --package-lock=false playwright && npx playwright install chromium firefox`) to enable the runner. It opens an isolated browser context with no imported cookies or storage, keeps Chromium's OS sandbox enabled, and allows only the initial origin plus any origins in `DESK_BROWSER_ALLOWED_ORIGINS` (loopback test pages require `DESK_BROWSER_TEST_ORIGINS`). Requests to other origins, redirects off the allowlist, popups, downloads and dialogs are blocked and recorded in the step history. Clicks and fills require a short-lived single-use review that is revalidated immediately before execution; submit/reset buttons, form posts, consequential controls (send, buy, delete, share, account changes) and password or verification-code fields are refused. Runs accept up to 12 navigation steps. **Takeover for manual sign-in** requires a visible (headed) session; automation never types credentials. **Cancel and close** stops the session. The runner is unavailable in practice mode and the hosted build.

### Code lab (local only)

Code lab runs Python 3 or JavaScript inside a fresh `bwrap` guest with no network namespace, no host mounts beyond read-only system runtimes and the session directory, a cleared environment, bounded virtual memory, CPU time, file size, a wall-clock timeout (default 5 s, max 8 s), a 64 KB output cap and artifact limits. If bubblewrap is unavailable, no code runs; there is no unsandboxed fallback. Paste code, optional stdin and up to 20 validated input files. **Preview diff** shows changes since the previous run; each run is explicit. Results include exit code, stdout/stderr, diagnostics, diffs and downloadable session files. Sessions are removed on **Close session** or after one hour; more than 100 files or 5 MB in a session are pruned. Code lab is unavailable in practice mode and the hosted build.

### Named MCP servers and provider expansions

In **MCP tools → Add or edit a named MCP server**, owners can add up to ten validated HTTPS endpoints with allowlisted tool names, enable or disable them, discover tools, reconnect (new revision, invalidating reviews), revoke locally and remove them. Administrator-configured environment servers remain read-only. Slack reads support optional `search.messages` when the token has `search:read`; Notion reads support optional page search; Runway video jobs can be checked and cancelled/deleted after review. No provider action is reported as successful without a confirmed response.

### Verification status and limitations

All write paths above are covered by deterministic fixture and Worker tests, including stale-source, concurrent-edit, duplicate-approval and restart cases. This workspace has no user-authorized live credentials, so live Gmail, Calendar, Drive, Docs, Sheets, Slack, Notion, ElevenLabs and Runway writes have not been executed against real accounts. Live public GitHub reads were verified against a public repository. Google OAuth requires your own OAuth client; hosted deployments still need a trusted identity gateway and supported connector contracts for thread freshness and Google Workspace writes. Browser runner and Code lab are local-only. Skills remain data-only manifests and never execute scripts.
