---
title: "Review-driven AI next cycle"
description: "The model plans the next fortnight from the cycle review and the engine's allowed actions; the user sees the diff and approves, edits, rejects, regenerates or takes the deterministic plan instead."
status: completed
priority: P1
effort: "3d"
tags: [ai, planning, review, m4]
created: 2026-09-08
parent: ../260824-1805-cyclefit-whole-app-implementation/phase-05-ai-planner.md
---

# Review-driven AI next cycle

Child plan of the whole-app plan's
[Phase 5: AI Planner](../260824-1805-cyclefit-whole-app-implementation/phase-05-ai-planner.md).
Everything here builds on the cycle review slice
(`plans/260908-1639-cycle-review-and-deterministic-next-cycle/`): the review,
its allowed actions and the deterministic next cycle already exist and stay the
path the app takes when the model is off or its plan fails a gate.

## Overview

**Outcome.** After a cycle is reviewed, a user with AI enabled can ask the model
for the next fortnight. The model receives the review, the previous cycle's
structure and only the engine's unblocked actions; its draft is gated (every
`allowedActionId` must be one this review offered, targets may not exceed what
the named action allows, no inspiration exercises), loads come from the engine's
action rather than the model, a diff against the previous cycle is precomputed
into `plan_drafts.diff`, and the plan screen shows that diff with the model's
explanations and warnings. The user approves (activates, which completes the old
cycle in the same transaction as today), edits in the existing editor, rejects
(discards the draft), regenerates, or replaces the draft with the deterministic
plan. With `ENABLE_AI=false` nothing changes: the review screen offers only the
deterministic plan.

**Constraints.** No schema migration (the `plan_drafts.diff` and
`cycle_review_id` columns exist). No provider or model change; the OmniRouter
gateway keeps its transport, repair pass and `ai_runs` accounting, and only the
prompt differs by mode. CI makes no provider calls: unit tests use `FakeGateway`,
the browser journey uses the e2e model stub. The model never names a weight: the
output schema keeps refusing `targetLoadKg`; the app copies the load from the
named action. Gates run on generation and again at activation. Plan and phase
labels stay out of code and commit messages.

**Non-goals.** The inspiration pipeline (gate 13 refuses `sourceType:
"inspiration"` outright; `introduce_inspiration_exercise` stays blocked), volume
limits as a separate gate 10 (the allowed-action cap covers what the engine
offers), coach-chat plan changes, live smoke against the real endpoint, phone
verification, the 14-day real-data acceptance criterion of the parent phase.

## Goals

| #   | Goal                                                                                                                        | Priority |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | A reviewed cycle can be followed by a model-planned draft that passes the allowed-action and progression gates.             | P1       |
| 2   | Every model draft carries a stored diff against the previous cycle and the plan screen renders it with explanations.        | P1       |
| 3   | Approve, edit, reject, regenerate and use-deterministic all work from the drafted plan; approval is one transaction.        | P1       |
| 4   | Failure paths (down, not JSON, forged action, over-cap targets, outside pool) fall back to the deterministic draft, logged. | P1       |
| 5   | `ENABLE_AI=false` behaves exactly as today; the browser journey runs against the stub with nothing leaving the machine.     | P1       |

## Design

### Inputs to the model

`PlanGenerationInput` gains an optional `review` block, present only when
`cycleReviewId` is set:

```ts
type ReviewPromptData = {
  window: { startsOn: string; endsOn: string };
  adherencePct: number;
  setCompletionPct: number;
  completedWorkouts: number;
  scheduledWorkouts: number;
  records: number;
  missingData: string[];
  previousCycle: PreviousCyclePromptData;
};
type PreviousCyclePromptData = {
  days: {
    dayOffset: number; // already rotated to the new start (see below)
    name: string;
    isRest: boolean;
    exercises: {
      exerciseId: string;
      name: string;
      sets: number | null;
      repMin: number | null;
      repMax: number | null;
      targetDurationSeconds: number | null;
      targetRir: number | null;
      targetRpe: number | null;
      restSeconds: number | null;
      progressionStrategy: string;
      groupId: string | null;
      status: string; // review status: first | up | hold | deload | off | pain
      offeredActions: {
        id: string;
        kind: string;
        proposed: {
          sets: number | null;
          repMin: number | null;
          repMax: number | null;
          targetDurationSeconds: number | null;
        } | null; // never a load
      }[]; // unblocked only, the engine's progression action first
    }[];
    groups: PlanDraftGroup[];
  }[];
};
```

