---
title: "Phase 3: Ingestion service, routes and matching"
status: completed
---

# Phase 3: Ingestion service, routes and matching

## Overview

The IO around phases 1 and 2: submit, upload, claim-and-drain processing,
analysis, matching, the four review outcomes, deletion, the planner wiring,
and the routes and client the screens call. One agent, in parallel with phase
4, against the contracts in `plan.md`.

## Requirements

- `src/server/services/inspirations.ts` with every function `plan.md`
  §"Service and routes" names, injected deps with real defaults, and results
  returned as values (`{ ok: false; reason }`), never thrown for a user-facing
  refusal. Processing of one claimed row is one function
  (`processInspiration`) the drain calls and the integration test can call
  directly. A row that throws unexpectedly is set to `failed: media_unreadable`
  rather than left in `processing`.
- `matchCandidates` builds the catalog once per drain call.
  `findMatchingCatalog()` in `repositories/exercises.ts` returns active
  exercises with normalized aliases and the rank-1 pattern, primary muscle and
  primary equipment slugs in two or three queries, not one per exercise.
- Review outcomes per `plan.md`: extract `insertExerciseRow(tx, …)` from
  `insertCustomExercise` so both callers share the one insert (muscles as
  `primary`, equipment `primary` quantity 1); `createCustomExercise` behaves
  exactly as before (its tests stay green). The inspiration source row is
  created per inspiration inside the decision transaction and reused by a
  second candidate of the same inspiration.
- Planner wiring per `plan.md`: `cycle-review.ts`, `ai-next-cycle.ts`,
  `cycle-activation.ts`. Approved inspiration exercises join the candidate pool
  and `gates.candidatesById` for the AI path only (the deterministic draft is
  unchanged). Read `findPlanningCandidates` first: if a bodyweight or
  equipment-less new exercise would be excluded by its filters, add them by id
  rather than loosening the filter.
- Routes and client per `plan.md`; multipart parsing with `request.formData()`
  (read the Next 16 route-handler docs under `node_modules/next/dist/docs/`
  with the Read tool first); the size check happens before the bytes are
  written anywhere; 413 for `too_large`, 400 with `{ reason }` otherwise,
  404 for another user's rows.
- Tests:
  - `tests/integration/inspirations.test.ts`: upload image → drain with the
    fake bound → `needs_review`, one candidate from the title, `ai_runs` row
    `media_analysis` succeeded, match results with an exact hit for a seeded
    name; Instagram URL → `needs_upload`, no fetch called; generic URL with an
    injected fetch → media stored under the root and `pending`; private host
    → refused, no row; gateway null → `needs_review` with no candidate → name
    it → exact match → link → `linked`, alias row written, inspiration
    `approved`; create_new → `exercises` row with `created_by`, source kind
    `inspiration` with the inspiration's url, muscles from the decision;
    create_variant → `exercise_variants` row; all rejected → `rejected`;
    fake `zod` fault → `needs_review` with `analysis_failed` and no
    candidates; `empty_analysis` → `analysis_empty`; video with an injected
    runner throwing ENOENT → `failed: ffmpeg_unavailable`; a second drain
    processes nothing; delete removes rows and files.
  - `tests/integration/ai-next-cycle.test.ts` additions: with one approved
    candidate the review's inspiration action is unblocked and lists it; the
    fake's draft carries the row with `sourceType: "inspiration"` and passes;
    activation writes `planned_exercises.source_type = 'inspiration'`;
    `forged_inspiration` → `invalid` draft recorded and the deterministic
    fallback with `failed_gates`; an exercise planned after approval no longer
    unblocks the action on the following review.
  - `tests/integration/cycle-review.test.ts`: the action is blocked with
    `no_inspiration_approved` when nothing is approved.
  - `tests/unit/inspirations-route.test.ts` for the status codes, next to
    `ai-next-cycle-route.test.ts`.
  - Run the integration project ONCE, only for the touched files plus
    `deterministic-next-cycle`, `first-cycle-generation`, `plan-replacement`,
    `exercise-create`. Never concurrently with another agent's run; check
    with the controller's note in your prompt.

## Implementation Steps

1. Read `plan.md`, phase 1 and 2 modules, `first-cycle-generation.ts`,
   `ai-next-cycle.ts`, `cycle-review.ts`, `cycle-activation.ts`,
   `repositories/{exercises,planning-candidates,inspirations,ai-runs}.ts`,
   `exercise-search.ts` (how the vector search is wired),
   `api/exercises/route.ts`, `api/cycles/[cycleId]/review/ai-plan/route.ts`,
   `src/server/http/request.ts`, `tests/integration/{ai-next-cycle,exercise-create,first-cycle-generation}.test.ts`,
   `tests/integration/setup.ts`.
2. Service, then repository additions, then routes and client; tests
   alongside.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files, unit project,
   then the named integration files once.

## Todo

- [x] Submit, upload, drain/process, matching, name, decide, delete.
- [x] Planner wiring: review offer from approvals, prompt block filled, pool and gates, activation re-gate.
- [x] Routes and client; integration and route tests green.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260908-inspiration-service-routes.md`.
- Follow-up during the wave: `create_new` and `create_variant` decisions gained
  a required, taxonomy-checked `movementPatternSlug`, written as the rank-1
  `exercise_movement_patterns` row by `insertExerciseRow`, because an exercise
  without a pattern is invisible to the planner pool. `createCustomExercise`
  passes nothing and is unchanged.
- Deviations kept: the `zod` fault records `analysis_invalid` (a non-analysis
  answer) and `analysis_failed` is reserved for an unreachable model; the
  vector rung reuses the semantic search; the review offer lists rep-based
  modalities only; activation re-gates against the offer stored on the review,
  not the live inbox; refusals map `too_large` → 413, `slug_taken` /
  `already_decided` / `too_many_candidates` → 409.
- Controller gates after both wave-B agents landed: typecheck, lint,
  `format:check` clean; unit + dom 170 files / 2359 tests; integration project
  run once, 49 files / 827 tests.

## Success Criteria

- The integration files prove every row of the ladder above and the existing suites still pass.
- No test opens a socket: the fake gateway, an injected fetch and an injected runner stand in for the model, the network and ffmpeg.
