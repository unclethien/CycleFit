---
title: "Phase 4: Analytics: records timeline and trends"
status: completed
---

# Phase 4: Analytics: records timeline and trends

## Overview

The Stats gap the revision pass found: a records timeline, record history on
the per-exercise e1RM line, and weekly volume per body region. Reads only from
sessions, sets, records and e1RM rows; no schema change. One agent in wave B.

## Requirements

- Repository (`src/server/stats/repository.ts`): `readRecordTimeline(userId, { limit = 50 })`
  → `{ id, category, value, unit, achievedAt, exerciseId, exerciseName, setSummary }[]`
  from `personal_records` joined to exercises and the achieving set;
  `readExerciseRecordHistory(userId, exerciseId)` → `{ achievedAt, e1rm, weightKg, reps, formula }[]`
  from `estimated_1rms` over the user's sessions, ascending;
  `readWeeklyVolume(userId, since)` → `{ weekStart: ISO date; region: string; volumeKg: number; sets: number }[]`
  over completed sessions, load × reps summed by ISO week and primary-muscle
  region (reuse the region mapping `readMuscleLoad` uses). Bodyweight sets
  count sets with zero volume; time and distance sets count sets only.
- Routes: `src/app/api/stats/records/route.ts` (GET, `limit`),
  `src/app/api/stats/volume/route.ts` (GET, `weeks` 4|8|12), and
  `src/app/api/stats/exercise/[id]` extended with `records` history alongside
  the existing sets. Zod query parsing, `requireApiUser`, same caching
  headers as the neighbours. `statsKeys.records`, `statsKeys.volume`.
- Screens: `overview-segment.tsx` adds a "Records" tile to
  `summary-tiles.tsx` (count in the window) and a `records-timeline` list
  component (`records-timeline.tsx`: category label from a copy map, exercise
  name, value in the profile's unit via `src/lib/units`, relative date;
  empty state copy); `body-segment.tsx` adds `volume-trend.tsx`, a stacked
  weekly bar chart in SVG (regions as stacks, legend, 4/8/12 week segmented
  control `volume-window-<weeks>`, hidden-by-default regions with zero
  volume); `exercises-segment.tsx` passes record points to `line-chart.tsx`
  markers so a record session is marked and labelled.
- Accessibility and design: DESIGN_SYSTEM §1–3; charts carry an `aria-label`
  summary and a visually hidden table of the values.
- Tests: unit for the two aggregations with hand-built rows
  (`tests/unit/stats-aggregations.test.ts`, extract pure `bucketWeeklyVolume`
  and `summarizeRecords` helpers into `src/domain/stats/` so they are testable
  without a database), integration `tests/integration/stats-repository.test.ts`
  (seed two sessions across two ISO weeks with a record, assert each reader)
  against `cyclefit_test_p4` only; DOM tests for the timeline, the trend
  windows and the empty states.
- e2e `e2e/stats.spec.ts` (chromium, written not run): after
  `buildAndActivate` and `logAndFinishToday`, open `/stats`, assert the
  Records tile reads at least 1, the timeline names the logged exercise, Body
  shows the trend with one non-empty week, Exercises marks the record on the
  line.
- Docs: `docs/PRODUCT_SPEC.md` journey 34 and the Stats bullets in §13 or
  wherever Stats is specified (read first); `docs/FRONTEND_DATA_ARCHITECTURE.md`
  stats data paragraph (new keys and routes).

## Implementation Steps

1. Read `plan.md`, every file in `src/features/stats/`, `src/server/stats/repository.ts`,
   `src/app/api/stats/**`, `src/server/db/schema/reviews.ts` (records, e1RM),
   `src/lib/query/keys.ts`, `tests/unit/e1rm-series.test.ts`, `docs/DESIGN_SYSTEM.md` §1–3.
2. Domain helpers and unit tests; repository and integration test; routes;
   components and DOM tests; journey; docs.
3. `pnpm typecheck`, `pnpm lint`, prettier, unit + dom, integration once
   against your own database.

## Todo

- [x] Three readers with pure aggregation helpers under test.
- [x] Records tile and timeline, weekly volume trend, record markers.
- [x] Journey and docs.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-stats-records-and-trends.md`; commit `bd3d862`.
- Integration (`tests/integration/stats-repository.test.ts`): each reader over two seeded sessions across two ISO weeks with a record.
- Browser (`e2e/stats.spec.ts`): one logged session shows as a record, a week of volume and a mark on the e1RM curve; passed on the first run.
- Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

## Success Criteria

- Integration proves each reader over seeded sessions; DOM proves every empty and populated state; the journey is written against the test ids above.