`allowedActions` (the existing field) lists the same unblocked actions as
`{ id, exerciseId, kind, description: explanation }`. Blocked actions are never
sent. The previous cycle is presented already rotated by
`nextCycleStart`/`phaseShift` (reuse from `src/domain/review/next-cycle.ts`) so
"day offset 0" means the same thing in the prompt, the gates and the diff.

### Gates

`src/domain/planning/validate-next-cycle.ts` runs `validateFirstCycle` (gates
1–9 unchanged) and then:

- **Gate 11 — progression caps.** For an exercise with a non-null
  `allowedActionId`: `sets`, `repMin`, `repMax`, `targetDurationSeconds` must
  equal the action's `proposed` value where `proposed` is non-null, and the
  previous cycle's value where the action proposes nothing (`keep`,
  `no_change`, `substitute_exercise`, `change_rep_range` with unchanged range).
  For an exercise with `allowedActionId: null` (new to the plan): allowed only
  when a `substitute_exercise` action exists for a previous exercise on the same
  day that is absent from the draft; targets then must not exceed the replaced
  exercise's sets and rep range.
- **Gate 12 — allowed-action ids.** Every non-null `allowedActionId` is one of
  this review's unblocked action ids, references the same `exerciseId` the
  draft row names, and is used at most once per day.
- **Gate 13 — inspiration.** `sourceType` must be `established` or
  `progression`; anything else fails.

`GateId` widens to include `11 | 12 | 13`; `GateError` shape unchanged so the
`validationErrors` column and the existing UI copy keep working.

### Loads and diff

`applyActionLoads(draft, actions, previous)` (pure) copies the previous cycle's
load, or the action's proposed load, into `targetLoadKg` for externally loaded
rows the same way `buildDeterministicDraft` does; the model output never carries
one. `diffPlans(previous, next)` (pure) produces:

```ts
type PlanDiff = {
  schemaVersion: 1;
  summary: {
    added: number;
    removed: number;
    changed: number;
    kept: number;
    moved: number;
  };
  days: {
    dayOffset: number;
    kind:
      "kept" | "changed" | "added" | "removed" | "rest_to_workout" | "workout_to_rest";
    changes: PlanDiffChange[];
  }[];
};
type PlanDiffChange =
  | {
      kind: "added";
      exerciseId: string;
      name: string;
      after: DiffTargets;
      explanation: string;
    }
  | { kind: "removed"; exerciseId: string; name: string; before: DiffTargets }
  | {
      kind: "targets";
      exerciseId: string;
      name: string;
      before: DiffTargets;
      after: DiffTargets;
      fields: string[];
      allowedActionKind: string | null;
      explanation: string;
    }
  | {
      kind: "kept";
      exerciseId: string;
      name: string;
      allowedActionKind: string | null;
      explanation: string;
    }
  | {
      kind: "moved";
      exerciseId: string;
      name: string;
      fromDayOffset: number;
      toDayOffset: number;
      explanation: string;
    };
type DiffTargets = {
  sets;
  repMin;
  repMax;
  targetDurationSeconds;
  targetLoadKg;
  targetRir;
  targetRpe;
  progressionStrategy;
};
```

Zod schema and types live in `src/lib/cycles/plan-diff.ts` (shared by server
and client, like `src/lib/reviews/contract.ts`); the pure builder in
`src/domain/planning/diff-plan.ts`. The diff is written to `plan_drafts.diff`
for every draft the app creates from a review — the model's and the
deterministic one alike — so the plan screen renders both the same way.

### Service and routes

`src/server/services/ai-next-cycle.ts` → `generateNextCycle(userId, cycleId,
{ regenerate })`, mirroring `generateFirstCycle`'s ladder: eligibility
(`no_review`, `stale_review`, `already_active`, `not_onboarded`,
`ai_disabled`), existing draft returned unless `regenerate` (then the draft
cycle is deleted first, as the first-cycle regenerate does), assemble input,
call `getAiGateway().generateWorkoutPlan`, gate, on failure insert an `invalid`
draft with `validationErrors` and fall back to `buildDeterministicDraft`, apply
loads, diff, `insertDraft({ aiRunId, cycleReviewId, diff })`, `createCycle({
source, planDraftId, previousCycleId })`. Returns
`{ cycleId, existing, source, summary, warnings, fallbackReason }`.

