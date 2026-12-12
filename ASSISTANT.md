# Run the local assistant

Use Node.js 22.13 or newer on a computer you control. The local app has no npm dependencies. A fresh checkout starts with fictional clients and a read-only MCP server.

```sh
git clone https://github.com/RafalW3bCraft/account-desk.git
cd account-desk
npm test
npm start
```

Open [AI assistant](http://127.0.0.1:5173/assistant) on the computer running the server. The [public demo](https://rafalw3bcraft.github.io/account-desk/) uses fictional data and has no credential inputs. Keep the local server on 127.0.0.1. Never expose it through a public tunnel.

## First run without keys

1. Ask “Prepare a call brief”. Review the client, then approve. The local classifier and templates use sample account data.
2. Choose **Discover tools**. Select `get_open_issue`, review the arguments and approve. The bundled server returns issue 42 for Acme and issue 18 for Northline.
3. Choose **Open registration**. Review the fictional address and approve. The assistant submits the matching portal form in a visible frame. Open the demo mailbox and confirm the message. Save the profile in the task room.
4. Review and deliver the demo email, retry the failed Slack update and choose a follow-up. Use **AI assistant** to return to Connections. A demo booking is a prerequisite for a live private calendar event.

## Add connections in the frontend

Open **Connections → Configure keys and access**. Enter only test credentials and click **Apply settings**. A configured key is unverified until the provider accepts a request. Blank inputs retain the previous value. **Disconnect all** clears this session’s in-memory credentials, chat and pending approvals. Revoke credentials separately with their issuer if needed.

| Connection | What to provide | First check and limits |
|---|---|---|
| NVIDIA NIM | An NVIDIA API key and a hosted chat model ID, default `meta/llama-3.3-70b-instruct` | Ask for a brief. Chat sends the current request, sample brief and up to six previous messages from the selected client to NVIDIA. Requests can use inference credits. The model proposes a single action. Review happens locally. |
| Gmail | A short-lived Google OAuth user access token for a dedicated test mailbox | Search up to three messages with “Account Desk demo” in the subject. Use Gmail read-only access for search and identity, plus compose access for drafting and sending. Delivery is locked to the connected Gmail address. |
| Google Calendar | A token for the same Google test account with permission to query availability and create events on its primary calendar | Grant calendar free/busy and calendar events permissions. After a demo booking, review the UTC time and approve. The server checks availability again, creates a private half-hour event and invites no guests. |
| ElevenLabs | API key with speech permission and an accessible voice ID | Enter sample text and review the voice. Generation uses credits. Audio plays in the local assistant. |
| Runway | Runway API key | Type a video prompt. Generation requests a five-second Gen-4.5 clip and consumes paid credits. Use **Video status** on the same client to retrieve the latest task result. |
| MCP | The bundled server needs no token. A configured remote server may use a bearer token. | Discover before calling. The assistant displays arguments for review. Treat returned text as data. |
| Slack and Notion | See the local environment settings in the [README](README.md) | Use the separate task room Connections view for the mapped channel or page. |

The Google token must already be authorized for the needed scopes. This prototype has no Google consent or automatic refresh flow. Enter a replacement token when it expires. A Google API key, client secret or account password cannot replace a user access token.

## Custom MCP and browser destinations

Before starting the server, optionally set the following environment variables to trusted destinations. Use a separate test workspace. Keep secrets out of URLs.

- `DESK_MCP_URL` names one approved HTTPS Streamable HTTP endpoint.
- `DESK_MCP_TOOLS` is a comma-separated list of exact permitted tool names. Prefer read-only tools. Select **Configured server** in settings, apply, discover and inspect the input schema. Supply a JSON object for the arguments. The local client supports the first page of tools, JSON and SSE replies, and an optional bearer token. It does not implement stdio or remote OAuth discovery. Remote tools use the configured identity across clients. The operator must check each resource and destination.
- `DESK_LOGIN_URL` and `DESK_REGISTER_URL` are optional approved HTTPS pages. The assistant opens a new tab after review. The user completes sign-in, MFA, CAPTCHA, consent and personal details. The app cannot inspect arbitrary sites or reuse their sessions. Automated form submission is limited to the included partner portal.

The sample MCP endpoint is `http://127.0.0.1:5173/sample-mcp`. It accepts JSON-RPC requests from non-browser clients and returns only fixture data. No user secrets or mailbox contents are available through it.

## Safety and readiness

Credentials stay in local server memory for 30 minutes from the latest settings save. Closing the tab alone does not clear them. The browser session lasts eight hours. Never paste secrets into the request, prompt, tool arguments, source files or issue reports. Do not use production client data.

Approvals expire after five minutes. They are single-use and bound to the client, revision and reviewed payload. Changing settings clears pending proposals. The local assistant records a fingerprint before a provider write. A duplicate attempt can remain blocked even when the external outcome is unknown. Check the destination first. The existing task-room provider ledger and the assistant fingerprint store are separate. Avoid repeating a write across both surfaces.

**Verification scope.** Automated tests run a loopback MCP server, exercise approval and isolation, and use simulated remote provider responses. Live NIM, Google, ElevenLabs, remote MCP and Runway acceptance remain separate release checks. No remote credential or paid call is required to run the tests.
