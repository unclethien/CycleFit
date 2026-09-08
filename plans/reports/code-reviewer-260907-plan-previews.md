# Plan previews and consistent snapshots review

Date: 2026-09-07. Scope: first checkpoint of
[plan controls](../260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md).
Read-only review of the pure rest-day rotation, server preview service/route,
preview contract, snapshot transaction propagation and focused tests. No source
or database changes made by this reviewer.

## Verdict and findings

No blocking defect found in the current read-only checkpoint. Active application,
replacement approval, late-device recovery and UI are deliberately unimplemented;
this review does not authorize enabling them or mark the whole package complete.

A test/contract mismatch found during review is resolved: malformed cycle UUIDs
return `not_found`/404 before PostgreSQL is queried, and the new route/rate-limit
tests now expect 404. Valid but foreign and missing IDs still receive identical
not-found responses. No existing endpoint contract was changed.

## Verified against source

- `src/domain/planning/rotate-rest-day.ts` validates the complete 14-day identity/
  offset set, sorts a copy and finds the nearest later rest within offsets 0–6 or
  7–13. It moves that rest to today and every intervening workout one date forward.
  The mapping preserves IDs and workout order and does not modify its input or
  touch groups, prescriptions or targets. Calendar-only arithmetic handles date
  and DST boundaries. Consecutive runs inspect the entire rotated cycle, so a run
  spanning the week boundary is retained in the preview.
- `src/server/services/plan-controls.ts` reads owned active cycles and the expected
  revision, derives today from profile timezone and rejects caller-supplied dates
  other than today. Reset rejects any session in the cycle, including abandoned
  or completed zero-log sessions. Skip rejects all affected started day IDs while
  allowing starts outside the moved range. Recurring availability remains unchanged;
  the response identifies moved workouts needing an availability exception.
- The service computes its hash from ordered server-owned plan/session/profile/
  equipment/restriction inputs. Its transaction is repeatable-read and read-only;
  it does not create intent rows or revise/archive plans. A preview may become stale
  after the read: the later application gate must recheck eligibility and context.
- The preview route authenticates, enforces the existing rate policy, validates a
  strict bounded body and uses no-store responses. Forged owner, mappings, context
  hashes and approval fields are not accepted. `previewOnly`, `keepsCurrentPlan`
  and `requiresReplacementApproval` accurately describe the provided capability.
- `getWorkoutSnapshot` owns one read-only repeatable-read transaction. Its profile,
  bodyweight, cycle/revision, day, group, prescription, session/log, history,
  progression-config/facts and exercise-name/substitution reads use that same
  handle. The raw substitution query also uses `tx.execute`. Added optional
  transaction parameters preserve old callers by defaulting to `db`; unchanged
  snapshot data shapes and legacy optional provenance are retained.
- Snapshot concurrency tests pause a real database read while a separate write
  commits a rotation, archive/replacement or prescription/history/profile change.
  They assert the paused read returns the complete prior snapshot and a subsequent
  read returns the new state. This tests the intended consistency boundary rather
  than merely asserting a transaction option.

## Verification

Fresh reviewer command:

```sh
pnpm exec vitest run --project unit tests/unit/rotate-rest-day.test.ts tests/unit/workout-snapshot-contract.test.ts
```

Result: 2 files, 58 tests passed at 17:13 local. `git diff --check` passed.
Integration tests were inspected but not run by this reviewer because the
controller/tester owns the live database slot. Full-suite/build results remain
controller evidence; no browser/device behavior is claimed.

## Remaining integration requirements

The current preview fingerprint includes the preferences used by this preview.
Before replacement approval consumes it as a planning-context guarantee, include
the remaining planner inputs (`effortScale`, `noveltyPreference`, `onboardedAt`) or
bind the separate full planning-context fingerprint. They are read by
`findPlannerProfile`/`loadPlanningContext` but absent from this preview's profile
projection. No present approval writer relies on that incomplete planning view.

The full package still needs locked apply/replacement validation, immutable change
audit/idempotency, active-plan baseline admission, retained-data recovery and its
UI. Those are explicitly deferred scope, not defects in the real read-only preview.

Status: DONE_WITH_CONCERNS

Summary: No blocking issue in the first checkpoint; the discovered test mismatch
was corrected during review. Remaining concerns are final integration evidence
and the planned approval/recovery boundaries above.

Unresolved questions: none.