Routes under `src/app/api/cycles/[cycleId]/review/`:

- `POST ai-plan` body `{ regenerate?: boolean }` → 200 the result above; 409
  `{ reason }` for the eligibility failures; 404 unknown cycle.
- `POST deterministic-plan` body gains `{ replaceDraft?: boolean }`: when true
  and the existing draft cycle for this review is a `draft`, delete it and build
  the deterministic one in the same transaction (the "use deterministic
  instead" action).

`EditableCycle` (`src/server/repositories/cycle-editor.ts`) gains
`previousCycleId: string | null` and `diff: PlanDiff | null` read from the
draft row. Activation (`revalidateStoredCycle` in `cycle-activation.ts`) runs
the review gates again when the draft has a `cycleReviewId`, using the stored
review's actions.

### Interface

Review screen: an "Ask AI to plan the next cycle" button
(`data-testid="use-ai-plan"`) beside "Use deterministic plan", rendered only
when AI is enabled; posts `ai-plan`, then navigates to `/plan/<cycleId>`. When a
draft already exists both buttons read "Open the drafted plan".

Plan screen for a draft with `previousCycleId`: a "Changes from your last
cycle" panel (`data-testid="plan-diff"`) above the editor with the summary
counts, one card per changed day and per change (`plan-diff-change-<exerciseId>`
with before → after targets in the profile's unit, the action kind chip and the
explanation), kept exercises collapsed behind a count, warnings from the draft.
Actions: Activate (exists), edit in place (exists), Discard (exists; label
"Reject this plan" on a review draft), Regenerate (the banner button, now
posting `ai-plan` with `regenerate` when `previousCycleId` is set), "Use the
deterministic plan instead" (`data-testid="use-deterministic-instead"`, posts
`deterministic-plan` with `replaceDraft`). A deterministic fallback shows the
reason line from `fallbackReason`.

### Test doubles

`FakeGateway.adaptedCycle` reproduces `input.review.previousCycle` (same days,
groups, order), sets each exercise's `allowedActionId` to its first offered
action and applies that action's proposed targets; `failWith` gains
`over_cap` (targets above the action) alongside the existing `forged_action`
and `outside_pool`. The e2e model stub gains a `next_cycle_plan` scenario that
parses the `previous-cycle` block out of the prompt and answers the same way,
so the browser journey exercises the real gateway, gates, diff and activation.

## Phases

| #   | Phase                                                                                                        | Status    | Owner / wave                       |
| --- | ------------------------------------------------------------------------------------------------------------ | --------- | ---------------------------------- |
| 1   | [Phase 1: Gates, diff and prompt](./phase-01-gates-diff-and-prompt.md)                                       | Completed | Wave A — two agents, disjoint dirs |
| 2   | [Phase 2: Generation service, routes and activation](./phase-02-generation-service-routes-and-activation.md) | Completed | Wave B — one agent                 |
| 3   | [Phase 3: Draft review interface, journeys and docs](./phase-03-draft-review-interface-journeys-and-docs.md) | Completed | Wave B — one agent, parallel to 2  |

Phase 1 is serial and lands first. Phases 2 and 3 run in parallel against the
contracts fixed in this file (`EditableCycle.previousCycleId`/`diff`, the
`ai-plan` route shape, `replaceDraft`, the test ids, the stub scenario name).
The controller runs the browser suite only after both land.

## File ownership

| Wave | Agent | Owns                                                                                                                                                                                                                                                                                               |
| ---- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | A1    | `src/domain/planning/validate-next-cycle.ts`, `src/domain/planning/diff-plan.ts`, `src/domain/planning/apply-action-loads.ts`, `src/lib/cycles/plan-diff.ts`, `GateId` widening in `validate-first-cycle.ts`, `tests/unit/planning/*` for these                                                    |
| A    | A2    | `src/domain/planning/contract.ts` (`review` block, `ReviewPromptData`), `src/server/ai/prompts/next-cycle-v1.ts`, `omnirouter-gateway.ts` prompt switch, `fake-gateway.ts`, `e2e/support/model-stub.mjs`, `tests/unit/{next-cycle-prompt,fake-gateway,omnirouter-*}.test.ts`                       |
| B    | B1    | `src/server/services/ai-next-cycle.ts`, `deterministic-plan.ts` (`replaceDraft`), `cycle-activation.ts` (review gates), `repositories/{cycle-editor,plan-drafts,reviews}.ts` additions, routes under `api/cycles/[cycleId]/review/`, `src/lib/reviews/review-client.ts`, integration + route tests |
| B    | C1    | `src/features/reviews/*`, `src/features/cycles/{plan-diff-panel,generated-draft-banner,cycle-editor}.tsx`, `src/lib/cycles/{generate,labels}.ts`, `app/(app)/review/[cycleId]/page.tsx`, `e2e/ai-next-cycle.spec.ts`, `playwright.config.ts` testMatch, DOM tests, `docs/*`                        |

