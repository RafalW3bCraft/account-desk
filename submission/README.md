# Fireworks Ultra-fast Buildathon submission package — Account Desk

Status: **product implemented and verified; event submission NOT sent.** No HackerSquad submission attempt has been made because the official Fireworks schedule says **HackerSquad submissions open Friday, December 18, 2026**, HackerSquad builder tools require sign-in, and no explicit submission authorization or registration confirmation has been provided. The public HackerSquad event page and Builder Guide are listed below; check for an existing confirmation before any submission attempt. Published deadline: **Monday, December 21, 2026 at 07:59 UTC**.

Verified public commits: [`f4df4d5`](https://github.com/RafalW3bCraft/account-desk/commit/f4df4d5a86036d05df1e1e465d17b7d194ed7b3f) (CI run `49837668012`) and [`40e94ec`](https://github.com/RafalW3bCraft/account-desk/commit/40e94ec2fbd2dcd39885288163adee6bb3c470c7) (CI run `49817832384`), both with `verify` and `browser` jobs passing. `main` was fast-forwarded once to `40e94ec` at the user's explicit request; the later acceptance fixes in `f4df4d5` were pushed only to `buildathon/account-desk-agent`. CI runs the browser workflows with Firefox because GitHub-hosted Ubuntu runners restrict Chromium's OS sandbox; Chromium with its sandbox enabled is verified on the local development host (practice, connected and workspace workflows all pass).

## Project overview

**Intended user.** Founders and account managers at small businesses who handle client requests across an inbox, calendar and shared files.

**Problem.** A client asks for a renewal follow-up. The relevant facts are split across a Gmail thread, a proposal in Google Drive, and organizer availability in Calendar. Today the account manager has to search each system, remember which revision they read, check time zones, draft a reply, write a meeting note and keep track of what was actually saved or sent. Existing assistants either stop at chat or write without verifiable approval.

**Approach.** Account Desk is a general-purpose conversational business assistant. Inside it, the event-built capability turns a natural-language client request into a verified, bounded follow-up:

1. A deterministic planner (with a model-free fallback) maps the goal to a bounded plan using a typed tool registry.
2. Independent reads run in parallel; dependent reads wait for an explicit selection when sources are ambiguous.
3. Every fact is cited with its source ID, account, revision and retrieval time.
4. Drafts and notes are editable artifacts. Each write has its own short-lived, single-use approval bound to the owner, account, target, content and revision.
5. If the proposal changes or a slot is taken, the affected step is held, the change is explained, only dependent steps are replanned and fresh approval is required.
6. Approved operations are verified by read-back and recorded as receipts. Uncertain outcomes block automatic replay.
7. Saved tasks and chats recover after a restart without repeating writes.

The same composer, planner, memory, permissions, tools and receipts support other tasks: Gmail search and draft lifecycle, Drive/Docs/Sheets reads and reviewed writes, Calendar availability and private events, public GitHub handoff, memory, skills, named MCP servers, an isolated local browser runner, a local Code lab and approved Slack/Notion/ElevenLabs/Runway actions.

## Baseline and provenance (honest attribution)

- Repository: `https://github.com/RafalW3bCraft/account-desk`
- Development branch: `buildathon/account-desk-agent`. `main` was fast-forwarded once to `40e94ec` at the user's explicit request; no merge or production deployment was performed, and later fixes were pushed only to the development branch.
- Account Desk prior work on `main`: up to `62b06f395b3bb88304d9428d6a9ff6f33dd4c323` (public GitHub handoff, MCP read-only server, local workspace, provider setup, approvals and receipts ledger, memory, skills, Cedar practice mode, local Gmail/Drive/Calendar reads and follow-up checkpoints).
- Clean branch start: `f2ab69cdb64886f590f2df262a70f6f0aee1ecd5` (restores the Account Desk workspace on the branch).
- Earlier branch work before this coding session: `f2ab69c..d9276b6` (18 commits on 2026-12-16: practice Cedar workflow, Gmail thread reads, Drive previews, memory, skills, Docs/Sheets writes, calendar DST, MCP schema approvals, named env MCP servers, connected follow-up and restart recovery).
- Acceptance fixes in `f4df4d5` (2026-12-16): fixed OAuth callback hash routing (`#connections?oauth=success`), cleared stale draft context after sending/deleting a saved draft, opened the calendar event-change section from receipt actions, fixed the UI example `Search Gmail for Cedar renewal` planner intent/query extraction, and added browser/unit regressions including Calendar event create/update/cancel coverage.
- Work added in this coding session (2026-12-16, `d9276b6..HEAD`):
  - Typed tool registry with input/output schemas, permissions, limits and verification metadata.
  - Deterministic bounded agent planner and persisted task state machine with parallel reads, selection questions, checkpoints, cancellation, replanning and stale-source recovery.
  - Opt-in saved conversations, searchable history, bounded audit log and source-text compaction.
  - Full Gmail draft lifecycle (list, reopen, update, delete, send) with concurrent-edit hashing and read-back verification; explicit attachment downloads.
  - Reviewed Docs text replacement, Drive document creation, Drive sharing without invitation email, and Calendar event update/cancel restricted to events created through Account Desk.
  - Local Google OAuth Authorization Code flow with PKCE, single-use state and mode-0600 token storage outside SQLite and browser storage.
  - Owner-scoped named MCP server management (add, edit, enable/disable, discover, reconnect, revoke, remove).
  - Local-only isolated Playwright browser runner and bubblewrap-isolated Python/JavaScript Code lab.
  - Conversation-first workspace redesign with collapsible sidebar, mobile navigation, accessible forms, reduced-motion support, viewport and touch support.
  - Slack message search, Notion page search and reviewed Runway job cancellation.
  - Expanded tests: 138+ unit/integration/migration/Worker checks, Cedar practice and connected browser workflows, full workspace browser workflow in Chromium and Firefox, clean-install check and CI.

**Reused components.** The existing Account Desk workspace shell, provider adapters, receipts/approval ledger, MCP public handoff, memory, skills, Cedar practice dataset, and existing local Gmail/Drive/Calendar read adapters were reused. The event-built cross-app agent and supporting capabilities above are the new contribution. Earlier Account Desk features are not claimed as built during the event.

## Fireworks Nexus usage (truthful)

- Coding agent: Codex CLI routed through Fireworks Nexus (`model_provider = "fireworks-ai"`, `model = "nexus/auto"`), verified with `nexus status` and `nexus codex status` (Codex connected to Fireworks, model `auto`).
- Session usage snapshot from `nexus codex usage` at 2026-12-16 15:49 UTC: **528 calls** in session `01a27ed8-29f7-73d0-8e2b-a28f98bc233a`: **526** calls to `deepseek-v4p1-flash-1214-ultrafast`, **1** call to `nexus/auto`, and **1** call to `gpt-6.2-sol` (local closed-model list-price estimate **$1.7498**; total spend shown as `n/a`). The snapshot can change while the session continues; the registered builder's Nexus Analytics dashboard is the authoritative private proof.
- Open-only setting: `nexus auto --providers fireworks` was run at 2026-12-16 10:43 EST and `nexus auto --json` reports `fireworksOnly: true`. `nexus codex` refused to rewrite `~/.codex/config.toml` while Codex was running, so this session retained its earlier default Auto route. **Do not describe the entire build as open-weight-only.** The one `gpt-6.2-sol` call and the timing of the open-only setting must be reflected in the private proof; the official rules permit Nexus Auto with open and closed models, or the Fireworks-hosted open-weight-only option.
- Actual contribution: substantive architecture, implementation, tests, debugging, browser verification and documentation in the session commits above were produced in this Nexus-routed coding session. Private timestamped route and verification notes are kept outside Git at `../account-desk-evidence/` (not committed).
- Private Nexus dashboard proof (redacted screenshot showing models used, usage/spend, estimated savings and a short note linking activity to the project) must be captured by the registered builder from their own dashboard. It is intentionally not included in this repository.

## Libraries and third-party credits

- Runtime: Node.js 22.13+ standard library only; no runtime npm dependencies.
- Local optional test/browser tool: Playwright (Apache-2.0) and its Chromium/Firefox builds, installed with `--no-save` for browser tests and the isolated browser runner.
- Local Code lab isolation: bubblewrap (`bwrap`, LGPL-2.1+) with read-only system runtimes.
- Providers: Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, GitHub, Slack, Notion, ElevenLabs and Runway through their public APIs. MCP tools and the Wellknown public directory use their documented protocols.
- AI assistance: Codex CLI via Fireworks Nexus Auto as described above. No AI-generated voiceover is used or permitted in the demo video.

## Reproducible setup

```sh
git clone --no-checkout --branch main https://github.com/RafalW3bCraft/account-desk.git account-desk-agent
cd account-desk-agent
git fetch --no-tags origin refs/heads/buildathon/account-desk-agent:refs/remotes/origin/buildathon/account-desk-agent
git switch --track -c buildathon/account-desk-agent origin/buildathon/account-desk-agent
npm test
npm run build && node --check dist/server/index.js && node --check live/app.js
npm run check:clean
npm run practice        # open http://127.0.0.1:5173/ with fictional Cedar data
```

Browser tests (optional local Playwright install):

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium firefox
npm run test:browser:all
DESK_BROWSER=firefox npm run test:browser:workspace
```

Live provider setup, OAuth client variables, scopes, retention and limitations are documented in `README.md` and `ASSISTANT.md`.

## Demo video and screenshots

- `demo-practice.webm` — original screen recording of the real product in fictional Cedar practice mode: conversation-first workspace, goal input, cited evidence, draft review, simulated occupied slot holding the affected preview, refresh, approval, verified receipt, and resume after a server restart.
- `demo-live-github.webm` — original screen recording of a live public GitHub read through the planner (real network, no credentials).
- `screenshots/01-conversation-workspace.png` through `06-live-public-github.png` — stills from the same runs.
- `narration-script.md` — a drafting aid for the human builder's own narration (AI voiceovers are prohibited by the rules).
- `submission-form-draft.md` — a draft of the HackerSquad intake fields, marked incomplete until the builder verifies registration, proof and video.

**Event video requirements (not yet satisfied):** the official rules require the demo video to include a **human speaker** explaining the problem, the walkthrough and how Fireworks Nexus was used, plus the exact sentence **“My favorite feature about Fireworks Nexus is…”** finished with an example from the build. AI-generated voiceovers are strictly prohibited and make a submission ineligible. The recordings above are silent visual walkthroughs to narrate over; they must not be submitted as-is. The builder must record their own human narration and their own authentic favorite-feature statement.

## End-user acceptance pass (2026-12-16)

A fresh-profile Chromium acceptance run against disposable servers completed **24/24 steps** using fictional data and local provider fixtures. It covered:

- Fictional Cedar practice mode: evidence, edits, stale-source hold, decline, fresh approval, receipt, download, restart recovery and deletion.
- OAuth PKCE start and callback, mode-0600 token storage, connector metadata and disconnect/revoke.
- Built-in read-only MCP handoff, issue prioritization, Wellknown directory, Project activity, and optional NVIDIA assistant flow with no key persistence.
- The exact flagship client-follow-up input: cited reads, edit, separate approvals, stale proposal hold, dependent-only replan, fresh approval, receipts, follow-up and saved-chat rename.
- Gmail search/thread/attachment/reply context, draft create/update/send/delete, direct send, Docs/Sheets reads and reviewed writes, Calendar create/update/cancel, Slack/Notion reads and writes, ElevenLabs speech, Runway balance/video/status/cancel, memory, skills, named MCP add/discover/call/reconnect/revoke/remove, browser runner, Code lab, settings/audit export, provider error recovery, responsive/touch/keyboard/reduced-motion checks.
- A separate live public pass verified the real public GitHub MCP handoff, a real isolated browser read of `https://example.com/`, and the public judge handoff page against real GitHub API data. The public handoff URL returned HTTP 200.

Private acceptance screenshots and `results.json` are outside Git at `../account-desk-evidence/acceptance-2026-12-16/`.

## Limitations and verification status

- Verified live (real network, no credentials): public GitHub reads through the built-in MCP handoff (`RafalW3bCraft/account-desk`), an isolated browser read of `https://example.com/`, and the public judge handoff page against real GitHub API data.
- Verified with deterministic fixtures and Worker tests: all Google Workspace writes, approvals, stale-source checks, concurrent edits, duplicate-approval blocking, restart recovery and uncertain-outcome handling; Gmail draft lifecycle and attachments; Docs replacement; Drive create/share; Calendar update/cancel; Slack/Notion search; Runway cancellation; MCP named servers; skills; OAuth PKCE unit flow; browser runner; Code lab isolation; provider token-expiry/quota/no-result UI recovery; axe-core scan with zero serious/critical violations across all 15 workspace pages.
- Not verified live: Gmail, Calendar, Drive, Docs, Sheets, Slack, Notion, ElevenLabs and Runway writes against real accounts, because no user-authorized credentials were provided. Complete this with dedicated test accounts before an unrestricted release.
- Google OAuth requires the operator's own OAuth client and redirect URI. Hosted deployments still need a trusted identity gateway and supported connector contracts for Google Workspace writes and thread freshness.
- Browser runner and Code lab are local-only and unavailable in the hosted build. The browser runner refuses passwords, verification codes, consequential controls, popups, downloads and off-allowlist origins.
- No invitation email is sent by Drive sharing. Calendar events are private with no guests. Skills are data-only manifests and never execute scripts.
- Eligibility uncertainty: Account Desk is an integrated product built inside an existing codebase. The organizers' treatment of integrated projects is not confirmed here; do not contact organizers without authorization. The event work is clearly separated from prior Account Desk history above.

## HackerSquad intake status (2026-12-16)

- Official event page: https://hackersquad.io/events/fireworks-ultra-fast-buildathon
- Official Builder Guide: https://hackersquad.io/events/fireworks-ultra-fast-buildathon/resources
- Builder tools require sign-in (`/builders/login?callbackUrl=.../builder#project`). The project form asks for project name, description, repository link, technologies, team roster, and a video demo. Saving a draft does not submit; after submission, judges see the latest saved version.
- The Fireworks schedule still says HackerSquad submissions open **Friday, December 18, 2026**. The HackerSquad Builder Guide currently shows "Submission deadline: Not announced yet" and no event-specific extra instructions; two public projects are listed as submitted Dec 15–16, 2026. This does not confirm this builder's registration or authorize this submission.
- Do not submit until the builder confirms registration/track/team and explicitly authorizes submission in the executing session.

## Submission gates before HackerSquad intake

- [x] Push the verified development branch and record the timestamped public commit permalink (`f4df4d5a86036d05df1e1e465d17b7d194ed7b3f`).
- [x] Fireworks participant dashboard: track **Startup**; model option corrected to **Nexus Auto — Open and closed weights**; startup verification submitted (**Bootstrapped**, website `https://ifdeal.tech/`) — status **under review** / choices saved (2026-12-16).
- [x] Private Nexus Analytics + Savings proof and linking note captured outside Git (`../account-desk-evidence/nexus-proof/`, `nexus-private-proof-note.md`), including `gpt-6.2-sol (Closed)`.
- [x] HackerSquad project draft prefilled and **Saved — not submitted** (do not click Submit until the human-narrated take is selected and the builder confirms).
- [ ] Record the builder's human-narrated demo video (camera + mic required; AI voiceover prohibited), including the exact favorite-feature sentence; select the take in HackerSquad.
- [ ] Builder verifies the final form, then clicks **Submit for judging** after explicit confirmation in chat.
- [ ] Stop event activity once submission is confirmed or at the deadline (2026-12-21 07:59 UTC).
