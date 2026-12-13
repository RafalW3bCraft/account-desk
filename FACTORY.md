# Account Desk · Dark Factory

**Pre-kickoff preparation, 13 December 2026.** The three seat instructions and local checks are ready to try. A judged solution, recording, room export and offline test results are still outstanding. The existing public handoff demo uses GitHub over the network. It is separate from the deliverable.

[Event and official job](https://starfieldlabs.ai/ai-hackathons/dark-factory-hackathon) · [BAND setup](https://docs.band.ai/band-desktop/install) · [Add agents](https://docs.band.ai/band-desktop/agents) · [Mandate tutorial](https://starfieldlabs.ai/ai-tutorials/write-agent-mandate-ai-hackathon-team)

## Prepare the workspace

Use a separate clean checkout on the machine that will run BAND Desktop. Keep private Account Desk connections, personal data, local databases and provider credentials outside the checkout and recordings. The checks use Node.js 22.13 or newer and have no package dependencies.

```sh
git clone --single-branch --branch hackathon/dark-factory-2026 https://github.com/RafalW3bCraft/account-desk.git account-desk-factory
cd account-desk-factory
node --test factory/preflight.test.mjs
node factory/preflight.mjs
node factory/preflight.mjs --host
```

The first two commands after changing directory test the checker and inspect the mandates. Review them manually for any domain detail a pattern could miss. The host check verifies the branch, calls `band doctor` and looks for a working Docker or Podman engine. It returns a nonzero exit status for a missing prerequisite. It cannot verify seats, recording or contest eligibility.

1. Install BAND Desktop and sign in. On Debian x86-64, install both official packages linked in the setup guide. Enable the installed coding runtime in Settings → Integrations. Confirm its model is available. Check `band doctor` locally.
2. Create three separate agents using Agents → New agent → Add instructions. Copy one file verbatim per seat. Give each the absolute path from `pwd` in the clean checkout. Limit writes to the Builder and the designated branch. Keep the evaluator isolated from private application data.
3. In a practice room, confirm that the Planner can mention the Builder, the Builder can hand a revision to the Checker, and the Checker can return a finding. Confirm all three identities can see the same revision. Test recording, playback and export with disposable material. Exclude notifications and unrelated windows.
4. Use a fresh room and clean working tree for the scored attempt. Keep the host powered and connected throughout. Start recording the BAND Desktop room before sending the official job. Keep the complete original footage outside Git.

## How the room works

| Seat | Receives | Hands off |
| --- | --- | --- |
| [Planner](mandates/planner.md) | Official job, then verification reports | An ordered set of acceptance checks and a bounded assignment |
| [Builder](mandates/builder.md) | Assignment or reproducible failure | A revision, commands, observed results and gaps |
| [Checker](mandates/checker.md) | Candidate revision | Reproduction for the Builder or independent evidence for the Planner |

At or after **14 December 2026, 17:00 UTC**, verify the final challenge, official test harness and scoring weights. Supply the official job to the room under the published rules. Keep all task detail out of the seat instructions. Do not inject hints, edit the candidate or redirect the seats during the attempt. Observe progress without steering. Keep practice runs distinct from the run that produces the submission.

The Planner tracks each stage, its dependencies, observed outcome and evidence. A failure returns to the Builder for a regression test, fix and clean recheck. The Checker repeats the complete required tests in each additional review below. Keep the candidate fixed and start the reviews over if the solution changes.

| Review | Evidence to retain |
| --- | --- |
| 1. Reproducibility | Clean checkout at the candidate SHA, documented base image, uncached build with outbound traffic disabled, offline startup, actual readiness probe, official stage results and exit status |
| 2. Usability and recovery | Real user workflows and failure recovery. Where a UI applies, include keyboard navigation, narrow and wide screens, loading, empty data, invalid inputs and retry. For a service, verify client-visible errors and state after retries. |
| 3. Judge rehearsal | Repeat from the public branch without BAND credentials, follow the recorded instructions, check every link, reconcile the export and video with the candidate and reproduce the claimed results. |

## Delivery checklist

Use **21 December 2026, 17:00 UTC** as the cutoff. Allow time for media processing. The project form and event-specific requirements both need checking at launch.

- Publish the exact branch and candidate SHA with clean build, startup and test commands. Verify a judge can get that branch without touching the default branch. If the form only accepts a repository root, include explicit checkout instructions in the description.
- Base revision `5b3545d88c1a125c6d3bfdf240fa57debbda6b0c` predates the event. Account Desk already included a public handoff, a private workspace and provider integrations. Document exactly what was reused, all runtimes and models, any AI assistance and applicable licenses. Verify MIT compatibility before submission.
- Retain the three actual mandates. Update this document with run details, a stage-by-stage results table, all three reviews and limitations. Include the authentic BAND Desktop room export after checking for sensitive information. Keep production data, personal messages and secrets out of all evidence.
- Record a walkthrough under five minutes featuring the actual room. Show the initial assignment, an observable handoff, independent checks and the working result. Include a recovery only if it occurred. Prepare an MP4 or WebM under 300 MB and a PDF deck under 50 MB.
- Verify title (80 characters), summary (280 characters), full description, technology selection and any new fields. Only submit after the three successful reviews, using a permitted method. Save the confirmation link and time.
