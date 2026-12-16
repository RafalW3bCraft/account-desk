# HackerSquad intake form draft (complete and verify before submitting)

> Status: draft only. Official HackerSquad submissions open **Friday, December 18, 2026** per the event schedule. Deadline: **Monday, December 21, 2026 at 07:59 UTC**. Use only the official intake link published by the organizers. Check for an existing confirmation before submitting, and only submit with the builder's explicit authorization. Do not contact organizers without authorization.

## Project

- **Project name:** Account Desk — verified client follow-up inside a general business assistant
- **Track:** Startup (confirm against registration)
- **Coding agent:** Codex CLI
- **Nexus model option:** Nexus Auto (`nexus/auto`); route configured to Fireworks with open weights; exact per-request routed model is selected by Nexus Auto
- **Builders:** [list every builder, including yourself, as registered]
- **Public repository:** https://github.com/RafalW3bCraft/account-desk
- **Branch / verified commit:** `buildathon/account-desk-agent` at [final verified SHA — update after final CI]
- **Public handoff:** https://rafalw3bcraft.github.io/account-desk/
- **Reproducible setup:** `npm run practice` (fictional Cedar workspace, no keys); `npm test`; `npm run test:browser:all` (optional Playwright); full setup in `README.md` and `submission/README.md`
- **Demo video:** [HackerSquad upload URL — human-narrated video required; AI voiceover prohibited]

## Project overview

Account Desk is a conversational business assistant for founders and account managers at small businesses. The event-built capability turns a natural-language client request into a verified follow-up across Gmail, Google Drive and Google Calendar: a deterministic bounded planner, cited evidence, editable draft and meeting note, per-write short-lived single-use approvals bound to account/target/content/revision, stale-source detection with dependent-only replanning, read-back verification, receipts and restart-safe recovery without replaying writes. The same composer, planner, memory, permissions and receipts support other tasks, including a local-only isolated browser runner and bubblewrap Code lab.

## Honest attribution

- Prior work: Account Desk up to `main` `62b06f395b3bb88304d9428d6a9ff6f33dd4c323` (workspace, providers, MCP public handoff, receipts ledger, memory, skills, Cedar practice, local reads and follow-up checkpoints).
- Event work: commits after the clean branch start `f2ab69c`; this coding session added the typed registry, deterministic agent planner/state machine, conversations/audit, Gmail draft lifecycle, Docs/Drive/Calendar reviewed writes, OAuth PKCE, MCP named servers, browser runner, Code lab, conversation-first UI, tests and CI. Exact commit list and dates are in `submission/README.md`.
- AI assistance disclosed: Codex CLI via Fireworks Nexus Auto. Libraries: Node.js standard library only at runtime; Playwright and axe-core are optional local test tools; bubblewrap is the Code lab sandbox.

## Private Nexus proof checklist (do not commit)

- [ ] Redacted Nexus dashboard screenshot from each builder's registered account showing models used and usage/spend during the build window (where visible).
- [ ] Estimated savings from the dashboard.
- [ ] Short note linking each builder's Nexus activity to this project and its commits.
- [ ] Confirm the account email matches the event registration.

## Limitations to disclose

- Live public GitHub read and live isolated browser read verified; live private provider writes (Gmail/Calendar/Drive/Docs/Sheets/Slack/Notion/ElevenLabs/Runway) were fixture/unit tested only because no authorized live credentials were supplied.
- Google OAuth requires the operator's own OAuth client; hosted deployment still needs a trusted identity gateway and supported connector contracts for Google Workspace writes and thread freshness.
- Browser runner and Code lab are local-only and unavailable in the hosted build.
- Skills are data-only manifests and never execute scripts; Drive sharing sends no invitation email; calendar events are private with no guests.
- Eligibility uncertainty: Account Desk is an integrated project inside an existing codebase; confirm organizer treatment of integrated projects before relying on prize eligibility.
