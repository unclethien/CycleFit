# Recovery checkpoint — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

Original-workout recovery is now available through the authenticated recovery
endpoint and the existing failed-operation sheet. It is separate from the still
unavailable reset/rest-swap application, replacement workflow and AI conversation.
Changes remain uncommitted after foundation commits `aee063f` and `227abfd`;
no deployment occurred.

The accepted [plan](../260907-1605-ai-coach-and-plan-controls/plan.md) remains in
progress. Recovery adds explicit original-schedule selection and signed approval
bound to the original operation/payload and immutable evidence. The original
ledger and queued group remain the authority for dependent sets. Optional
`completedSessionId` prevents offering a completed recovered workout again at its
moved date. See the [independent review](./code-reviewer-260907-workout-recovery.md)
for evidence and resolved sheet-dismissal/legacy-trigger defects.

## Verification

| Gate                           | Current evidence                                                       |
| ------------------------------ | ---------------------------------------------------------------------- |
| Full unit/DOM                  | 133 files / 1,734 tests passed                                         |
| New recovery tests             | 16 DOM + 13 contract tests passed; included above                      |
| Latest affected unit/DOM rerun | Seven files / 96 tests passed                                          |
| Focused recovery/drain DB      | Backend tester reports 34 passed                                       |
| Broader affected DB            | Backend tester reports nine files / 236 tests passed                   |
| Full integration               | 38 files / 654 tests passed                                            |
| Lint/typecheck                 | Controller reports full passes; reviewer typecheck/focused lint passed |
| Production build               | Fresh webpack + Serwist pass after latest UI changes                   |
| Default build                  | Turbopack not retested; prior worker-bind `EPERM` remains documented   |
| Browser/phone/deployment       | Not performed or claimed                                               |

The recovery label correction now has an additional pre-existing completed and
abandoned history preservation assertion in the full integration suite, which is
now green in full.

The seven earlier `training-knowledge` failures were a test-fixture defect, not a
recovery or plan-control regression. The test-only approval helper stamped the
review timestamp from this process, while both the approval guard and the
retrieval filter compare that column against the database clock. A host clock
even milliseconds ahead of the database therefore made a just-now attestation
read as future-dated, which both blocked approval and hid already-approved cards.
Stamping the fixture from the database clock removes the dependence on host/container
clock agreement. The guard itself was not weakened: the same test still asserts that
`now() + interval '1 day'` is rejected. Reproduced deliberately by stamping the
fixture two seconds ahead, which reproduced exactly seven failures with the same
`Knowledge review cannot be future-dated` message, then confirmed green after the fix.
Production is unaffected: it records a reviewer's own attested past timestamp rather
than a boundary-tight current time.
No new migration is required: historical canonical metadata is optional JSON
captured only in new immutable snapshots. There was no backfill, production DB
write or change to legacy immutable records.

## Documentation and full-plan sweep

Updated only the owning [offline contract](../../docs/OFFLINE_SYNC.md#original-plan-provenance),
[data model](../../docs/DATA_MODEL.md) and active plan execution detail. The docs
link to recovery/token/session owners instead of duplicating their implementations.

All four phase files were read and reconciled. Foundation validation remains
checked; recovery contributes partial evidence to plan-control acceptance.
Conversation and final interface journeys remain dependent on pending control work.
The live `ak plan status` derives one of four phases and seven of 42 criteria done.
CLI help still offers only all-checkbox checking; it cannot safely mark this
partial checkpoint complete or synchronize the legacy Pending table/frontmatter.
Those labels were not hand-edited. This is a documented tool-display limitation,
not an implementation blocker.

The prior provisional remaining estimate of 8–13 engineering days and unchanged
2026-10-15 dogfood target are not converted into a throughput forecast. Re-estimate
after the complete recovery/control release gate, not from this checkpoint's counts.

## Remaining gates

Metadata-free historical revisions remain unrecoverable: old snapshots must not
be relabelled using today's catalog. Missing/deleted/reparented original references,
incompatible exercise semantics and current completed cycles also remain unresolved.
Current active/archived cycles are the implemented eligible states. These are
prominent recovery limitations, not accepted removal of the remaining phase scope.

Finish reset/rest-swap apply and replacement approval with the original concurrency,
availability, idempotency and rollback gates before enabling their controls. No
planned start is converted to ad-hoc and no queue is rebuilt to bypass recovery.
The existing ledger stores accepted operations, so server eligibility does not
establish proof of a client's earlier failed response.
