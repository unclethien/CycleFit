---
title: "Phase 2: Generation service, routes and activation"
status: completed
---

# Phase 2: Generation service, routes and activation

## Overview

The IO around phase 1: read the review and the previous cycle, ask the gateway,
gate, fall back, store the draft with its diff and provenance, expose it, and
re-gate at activation. One agent, in parallel with phase 3 against the contracts
fixed in `plan.md`.

## Requirements

- `src/server/services/ai-next-cycle.ts` → `generateNextCycle(userId, cycleId, options: { regenerate?: boolean; now?: Date })` returning
  `{ ok: true; cycleId; existing; source: "ai" | "deterministic"; summary; warnings; fallbackReason: string | null } | { ok: false; reason: "no_review" | "stale_review" | "already_active" | "not_onboarded" | "ai_disabled" }`.
  - `ai_disabled` when `getAiGateway()` is null. Eligibility otherwise as `createDeterministicNextCycle` decides it (share its checks; extract a helper in `deterministic-plan.ts` rather than copying).
  - Existing draft cycle with `previousCycleId = cycleId` → `{ existing: true }` unless `regenerate`, in which case delete that draft cycle the way `generateFirstCycle`'s regenerate does (read it; reuse its deletion path) before generating.
  - Input assembly: `loadPlanningContext` for profile, candidates and gates (pass `planning.gates` untouched, as the deterministic service does); `startsOn = nextCycleStart(endsOn, today)`; the previous cycle from `findReviewEvidence` rotated by the exported helper from `src/domain/review/next-cycle.ts`; `allowedActions` = the review's unblocked actions mapped to `{ id, exerciseId, kind: action, description: explanation }`; `review` = `ReviewPromptData` built from the stored review's metrics (the allowlisted fields in `plan.md`, nothing else — no free text from check-ins).
  - Gateway call, then `validateNextCycle`. On a non-ok outcome or gate failure: `insertDraft({ status: "invalid", validationErrors, aiRunId, cycleReviewId })` as `askTheModel` does, then build `buildDeterministicDraft` and continue with `source: "deterministic"` and `fallbackReason` (`"model_unavailable"`, `"invalid_output"`, `"failed_gates"`). On success `source: "ai"`.
  - `applyActionLoads`, then `diffPlans(previousRotated, draft, names)`, then in one transaction `insertDraft({ ..., diff })` and `createCycle({ source, planDraftId, previousCycleId: cycleId })`. `insertDraft` gains `diff?: PlanDiff | null` (`src/server/repositories/plan-drafts.ts`).
- `deterministic-plan.ts`: `createDeterministicNextCycle(userId, cycleId, now, { replaceDraft })`: with `replaceDraft` and an existing `draft` cycle for this review, delete it in the same transaction that creates the deterministic one. Also write the diff for the deterministic draft so the plan screen shows it.
- `src/server/repositories/cycle-editor.ts`: `EditableCycle` gains `previousCycleId: string | null` and `diff: PlanDiff | null` (parsed with `planDiffSchema`; `null` when absent or unparsable, never a throw). Both `findEditableCycle` paths fill them.
- `cycle-activation.ts` `revalidateStoredCycle`: when the draft has a `cycleReviewId`, load the review's actions and the previous cycle (rotated to the draft's `startsOn`) and run `validateNextCycle`; refuse with the existing "no longer fits" outcome on failure. Manual cycles keep skipping the gates.
- Routes (`requireApiUser`, `force-dynamic`):
  - `src/app/api/cycles/[cycleId]/review/ai-plan/route.ts` `POST` body `{ regenerate?: boolean }` (zod, default false) → 200 the ok result; 409 `{ reason }` for the five refusals; 404 unknown cycle; 400 `invalid` body.
  - `.../review/deterministic-plan/route.ts` body `{ replaceDraft?: boolean }`.
- `src/lib/reviews/review-client.ts`: `postAiPlan(cycleId, { regenerate })`, `postDeterministicPlan(cycleId, { replaceDraft })` with zod-parsed responses (add the schemas to `src/lib/reviews/contract.ts`: `nextCycleResultSchema`, `nextCycleRefusalSchema`). Phase 3 imports these names; keep them exactly.
- Tests:
  - `tests/integration/ai-next-cycle.test.ts` with the fake gateway wired the way `first-cycle-generation.test.ts` wires it: happy path (draft `aiRunId` set, `cycleReviewId` set, `diff` parses, `ai_runs` row `ok`, cycle `source: "ai"`, `previousCycleId`); `forged_action` and `over_cap` fakes → `invalid` draft recorded, deterministic draft created, `fallbackReason: "failed_gates"`; gateway `down` → `"model_unavailable"`; `existing` on a second call; `regenerate` yields a new cycle id and the old draft is gone; `replaceDraft` on the deterministic route swaps the draft; `ENABLE_AI` off → `ai_disabled`; activation of the AI draft completes the old cycle and activates the new one in one transaction; activation refuses when the stored review's actions no longer cover the draft (mutate an `allowed_actions` row in the test).
  - Route tests next to `first-cycle-generation-route.test.ts` for the status codes.
  - Run the integration project once, only for the new file plus `deterministic-next-cycle`, `cycle-review`, `first-cycle-generation` and `plan-replacement`.

## Implementation Steps

1. Read `plan.md`, phase 1's modules, `first-cycle-generation.ts`, `deterministic-plan.ts`, `cycle-review.ts`, `cycle-activation.ts`, `repositories/{reviews,plan-drafts,cycle-editor}.ts`, `api/cycles/generate/route.ts`, `api/cycles/[cycleId]/review/deterministic-plan/route.ts`, `tests/integration/{first-cycle-generation,deterministic-next-cycle}.test.ts`.
2. Repository additions, service, activation, routes, client; tests alongside.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files, unit project, the named integration files once.

## Todo

- [x] `generateNextCycle` with eligibility, regenerate, gateway call, gates, fallback, loads, diff, provenance.
- [x] `replaceDraft` on the deterministic service and its diff.
- [x] `EditableCycle.previousCycleId` and `diff`; `insertDraft.diff`.
- [x] Activation re-runs the review gates for review drafts.
- [x] Routes and client; integration and route tests green.

## Success Criteria

- The integration file proves every row of the ladder above, and the existing `deterministic-next-cycle`, `cycle-review`, `first-cycle-generation` and `plan-replacement` suites still pass.
- No provider call is possible from a test: the gateway in tests is always the fake.

## Checkpoint 2026-09-08

Shipped in `e0bd8bb` with `cd85fb3`. Decisions the requirements left open:
`fallbackReason` lives in the stored draft payload (the app-written
`storedPlanDraftSchema` gained the field, the model-output schema still refuses
it) and is read back through `readDraftDigest`, so the plan screen can still say
why the engine's plan stands in after a reload; no migration. Activation re-gates
the stored draft payload rather than the plan tree, because `allowedActionId` is
not a column on planned exercises and the gates judge what a generator proposed,
not the user's later edits. The refusal enum carries `draft_exists`, `not_found`
and `invalid` beside the five named here, since the deterministic route already
spoke them. One fix after the browser run: the prompt listed each exercise's
offers with the last proposal-carrying one first, which put `no_change` (it
carries the current targets) ahead of the engine's decision, so the model held
everything; the six engine kinds now lead and the integration suite pins that
every enacted action is one of them. Integration once: 47 files / 778 tests.
Report: `plans/reports/fullstack-260908-ai-next-cycle-b1-service-routes.md`.