## Success Criteria

- [x] Unit: gates 11–13 accept the FakeGateway's honest draft and refuse a forged id, an over-cap target, a reused id, an inspiration row; `diffPlans` output pinned on a hand-built pair; `applyActionLoads` never writes a load the action or previous cycle did not carry.
- [x] Unit: the next-cycle prompt carries every unblocked action and no blocked one, labels the review and previous cycle as untrusted data, and the gateway selects it by `cycleReviewId`; the ten failure/repair paths are covered with `FakeGateway` and the OmniRouter transport tests.
- [x] Integration (`ENABLE_AI` on with `FakeGateway`): review → `ai-plan` → draft with `aiRunId`, `cycleReviewId`, populated `diff`; activation completes the old cycle and starts the new one in one transaction; a forged-action fake falls back to the deterministic draft and records an `invalid` draft; `regenerate` replaces the draft; `replaceDraft` swaps it for the deterministic one; `ENABLE_AI=false` → 409 `ai_disabled` and the deterministic path unchanged.
- [x] Browser (`chromium-ai`, stub): finished cycle → review → "Ask AI" → plan screen shows the diff panel, source "Suggested by AI", explanations → Activate → plan list shows old Completed, new Active; Today shows the new cycle. A second journey with the stub `down` lands on the deterministic fallback with its reason line. The `chromium` project (AI off) still passes unchanged.
- [x] `pnpm typecheck`, `pnpm lint`, prettier, unit + dom, integration once, worktree build all green; no new migration; no provider call in any test.
- [x] Docs: PRODUCT_SPEC §18 and §27 (journeys 17/18 wording, new journey), AI_ARCHITECTURE (review mode, prompt version, load rule), AI_SAFETY (gates 11–13 as shipped, gate 10 deferred and why), DATA_MODEL (`plan_drafts.diff` populated).
- [ ] Not claimed here: the parent phase's 14-day real-data criterion, phone verification, live model verification.

## Risks

- **Model drafts fail gate 11 often** (targets drift from the action's proposal): the fallback keeps the user moving; the `invalid` drafts and `ai_runs` show the rate. Signal: more fallbacks than successes in the dev database → tighten the prompt's target rule before touching the gate.
- **Rotation mismatch**: prompt, gate and diff must all see the same rotated previous cycle. One helper (`rotatePreviousCycle` in `src/domain/review/next-cycle.ts`, exported) feeds all three.
- **Stub parsing the prompt**: the `previous-cycle` block is JSON inside the untrusted-data markers; the stub reads between the markers. A prompt reformat that breaks it fails the AI journey loudly, which is the intended coupling.
- **Two agents in wave B touch the banner's regenerate**: C1 owns the component and the client hook; B1 owns only the route. The hook posts to `ai-plan` when `previousCycleId` is set and to `/api/cycles/generate` otherwise.

## Checkpoint 2026-09-08

Commits `e09da67` (gates, diff, prompt, doubles), `e0bd8bb` (service, routes,
activation re-gate, interface, journeys, docs), `cd85fb3` (engine's decision
offered first). Gates at `cd85fb3`: prettier, lint, typecheck; unit + dom 2129
tests; integration once 778; worktree build; 57 browser journeys. Not pushed.
Open: the parent phase's 14-day real-data review, phone check of the diff panel,
gate 10 (volume limits) deferred, `fallbackReason` is a payload field rather
than a column, the review's `no_change` offer carries the current targets and
so looks like a decision to any reader that sorts by "has a proposal".

<!-- slug: review-driven-ai-next-cycle -->
