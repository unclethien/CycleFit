---
title: "Phase 2: Reset and same-week plan controls"
status: in-progress
---

# Phase 2: Reset and same-week plan controls

## Context

Deterministic, online-only and usable without AI. Depends on
[contracts](./phase-01-start.md). Estimate: 3–4 days, subject to the recovery gate.

## Reset / restart planning

- Owned current plan with **no session ever started in that cycle**. Active,
  completed and abandoned sessions count, even with zero sets. Existing draft-only
  regeneration remains distinct.
- Confirmation preserves profile, availability, equipment, preferences and history.
  Never hard-delete the old cycle, prescriptions or logs.
- Confirm reset intent → replacement planning/review. Keep the old plan available
  while preparing replacement. Only explicitly approving a validated replacement
  transaction archives the untouched old plan and activates the new plan.
  Cancel, timeout or invalid generation leaves the old plan usable.
- Recheck eligibility at intent creation and replacement approval. If the old plan
  starts meanwhile, refuse replacement, retaining both history and unapproved draft.
- Reuse planning inputs/validators/template fallback through explicit replacement mode.
  Do not remove the first-cycle endpoint's `already_active` protection.

## Take rest today

- Plan week = cycle offsets **0–6 or 7–13**, not a rolling search.
  Today uses profile timezone. Cycle start/end dates stay unchanged.
- Find the nearest future rest day in today's block. Rotate that day record to
  today and move intervening workouts forward one date, preserving order, IDs,
  groups, exercises and targets.
- Example: Mon Push / Tue Pull / Wed Rest / Thu Legs →
  Mon Rest / Tue Push / Wed Pull / Thu Legs.
- Preview exact dates and consecutive workouts, including neighbors across the
  block boundary. No automatic load/progression changes.
- Reject past targets, already-rest today, absent future rest, or any affected
  started/completed/abandoned workout.
- Show all new unavailable dates. Require explicit per-request confirmation for
  one-off availability exceptions; do not rewrite recurring preferences.
  Hard safety constraints cannot be overridden by this confirmation.
- No silent next-week move, dropped workout or extended cycle.

## Owners and planned files

Existing: `src/server/db/schema/workouts.ts`,
`src/server/repositories/{cycle-editor,sessions,plan-drafts}.ts`,
`src/server/services/{first-cycle-generation,cycle-activation,workout-snapshot}.ts`,
`src/lib/cycles/{plan-input,generate,labels}.ts`,
`src/lib/offline/{queue,sync-engine}.ts`, `src/lib/workouts/operations.ts`.

Proposed: `src/domain/planning/rotate-rest-day.ts`,
`src/server/services/{plan-controls,plan-replacement}.ts`,
`src/app/api/cycles/[cycleId]/changes/{preview,apply}/route.ts`, focused tests.

## Concurrency and late-device recovery

- Drain this device's pending cycle operations online before controls. Disable
  while sending, failed or unresolved local operations exist; recheck before apply.
- Server locks the same cycle row as session start, validates fresh revision,
  profile and session state, then atomically applies and records idempotent result.
- Preserve the consistent read boundary now implemented by `getWorkoutSnapshot`:
  cycle metadata/revision, day/group/prescription tree and related workout reads
  share one read-only repeatable-read transaction. The
  [concurrency tests](../../tests/integration/workout-snapshot-consistency.test.ts)
  hold this invariant against rotation, replacement and changed prescriptions.
  Future snapshot readers must use the same handle; do not hold it over model calls.
- Start admission under that lock has explicit branches:
  - Supplied revision/date matches authoritative current plan: ordinary validation.
  - Supplied stale/unknown revision or mismatched original date: recovery conflict;
    do not relabel it with current values, even when all workout IDs still match.
  - Legacy missing revision/date on an unchanged active-plan baseline: preserve
    existing admission checks. The baseline is the first active snapshot revision
    (0 for migrated active cycles); draft edits and activation may have advanced
    the counter before any active snapshot existed. They are not active-plan
    mutations. After a recorded active-plan change: recovery conflict. Never infer
    provenance from the client's clock or use `revision > 0` alone as the test.
  - An ad-hoc start retains existing semantics; a planned start may not bypass
    recovery by converting itself to ad-hoc or omitting its original cycle/day IDs.
    Accepted ledger replays return the original result before reconsidering revisions.
