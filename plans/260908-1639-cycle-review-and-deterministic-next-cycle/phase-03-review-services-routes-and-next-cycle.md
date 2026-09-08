---
title: "Phase 3: Review services, routes and next cycle"
status: in-progress
---

# Phase 3: Review services, routes and next cycle

## Overview

The IO around phase 2: read a cycle's evidence, compute and persist the review
and its actions, expose it, build the deterministic draft as a draft cycle, and
let the existing activation complete the old cycle and start the new one in one
transaction.

## Requirements

- `src/server/repositories/reviews.ts`: `findReview(userId, cycleId)`,
  `upsertReview(tx, ...)` (replace metrics and actions wholesale),
  `findReviewEvidence(userId, cycleId)` assembling phase 2's metric inputs
  (cycle + days + planned exercises with targets, completed and abandoned
  sessions with logs and sets via the same joins `findExerciseHistory` uses,
  check-ins in the window, record count in the window),
  `latestSessionCompletionAfter(cycleId, computedAt)` for staleness.
- `src/server/services/cycle-review.ts`:
  - `reviewEligibility(userId, cycleId, now)`: `archived` for archived cycles;
    `open` while `localDate(now, tz) <= endsOn` (tz from the profile via
    `resolveTimeZone`); `ended` when closed with no review; `reviewed` with
    `stale` when a session in the cycle completed after `computedAt`.
  - `computeCycleReview(userId, cycleId, now)`: refuses `open` and `archived`
    (`{ ok: false, reason }`); in one transaction: if the cycle is `active` and
    ended, `captureCycleRevision`, set `status = "completed"`,
    `advanceCycleRevision` (the same pair `approveReplacementWithin` uses);
    compute metrics and actions through phase 2; persist; return the view.
    Idempotent: recomputing replaces the rows and keeps the review id.
  - `readCycleReview(userId, cycleId)`: the view with `stale`.
- `src/server/services/deterministic-plan.ts`:
  `createDeterministicNextCycle(userId, cycleId, now)`: requires a review that
  is not stale; returns the existing draft cycle when one with
  `previousCycleId = cycleId` and status `draft` exists; else builds the
  payload with phase 2's `buildDeterministicDraft` (startsOn = the later of
  the day after `endsOn` and today in the user's tz), validates it the way
  `first-cycle-generation` validates drafts, `insertDraft` with `aiRunId:
null`, `cycleReviewId`, then `createCycle` with `source: "deterministic"`,
  `planDraftId`, `previousCycleId`. Refuses when another draft or an active
  cycle other than the reviewed one exists (`{ ok: false, reason }`).
- Activation: extend `activateDraftCycle` (or wrap it in a new
  `activateNextCycle` used by the activate route when the draft has a
  `previousCycleId`) so that, in the same transaction, a previous cycle still
  `active` whose window has closed is completed (capture, status, advance)
  before the draft goes live; a previous cycle whose window is still open
  refuses with `already_active`. The one-active-per-user index remains the
  final guard.
- Routes (`src/app/api/cycles/[cycleId]/review/route.ts`,
  `.../review/deterministic-plan/route.ts`), `requireApiUser`, `force-dynamic`:
  - `GET review` → `{ eligibility, review: CycleReviewView | null }`.
  - `POST review` → computes/refreshes → `{ review }`; 409 with the reason for
    `open`/`archived`; 404 unknown cycle.
  - `POST deterministic-plan` → `{ cycleId, existing }`; 409 with reason.
- Client: `src/lib/reviews/review-client.ts` (`fetchJson`, parse with the
  contract schemas) and `reviewKeys` in `src/lib/query/keys.ts`.
- Tests (integration, one file `tests/integration/cycle-review.test.ts`
  plus `deterministic-next-cycle.test.ts`): seed a plan with
  `tests/fixtures/workout-plan.ts`, back-date `starts_on`/`ends_on` by
  updating the row, log sessions through the ops appliers, then: eligibility
  transitions; compute completes the cycle and persists rows matching phase
  2's numbers; a later recovered session flips `stale` and recompute updates;
  archived cycle refused; deterministic draft created once, structure
  preserved, targets moved; activating it completes the old cycle and
  activates the new one; activating while the window is open refuses; route
  tests for the three endpoints' status codes.

## Implementation Steps

1. Read `plan-replacement.ts`, `cycle-activation.ts`, `first-cycle-generation.ts`,
   `cycle-editor.ts` (`createCycle`), `cycle-revisions.ts`, `sessions.ts`
   (`findExerciseHistory`), `plan-control-context.ts` (timezone), and the
   phase 2 modules.
2. Repository, then services, then routes, then client; tests alongside.
3. `pnpm typecheck`, `pnpm lint`, unit; integration only for the new files
   and `cycle-revision-provenance`, `plan-replacement`, `first-cycle-generation`
   (activation changed).

## Todo

- [ ] Evidence reader, review upsert and staleness query.
- [ ] Eligibility, compute (completes an ended active cycle), read.
- [ ] Deterministic next cycle as a draft cycle with provenance.
- [ ] Activation completes the ended previous cycle in the same transaction.
- [ ] Routes, client and query keys; integration and route tests.

## Success Criteria

- The full loop runs in integration with `ENABLE_AI=false`: ended cycle →
  review → draft → activate → old completed, new active, one transaction.
- Recompute is idempotent; stale detection works; archived cycles refused.
