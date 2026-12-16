# Release decisions

The public project handoff uses current public GitHub data. The private workspace acts on the signed-in operator’s accounts. Keep these audiences separate. Never publish private account data as evidence.

## Required evidence

| Area | Before an unrestricted release |
| --- | --- |
| Identity | Confirm trusted identity injection, denied cross-user reads, revoked connections and tenant boundaries in the hosted deployment. |
| Providers | Record actual authorized receipts for each enabled integration. Confirm billing and access controls with the operator. Disable unavailable destinations. |
| Recovery | Resolve uncertain writes with the provider. Preserve the receipt history. Define recovery for a provider-confirmed failure and intentional repeat requests. |
| Privacy | Agree on retention and deletion periods, backup protection, restore ownership and incident procedures. Avoid sensitive request logging. |
| Usability | Obtain independent feedback on a genuine work handoff, keyboard use, mobile use, time-zone selection and assistive technology. |
| Operations | Monitor errors and latency. Record rollback procedures and verify backups before major migration. |

## Review cycle

Follow the ECC planning and verification workflow. Identify a real user outcome, review the live evidence, prioritize the smallest safe change, inspect the diff, build and check syntax, then verify the published revision. Use authorized real work for acceptance. No simulated external results qualify. Record unresolved dependencies instead of claiming success from a build.

## Submission

Use current evidence only. Recheck the organizer’s eligibility, track, timing, team and submission requirements. Prepare a public handoff walkthrough that excludes private credentials and workspace data. Confirm that judges can reach the public source and project activity. Once ready, complete three more reviews of the same release for source and build, real workflows and safety, then materials and portal access. Submit once and retain the organizer’s receipt.


## Current build verification

- `npm test`: 138+ unit, integration, migration and compiled Worker tests.
- `npm run test:browser:all`: Cedar practice, connected follow-up with restart, and the full workspace workflow in Chromium; the workspace workflow also passes in Firefox.
- `npm run check:clean`: fresh temporary checkout build, syntax, loopback server and practice status.
- Live public GitHub read verified. Live private provider writes remain unverified because no user-authorized credentials were supplied. Complete live verification with dedicated test accounts before an unrestricted release.