- Another offline device is unknowable. Stale operations must not disappear or be
  silently assigned to replacement workouts. Retain original IDs and every set,
  presenting an explicit sync conflict.
- Before release, implement owner-confirmed recovery of that session and its sets
  against preserved original prescriptions/history without altering replacement.
  Handle active-session uniqueness explicitly; never auto-finish another session.
  Until resolved, preserve queued data and provide a visible recovery action.
- Prove old prescriptions survive edits through immutable change snapshots or
  archived cycles; retaining only the operation payload is insufficient.
- Recovery is an authenticated online action bound to the failed operation ID and
  payload hash, original owned cycle/day and immutable revision snapshot. Validate
  original IDs/shape against that snapshot, create the original session tree once,
  then let dependent operations drain unchanged through the existing ledger.
  Do not rewrite completed data or move recovered work onto the replacement plan.
  Missing/ambiguous provenance requires explicit original-schedule selection from
  preserved candidates; no match stays visibly unresolved with queued data retained.
  Active-session conflict waits until the user resolves that session normally.
- Recovery must not double-count a rotated workout: a recovered session retains
  original scheduled date/revision and workout identity. Once finished, the same
  workout identity at its moved date is shown completed, not offered as a second
  planned workout. Reset archives remain separate from the replacement cycle.
- Guarantee: refuse known starts, preserve and reconcile unknown late starts.
  Do not advertise a global ban on starts from disconnected devices.

## Steps

1. Pure rotation/eligibility tests first; reuse timezone date helpers.
2. Shared preview/apply service computes canonical server diff; stale state returns
   a refreshable conflict. Reject client-supplied forged mappings/approval context.
3. Preserve unique cycle/day-offset constraint: use a transaction-local disjoint
   temporary offset range then final 0–13 mapping. Verify checks/triggers permit
   it at execution; never commit temporary offsets.
4. Explicit replacement generation outside locks; atomic archive/activate approval
   with fresh profile, eligibility and provenance validation.
5. Implement/test late-device recovery before enabling either control.
6. Refresh snapshot, Today and Plan after apply; invalidate other open proposals.

## Validation checklist

- [x] Every week position, both weeks, 2–7 workouts, absent/nearest rest and timezone/DST tested.
- [x] Identity/order/count/bounds invariants and full consecutive-day preview tested.
- [x] Reset failure/cancel/start-race leaves old plan usable.
- [x] Availability exceptions, ownership, stale profile, replay/body mismatch tested.
- [x] DB unique-offset and injected-failure rollback tests pass.
- [ ] Simultaneous reset/skip/edit/start and abandoned zero-set session tests pass.
- [x] Concurrent snapshot reads return a consistent revision, schedule and complete prescription tree.
- [x] Two-device late-start/set recovery retains all data and original prescription.
- [x] Pre-upgrade queued start after rotation conflicts despite matching IDs/targets.
- [x] Legacy start on unchanged cycle still works; stale version/date never upgraded silently.
- [x] Recovery approval/replay/dependent sets are idempotent; no duplicate moved workout.

## Risk and rollback

Recovery is a release blocker, not a best-effort promise. Disable control endpoints
and UI on rollback, preserve records/archives and keep recovery available.
Never reverse already logged history or discard operations to make checks pass.

## Read-only checkpoint — 2026-09-07

Implemented the pure nearest same-week rest rotation, current-plan reset/start
eligibility and authenticated read-only preview endpoint, plus consistent workout
snapshot reads. The server derives date mappings, availability warnings and
context/revision evidence; it creates no intent record and applies no plan change.
The current implementation is uncommitted after foundation commits `aee063f` and
`227abfd`; no deployment or migration is part of this checkpoint.

Evidence: 42 pure rotation tests cover both weeks/positions, 2–7 workouts, IDs/order,
unavailable dates and cross-boundary consecutive runs. The controller reports
1,705 unit/DOM and 619 integration tests passed (2,324 total). A subsequent
94-test affected-suite rerun passed after query serialization with no PostgreSQL
warnings. See the [checkpoint report](../reports/pm-260907-plan-previews.md)
for final counts and the [review](../reports/code-reviewer-260907-plan-previews.md)
for the resolved malformed-UUID expectation mismatch and remaining boundaries.

Source follow-up confirms snapshot and prescription queries now run sequentially
on their shared transaction connection; this avoids the concurrent-client warning
without weakening the repeatable-read invariant. Before replacement approval,
bind all planner-relevant preferences, including effort scale, novelty and onboarding
state, rather than treating the preview's narrower context hash as full authorization.

