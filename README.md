# Release Lens for Account Desk

**Did the tests pass on the commit we plan to ship?** Paste a public GitHub pull request or compare two revisions. Release Lens separates the proposed code from the merged code, links to their automated checks and exports a decision brief. Release Lens is for small teams where the person approving a deploy did not write every change.

### Try the Fireworks build

This branch contains the new [Release Lens source](live/lens/) and the existing Account Desk workspace. The walkthrough below covers the Fireworks entry. No account setup or private integrations are needed.

#### Run inside Account Desk

Use Node.js 22.13 or newer. No dependencies, login or API key are required for the app.

```sh
git clone --single-branch --branch buildathon/fireworks-release-lens https://github.com/RafalW3bCraft/account-desk.git
cd account-desk
npm start
```

Open [Release Lens](http://127.0.0.1:5173/lens/) or select **Open Release Lens** in Account Desk. Keep this private workspace on loopback.

#### Run as a portable demo

From the same checkout, run `node scripts/lens_demo.mjs` and open `dist/Release-Lens.html` in your browser. Only this file is needed. The fictional scenario works offline. Live comparisons contact the public GitHub API and may be rate-limited. The header links to the source branch. Copy the file outside `dist` before starting or rebuilding the workspace, which regenerates that directory.

**Live walkthrough.** Choose **Try DealPilotAI PR #17** or paste [the PR URL](https://github.com/RafalW3bCraft/DealPilotAI/pull/17) with both ref fields blank. Look for **Tests and coverage** under the selected commit. Follow either Python job to its failing step, then expand **View GitHub results** to inspect the other checks. The December 15 check showed eight failed jobs on [merge run 48300955553](https://github.com/RafalW3bCraft/DealPilotAI/actions/runs/48300955553) and a separate [PR head run 48299410489](https://github.com/RafalW3bCraft/DealPilotAI/actions/runs/48299410489). Results can change. Choose **Recheck** to refresh checks for the same revisions. Choose **Compare** to resolve the latest revisions and reload files and issues. If you change the inputs, **Restore inputs** returns to the displayed selection without replacing your notes or fetching data. Preview and save the brief to see both commit IDs, timestamps and linked evidence.

**From Account Desk.** Open **MCP tools**, enter a public repository and choose **Prepare handoff**. Choose a recent commit under **Review a public commit in Release Lens**. Only the public repository name and commit ID are passed to the new tab. Review the selection and press **Compare**. Private GitHub activity is excluded.

1. Try the fictional checkout example. Resolve the duplicate-receipt issue in the simulation. Observe the shift from **Hold** to **Review**.
2. Select **Reset scenario**, then **Compare** to read Account Desk’s real public GitHub data. Try base `d5ac9ee728bf833b0a3fcd98ab781ed1db00374e` and candidate `5b3545d88c1a125c6d3bfdf240fa57debbda6b0c` for a repeatable file comparison. Issue data is live and may change.
3. Inspect matching files and GitHub sources, simulate what would change if checks passed, add the next owner and export the brief. The original assessment is retained. Nothing is posted.

### What the assessment means

The browser reads public GitHub REST data directly. It resolves refs to immutable SHAs before comparing. With no base, it tries the latest published release and falls back to a range of up to ten prior commits. With no candidate, it uses the default branch. The report is a point-in-time snapshot. It does not poll or send notes.

A critical label on an open issue triggers a possible hold even if the issue is unrelated. Confirm relevance. Changes to data, access or delivery paths and the absence of changed tests prompt review. The tool cannot verify test coverage or deployment safety. Only the first 100 recently updated open issue/PR records and up to 300 changed files are available. Capped data, unavailable issues, missing file evidence or divergent history prevent a clean assessment. Public GitHub rate limits apply.

**Automated checks.** For a merged pull request, assess the merge SHA and keep the original PR head as context. For open or unmerged requests, use the PR head. Each revision queries Actions workflows, latest check runs and combined commit statuses. The sources overlap and their counts must not be added. At most 100 records are read per source. Incomplete responses, skipped checks, pending work and missing evidence stay distinct. An observed failure forces **Hold**, even when every manual item is checked. **Visible checks passed** describes only returned results. It cannot establish whether all required checks ran. The anonymous API may limit access, especially after repeated comparisons. No workflow is triggered.

**From a failed run to a handoff.** Release Lens looks up at most 100 jobs per attempt for the first two failed workflows returned for the selected revision. It checks the SHA, run and attempt, then groups jobs by the name of their first reported failing step. Matching step names are a starting point for investigation. Check the linked logs for causes. Unavailable details leave the failure in place. The full export includes the job links and any limitations.

In the decision brief, open **Draft team update** for an editable, copy-only summary. It uses the observed assessment, highlights one failure group with up to two example jobs when available, and omits notes and simulated fixes. The draft stays separate from the audit export. Rechecking replaces the draft after confirming any edits.

### Verification

Run `npm test` followed by `npm run build`. For optional browser regression tests, install Python Playwright and its Chromium browser, start the workspace and run `python scripts/lens_browser.py`. Set `LENS_LIVE=1` for a live repository comparison and `LENS_LIVE_PR=1` for the live pull request and downloaded brief. To test the standalone file too, generate it after starting the workspace and set `LENS_PORTABLE=dist/Release-Lens.html`. This also runs the live PR check in the portable version when enabled. The browser tests cover four widths, keyboard navigation, the scenario reset, unsaved notes, exports, invalid input and simulated outages.

### Buildathon scope and credits

Release Lens started during the December 2026 buildathon in `live/lens/`. The comparison engine, change map, PR and commit verification, public handoff links, what-if checks, export and associated tests are new. Account Desk at [5b3545d](https://github.com/RafalW3bCraft/account-desk/commit/5b3545d88c1a125c6d3bfdf240fa57debbda6b0c) supplied the existing workspace, build system, local server and a separate recent-activity handoff. The older integrations described below are outside the scope of this entry.

Initial implementation, commit verification, failed-step grouping, team drafts, portable demo, form recovery and tests used OpenAI Codex. GitHub provides public repository data. Playwright and Chromium are used for optional verification. No verified Nexus-assisted contribution is claimed for this initial version.

---

<details>
<summary>Separate Account Desk project documentation · outside the Fireworks entry</summary>

## Account Desk · Dark Factory preparation

**[Open the BAND setup and verification guide](FACTORY.md)** · [Planner](mandates/planner.md) · [Builder](mandates/builder.md) · [Checker](mandates/checker.md)

**Team void · Exposure track.** This is the factory preparation branch. Follow the guide above to prepare the actual seat files. The judged run must start with an empty result repository. The application documented below predates the event and is excluded from the judged work.

</details>

---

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
