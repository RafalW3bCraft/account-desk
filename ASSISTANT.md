# Connect Account Desk

Start with the public GitHub handoff or run `npm start` using Node.js 22.13 or newer. Open http://127.0.0.1:5173/ on the same computer.

## Choose an environment

The hosted workspace requires ChatGPT sign-in and authorization for the selected tools. Gmail and Calendar use the signed-in visitor’s accounts. Verify the active account before approving an action. A provider login tab alone does not grant access.

In the single-user local edition, supply runtime settings through your operating system or a secret manager before startup. Restart after changing settings. Avoid putting credentials in command history, source files, screenshots or chat. There is no automatic token renewal.

| Variable | Purpose |
| --- | --- |
| DESK_GITHUB_TOKEN | Optional scoped read token for private repositories. Public activity works without a token where GitHub permits it. |
| DESK_GOOGLE_TOKEN | OAuth user access token for Gmail and Google Calendar. Select the least permissions required for Gmail metadata and search, compose or send, calendar availability and event creation. A Google API key alone cannot authorize a mailbox. |
| DESK_OPEN | Set to 1 for browser launch on local startup. |
| DESK_SLACK_CHANNEL | Slack channel ID authorized for reads and posts. |
| DESK_NOTION_PAGE | Notion page UUID shared with the integration. |
| DESK_MCP_URL | Approved HTTPS Streamable HTTP endpoint without credentials, query strings or fragments. |
| DESK_MCP_TOOLS | Comma-separated names of approved remote tools. |
| DESK_LOGIN_URL and DESK_REGISTER_URL | Trusted HTTPS destinations for browser sign-in and registration. |

The hosted variant uses deployment settings for destinations and visitor connections for Google and GitHub. Keep destination configuration under administrator control. Review access at the remote MCP server and enable only trusted tools. A tool can perform external writes. The client supports a bearer token, JSON and SSE responses, and the first tools page. It does not implement stdio or remote OAuth discovery.

## Provider keys

Open **Connections** and set only the keys you need. Choose **Apply settings**. The active tab keeps the values in memory for 30 minutes from the last settings save. Empty fields keep previous values. **Clear keys** clears all in-tab credentials. It does not revoke tokens with issuers or change server environment variables.

- NVIDIA NIM uses a hosted chat model ID. Review the prompt and click **Ask NVIDIA**. Requests may use inference credits.
- ElevenLabs needs a speech key and a voice ID. Runway needs an API key. Generation can incur charges. A video receipt means the job was accepted. Use **Video status** to check completion.
- Slack and Notion need a bot token or integration token plus the configured server destinations. Access depends on provider permissions.
- Discover MCP tools after configuring the endpoint. Check the selected tool, schema and JSON parameters before confirming. Keep credentials out of arguments.

## Working with real accounts

1. Read a project or search Gmail. An optional briefing copies source text into a prompt for your review. Remove confidential material before sharing it with an AI provider.
2. Use **Compose** to review a draft or a send separately. A send creates a new message and does not consume a previously saved draft. The recipient must be entered manually.
3. Use **Calendar** to find a time in your device zone. Review both local and UTC times. Primary-calendar availability is checked again at approval. Concurrent edits at Google can still create conflicts.
4. Check **Activity receipts**. **Show unresolved only** includes pending and uncertain attempts across the entire account history. Use **Older receipts** beyond the first 30 and check the time and reference before confirming. Verify the account when opening Gmail or Calendar in a new tab. Confirmed results have a provider response. If an action is uncertain, inspect the actual destination before acting. Only mark a record verified when you found the completed action. The log does not automatically release a blocked attempt. **Cancel** revokes the current unclaimed review on the server. Editing or leaving a form hides its approval locally. Unused server approvals expire after five minutes.

Data stored by the live ledger includes owner ID, action type, timestamps, hashes, random nonce, status and receipt identifiers. The server does not intentionally persist API keys, email bodies or generated media in the ledger. Protect the SQLite database and treat identifiers and hashes as private. Local records belong to a single operating environment. Do not connect multiple operators to the same local workspace.