Checkpoint lint/typecheck and webpack/Serwist production build passed. The prior
default Turbopack port-binding limitation was not retested; no default `pnpm build`,
browser or phone success is claimed. Remaining work is pending within the accepted
phase scope, not removed from it.

This is partial evidence for the rotation/eligibility and snapshot-read criteria.
At that checkpoint, apply/replacement, idempotent approval, active-plan baseline
admission, late-device recovery and user-facing controls were still pending. No entire phase is checked: the
live CLI only offers all-checkbox checking, and its legacy Pending labels do not
reflect partial evidence. The overall plan remains in progress.

## Recovery checkpoint — 2026-09-07

The [recovery service and UI](../reports/pm-260907-workout-recovery.md) now support
explicit original-schedule selection, signed approval and retry of the unchanged
queued group. Ordinary admission recognizes the first-active baseline; recovery
retains original session/set identities and prescriptions. Completed recovered
identity is visible at its moved date rather than offered as a second workout.
The [independent review](../reports/code-reviewer-260907-workout-recovery.md)
records the sheet-dismissal race correction and database-trigger label correction.

This supplies partial evidence for legacy admission, idempotent recovery and
dependent-set preservation, not complete phase acceptance. Old immutable snapshots
without canonical metadata, missing/incompatible original identities and current
completed cycles remain unresolved. Reset/rotation apply, replacement workflow,
approval races and their UI remain pending. No existing queue or historical
snapshot is rewritten to bypass those gates.

The full integration suite is now green at 38 files / 654 tests, alongside 133 files
/ 1,734 unit and DOM tests, a clean lint and a clean typecheck. The seven earlier
knowledge failures were traced to a test fixture that stamped its review timestamp
from the test process while the database compares that column against its own clock;
the fixture now takes the timestamp from the database and the future-dated guard
itself is unchanged and still asserted. No browser, phone, deployment or default
Turbopack build success is claimed.

No migration or metadata backfill is needed for the optional snapshot JSON evidence;
no production database write or deployment occurred. Changes remain uncommitted
after the foundation commits. Final verification is recorded in the linked report.
CLI status/check handling remains unchanged: partial evidence cannot safely use the
all-checkbox operation, and legacy Pending table/frontmatter labels are not manually
rewritten. All four phase files were swept; later conversation/interface acceptance
still depends on the unfinished control workflow.

## Rest-day apply checkpoint — 2026-09-07

Rotation now applies. The approval names a request already recorded as intent by
`recordPlanChangeRequest`; nothing a client sends describes the change itself.
Under the cycle's row lock the server reloads state, recomputes the canonical
rotation and refuses when the context fingerprint no longer matches the one the
user approved, marking that request stale rather than applying a plan the user
never saw. A replay reads the stored result instead of rotating twice, and an
unacknowledged availability exception leaves the request answerable.

Preview and apply share one context loader, `plan-control-context.ts`, because a
fingerprint derived two ways would never match under the lock. The loader binds
the planner-relevant profile fields, not the narrower preview context, which
closes the follow-up recorded at the read-only checkpoint.

Day offsets are rewritten in two passes through a parking range, since
`workout_days_cycle_day_offset_key` is checked per row rather than at commit.
The prior revision is snapshotted before the rewrite and the revision advances
after it, so the schedule a user started from stays readable.

Evidence: 13 new integration tests covering the rotation itself, revision and
snapshot capture, replay, context change, stale revision, a started workout in
the affected run, the availability gate, forged approvals, cross-owner and
mis-addressed cycles, the route, the unique-offset constraint that makes the
two-pass rewrite load-bearing, and an injected mid-apply failure that leaves no
parked offset behind. Full integration passed 39 files / 667 tests; unit and DOM
passed 133 files / 1,734 tests; lint and typecheck clean. No migration was
needed: `plan_change_requests` already exists from migration 0015.

Reset and replacement approval remain unimplemented, so the reset control stays
gated. No user-facing rotation control is wired yet, and the client-side gate
that must drain pending cycle operations before offering a control is still
pending. No deployment, browser, phone or live model verification.

## Reset and replacement checkpoint — 2026-09-07

