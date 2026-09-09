---
title: "Phase 3: Strong CSV workout importer"
status: completed
---

# Phase 3: Strong CSV workout importer

## Overview

The first `WorkoutImporter`: a Strong export becomes completed ad-hoc sessions
in the user's history, unknown exercise names wait in a mapping list, and
every row is accounted for. Contracts in `plan.md` §"Design contracts ›
Importer". One agent in wave B; schema from phase 1.

## Requirements

- `src/server/imports/csv.ts`: RFC 4180 parser returning `string[][]` with the
  delimiter sniffed from the header line (`,` or `;`), quotes and embedded
  newlines handled, BOM stripped; `tests/unit/csv-parser.test.ts`.
- `src/server/imports/workouts/{contract,strong}.ts` and `registry.ts`
  (`detectImporter(text): WorkoutImporter | null`). Strong parser rules per
  `plan.md`; dates parsed in the caller's time zone (Strong writes local
  wall-clock times); `Duration` like `1h 5m` → seconds; weight converted to kg
  with `src/lib/units` helpers; `Set Order` `Rest Timer`, `W` (warm-up) and
  `D` (drop set) rows keep their sets flagged in `raw_data` and count as
  sets. `tests/unit/strong-importer.test.ts` over both fixtures asserts
  session count, set count, unit handling, every problem row.
- Fixtures `tests/fixtures/strong-comma.csv` and `strong-semicolon.csv`:
  three sessions, one exercise name that matches the seed exactly, one that
  matches an alias, one unknown ("Cable Woodchopper Pro"), one warm-up set,
  a note with an embedded newline and a quote, a duration-only row.
- Service `src/server/services/workout-import.ts` with injected `now`;
  `startWorkoutImport(userId, { fileName, text, unit, timeZone })` →
  `{ ok: true; runId } | { ok: false; reason: "unknown_format" | "already_imported" | "empty" | "too_many_rows" }`;
  `readWorkoutImport(userId, runId)`; `resolveMapping(userId, runId, decision)`;
  `deleteWorkoutImport(userId, runId)`. Matching through
  `findMatchingCatalog` + `matchCandidate` (exact and alias rungs ≥ 0.95
  auto-map; remembered `exercise_name_mappings` first). Session and set
  writes inside one transaction per session, `refreshSessionRecords` in the
  same transaction, `set_logs.completed = true`, `exercise_logs.completed = true`,
  `workout_sessions.status = 'completed'`, `timezone` set. Duplicate detection
  inside a run: identical (startedAt, title) pairs already imported by an
  earlier run of this user → `skipped_duplicate`. Counts on `import_runs` hold
  the identity in `plan.md`.
- Routes `src/app/api/imports/workouts/route.ts` (POST multipart; `text/csv`
  or `.csv` name; ≤ 5 MB checked from `file.size` before reading; `unit`
  field; 413 / 400 `{ reason }`), `src/app/api/imports/[runId]/route.ts`
  (GET, DELETE), `src/app/api/imports/[runId]/mappings/route.ts` (POST). All
  with `requireApiUser`, `enforceRateLimit`, ownership 404. Client
  `src/lib/imports/client.ts` and `importKeys` in `src/lib/query/keys.ts`
  (add the key object only; phase 4 edits `statsKeys`).
- Screen `src/features/history/import-screen.tsx` at `/history/import`, link
  from the history screen (`history-import-link`), test ids per `plan.md`;
  the mapping picker reuses the exercise picker from `src/features/cycles/exercise-picker.tsx`
  if it accepts a callback, otherwise a search field over `GET /api/exercises`;
  "Create new" opens the existing custom exercise form flow. History list
  (`src/features/stats/history-segment.tsx` is phase 4's; the `/history`
  screen under `src/features/history` is yours) shows an "Imported" chip when
  `import_run_id` is set — extend `SessionSummary` in
  `src/server/repositories/session-history.ts` with `imported: boolean` (a
  one-field addition; phase 4 does not touch that file).
- Tests: unit (parser, importer, route status codes in
  `tests/unit/workout-import-route.test.ts`), integration
  `tests/integration/workout-import.test.ts` (both fixtures end to end, the
  pending name, resolution writes the waiting session and remembers the
  mapping for a second run, re-upload refused, delete removes sessions and
  records, records refreshed for an imported PR, counts identity) against
  `cyclefit_test_p3` only. DOM `tests/dom/import-screen.test.tsx`.
- e2e `e2e/workout-import.spec.ts` (chromium, written not run): register,
  onboard, upload the comma fixture via `setInputFiles`, see the summary with
  one pending name, map it to a seeded exercise, see three sessions in the
  history list with the chip, open one, see its sets.
- Docs: new `docs/WORKOUT_IMPORT.md` (format detection, both shapes, unit
  rule, mapping ladder thresholds, counts identity, what is not imported:
  body measurements, Strong's per-exercise notes beyond the set note);
  `docs/PRODUCT_SPEC.md` §26 rewritten to what ships (Strong shipped, others
  future) and journey 36; `docs/DATA_MODEL.md` "Domain: imports" behaviour
  paragraph.

## Implementation Steps

1. Read `plan.md`, `src/server/imports/exercise-database/*`,
   `src/domain/exercises/matching.ts`, `repositories/exercises.ts`
   (`findMatchingCatalog`, `insertExerciseRow`), `services/records.ts`,
   `repositories/session-history.ts`, `api/inspirations/upload/route.ts`,
   `src/server/http/request.ts`, `features/history/*`, `features/inspiration/review-screen.tsx`
   (picker pattern), `tests/integration/inspirations.test.ts`.
2. Parser and importer with fixtures; service and repository; routes and
   client; screen; journey; docs.
3. `pnpm typecheck`, `pnpm lint`, prettier, unit + dom, then the integration
   file once against your own database.

## Todo

- [x] CSV parser and Strong importer over two fixtures, every problem row reported.
- [x] Runs, records, mapping resolution, duplicate refusal, deletion; counts identity tested.
- [x] Routes, screen, history chip, journey, docs.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-strong-csv-importer.md`; commits `bd3d862`, `519946a`.
- Integration (`tests/integration/workout-import.test.ts`): both fixtures end to end, counts identity `13 = 5 + 5 + 0 + 3`, the pending name holds its session back and lands it once mapped, re-upload refused, delete removes sessions and records.
- Browser (`e2e/workout-import.spec.ts`, 2 journeys): the comma export imports row for row with the mapping step and the history chip; discarding the run removes its workouts.
- Follow-up fix in `519946a`: the session list container shared its rows' test-id prefix; renamed and the count pinned in the DOM test.
- Open: an exercise created from the mapping picker carries no movement pattern.
- Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

## Success Criteria

- Integration: for both fixtures `rows_seen` equals imported + skipped + failed + pending; the unknown name never produces a session until mapped and produces one immediately after.
- No set from the file is missing from either `set_logs` or `workout_import_records` with a status and, where relevant, an error.
