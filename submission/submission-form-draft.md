# HackerSquad intake form draft (complete and verify before submitting)

> Status: draft only. Official HackerSquad submissions open **Friday, December 18, 2026** per the event schedule. Deadline: **Monday, December 21, 2026 at 07:59 UTC**. Use only the official intake link published by the organizers. Check for an existing confirmation before submitting, and only submit with the builder's explicit authorization. Do not contact organizers without authorization.

## Project

- **Project name:** Account Desk — verified client follow-up inside a general business assistant
- **Track:** Startup (confirm against registration)
- **Coding agent:** Codex CLI
- **Nexus model option:** **Nexus Auto — Open and closed weights** (updated on Fireworks participant dashboard 2026-12-16; was previously “Open weights only”). Session CLI snapshot ~16:39 UTC: 595 calls — 594 to `deepseek-v4p1-flash-1214-ultrafast`, 1 to `gpt-6.2-sol` ($1.7498 list-price estimate); earlier mid-session snapshots also showed 1 `nexus/auto` routing call. Open-only router setting (`nexus auto --providers fireworks`) was applied at 10:43 EST but was not active in the running Codex session. Dashboard Analytics confirms `gpt-6.2-sol (Closed)` in the build window.
- **Builders:** [list every builder, including yourself, as registered; Nexus account ref `rafalw3bcr4ft` — confirm it matches the registration email]
- **Public repository:** https://github.com/RafalW3bCraft/account-desk
- **Branch / verified commit:** `buildathon/account-desk-agent` at [`f4df4d5a86036d05df1e1e465d17b7d194ed7b3f`](https://github.com/RafalW3bCraft/account-desk/commit/f4df4d5a86036d05df1e1e465d17b7d194ed7b3f) (CI run `49837668012`)
- **Public handoff:** https://rafalw3bcraft.github.io/account-desk/
- **HackerSquad event / Builder Guide:** https://hackersquad.io/events/fireworks-ultra-fast-buildathon · https://hackersquad.io/events/fireworks-ultra-fast-buildathon/resources
- **Technologies:** Node.js 22+, vanilla JavaScript/HTML/CSS, SQLite, optional Playwright + axe-core for local tests, bubblewrap for Code lab
- **Reproducible setup:** `npm run practice` (fictional Cedar workspace, no keys); `npm test`; `npm run test:browser:all` (optional Playwright); full setup in `README.md` and `submission/README.md`
- **Demo video:** [HackerSquad upload URL — human-narrated video required; AI voiceover prohibited]

## Project overview

Account Desk is a conversational business assistant for founders and account managers at small businesses. The event-built capability turns a natural-language client request into a verified follow-up across Gmail, Google Drive and Google Calendar: a deterministic bounded planner, cited evidence, editable draft and meeting note, per-write short-lived single-use approvals bound to account/target/content/revision, stale-source detection with dependent-only replanning, read-back verification, receipts and restart-safe recovery without replaying writes. The same composer, planner, memory, permissions and receipts support other tasks, including a local-only isolated browser runner and bubblewrap Code lab.

## Honest attribution

- Prior work: Account Desk up to `main` `62b06f395b3bb88304d9428d6a9ff6f33dd4c323`; `main` was later fast-forwarded once to `40e94ec` at the user's explicit request, and acceptance fixes `f4df4d5` are only on `buildathon/account-desk-agent` (workspace, providers, MCP public handoff, receipts ledger, memory, skills, Cedar practice, local reads and follow-up checkpoints).
- Event work: commits after the clean branch start `f2ab69c`; this coding session added the typed registry, deterministic agent planner/state machine, conversations/audit, Gmail draft lifecycle, Docs/Drive/Calendar reviewed writes, OAuth PKCE, MCP named servers, browser runner, Code lab, conversation-first UI, tests and CI. Exact commit list and dates are in `submission/README.md`.
- AI assistance disclosed: Codex CLI via Fireworks Nexus Auto (session snapshot above, including one `gpt-6.2-sol` call). Libraries: Node.js standard library only at runtime; Playwright and axe-core are optional local test tools; bubblewrap is the Code lab sandbox.

## Private Nexus proof checklist (outside Git at `../account-desk-evidence/`)

- [x] Redacted Nexus Analytics screenshot: models include `gpt-6.2-sol (Closed)` plus DeepSeek/GLM; see `nexus-proof/03-routing.png` / `04-analytics-*.png`.
- [x] Estimated savings from Nexus Savings: **$394** saved this month vs Claude Opus 5.5 baseline ($17 spend vs est. $411); `nexus-proof/01-savings.png`.
- [x] Short linking note: `nexus-private-proof-note.md` (includes `gpt-6.2-sol` + open-only timing + dashboard model-option correction).
- [ ] Confirm the registered Nexus account email matches the event registration (Nexus account ref: `rafalw3bcr4ft`).

## Limitations to disclose

- Live public GitHub read and live isolated browser read verified; live private provider writes (Gmail/Calendar/Drive/Docs/Sheets/Slack/Notion/ElevenLabs/Runway) were fixture/unit tested only because no authorized live credentials were supplied.
- Google OAuth requires the operator's own OAuth client; hosted deployment still needs a trusted identity gateway and supported connector contracts for Google Workspace writes and thread freshness.
- Browser runner and Code lab are local-only and unavailable in the hosted build.
- Skills are data-only manifests and never execute scripts; Drive sharing sends no invitation email; calendar events are private with no guests.
- Eligibility uncertainty: Account Desk is an integrated project inside an existing codebase; confirm organizer treatment of integrated projects before relying on prize eligibility.
