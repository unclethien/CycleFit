---
title: "Phase 1: Gates, diff and prompt"
status: completed
---

# Phase 1: Gates, diff and prompt

## Overview

The pure pieces every later phase codes against, built by two agents on
disjoint files. A1: the review gates, the diff, the load rule and the shared
diff contract. A2: the model input's `review` block, the next-cycle prompt, the
gateway prompt switch, the fake gateway and the browser model stub. Nothing here
touches the database or a route.

## Requirements

### A1 — gates, diff, loads (`src/domain/planning/`, `src/lib/cycles/plan-diff.ts`)

- `validate-first-cycle.ts`: widen `GateId` to `1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 11 | 12 | 13`. Nothing else changes in that file.
- `validate-next-cycle.ts`: `validateNextCycle(draft, context: NextCycleContext): FirstCycleResult` where `NextCycleContext = FirstCycleContext & { actions: ReviewAction[]; previous: PreviousCycleForGates }`. `ReviewAction` is the subset of `AllowedActionView` (`src/lib/reviews/contract.ts`) the gates need: `id`, `action`, `exerciseId`, `workoutDayId`, `proposed` parsed as the target bundle the assembler writes (read `src/domain/review/allowed-actions.ts` for its exact shape and reuse its type). `PreviousCycleForGates` is the rotated previous cycle: days with `dayOffset`, `isRest` and exercises with `exerciseId`, `sets`, `repMin`, `repMax`, `targetDurationSeconds`, `targetLoadKg`. Runs `validateFirstCycle` first and returns its errors unchanged when it fails; otherwise applies gates 11, 12, 13 exactly as `plan.md` defines them, appending `GateError { gate, path, message }` rows. Messages are one sentence naming the exercise id and what was expected.
- `apply-action-loads.ts`: `applyActionLoads(draft, actions, previous): PlanDraftPayload` returning a new payload with `targetLoadKg` set on each exercise whose row carried a load in the previous cycle: the action's proposed load when its kind moves the load, else the previous load. Read `src/domain/review/next-cycle.ts` and reuse the helper it uses to decide which rows are externally loaded and how a proposed load is expressed; do not restate the rule. Never sets a load on a row the previous cycle did not load or on an exercise new to the plan.
- `diff-plan.ts`: `diffPlans(previous, next): PlanDiff` over two `PlanDraftPayload`-shaped inputs (previous built by the same rotation the prompt uses; names supplied through a `names: Map<exerciseId, string>` argument since the payload has none). Kinds per `plan.md`: `added`, `removed`, `targets` (with the changed `fields` list), `kept`, `moved` (same exercise absent from its previous day and present on another day of the same week). Day kinds derive from their changes. `summary` counts are exact. Order: days by offset, changes in draft order.
- `src/lib/cycles/plan-diff.ts`: zod `planDiffSchema` with `schemaVersion: z.literal(1)`, inferred `PlanDiff`, `PlanDiffChange`, `DiffTargets`. The domain module imports its types from here so server and client parse one shape.
- Tests (`tests/unit/planning/validate-next-cycle.test.ts`, `diff-plan.test.ts`, `apply-action-loads.test.ts`): a hand-built previous cycle with two training days and one rest day; a compliant draft passes; a forged id, a wrong-exercise id, a reused id, an over-cap `sets`, a rep range the action did not propose, an `allowedActionId: null` row with no substitute action, a `sourceType: "inspiration"` row each fail with the right gate and path; the diff of that pair is pinned field by field; loads copied only where allowed.

### A2 — input block, prompt, gateway, doubles

