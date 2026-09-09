---
title: "Phase 2: Media analysis gateway and planner gates"
status: completed
---

# Phase 2: Media analysis gateway and planner gates

## Overview

The model boundary and the planner's rules, two agents in parallel with phase

1. B1: the media analysis schema, prompt, real gateway method, content-part
   transport, fake gateway and browser stub. B2: the inspiration offer on the
   cycle review, gate 13 as a real check, the prompt block, and the diff's source
   type. No database code; no screen.

## Requirements

### B1 — schema, prompt, gateways, stub

- `src/server/ai/schemas/media-analysis.ts` and `types.ts` per `plan.md`
  §"Model side". The placeholder `DetectedExercise` type goes; the only
  consumer is the fake and its test.
- `structured-output.ts`: `ChatMessage.content: string | ContentPart[]`. The
  request body serialises parts as-is; `redactKey` and the repair turn are
  unchanged; add a unit case that a multimodal first turn is re-sent intact on
  repair.
- `prompts/media-v1.ts` per `plan.md`; the caption block uses `BLOCK` from
  `user-data-block.ts`; every frame's timestamp is named in the text part so a
  segment can be expressed in seconds.
- `OmniRouterGateway.analyzeExerciseMedia` per `plan.md`; `OmniRouterConfig`
  gains `videoModel` and `resolveOmniRouterConfig` requires `AI_VIDEO_MODEL`
  (update `tests/unit/env.test.ts` fixtures only if they construct the config).
  `NotImplementedError` stays for `summarizeWorkout` and `createEmbeddings`.
- `FakeGateway.analyzeExerciseMedia` per `plan.md` (title-driven analysis,
  fixture otherwise, faults `zod`/`timeout`/`error`/`empty_analysis`); it writes
  an `ai_runs` row through `runs` when one is bound, like `generateWorkoutPlan`.
  Fake review mode: the inspiration row and the `forged_inspiration` fault as
  `plan.md` §"Planner side" fixes them (B2 owns the types; code to the names).
- `e2e/support/model-stub.mjs`: `media_analysis` scenario per `plan.md`; the
  `next_cycle_plan` scenario reads the `inspiration` block when present and
  appends the first offer to the first training day with the offered targets,
  `allowedActionId` = its `actionId`, `sourceType: "inspiration"`. Document
  both in the header.
- Tests: `tests/unit/media-analysis-schema.test.ts` (valid fixture, each bound,
  the JSON schema is strict and every property required),
  `tests/unit/media-prompt.test.ts` (version string, one image part per frame,
  timestamps named, caption fenced, title absent → no caption block),
  `tests/unit/fake-gateway.test.ts` additions, `tests/unit/omnirouter-gateway.test.ts`
  (media call records `media_analysis` with `media-v1`, sends `image_url`
  parts and the video model, honours faults) and `structured-output.test.ts`.

### B2 — review offer, gates, prompt block, diff

- `src/lib/reviews/contract.ts`, `src/domain/review/allowed-actions.ts`,
  `explanations.ts`, `src/domain/planning/contract.ts`,
  `validate-next-cycle.ts`, `diff-plan.ts`, `src/lib/cycles/plan-diff.ts`,
  `src/server/ai/prompts/next-cycle-v1.ts` exactly as `plan.md` §"Planner
  side". The one-line `inspiration: []` in `ai-next-cycle.ts`'s
  `reviewPromptData` keeps typecheck green until phase 3 fills it.
- Gate messages are one sentence naming the exercise id and what was expected,
  like the existing ones.
- Tests: `tests/unit/review/allowed-actions.test.ts` (empty → blocked with
  `no_inspiration_approved`; two approved → unblocked, `proposed` lists both
  with sets 2 and clamped reps; the explanation names the count),
  `tests/unit/reviews/contract.test.ts` (the proposal parses; old reason code
  still parses), `tests/unit/planning/validate-next-cycle.test.ts` (an
  inspiration row honouring the offer passes; wrong exercise, wrong action id,
  extra set, wider reps, a duration, twice in one week, and no offer at all
  each fail gate 13 with the right path; a substitution row is untouched by the
  change), `tests/unit/next-cycle-prompt.test.ts` (the inspiration block
  round-trips through `JSON.parse`; absent when empty; rule text mentions it),
  `tests/unit/planning/diff-plan.test.ts` (`added` carries `sourceType`).
- Do not edit `fake-gateway.ts` or `model-stub.mjs` (B1). The fake cross-check
  for the inspiration row lands in the controller's reconcile step.

## Implementation Steps

1. Both read `plan.md`, `docs/AI_ARCHITECTURE.md` (gateway, repair, fake),
   `docs/AI_SAFETY.md` gates 11–13. B1 also reads `structured-output.ts`,
   `omnirouter-gateway.ts`, `fake-gateway.ts`, `plan-draft.ts`,
   `strict-json-schema.ts`, `first-cycle-v1.ts`, `user-data-block.ts`,
   `e2e/support/model-stub.mjs`. B2 also reads `allowed-actions.ts`,
   `explanations.ts`, `validate-next-cycle.ts`, `validate-first-cycle.ts`,
   `diff-plan.ts`, `plan-diff.ts`, `next-cycle-v1.ts`, `plan-rules.ts`,
   `src/server/services/ai-next-cycle.ts` (read only, except the one line).
2. Tests first for the schema and the gates; then code.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files,
   `pnpm vitest run --project unit --project dom`. No integration, no build,
   no Playwright.

## Todo

- [x] B1: media schema and prompt; content parts; real `analyzeExerciseMedia`; fake analysis and faults; fake review-mode inspiration row; stub scenarios; tests.
- [x] B2: reason codes and proposal schema; inspiration offer on the review; `ReviewPromptData.inspiration`; gates 11–13; prompt block; diff `sourceType`; tests.

## Evidence (2026-09-08)

- Reports: `plans/reports/fullstack-260908-media-analysis-gateway.md`,
  `plans/reports/fullstack-260908-inspiration-planner-gates.md`.
- Same controller gate run as phase 1 (typecheck, lint, format, unit + dom
  2310, integration 799).
- Cross-check added by the controller in
  `tests/unit/planning/validate-next-cycle.test.ts`: the fake's review-mode
  draft with one offered exercise passes every gate, and `forged_inspiration`
  fails gate 13.
- Deviations to carry into phase 3: `NextCycleContext.inspiration` and the
  assembler's `inspiration` input are optional (fail closed when absent) so
  the service files could stay untouched; `InspirationApproval` is exported
  from `src/domain/review/allowed-actions.ts`, not the domain index; three
  one-line fixture edits in `tests/integration/omnirouter-ai-runs.test.ts`,
  `tests/unit/coach-prompt.test.ts`, `tests/unit/first-cycle-prompt.test.ts`
  for the `videoModel` config field and `ChatMessage.content` union.
- Known limitation: the offer is stated in sets and reps, so an approved
  exercise with a timed, isometric, distance or cardio modality cannot pass
  gate 7 in a plan. Phase 3 filters those out of the offer; the library
  approval path still works for them.

## Success Criteria

- Typecheck, lint, prettier, unit and dom green for both; no file touched by both.
- The fake's review-mode draft with an inspiration offer passes `validateNextCycle` against the same offer (controller cross-check), and `forged_inspiration` fails gate 13.
