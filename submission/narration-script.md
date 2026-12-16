# Demo video narration script (HackerSquad — human voice required)

> **Event rule:** screen + camera + microphone, human speaker. AI voiceovers are prohibited and make the submission ineligible.
> Silent `demo-*.webm` files are visual aids only — do not submit them as the demo.
> Include your authentic line: **“My favorite feature about Fireworks Nexus is…”**

Cue card for `./record_demo.sh` — speak in your own words (~2–3 minutes).

---

## 1. The Problem (~30–40s)

"Founders and account managers at small businesses get client requests that span Gmail, Google Drive, and Calendar. A renewal follow-up means finding the right thread, checking the current proposal revision, finding times that actually work, drafting a reply and a meeting note, and knowing what was really saved or sent.

Existing assistants either stop at chat, or they write without showing exactly what you must approve. Mistakes are costly: wrong revision, double-send, or a booking that collided. Account Desk solves that with verified, bounded follow-up — cited evidence, editable drafts, and short-lived single-use approvals before any write."

**On screen:** practice workspace `http://127.0.0.1:5174/` conversation UI.

---

## 2. Your Tech Stack (~40–50s)

"I built this with Node.js 22, vanilla JavaScript/HTML/CSS, and SQLite — no runtime npm dependencies. A typed tool registry and a deterministic planner drive the flow, so it works even without a model. Approvals bind owner, account, target, content, and revision; stale sources hold only dependent steps and require fresh approval. Receipts and restart-safe recovery block automatic replay of uncertain writes.

I used **Fireworks Nexus Auto** with **Codex CLI** for the build. Nexus-routed work produced the planner and state machine, registry, Gmail draft lifecycle, Google Workspace writes, OAuth PKCE, isolated browser runner, Code lab, conversation UI, and tests. Session usage was mostly DeepSeek V4.1 Flash Ultra-fast, plus one GPT-6.2-Sol call — so the registered model option is **Open and closed weights**, not open-only. Without Nexus routing and that coding loop, shipping this verification stack in the buildathon window would not have been realistic.

My favorite feature about Fireworks Nexus is… [your authentic finish + one concrete example from this build]."

**On screen:** brief flash of Connections/tools or keep practice UI; do not show API keys.

---

## 3. Benchmark evaluation (~60–90s)

"**Baseline:** without Account Desk, the operator manually searches mail, opens Drive, checks Calendar, drafts elsewhere, and has no bound approval or receipt — easy to act on a stale proposal or double-write.

**New evaluation — fictional Cedar practice (no real client data):** I enter: find the latest Cedar renewal message, check the proposal in Drive, find two times next week, prepare reply and meeting note, show exactly what to approve.

Watch: plan + cited evidence → Review draft → Simulate occupied slot (held, nothing saved) → Refresh affected previews → approve → verified receipt → reopen after restart with no replay.

**Techniques that moved the needle:** parallel independent reads; citations with source ID/account/revision; per-write single-use approvals; stale-source hold + dependent-only replan; read-back verification; receipt ledger; restart-safe task state.

**Measured results this session:** 142/142 unit/integration/Worker tests; Chromium practice/connected/workspace 18/18; Firefox workspace 18/18; fresh-profile acceptance 24/24; live public GitHub handoff for `RafalW3bCraft/account-desk` through the same planner. Private provider writes were fixture-tested only — we disclose that.

Every write is separate, approved, verified, and receipted. Uncertain outcomes block automatic replay."

**On screen:** run Cedar flow on `5174`, then optional live public GitHub on `5173`.

---

## Recording checklist

1. Click **Record Video Demo** → **Select Screen to Share** (this Chrome / Account Desk tabs).
2. **Enable Camera & Mic** → allow permissions (required).
3. Record one take covering sections 1–3 + favorite-feature sentence.
4. Choose the take → Save draft → tell the agent → you click **Submit for judging** after confirmation.
