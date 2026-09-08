---
title: "Phase 4: Review interface, journeys and docs"
status: completed
---

# Phase 4: Review interface, journeys and docs

## Overview

The review screen, its entry points on Today and the plan list, the browser
journeys and the documentation. Built against phase 1's contract and phase 3's
route shapes, in parallel with phase 3.

## Requirements

- Route `src/app/(app)/review/[cycleId]/page.tsx` (`force-dynamic`,
  `requirePageUser`, title "Cycle review") rendering
  `src/features/reviews/review-screen.tsx`. The screen queries
  `GET /api/cycles/:id/review`; when `eligibility.status === "ended"` or
  `stale`, it shows a "Compute review" / "Refresh review" button that POSTs
  and refetches; `open` explains the window closes on `endsOn`; `archived`
  says a reset cycle has no review.
- Review body: summary tiles (reuse `src/features/stats/summary-tiles.tsx`)
  for adherence %, set completion %, workouts done / scheduled, records;
  per-exercise cards (`data-testid="review-exercise-<exerciseId>"`) with the
  status chip (`KIND_CHIP` from `why-copy.ts`, plus "Pain" for `pain`), trend
  (first → last with unit in the profile's unit system via the existing load
  unit helpers), average RIR, stall count, and the engine sentence via
  `renderWhy`; the allowed-actions list grouped exercise / workout day / cycle
  with blocked ones dimmed and their reasons listed
  (`data-testid="review-action-<action>"`); a `missingData` note.
- "Use deterministic plan" button (`data-testid="use-deterministic-plan"`):
  POSTs `deterministic-plan`, then navigates to `/plan/<draftCycleId>`, where
  the existing plan screen's draft banner and Activate button approve it. The
  banner's source label for `deterministic` already exists
  (`TRAINING_CYCLE_SOURCE_LABELS`); confirm the banner reads
  `readDraftDigest` for a draft with `aiRunId: null`. Disabled with the reason
  when the review is stale or a draft already exists (then the button reads
  "Open the drafted plan").
- Entry points: Today shows a card (`data-testid="cycle-ended"`) when the
  snapshot's cycle `endsOn` is before today in the device timezone:
  "Your cycle finished — review it" linking to `/review/<cycleId>`; the plan
  list shows a "Review" affordance on `completed` cycles and on an `active`
  cycle whose window closed (link to the review route, `data-testid=
"cycle-review-<cycleId>"`). Read what the snapshot carries about the cycle
  (`src/lib/workouts/snapshot.ts`) before adding a field; if `endsOn` is not
  there, add it to the snapshot cycle block additively with a default so
  cached snapshots still parse.
- Journeys (`e2e/cycle-review.spec.ts`, chromium project, AI off): register,
  onboard, build and activate a manual plan whose `startsOn` is fifteen days
  ago (the editor has a `startsOn` field; if the schema refuses past dates,
  back-date `starts_on`/`ends_on` through the e2e pool as
  `coach-conversation.spec.ts` reads `planState`), log and finish one workout,
  open Today → `cycle-ended` card → review → compute → tiles show the
  hand-expected adherence (1 of N) and set completion → "Use deterministic
  plan" → plan draft page → Activate → plan list shows the old cycle
  Completed and the new one Active; Today shows the new cycle. A second test:
  review of an open cycle shows the window message and no compute button.
- Docs: `docs/PRODUCT_SPEC.md` §16 (define the six metrics exactly as
  computed, the completion rule, the pain rule, "Use deterministic plan"),
  §27 journey 16 wording and new journey 32 ("Deterministic next cycle
  approved with no model"); `docs/DATA_MODEL.md` M3 sections (tables as
  shipped, `progression_decisions` not created and why, `allowed_actions`
  carries the decision); `docs/PROGRESSION_ENGINE.md` ("Personal records are
  computed when a workout finishes by the records service"); `docs/ARCHITECTURE.md`
  only if it lists services or routes.

## Implementation Steps

1. Read `today-screen.tsx`, `cycle-list.tsx`, `stats/summary-tiles.tsx`,
   `plan/[cycleId]/page.tsx` + `generated-draft-banner.tsx`,
   `src/lib/reviews/contract.ts`, phase 3's route shapes, `e2e/planning.spec.ts`
   and `e2e/coach-conversation.spec.ts` helpers, DESIGN_SYSTEM §1–3 for tiles,
   cards and chips.
2. Screen and entry points with DOM tests (`tests/dom/review-screen.test.tsx`:
   eligibility states, compute button, exercise cards, blocked actions with
   reasons, deterministic button states; `today-screen.test.tsx` gains the
   ended card case; `cycle-list.test.tsx` the review affordance).
3. Journeys written against the test ids above; not executed by the agent.
4. Docs.

## Todo

- [x] Review route and screen with all four eligibility states.
- [x] Tiles, exercise cards, actions list, deterministic-plan button.
- [x] Today ended card and plan-list review affordance.
- [x] Browser journeys written; DOM tests green.
- [x] PRODUCT_SPEC, DATA_MODEL, PROGRESSION_ENGINE updated.

## Success Criteria

- DOM tests and typecheck/lint green; the browser journeys pass on the
  controller's worktree run after phase 3 lands.
- Every number on the screen traces to a field in the contract; nothing is
  computed in the component beyond unit formatting.

## Checkpoint 2026-09-08

Shipped in `c69bcf2` (screen, entry points, journeys, docs), with the two fixes
above. The Today snapshot was not extended: `buildTodayPlan` returns nothing the
day after a cycle ends, so the ended-cycle card reads the cycle list instead
and clears itself once the next cycle is live. Action test ids carry their
target (`review-action-<kind>-<exerciseId>` for exercise and day scope; the
bare kind at cycle scope). Blocking reasons that repeat the main line are not
rendered twice. Evidence: Playwright from a worktree build of `db3c74c`, 55
journeys passed (53 existing plus the two new ones: a finished cycle reviewed,
its deterministic next cycle approved with AI off, old cycle Completed and new
one Active on the plan list and on Today; an open cycle shows when its review
opens and nothing to compute). DOM suite green; no phone check yet. Report:
`plans/reports/fullstack-260908-phase-4-review-interface.md`.
