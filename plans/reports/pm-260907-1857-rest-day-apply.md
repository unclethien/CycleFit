# Rest-day apply checkpoint — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

Two things closed in this session. The integration gate that blocked any honest
green claim is resolved and diagnosed, and rest-day rotation now applies under
the cycle lock with idempotency, staleness and rollback proven.

Reset, replacement approval and every user-facing control remain unimplemented
and gated. Changes stay uncommitted after foundation commits `aee063f` and
`227abfd`; nothing was deployed.

## The integration blocker was a test fixture

The seven `training-knowledge` failures were not a recovery or plan-control
regression. The test-only approval helper stamped its review timestamp from the
test process, while both the approval guard and the retrieval filter compare
that column against the database clock. A host clock even milliseconds ahead of
the container therefore made a just-now attestation read as future-dated, which
refused the approval and also hid cards that were already approved — hence seven
failures rather than only the one asserting the guard.

The fixture now takes its timestamp from the database. The guard is unchanged and
the same test still asserts that a review one day ahead is rejected. Confirmed by
deliberately stamping the fixture two seconds ahead, which reproduced exactly
seven failures with the identical message, then green after the fix. Production
never had this fragility: it records a reviewer's own attested past timestamp.

## Rest-day apply

Approval names a request already recorded as intent. Under the cycle's row lock
the server reloads state, recomputes the canonical rotation and compares the
context fingerprint against the one the user approved, marking the request stale
instead of applying a plan the user never saw. Replay returns the stored result.
An unacknowledged availability exception leaves the request pending and answerable.

Preview and apply share one context loader, so the fingerprint cannot diverge
between the two paths. That loader binds the planner-relevant profile fields
rather than the preview's narrower context, closing the follow-up recorded at the
read-only checkpoint.

Day offsets are rewritten in two passes through a parking range, because
`workout_days_cycle_day_offset_key` is checked per row, not at commit. The prior
revision is snapshotted before the rewrite and advanced after it.

No migration was required: `plan_change_requests` already exists from migration
0015 and `recordPlanChangeRequest` already recorded intent with replay detection.
An initial duplicate table was written and removed before any migration ran; both
databases were backed up first and neither schema changed.

## Verification

| Gate                     | Evidence                                    |
| ------------------------ | ------------------------------------------- |
| Full integration         | 39 files / 667 tests passed                 |
| New apply tests          | 13 integration tests passed; included above |
| Unit and DOM             | 133 files / 1,734 tests passed              |
| Lint                     | Clean                                       |
| Typecheck                | Clean                                       |
| Production build         | Not rerun in this session                   |
| Browser/phone/deployment | Not performed or claimed                    |

New coverage: the rotation itself, revision and snapshot capture, replay, context
change, stale revision, a started workout in the affected run, the availability
gate, forged approvals, cross-owner and mis-addressed cycles, the route, the
unique-offset constraint that makes the two-pass rewrite load-bearing, and an
injected mid-apply failure proving no parked offset survives a rollback.

## Remaining gates

Reset intent, replacement generation and atomic archive/activate approval are
untouched, so the reset control stays disabled. No rotation control is wired into
Today or Plan, and the client-side gate that must drain pending cycle operations
before offering a control is still pending, as is proposal invalidation after an
apply.

Recovery limitations are unchanged: metadata-free historical snapshots, missing
or incompatible original identities and completed current cycles stay unresolved
by design, because relabelling them with today's catalog would change what past
workouts meant.

The production build was not rerun after these changes, and the earlier default
Turbopack worker-bind limitation remains untested.

## Unresolved questions

- Should the rotation control be wired into Today before reset and replacement
  land, or should both controls appear together once replacement approval works?
