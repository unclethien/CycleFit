---
title: "Phase 2: Reset and same-week plan controls"
status: pending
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
- Before enabling an active-plan writer, make `buildTodayPlan` read the owned
  cycle metadata/revision and complete day/group/prescription tree from one
  consistent database view (for example a repeatable-read transaction or one
  suitable owned read/lock boundary). Today these are separate repository queries.
  Prove a concurrent reset/rotation/edit cannot return an old revision with a new
  tree or mixed schedule/prescriptions. Do not hold this read boundary over model calls.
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

- [ ] Every week position, both weeks, 2–7 workouts, absent/nearest rest and timezone/DST tested.
- [ ] Identity/order/count/bounds invariants and full consecutive-day preview tested.
- [ ] Reset failure/cancel/start-race leaves old plan usable.
- [ ] Availability exceptions, ownership, stale profile, replay/body mismatch tested.
- [ ] DB unique-offset and injected-failure rollback tests pass.
- [ ] Simultaneous reset/skip/edit/start and abandoned zero-set session tests pass.
- [ ] Concurrent snapshot reads return a consistent revision, schedule and complete prescription tree.
- [ ] Two-device late-start/set recovery retains all data and original prescription.
- [ ] Pre-upgrade queued start after rotation conflicts despite matching IDs/targets.
- [ ] Legacy start on unchanged cycle still works; stale version/date never upgraded silently.
- [ ] Recovery approval/replay/dependent sets are idempotent; no duplicate moved workout.

## Risk and rollback

Recovery is a release blocker, not a best-effort promise. Disable control endpoints
and UI on rollback, preserve records/archives and keep recovery available.
Never reverse already logged history or discard operations to make checks pass.