Reset now runs end to end on the server. Three requests, each idempotent: record
the intent (`POST /api/cycles/{cycleId}/changes`), plan the replacement
(`POST …/changes/replacement`), approve (`POST …/changes/apply`); a fourth,
`POST …/changes/cancel`, withdraws a pending request and discards its draft.
Only approval touches the live plan. Under the cycle's row lock the server
reloads state, refuses if any session exists on the cycle — active, completed or
abandoned with zero sets — or if the context fingerprint moved, then snapshots
the old cycle, archives it, advances its revision, links the replacement through
`previous_cycle_id` and activates it with the same validity checks a first cycle
gets. A replacement that fails those checks throws inside the transaction, so the
archive rolls back with it and the request stays pending and answerable.

The apply route dispatches on the recorded request's `kind`; the caller never
chooses what runs. Resolution of an approval — mis-addressed cycle, hash or
revision mismatch, replay of an applied row — is shared by rotation and reset in
`plan-change-approval.ts`. Generation reuses `generateFirstCycle` with an explicit
`replacement` option that only this workflow sets; activation's core was split into
`activateDraftCycle` so it can run inside the approving transaction. No schema
change: `plan_change_requests.draft_id` already existed to bind a draft to intent.

Evidence: 18 new integration tests in `plan-replacement.test.ts` — the drafted
replacement leaves the current plan live and binds to the request; the waiting
draft is reused unless regeneration is asked for; a started workout refuses both
generation and approval; approval archives and activates in one step with the old
revision snapshotted; replay; approval with no replacement; a workout started
after the intent, an abandoned zero-set session, a profile change and a plan
revision each refuse and close the request; a damaged replacement rolls the
archive back; a concurrent approval and session start let exactly one win; a
forged fingerprint; cancel discards the draft and marks it rejected; applied
requests cannot be cancelled; the four routes including mis-addressed, replay and
conflict responses. The rotation suite gained the matching rotation-versus-start
race (14 tests). Full integration passed 40 files / 685 tests; unit and DOM
133 files / 1,734; lint and typecheck clean. Both race tests ran three further
times without a failure.

Checklist item 6 stays open: reset↔start, skip↔start and the abandoned zero-set
session are covered, but simultaneous `edit` is not — edit application belongs
to the phase 3 proposal workflow and has no writer yet.

Still pending in this phase: the Today "Take rest today" and Plan "Reset plan"
controls, the client-side gate that drains pending cycle operations before a
control is offered, snapshot/Today/Plan refresh and proposal invalidation after
an apply (step 6). Both controls stay disabled in the UI until then. No
deployment, browser, phone or live model verification; the production bundle was
not rerun.

## Controls checkpoint — 2026-09-07

Step 6 is in place. **Take rest today** sits under the Start button on the Today
card (`rest-today-control.tsx`) and **Reset plan** on an active cycle's page
(`reset-plan-control.tsx`, mounted by the page inside the sync provider so it
can read the queue). Both go through one client module,
`src/lib/cycles/plan-change-client.ts`, which parses every response and owns the
drain gate: a control is closed while the engine reports any queued row, an
unreachable network, an uninitialized queue or a pending re-login, with the
reason shown in words. Each control re-reads the engine's state immediately
before recording and approving, so a set logged during the review stops the
change. The request id is minted once per review and reused, so a retried
approval replays rather than records twice.

After an apply the live snapshot query and the cycle queries are invalidated and
the route refreshed; reset navigates to the replacement. On the server, a
successful apply now marks the cycle's other pending requests stale
(`markOthersStale`), closing proposals reviewed against the plan that no longer
exists rather than waiting for each to fail its revision check.

`EditableCycle` gained `revision` so the Plan page can name what a preview must
match. No schema change.

Evidence: 6 DOM tests for the rest control (hidden without a revision, closed
while syncing, preview → record → approve naming one request, acknowledgement
required for an availability exception, stop before recording when the queue
filled during review, a refusal shown and the stale review dropped); 5 for the
reset control (closed while syncing, preview → draft → approve with navigation,
keep cancels the recorded request, plan-again only with a model, a refusal
leaves the user on the failed step); 6 unit cases for the gate; 1 integration
test for eager staleness. Full integration 40 files / 687 tests; unit and DOM
136 files / 1,751; lint and typecheck clean.

Not done: the production bundle was not rerun (the shell hook refuses the
command), and no browser, phone or live model verification. Phase 4 still owns
the coach-named copy, the "why no rest is eligible" explanation and the
acceptance pass; today a refused preview shows the server's message.
