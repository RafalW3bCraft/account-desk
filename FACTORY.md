# Account Desk · Dark Factory preparation

Team void · Exposure · 14 December 2026

This branch holds factory preparation only. There is no judged result, measured run time, usage report or room evidence yet. The existing Account Desk application at commit `5b3545d88c1a125c6d3bfdf240fa57debbda6b0c` predates the event. Keep its source, credentials, external services and histories out of the scored working directory.

[Participant guide](https://github.com/band-ai/starfield-buildathon-2026/blob/main/docs/participant-guide.md) · [Launch kit reviewed](https://github.com/band-ai/starfield-buildathon-2026/tree/4c874963df9ac43f06327dd9367e254a2c697dd1) · [Event](https://starfieldlabs.ai/ai-hackathons/dark-factory-hackathon) · [BAND Desktop setup](https://docs.band.ai/band-desktop/install)

## Before starting a room

1. Check the organizer’s latest guide. The submitted run needs an **empty local result repository**, distinct from these preparations and the organizer kit. Never use the Account Desk checkout as the seats’ working directory. Do not create a second public project, rewrite history or change the default branch. Confirm how the organizers will accept and pin a non-default branch before publication. If a root-level clean result cannot be published under those conditions, leave publication pending.
2. On a dedicated machine, install BAND Desktop, sign in and configure a working coding runtime. Install Docker with its daemon running, Git, Python 3.12+ and Node 22.13+. Keep source checkouts, test output, recordings and the empty result directory separate. Never expose private workspaces to the seats.
3. From this preparation checkout run the following. The host checks confirm only the local branch, BAND diagnostics and Docker availability. No command here starts a seat or sends a job.

```sh
git clone --single-branch --branch hackathon/dark-factory-2026 https://github.com/RafalW3bCraft/account-desk.git desk-prep
cd desk-prep
node --test factory/*.test.mjs
node factory/preflight.mjs --host
```

## Configure the three seats

Use new BAND identities named Planner, Builder and Checker. Record the exact runtime and model identifier displayed for each. Include the reasoning effort if applicable. The files below are generic templates without runtime metadata. The generator takes confirmed values only. Do not invent values to satisfy a check.

| Seat | Owns | Evidence given to the next seat |
| --- | --- | --- |
| [Planner](mandates/planner.md) | Scope, membership, sequencing and closure | Complete current requirements and acceptance checks |
| [Builder](mandates/builder.md) | Changes and regression tests | Full commit identifier, requirements, commands and output |
| [Checker](mandates/checker.md) | Independent reproduction | Findings, observed behavior and a reproducible failure or approval |

Keep the roster outside the repository. Use a JSON object with exactly three lower-case keys, `planner`, `builder` and `checker`. Each value is an object containing strings `harness`, `model` and optionally `effort`. Include no credentials or personal data. Generate into a new directory outside the checkout.

```sh
node factory/prepare-seats.mjs ../roster.json ../confirmed-mandates
```

Compare all generated headers with BAND Desktop and load those exact mandates. Include any other standing instructions in the mandate disclosure. Avoid inherited instructions or saved memory. A single writer limits conflicting edits. Independent review costs an extra build but can detect discrepancies between a claimed and actual outcome. The Planner resolves disagreements against the original assignment. Unresolved failures remain visible.

## Rehearsal and scored attempt

- Rehearse with the organizer’s unscored toy only, away from the graded workspace. Check that each seat can address another by literal handle and receive a direct reply. Confirm that the agent checkout, Git identity, Docker, browser, test output directory and recording all work before dispatch.
- Verify that no attempt is already underway. Use a fresh room with empty saved memory. Set the authorized local branch name to `hackathon/dark-factory-2026` and keep the result repository free of pre-existing code. Keep the recorder running from before handoff until the final report. Verify that no private notifications appear.
- Give each stage its official assignment once, in order, following the guide. Keep future specifications closed until the preceding directory is final. Never change a finalized folder. Use complete handoffs in the room and preserve the resulting commits. No operator hints, approvals, manual patches or repeat dispatches. An unresolved blocker is a reportable outcome.
- After completion, download the full session from BAND Console → Sessions → room menu → Download → Download full session. Preserve the original outside Git. Check privacy before including the unchanged export as `room.json`. Stop publication if it contains private information. Produce `usage.json` with the organizer’s usage tool on the dedicated run host. Report actual elapsed time, model usage, cost and any measurement gaps. Never infer zero cost from unavailable data.

## Release review

The four eligibility checks cover roster and runtime headers, reciprocal seat messages, independent clean startup of the first stage, and generic mandates with original spec-driven work. The rubric allocates 30% to Exposure, 25% each to factory design and teamwork, and 20% to app quality.

On a clean checkout, verify the root README and actual FACTORY report, seat files, full export, usage, and standalone stage directories with source, Dockerfile and RUN.md. Record provenance, any reused tooling and the license review. Do not include the organizer’s external harness in the result. Its license and the licensing of the submission are separate.

Perform three **post-run reviews** against one immutable candidate. No review dispatches a stage again. Retain command output, revision and time for each pass. Repeat the official isolated build and checks each time. A changed candidate invalidates previous reviews.

1. Reproduce the published checkout, setup, clean build and offline startup using each RUN.md. Run the official submission checker and complete isolated suite. Distinguish sample checks from withheld judging.
2. Verify real browser journeys at narrow and wide sizes, keyboard operation, loading, empty data, failure recovery and consistency after refresh. Keep evidence of failures.
3. Rehearse as a judge without a BAND login. Check every link, evidence file and licensing claim. Match the recorded room, review feedback and final revision. Verify the PDF and a walkthrough of at most five minutes that includes actual room footage and the delivered result.

The form’s completeness indicator alone does not verify the evidence. Submit only after all checks and the three reviews pass, using an authorized channel that includes the repository, PDF and video. Confirm receipt before the 21 December 2026 17:00 UTC deadline.

## Presentation and recording plan

The form checked on 14 December 2026 lists a repository link, completed stage, actual seats and models, design, human input and a rules declaration. Reconcile all claims with the submitted room and Git history. An empty video step may appear complete. Verify actual playback independently.

For the PDF, explain the factory design, show the measured cost and time, document a real bad result the team caught, and identify the highest completed stage. Include the original behavior, revision and independent recheck for the example. If no example exists, report that honestly. Use the roster and usage report to support cost calculations. Keep unmeasured costs separate from zero cost.

Keep the full original recording private. Plan a walkthrough of about 4 minutes 40 seconds using footage of the submitted run. Mark cuts clearly and retain the original order.

| Time | What viewers should see |
| --- | --- |
| 0:00–0:30 | The actual room, its seats and the initial dispatch |
| 0:30–1:20 | A complete handoff and direct reply between two seats |
| 1:20–2:25 | A real review finding, decision and recheck, with matching revision evidence |
| 2:25–3:50 | The delivered application and a working user journey |
| 3:50–4:40 | The final outcome, score limitations, time, cost and reproducible checkout |

For direct upload, run the following with Node, Poppler utilities and FFmpeg installed. Use local files outside this checkout. The checker uses conservative decimal size limits, flags draft markers and checks the duration, container and decoded frame count. Its test inputs are metadata only. No room or footage is generated.

```sh
node factory/media-check.mjs ../presentation.pdf ../walkthrough.mp4
```

The upload limits are 50 MB for the PDF and 300 MB for an MP4 or WebM video up to five minutes. For the YouTube alternative, check the link in a signed-out browser, confirm duration and watch the entire upload. Review every frame and all audio for private information. Keep raw session data out of slides until reviewed. Confirm the video and deck describe the same revision as the submission.