- `src/domain/planning/contract.ts`: add `ReviewPromptData` and `PreviousCyclePromptData` (shapes in `plan.md`), and `review?: ReviewPromptData` on `PlanGenerationInput`. The model-output `planDraftSchema` is untouched and keeps refusing `targetLoadKg`.
- `src/server/ai/prompts/next-cycle-v1.ts`: `NEXT_CYCLE_PROMPT_VERSION = "next-cycle-v1"` and `buildNextCycleMessages(input)`. System message: the same numbered, checked rules as the first-cycle prompt (1–7, 9, 10 restated by importing the shared pieces where `first-cycle-v1.ts` exposes them; extract a helper into a shared module only if it removes duplication of more than a few lines), with rule 8 replaced by: every exercise kept from the previous cycle names one of its `offeredActions` ids as `allowedActionId` and copies that action's proposed targets exactly (or the previous targets when the action proposes nothing); an exercise may be replaced only where a `substitute_exercise` action is offered, and the replacement has `allowedActionId: null`; `sourceType` is `progression` when targets moved, else `established`; never a load. Explanations say in one sentence why the action was taken, addressed to the user; `summary` names what changed for the fortnight; `warnings` carries anything not honoured. User message: start date and trainable offsets as today, the minute budget, the profile block (`firstCycleProfileData` allowlist), the review block (`label="review"`, the `ReviewPromptData` minus `previousCycle`), the previous-cycle block (`label="previous-cycle"`, `JSON.stringify(input.review.previousCycle)` on one line so a stub can read it back), the candidates block. All three data blocks use `BLOCK.open`/`BLOCK.close` from `user-data-block.ts`.
- `omnirouter-gateway.ts` `generateWorkoutPlan`: choose `buildNextCycleMessages` and `NEXT_CYCLE_PROMPT_VERSION` when `input.cycleReviewId !== null` (and `input.review` present; throw a plain error when the review block is missing in that mode), else the first-cycle pair. Nothing else in the transport changes.
- `fake-gateway.ts`: `adaptedCycle(input)` reproduces `input.review.previousCycle` day for day (names, rest pattern, groups, order), sets each exercise's `allowedActionId` to the first offered action and applies its proposed targets, `sourceType` accordingly, explanation `Fake plan: applying "<kind>".`, a one-line summary. When `review` is absent in review mode keep today's round-robin behaviour so existing tests still hold. `failWith` gains `over_cap` (adds one set to the first exercise that has an action) next to `forged_action` and `outside_pool`. Read `tests/unit/fake-gateway.test.ts` first and keep every existing assertion green.
- `e2e/support/model-stub.mjs`: scenario `next_cycle_plan`: find the text between `<untrusted label="previous-cycle">` and the block close in the prompt, `JSON.parse` it, and answer a `PlanDraftPayload` (schema version from the prompt's expectations: read `src/server/ai/schemas/` for the exact field list) built exactly as the fake does. When the prompt carries no such block, answer the existing `not_json` body so a misrouted first-cycle request fails visibly rather than silently succeeding. Document the scenario in the file header.
- Tests: `tests/unit/next-cycle-prompt.test.ts` (every unblocked action id appears once, blocked ones never; the three blocks are labelled; the previous-cycle JSON round-trips through `JSON.parse` from the message text; prompt version string), `tests/unit/fake-gateway.test.ts` additions (review-mode reproduction, `over_cap`), and the gateway selection test in the existing OmniRouter transport test file (review mode picks the next-cycle messages and records `next-cycle-v1` as the prompt version).

## Implementation Steps

1. Both agents read `plan.md` in this directory, `src/domain/planning/contract.ts`, `validate-first-cycle.ts`, `src/domain/review/next-cycle.ts`, `src/domain/review/allowed-actions.ts`, `src/lib/reviews/contract.ts`. A2 also reads `first-cycle-v1.ts`, `user-data-block.ts`, `omnirouter-gateway.ts`, `fake-gateway.ts`, `e2e/support/model-stub.mjs`, `e2e/coach-conversation.spec.ts` (how scenarios are set).
2. Tests first for the gates and the diff; then code.
3. `pnpm typecheck`, `pnpm lint`, `pnpm prettier --check` on touched files, unit project. No integration, no build, no Playwright.

## Todo

- [x] A1: `GateId` widened; `validateNextCycle` with gates 11–13; `applyActionLoads`; `diffPlans`; `plan-diff.ts` contract; unit tests.
- [x] A2: `review` block on `PlanGenerationInput`; `next-cycle-v1.ts`; gateway prompt switch; fake gateway review mode and `over_cap`; stub `next_cycle_plan`; unit tests.

## Success Criteria

- Typecheck, lint, prettier and the unit project green for both agents; no file touched by both.
- The fake gateway's review-mode draft passes `validateNextCycle` against the same actions and previous cycle (A1 adds this cross-check test once A2's fake lands, or the controller does).

## Checkpoint 2026-09-08

Two agents, disjoint files, no conflicts; both runs were cut once by an API
limit and resumed from their transcripts. Two decisions beyond the requirements:
`ReviewAction` carries `blocked` and `PreviousCycleForGates` carries `unit`,
because gates 11/12 reason about unblocked actions and a proposed load is in the
user's unit while plan rows store kilograms. Gate 11 treats a row that names no
action but existed last cycle as held (targets must equal the previous row):
the assembler can leave an exercise with nothing unblocked, and both doubles
emit `allowedActionId: null` for it; only a row with no baseline is a
substitution or nothing. The cross-check landed in
`tests/unit/planning/validate-next-cycle.test.ts`: the fake gateway's
review-mode answer passes the gates against the same actions. The next-cycle
prompt shares its rule text with the first-cycle prompt through
`src/server/ai/prompts/plan-rules.ts`; the first-cycle output is unchanged.
Gates: typecheck, lint, prettier, unit + dom 159 files / 2101 tests. Reports:
`plans/reports/fullstack-260908-ai-next-cycle-a{1-gates-diff,2-prompt-gateway}.md`.
