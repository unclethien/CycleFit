---
title: "Phase 2: Refresh signals, eligibility and review actions"
status: completed
---

# Phase 2: Refresh signals, eligibility and review actions

## Overview

The refresh system as `plan.md` §"Design contracts › Refresh" specifies:
signals into the review envelope, a deterministic classifier, the
`refresh_exercise` action with ranked candidates, the planner block and gate,
the preference writers and the screens that show it. One agent in wave B.

## Requirements

- Contract (`src/lib/reviews/contract.ts`): `REVIEW_METRICS_SCHEMA_VERSION = 2`;
  `reviewExerciseMetricsSchema` gains `role`, `tenureCycles`, `skippedSessions`,
  `disliked`, `favorite`, `interestScore`; `REASON_CODES` gains
  `refresh_due_tenure`, `refresh_due_disliked`, `refresh_due_skipped`,
  `refresh_not_due`, `novelty_consistent`, `compound_preserved`,
  `no_refresh_candidates`; `refreshProposalSchema` exported. Every new code
  has copy in `src/domain/review/explanations.ts` and `src/features/reviews/action-copy.ts`
  (the exhaustiveness tests must keep compiling).
- Domain: `src/domain/review/exercise-role.ts` and `refresh-eligibility.ts`
  pure and unit-tested (`tests/unit/refresh-eligibility.test.ts`: every
  verdict × novelty level, favorites immune to tenure, compounds always kept,
  pain always blocked). `assembleAllowedActions` gains the action per
  accessory; ranking lives in `src/domain/review/refresh-ranking.ts` over
  inputs the service loads (approved inspiration exercises with pattern and
  interest, catalog candidates with pattern and primary muscle, the cycle's
  planned exercise ids, preference rows).
- Service: `computeCycleReview` loads tenure (earlier cycles of the user that
  planned the exercise, consecutive from the reviewed one backwards), skips
  (completed sessions of the cycle whose day planned the exercise and which
  logged no completed set for it), preference rows, then stamps
  `lastSuggestedAt` on listed candidates. Preference repository
  `src/server/repositories/user-exercise-preferences.ts` with `upsertPerformed`,
  `upsertInterest`, `stampSuggested`, `setFlags`, `readForUser`. Writers:
  session finish (find where `refreshSessionRecords` is called and add the
  upsert in the same transaction), inspiration decisions (link / create_new /
  create_variant), the new preference route.
- Planner: `deterministic-next-cycle` applies the top candidate for each
  unblocked refresh action (row `sourceType: "refresh"`, `allowedActionId`,
  `explanation: explain(reasonCode)` naming the replaced exercise); gate 13
  extended per `plan.md`; `next-cycle-v1.ts` gains the `refresh` block and
  the version id `next-cycle-v2` (update `tests/unit/next-cycle-prompt.test.ts`);
  `ai-next-cycle.ts` passes refresh candidates into `gates.candidatesById`;
  `cycle-activation.ts` re-gates a `refresh` row against the stored action
  exactly as it does `inspiration`.
- Fake gateway and model stub scenarios per `plan.md` §"Test doubles".
- Screens: `review-actions.tsx` / `review-exercise-card.tsx` render the
  action with candidates and source chips; the review card shows a "Not for
  me" toggle (`review-dislike-<exerciseId>`) that calls the preference route
  and invalidates the review; exercise detail screen gets `exercise-favorite`
  / `exercise-disliked`; `plan-diff-panel.tsx` chip "Refreshed for variety".
- Tests: unit (classifier, ranking, gate 13 refresh rows, prompt block,
  fake scenarios), DOM (`tests/dom/review-screen*.test.tsx` action card,
  toggle posts), integration (`tests/integration/cycle-review.test.ts`:
  version-2 envelope, tenure over two cycles, skip counting ignores a rest
  rotation, blocked reasons per novelty level;
  `tests/integration/ai-next-cycle.test.ts`: the fake applies a refresh and
  passes, `forged_refresh` is `invalid` with the deterministic fallback, the
  deterministic draft carries `source_type = 'refresh'` after activation;
  `tests/integration/exercise-preferences.test.ts`: writers). Run the
  integration project against `cyclefit_test_p2` only.
