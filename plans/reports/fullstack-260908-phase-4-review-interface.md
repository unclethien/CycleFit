---
title: "Phase 4 report: review interface, journeys and docs"
date: 2026-09-08
status: done
---

# Review interface, journeys and docs

## Files

Created:

- `src/app/(app)/review/[cycleId]/page.tsx` — `force-dynamic`, `requirePageUser`,
  title "Cycle review"; 404s a cycle id the signed-in user does not own.
- `src/features/reviews/review-screen.tsx` — client screen, all four eligibility
  states, compute/refresh mutation, deterministic-plan mutation + navigation.
- `src/features/reviews/review-summary-tiles.tsx`
- `src/features/reviews/review-exercise-card.tsx`
- `src/features/reviews/review-actions.tsx`
- `src/features/reviews/action-copy.ts` — labels keyed by total `Record`s over the
  contract tuples, so a new action kind, scope or missing-data value is a type
  error rather than a blank row.
- `src/features/reviews/ended-cycle-card.tsx`
- `src/lib/reviews/review-client.ts` — the three requests, each parsed with the
  contract schemas.
- `tests/dom/review-screen.test.tsx` — 10 cases.
- `e2e/cycle-review.spec.ts` — 2 journeys (not executed here).

Modified:

- `src/lib/query/keys.ts` — `reviewKeys`.
- `src/features/today/today-screen.tsx` — renders `<EndedCycleCard>`.
- `src/features/cycles/cycle-list.tsx` — per-cycle "Review" link.
- `src/app/globals.css` — one rule, `.item.blocked { opacity: 0.55 }`.
- `tests/dom/today-screen.test.tsx`, `tests/dom/cycle-list.test.tsx`.
- `e2e/support/client-address.ts` — one line, `cycleReview: "192.0.2.10"`.
- `docs/PRODUCT_SPEC.md` §16 and §27, `docs/DATA_MODEL.md` M3 + `plan_drafts`,
  `docs/PROGRESSION_ENGINE.md` ("Records at finish").

Not modified: `src/lib/workouts/snapshot.ts` and its producer; see below.
`docs/ARCHITECTURE.md` lists directories, not services or routes — no change.

## Decisions the controller should know

**The snapshot was left alone.** `buildTodayPlan`
(`src/server/services/workout-snapshot.ts`) returns `null` once
`dayOffset >= CYCLE_LENGTH_DAYS`, so there is no cycle block at all on the day
after a cycle ends — the exact day the card has to appear. An added `cycleEndsOn`
would be dead weight, and a new top-level snapshot key would cost every cached
device a cold "no cached workout" start. `EndedCycleCard` reads the existing
`GET /api/cycles` instead; computing a review needs a connection anyway, so
nothing offline regressed. The card offers only an `active` cycle whose `endsOn`
is past, so approving the deterministic plan (which completes that cycle) clears
it without extra invalidation.

**`stats/summary-tiles.tsx` was not reused.** It is bound to `HeatmapSummary` and
its own stat labels, and it is not in this phase's ownership list.
`ReviewSummaryTiles` uses the same `.tiles`/`.tile` grammar.

**Action test ids carry their target.** The documented stem
`review-action-<action>` is a prefix; exercise- and day-scoped rows append the
target id (`review-action-increase_weight-<exerciseId>`), because nine kinds are
emitted per exercise and the bare stem would repeat. Cycle-scoped rows keep the
bare stem.

**One label on the deterministic button.** The GET cannot say whether a draft
exists, and a successful POST navigates away, so the button always reads "Use
deterministic plan" and `existing: true` needs no branch — the user
lands on the same draft either way.

## Test ids

Screen: `review-screen`, `review-loading`, `review-load-error`,
`review-window-open`, `review-archived`, `review-not-computed`, `compute-review`,
`compute-review-error`, `review-stale`, `refresh-review`, `review-missing-data`,
`review-next-cycle`, `use-deterministic-plan`, `use-deterministic-plan-blocked`,
`deterministic-plan-error`.

Tiles: `review-tiles`, `review-tile-adherence`, `review-tile-set-completion`,
`review-tile-workouts`, `review-tile-records`.

Per exercise: `review-exercise-<id>`, `review-status-<id>`, `review-trend-<id>`,
`review-sets-<id>`, `review-effort-<id>`, `review-stalls-<id>`,
`review-why-<id>`; `review-no-exercises`.

Actions: `review-actions-exercise|workout_day|cycle`,
`review-action-<action>[-<targetId>]`.

Entry points: `cycle-ended`, `cycle-ended-link`, `cycle-review-<cycleId>`.

## Journeys

`e2e/cycle-review.spec.ts` back-dates the activated cycle by fifteen days
through the pool, moving `training_cycles.starts_on/ends_on`,
`workout_sessions.started_at/completed_at` and `personal_records.achieved_at`
together — `sessionsInWindow` filters on the session's local start date, so
moving the cycle alone would drop the logged workout out of its own window and
adherence would read 0 of 1.

## Gates

`pnpm typecheck` clean. `pnpm lint` clean. `pnpm test` → 155 files, 2047 tests
passed. `pnpm exec prettier --check src tests e2e docs` reports one file,
`tests/unit/plan-draft-schema.test.ts`, which belongs to the parallel server
work and was left untouched.
