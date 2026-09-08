---
title: "Phase 3 report: review services, routes and the next cycle"
date: 2026-09-08
---

# Phase 3: review services, routes and the next cycle

## Files

Created:

- `src/server/repositories/reviews.ts` — `findReview`, `upsertReview(tx, …)`,
  `findReviewEvidence`, `latestSessionCompletionAfter`.
- `src/server/services/cycle-review.ts` — `readCycleReviewState`,
  `reviewEligibility`, `computeCycleReview`, `readCycleReview`.
- `src/server/services/deterministic-plan.ts` —
  `createDeterministicNextCycle`, `nextCycleStart`.
- `src/app/api/cycles/[cycleId]/review/route.ts` (GET, POST).
- `src/app/api/cycles/[cycleId]/review/deterministic-plan/route.ts` (POST).
- `tests/integration/cycle-review.test.ts` (12 tests),
  `tests/integration/deterministic-next-cycle.test.ts` (9 tests).

Modified:

- `src/server/services/cycle-activation.ts` — an `active` previous cycle whose
  window has closed is completed in the activation's own transaction; one still
  running refuses `already_active`.
- `src/server/repositories/cycle-editor.ts` — `CycleOrigin.previousCycleId`
  (optional, additive).
- `src/server/repositories/plan-drafts.ts` — `InsertDraftInput.cycleReviewId`
  (optional, additive).
- `src/domain/planning/contract.ts`, `src/server/ai/schemas/plan-draft.ts`,
  `src/domain/planning/validate-first-cycle.ts`,
  `src/domain/review/next-cycle.ts`, `src/domain/review/inputs.ts` — the draft
  load pass-through.
- `tests/unit/review/next-cycle.test.ts`, `tests/unit/plan-draft-schema.test.ts`,
  `tests/unit/validate-first-cycle.test.ts`.

The client (`src/lib/reviews/review-client.ts`, `reviewKeys`) was left to the
interface work, as instructed.

## Route shapes the interface can rely on

`GET /api/cycles/{cycleId}/review` → `200`

```json
{ "eligibility": <ReviewEligibility>, "review": <CycleReviewView> | null }
```

Both validated outbound against `reviewEligibilitySchema` and
`cycleReviewViewSchema`. `review` is non-null exactly when
`eligibility.status === "reviewed"`. `404` when the cycle is not this user's or
the id is not a uuid.

`POST /api/cycles/{cycleId}/review` → `200 { "review": <CycleReviewView> }`.
`409` while the window is open or for a cycle the user reset; `404` unknown.
Rate limited under the scope `cycle-review`.

`POST /api/cycles/{cycleId}/review/deterministic-plan` →
`200 { "cycleId": string, "existing": boolean }`. `404` unknown cycle; `409`
for `no_review`, `stale_review`, `already_active`, `draft_exists`,
`not_onboarded`; `400` for `invalid`, whose `error.details` carries the gate
messages. Rate limited under `cycle-deterministic-plan`.

## Decisions

- **Computing the review closes the cycle.** One transaction:
  `captureCycleRevision` → `status = "completed"` → `advanceCycleRevision`, the
  pair the archive path uses. Recomputing is idempotent and keeps the review id,
  because the next cycle's draft points at it.
- **A review that will not parse is no review.** `loadReviewView` safe-parses
  the stored envelope, so an older shape reads as `ended` rather than rendering
  half-understood numbers — the contract's own stated intent.
- **The next cycle keeps each day's weekday.** `nextCycleStart` is the later
  of `endsOn + 1` and today; the draft builder rotates the fortnight by the
  phase difference so no workout lands on a weekday the user never offered
  and no start waits for a matching date (controller revision: the first cut
  advanced the start to the next congruent date, which left Today empty for
  up to six days).
- **Two draft schemas.** `planDraftSchema` (model output) still refuses
  `targetLoadKg`; `storedPlanDraftSchema` accepts it and now validates the
  app's own payload before `insertDraft`.
- **Only loaded movements carry a weight.** The engine prescribes one for
  bodyweight work too, meaning added load, and no plan column holds that — so
  `ReviewPlannedExercise` gained an optional `modality` and the draft leaves
  those rows unloaded. Without this, every bodyweight row failed gate 7 and the
  whole next cycle came back `invalid`.
- **Prescriptions are recomputed for the action assembler.** `computeReview`
  keeps its own copy private; the service reads the same rows through the same
  public helpers, and the integration suite pins the agreement between the
  offered action and the reported status.

## Commands

| Command                                   | Result                       |
| ----------------------------------------- | ---------------------------- |
| `pnpm typecheck`                          | clean                        |
| `pnpm lint`                               | clean                        |
| `pnpm exec prettier --check src tests`    | clean                        |
| `pnpm test`                               | 155 files, 2048 tests passed |
| integration, the six affected files, once | 6 files, 72 tests passed     |

The integration run covered `cycle-review`, `deterministic-next-cycle`,
`plan-replacement`, `cycle-revision-provenance`, `first-cycle-generation` and
`records`.

## Concerns

- The activation branch that completes an ended previous cycle has no reachable
  caller today: computing the review already completes it, and the reset path
  archives instead. It is tested by putting the cycle back to `active`, and it is
  the guard the one-active index needs if a draft is ever planned before the
  window closes.
- `findReviewEvidence` runs a handful of queries per review. Fine for a
  fortnight of one user's rows; it is not shaped for a batch job.
