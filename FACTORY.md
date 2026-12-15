# FACTORY.md

Team **void**, track **exposure**. How this factory works, what it cost, and how it catches
bad work. Another team could stand it up from this file and `mandates/`.

## The band

Three seats in one Band Desktop room, each a persistent agent with its own identity and its
own mandate:

| Seat | Runs | Owns |
|---|---|---|
| Planner | Claude Code, `deepseek-v4p1-flash-1017-ultrafast`, high effort | Requirements, sequencing, acceptance checks, closure, repository metadata |
| Builder | Claude Code, `deepseek-v4p1-flash-1017-ultrafast`, high effort | One stage folder at a time: source, `Dockerfile`, `RUN.md`, commits |
| Checker | Claude Code, `deepseek-v4p1-flash-1017-ultrafast`, high effort | Independent verification of one named revision |

All three seats run the same harness and model. The split is by role, not by capability: the
Checker has no editing rights over the work it reviews, and the Builder never verifies its own
revision for closure.

**Setup.** Create the three seats in one room, give each the mandate file named after it, and
put them in a shared result repository on a machine they can all reach. The Planner needs the
result repository's absolute path, the specification files, and permission to run the harness.
The Builder needs write access to the result repository and Docker. The Checker needs read
access, Docker, and a browser for UI checks. Nothing else is required; there is no server, no
queue and no orchestration service.

## How work moves

1. **The Planner opens one stage.** It reads that stage's specification, derives the
   acceptance checks, and writes a shared task with the outcome, the area, what to leave
   alone, the checks and the evidence required.
2. **The handoff carries the whole task.** The complete specification is pasted into the room
   in numbered messages — not a link, not a pointer to another message — so the seat can work
   cold and the room log shows exactly what it was given.
3. **The Builder implements, commits, and posts the revision** with the exact command it ran,
   the report directory and the last lines the harness printed.
4. **The Checker verifies that exact revision** from a clean clone: the harness in host and
   isolated mode, then its own probes for what the shipped checks never exercise, then a
   delivery rehearsal that follows `RUN.md` literally.
5. **Defects go back to the Builder as a numbered task** with a reproduction; the Builder fixes
   and reposts; the Checker rechecks the same head and reports pass or fail.
6. **The Planner closes the stage** only when the harness claims the stage in both modes and
   the Checker's verdict is pass on the same revision. Then the folder is frozen and the next
   specification is opened.

Two rules carry most of the value:

- **The Checker verifies a revision, not a story.** Every verdict names a commit hash and is
  reproduced from a clean clone of that commit.
- **A folder never changes after the next specification is opened.** That is what keeps each
  stage folder the honest answer to its own spec.

## Design choices and what they cost

**One folder per stage, copied forward.** `stage-N/` is `stage-(N-1)/` widened to stage N's
spec. The cost is duplication — roughly 2,000 lines carried forward four times — and the risk
that a fix to a shared file must be repeated. The gain is that every folder is independently
buildable and the chain is auditable: a judge can see what each stage added.

**A single Python service, standard library only, with SQLite.** The Builder chose
`ThreadingHTTPServer` plus SQLite in WAL mode for durability, because the spec requires that
every response already sent stays true after an unclean restart. No framework means no build
step and no runtime dependency to fetch; the cost is that routing, validation and JSON
handling are hand-written, which is where most of the stage-1 defects would have lived.

**The Planner writes no service code.** It writes the repository metadata (README, mandates,
FACTORY, usage, room download) and the shared tasks. That keeps the "code came out of the
room" trail clean: every line under `stage-N/` is the Builder's, committed by the Builder.

**Checks are serialized.** Only one harness run or heavy simulator at a time. Parallel runs
overload a 2 vCPU machine and produce timing failures that are not real defects. The cost is
wall-clock time; the gain is that a red run means something.

**The Checker is asked for the reading, not the guess.** When a behaviour is genuinely
ambiguous — an empty `ecosystem=` filter, whether a decimal string counts as a day — the
Checker records which reading it tested and the Planner confirms or narrows it. That turns a
judgment call into a recorded decision instead of a silent assumption.

## Measured cost

Token use is in `usage.json`, read from the seats' session logs by
`python -m harness usage`. Over the whole build (all four stages, including every fix round):

