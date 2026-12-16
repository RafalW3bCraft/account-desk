# Demo video narration script (for the human builder)

> **Submission status:** the `demo-*.webm` files are silent visual walkthroughs only and are **not submission-ready**. The builder must record a human-narrated video.
>
> **Important event rule:** the demo video must include a **human speaker** explaining the project. AI-generated voiceovers are strictly prohibited and make a submission ineligible. This file is a drafting aid only — read it in your own words and your own voice. Do not submit an AI voiceover. Do not submit the silent `demo-*.webm` files as-is. The favorite-feature sentence in section 04 must be your own authentic statement.

Suggested recording setup: screen-record the product while you speak. Use `npm run practice` for the fictional Cedar workspace and the live public GitHub handoff for the real-input segment. No client data, credentials, private prompts or payment details on screen.

## 01 — The problem (~25 seconds)

"Founders and account managers at small businesses handle client requests across an inbox, a calendar and shared files. A renewal follow-up means finding the right Gmail thread, checking the current proposal in Drive, finding two times that actually work, writing a reply and a meeting note, and remembering what was actually saved or sent. Existing assistants either stop at chat or write without showing exactly what they need you to approve."

## 02 — The walkthrough (~45 seconds)

"Account Desk is a general-purpose conversational business assistant. Inside it I built a verified client follow-up capability. A deterministic planner turns the request into a bounded plan using a typed tool registry, so it works without a model. Independent reads run in parallel, every fact is cited with its source ID, account and revision, and each write has its own short-lived single-use approval bound to the exact account, target, content and revision. If the proposal changes or a slot is taken, the affected step is held, the change is explained, only dependent steps are replanned, and fresh approval is required.

I used Fireworks Nexus with my coding agent, Codex CLI, on the Nexus Auto option. Nexus-routed work produced the agent planner and state machine, the typed tool registry, the Gmail draft lifecycle, the Google Workspace writes, the isolated browser runner, the Code lab, the conversation-first workspace and the test suites. My session usage showed 526 calls on DeepSeek V4.1 Flash Ultra-fast, one Nexus Auto routing call, and one GPT-6.2-Sol call. I applied the Fireworks-hosted open-models-only setting near the end of the build; the private Nexus dashboard is the source of truth for the final model mix and savings. Do not claim the whole build was open-weight-only."

## 03 — The working demo (~60–90 seconds)

"Let me run it. I'll start in the fictional Cedar practice workspace, so no real client data is involved. I enter: *Find the latest message about the Cedar renewal, check the proposal in Drive, find two times next week, prepare my reply and meeting note, then show me exactly what you need me to approve.*"

Show:
1. The plan steps, cited evidence and editable draft/note previews.
2. Choose **Review draft for approval**, then **Simulate occupied slot**. The draft is held because the cited evidence changed; nothing was saved.
3. Choose **Refresh affected previews**, review again, and approve. The verified practice receipt appears.
4. Restart the server and reopen the saved practice task — the receipt is still there and nothing is replayed.
5. Switch to the live workspace and run the public project handoff for `RafalW3bCraft/account-desk` to show a real public read through the same planner.

"Every write is separate, approved, verified by read-back, and recorded as a receipt. Uncertain outcomes block automatic replay."

## 04 — Your favorite Nexus feature (must be your own words)

Say the required sentence in your chosen language, then finish with a concrete example from this build:

**"My favorite feature about Fireworks Nexus is…"**

Example scaffold (replace with your authentic answer):
"...[your genuine favorite feature] — for example, during this build, Nexus Auto let me [describe the actual task you gave the coding agent, e.g., design the approval/stale-source state machine and its tests] and [describe the actual result you verified]."

Do not invent an endorsement or a feature you did not actually value. Only use the example if it genuinely matches your own view of the build.