- e2e `e2e/refresh.spec.ts` (chromium, written not run): onboard with novelty
  `fresh` (read `onboard()` in `e2e/support/cycle-journey.ts` to see how the
  preference is chosen; extend the helper with an option rather than a copy),
  build and activate, mark one accessory "Not for me" from the library, log
  and finish, age the cycle, compute the review, assert
  `review-action-refresh_exercise` lists a candidate and its reason, apply
  the deterministic next cycle and assert the diff shows "Refreshed for
  variety" naming the replaced exercise; a second test with `consistent`
  asserts the action is blocked with the novelty copy.
- Docs: `docs/PRODUCT_SPEC.md` §8 (what each level does now), §16 (the
  signals and the action), §18 (gate 13 refresh rows, the prompt block), §27
  journey 38 (numbers are assigned by list position, so the final number
  differs from the plan's first guess); `docs/AI_SAFETY.md` (refresh candidates never bypass gates 3–5,
  novelty cannot unblock pain); `docs/AI_ARCHITECTURE.md` (`next-cycle-v2`);
  `docs/DATA_MODEL.md` preferences paragraph (writers) and the version-2
  envelope.

## Implementation Steps

1. Read `plan.md`, the parent phase revision log, `contract.ts` (reviews and
   planning), `allowed-actions.ts`, `explanations.ts`, `cycle-review.ts`,
   `validate-next-cycle.ts` gates 11–13, the deterministic draft module,
   `ai-next-cycle.ts`, `cycle-activation.ts`, `next-cycle-v1.ts`,
   `fake-gateway.ts`, `model-stub.mjs`, `review-screen.tsx`,
   `review-actions.tsx`, `plan-diff-panel.tsx`, `e2e/cycle-review.spec.ts`,
   `e2e/ai-next-cycle.spec.ts`, `tests/integration/{cycle-review,ai-next-cycle}.test.ts`,
   the seed's movement-pattern slugs.
2. Contract and domain with unit tests; service and repository; planner and
   gate; prompt and doubles; screens and DOM tests; journey; docs.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files, unit + dom, then
   the named integration files once against your own database.

## Todo

- [x] Envelope version 2 with role, tenure, skips and preferences; classifier and ranking unit-tested.
- [x] `refresh_exercise` action, deterministic application, gate 13, prompt block, fake and stub scenarios.
- [x] Preference writers and route; review and library toggles; diff chip; journey; docs.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-refresh-system.md`; commits `bd3d862`, `519946a`.
- Integration (`cycle-review`, `ai-next-cycle`, `exercise-preferences`): version-2 envelope, tenure over two cycles, rest rotation not counted as a skip, `fresh` + disliked accessory → unblocked action applied by the deterministic draft with `source_type = 'refresh'`, `consistent` blocked, `forged_refresh` invalid with the deterministic fallback.
- Browser (`e2e/refresh.spec.ts`, 2 journeys): the disliked accessory is swapped and the diff names the swap; a `consistent` user is told why nothing is swapped.
- Follow-up fix in `519946a`: ranking gained a same-pattern third tier after the first run blocked with `no_refresh_candidates` — the e2e seed writes the broad muscle group as `primary` where production writes `target`, so the group-sharing tier never fires there. Flipping the seed literal is left open because the library facet journeys read it.
- Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

## Success Criteria

- Integration proves: a disliked accessory under `fresh` yields an unblocked action whose top candidate lands in the deterministic draft with an explanation; `consistent` blocks it; a compound never carries the action; forged and pain-flagged refresh rows are invalid.
- No candidate ever comes from outside `findPlanningCandidates` plus approved inspirations.