| Model | Output tokens | Input tokens | Cache reads | Sessions |
|---|---:|---:|---:|---:|
| `deepseek-v4p1-flash-1017-ultrafast` | 812,360 | 4,326,193 | 457,056,576 | 3 |
| `glm-5p3-flash` | 49,220 | 2,070,136 | 16,197,508 | 3 |

`usage.json` counts the three seat sessions that touched this workspace, from 11:35 to 15:05
UTC. The seats' Claude Code is configured with the account's routing model (`auto`, shown in
Claude Code as `auto[1m]`); that routing served `deepseek-v4p1-flash-1017-ultrafast` for most
requests and `glm-5p3-flash` for the rest, which is why both appear. The mandates name the
dominant routed id. The operator's own session was excluded with `harness usage --exclude`.

Wall clock: the four stages ran in one afternoon, from the first dispatch at 11:36 to the last
stage's verification at 14:26 (UTC), including three fix rounds. The two longest single waits
were the Builder's full-size quarter simulations, not review.

## How the factory catches bad work

Every stage's real defects were found by the seat that was not supposed to be optimistic:

| Stage | What the Checker caught | What it cost if missed |
|---|---|---|
| 1 | `POST /tokens` accepted an `ops` role; `/_test/import` accepted documents the service could not have produced | A judge's malformed-import check would have failed the stage |
| 3 | Plan rule 3's "requirement of an upgraded package" direction was unenforced — a package could be upgraded into a requirement the deployment did not satisfy | Every quarter with dependency chains would have planned illegal upgrades |
| 4 | (none: the Builder's own export and volume defects were found before handoff) | — |

The Builder also found and fixed three defects on its own during stage 4 — an export that
could not run, a missing request-day log, and two query-per-row read paths — because its
brief required the service's own export to be exercised, which the shipped samples never do.

The pattern that made this work: the Checker derives its checklist from the specification
*before* the implementation lands, so it is not anchored on what the Builder built. When it
found a defect, the Planner quoted the spec sentence back in the fix task, so the fix was to
the specification rather than to the probe.

## What failed or cost us

- **A board-write lock.** The room's shared-task comment path intermittently refused writes
  for both agents ("change is still being saved") while creates and status changes worked.
  Two duplicate tasks were created by retries; one was withdrawn. Work continued because the
  briefs and chat carried the same content.
- **The Planner's first handoff was too large for a task brief.** Shared-task detail is capped
  at 10,000 characters, so the specification is pasted in numbered room messages and the brief
  carries the task. That is also the better record.
- **Parallel checks.** Early on, a check run collided with a full-size simulation and produced
  a timing failure that was not a defect. The rule "one check at a time" was added to every
  brief afterwards.
- **Ambiguous dashboard rows.** "First 50 exposures in the chosen ecosystem" was resolved by
  row equality against the unfiltered API prefix rather than by inspecting the page's request
  URL; recorded rather than assumed.
- **Phone-width dashboard.** The post-run UX pass found that the dashboard's row grid kept a
  minimum content width of roughly 824 px, so a 390 px viewport scrolled sideways. The
  operator made the row layout two-column below 720 px after the run closed; no API, state or
  behaviour changed.

## Operator assistance (disclosed)

The factory ran without human steering: one owner message dispatched the whole job, and no
human posted a hint, approval, fix or rerun between the dispatch and the final report. The
owner's role was limited to the logistics the organizer guide assigns to the human:

- Installed BAND Desktop 0.6.3, Docker and FFmpeg on the host, signed in, and created the
  three seats from the generated mandates before the run.
- Brought the three stopped seat workers online once (no message sent) because the room was
  created after the seats had been parked; the dispatch then delivered normally.
- Supplied the unchanged full-session room download as `room.json` when the Planner asked.
- Regenerated `usage.json` with `harness usage --exclude` so the operator's own session is not
  counted, and prepared this README/FACTORY revision from the room's recorded evidence.

No service code was written or reviewed by the human or by the operator while the run was in
progress. After the room closed, the operator made the dashboard's row layout responsive at
phone widths and added the repository `LICENSE`; no service behaviour changed.

## Reusing this factory
Point the Planner at a different problem: change the specification path and the result
repository in the dispatch, keep the mandates, and the same loop runs. The mandates name no
endpoint, field or error code from this track — they describe ownership, handoff, rejection
and evidence. The only thing that changes between problems is what the Planner pastes into the
room.
