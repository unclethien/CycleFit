---
title: "Phase 3 slice 4b: AI first cycle"
description: "Onboarding ends on a generated, validated 14-day draft the user edits and activates in the existing editor; a deterministic template stands in when AI is off or fails; every model call leaves an ai_runs row."
status: completed
priority: P1
effort: "6d"
branch: main
tags: [ai, planning, phase-3, pre-dogfood]
created: 2026-09-02
blockedBy: []
blocks: []
---

# Phase 3 slice 4b: AI first cycle

## Overview

Executes the accepted brainstorm
`plans/reports/brainstorm-260902-1943-ai-first-cycle.md` (option A). It is the
last code item in
`plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
step 4b (lines 152-162) and satisfies its open success criterion "Onboarding →
AI-generated first cycle → validated → approved → active (or template fallback
if AI unavailable); invalid drafts cannot activate" (line 196).

Verified against the tree on 2026-09-02 (HEAD `672451c`, all suites green,
pushed):

- `ai_runs` and `plan_drafts` exist in `src/server/db/schema/ai.ts` and nothing
  writes them. `training_cycles.source` is `manual | deterministic | ai` and
  `training_cycles.plan_draft_id` is a real FK. No migration is needed.
- `src/server/ai/gateway/types.ts` still uses `dayIndex` 1-14 and a required
  `allowedActionId`; `workout_days.day_offset`, `cyclePlanSchema` and every
  Phase 3 surface use 0-13, and cycle one has no allowed actions.
- `getAiGateway()` throws when `ENABLE_AI=true`. `FakeGateway` deals allowed
  actions round-robin and knows nothing about exercises.
- The AI env block is complete and optional in `src/server/env.ts` and
  `.env.example`; `ENABLE_AI=true` requires the gateway URL, key and four model
  roles. Tests pin `ENABLE_AI=false` (`playwright.config.ts:70`,
  `tests/integration/setup.ts:17`).
- Live probe (2026-08-25): strict `json_schema` is enforced; `stream: false`
  must be explicit; model, provider, cost, latency arrive as `x-omniroute-*`
  headers; `auto/*` aliases route non-deterministically.
- Dev KB (read-only count): 3240 active exercises; every one has a primary
  equipment row and a rank-1 movement pattern. `e2e/support/seed-catalog.ts`
  seeds equipment and muscles but no movement patterns;
  `tests/fixtures/exercise-catalog.ts` seeds patterns.
- `movement_restrictions` carries free text plus optional
  `movement_pattern_id` and `exercise_id`.
- `CycleEditor` (`src/features/cycles/cycle-editor.tsx`) already edits a draft
  cycle from `findEditableCycle` and activates through
  `POST /api/cycles/[cycleId]/activate`, which re-validates the persisted tree
  inside one transaction (`src/server/services/cycle-activation.ts`).
- `validatePlannedTargets` lives in
  `src/server/services/workout-domain-validation.ts` behind `server-only` but
  only imports `@/lib/workouts/modality`; it is pure.
- Zod is 4.4.3 (`z.toJSONSchema` available). `src/domain/` does not exist yet;
  `docs/ARCHITECTURE.md` reserves it for pure planning logic.

## Decisions (user 2026-09-02 via brainstorm, plus carried decisions)

1. **The generated draft is a draft `training_cycles` row reviewed in the
   existing editor** (option A). Generation writes `ai_runs` and `plan_drafts`,
   validates, then materializes the cycle with `source` and `plan_draft_id`
   set. Activation approves the draft; deleting it rejects it. Activation is
   still the single transaction that makes anything live, exactly as for manual
   drafts.
2. **`ENABLE_AI=false` runs the template directly, not `FakeGateway`.** The
   template is the "deterministic equivalent" `docs/AI_ARCHITECTURE.md` names;
   a fake plan is not something a dev should see as a product path. The fake
   remains the test binding for the structured-output pipeline.
3. **One server-selected candidate pool feeds both paths.** Filtered by the
   user's equipment, linked restrictions and difficulty ≤ experience; capped
   per movement pattern; the model may only cite ids in it. Gates 3, 4, 5
   therefore hold by construction and the prompt stays bounded.
4. **One validator, run twice.** `validateFirstCycle` runs at generation and
   again inside `activateCycle` for cycles that carry a `plan_draft_id`.
   Manual cycles keep today's activation checks unchanged.
5. **Contract fixes before any schema exists:** `dayOffset` 0-13,
   `allowedActionId` nullable, `schemaVersion`, `warnings[]`, planned-exercise
   fields that match `cyclePlanSchema`.
6. **First cycle never sets `targetLoadKg`.** There is no history; the logger's
   own entry is the first data point. Rep ranges, sets, rest, effort target
   and progression strategy are set.
7. **Template shape by count of available days:** 2-3 full body, 4
   upper/lower, 5-6 push/pull/legs plus, 7 treated as 6. Week two mirrors week
   one. Novelty is honored by the model only.
8. **`OmniRouterGateway` implements `generateWorkoutPlan` only**; the three
   other methods throw "not implemented" until their slices.
9. **Planner call is synchronous with a 120 s per-request timeout**, one repair attempt on
   Zod failure, bounded transport retry (2, short backoff), then the template.
   The UI shows a generating state. Raised from 45 s on 2026-09-05 after the
   selected subscription route required about a minute for a valid full plan.
10. **Free-text restrictions reach the prompt as labeled data only.** The
    template cannot honor them and the review banner says so.
11. **Regenerate is offered only when AI is on.** With AI off it would return
    the same template.
12. **Timebox 1.5 weeks (to 2026-09-13).** Overrun response is pre-decided
    (whole-app plan contingency): ship Phases 1, 2 and 4 without Phase 3.
    Phase 3 is therefore sequenced after Phase 2 and Phase 4 does not depend
    on it.

## Non-goals

- Cycle reviews, `allowed_actions`, adapting a second cycle, diff against a
  previous cycle (Phase 4/5).
- Inspiration exercises, `analyzeExerciseMedia`, `summarizeWorkout` over HTTP.
- A background job system, streaming responses, a Settings toggle for AI.
- Rescheduling, device checks, dogfooding.
- New env vars, new migrations, new snapshot keys or operation kinds.

## Constraints

- Safety chain from `docs/AI_SAFETY.md` is non-negotiable: model output → Zod
  → domain gates → `plan_drafts` → human approval → transactional write. The
  model never writes training rows.
- `ENABLE_AI=false` makes zero requests to `AI_GATEWAY_BASE_URL` (asserted).
- `AI_GATEWAY_API_KEY` never appears in logs, `ai_runs` or errors.
- `/today` and `/workout` stay `force-static`; nothing here touches them
  beyond one link's copy.
- `pnpm verify` green after every phase; `pnpm verify` before any
  `pnpm test:e2e`; the integration project never runs from two processes.
- Existing e2e test ids stay valid or the spec changes in the same phase:
  `save-onboarding`, `no-cycles`, `new-cycle-link`, `cycle-form`,
  `day-card-*`, `activate-cycle`, `today-plan-link`.
- Stage explicit paths. Conventional commits, one per phase, no AI references,
  no plan ids or phase numbers in code, tests, or commit messages.
- Subagents only with the user's approval.

## Phases

| #   | Phase                                                                                 | Status | Depends on |
| --- | ------------------------------------------------------------------------------------- | ------ | ---------- |
| 1   | [Contract, candidate pool, validator, template](./phase-01-start.md)                  | Done   | —          |
| 2   | [Generation service, drafts and approval](./phase-02-generation-service.md)           | Done   | 1          |
| 3   | [OmniRouter gateway and first-cycle prompt](./phase-03-omnirouter-gateway.md)         | Done   | 2          |
| 4   | [Onboarding flow, review banner, e2e, docs](./phase-04-onboarding-flow-and-review.md) | Done   | 2          |

Phase 3 and Phase 4 are independent of each other. If the timebox slips,
Phase 3 is the one deferred (decision 12). **Cook order is 1, 2, 4, 3**
(validation decision): the onboarding journey ships on the template before
the model call exists, so an overrun cuts the gateway, not the journey.

Relation to `plans/260903-0934-opengym-look-on-cyclefit/` (accepted
2026-09-03): Phases 1-3 of this plan are unaffected. Phase 4 renders its
banner and draft review with that plan's Phase 2 primitives, so it waits for
that phase; the full sync-back of file lists and test ids lands in that
plan's Phase 1.

## Success Criteria

- [x] A new user completes onboarding and lands on `/plan/[cycleId]` showing a
      14-day draft with days only on the chosen weekdays, a source label, the
      summary and any warnings; one target edit saves; "Start this cycle"
      activates it; `/today` shows the first workout (e2e, `ENABLE_AI=false`).
- [x] With `ENABLE_AI=false` no `fetch` to the gateway occurs (unit test with a
      throwing stub); the draft is `source=deterministic`, `ai_run_id` null.
- [x] With `ENABLE_AI=true` and `fetch` mocked: success writes
      `ai_runs.status=succeeded` with header metadata, `plan_drafts.status=draft`,
      cycle `source=ai` with `plan_draft_id`; malformed then repaired →
      `repair_attempted=true`, `repaired=true`; repair fails →
      `failed_validation`, draft `invalid`, template cycle created; timeout →
      `status=timeout`, template cycle created; the user always gets a cycle.
- [x] One rejecting fixture per applicable gate (1, 2, 3, 4, 5, 7, 8, 9) names
      that gate; a clean fixture passes; an exercise deactivated after
      generation makes activation refuse with `invalid`.
- [x] Template: 2, 3 → full body; 4 → upper/lower; 5, 6, 7 → push/pull/legs
      plus; every day fits `max_workout_minutes`; only pool exercises; same
      input twice → identical draft.
- [x] `FakeGateway` emits a valid first-cycle draft (0-13, pool ids) and its
      unit test pins determinism.
- [x] `plan_drafts.status` becomes `approved` on activation, `rejected` on
      draft delete, `superseded` on regenerate; `ai_runs.user_approved` set on
      approve or reject.
- [x] `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` all green; no
      new env var; no migration.
- [x] Manual: with `AI_PLANNER_MODEL` pinned and `ENABLE_AI=true` on the dev
      server, onboarding produces an `ai`-sourced draft; the run row shows the
      resolved model.
      Browser smoke passed 2026-09-05 after persisting the selected model and
      restarting the dev server: HTTP 201, visible "Suggested By AI", `source=ai`,
      provider `antigravity`, resolved `claude-opus-4-6-thinking`, 74,733 ms.
- [x] Parent Phase 3 file: revision-log entry for 4b, criterion line 196
      ticked; whole-app `plan.md` Phase 3 row updated.

## Docs impact

- `docs/AI_SAFETY.md` "The safety chain": one sentence that the approved
  draft is materialized as a draft cycle before approval and activation is
  the transactional write; gate list note that gates 10-13 are not applicable
  to cycle one.
- `docs/AI_ARCHITECTURE.md` "ENABLE_AI=false behavior": the first-cycle
  template runs directly; "Structured-output strategy": first-cycle fallback
  is the template; `index.ts` comment no longer says Phase 5.
- `docs/DATA_MODEL.md` `plan_drafts` paragraph: approval marks the draft and
  activates the already-materialized cycle.
- `docs/PRODUCT_SPEC.md`: unchanged (§18 already describes this).

## Risks

- **Strict JSON schema shape.** OpenAI-style strict mode needs every property
  required and `additionalProperties: false`; the Zod schema must use
  `.nullable()` rather than `.optional()`. Signal: 400 from the gateway on the
  first live call. Response: adjust the emitted JSON schema, not the Zod type.
- **Pattern slugs are minted by the importer.** `movement_patterns.slug` is
  `slugify(name)` from the dataset at import time; no file in the repo lists
  the real slugs. Response (validation decision): one exported
  `TEMPLATE_PATTERN_SLUGS` constant feeds the bucket map, the integration
  fixture and the e2e seed, and Phase 1 records a read-only dev-DB query
  proving every slug exists.
- **Pool too thin for a home setup.** A user with only `bodyweight` may have
  no candidates for a pattern bucket. Signal: template emits a warning and a
  shorter day. Response: warnings in the banner; the editor is the fix.
- **Free-text restrictions unenforceable.** Recorded in decision 10.
- **Timebox.** Recorded in decision 12; Phase 3 is the deferrable unit.
- **e2e seed lacks movement patterns.** Phase 4 extends the seed before the
  journey runs; until then the template would emit only warnings in e2e.

## Unresolved questions

No model-selection or onboarding questions remain. User selected
`agy/claude-opus-4-6-thinking`, approved the protected configuration edit, and
the restarted dev server passed live browser onboarding on 2026-09-05. Details
and the remaining release-verification limitations are in the gateway phase
notes; the parent Phase 3 still owns rescheduling, device checks, and dogfooding.

## Validation Log

### Session 1 (2026-09-02, standard tier: fact checker + contract verifier)

**Verification.** Every Overview claim holds at HEAD `672451c`. Contract
callers are as narrow as assumed: `createCycle` has one caller
(`src/app/api/cycles/route.ts:34`), `activateCycle` and `deleteDraftCycle`
one route each, the planner types reach only `fake-gateway.ts` and its unit
test. `validatePlannedTargets` has a second caller in
`src/server/repositories/sessions.ts:411`; the Phase 1 re-export covers it.
`pick-day-*` ids come from `src/features/forms/fields.tsx:123`.

Two claims failed:

- Phase 2 promised a `412 not_onboarded` response; `ApiErrorCode` in
  `src/server/http/request.ts` has no 412 and the activate route maps its
  reasons onto existing codes.
- Phase 1 checked bucket-map slugs against
  `tests/fixtures/exercise-catalog.ts`, whose `MOVEMENT_PATTERNS` are
  `horizontal-push`, `vertical-pull`, `squat`; real slugs are minted by
  `src/server/imports/exercise-database/importer.ts:353` (`slugify(name)`) and
  appear nowhere in the repo.

Two omissions: Phase 4 did not list `tests/dom/cycle-editor.test.tsx`
(renders a manual cycle, needs the banner case); the empty-state link copy is
"New cycle", not "Plan manually". `e2e/offline-workout.spec.ts:74-78` onboards
and expects `/today`, so the Phase 4 adjustment is certain, not conditional.

**Decisions (user, 2026-09-02):**

| #   | Question                  | Decision                                                                                                                                    |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | Not-onboarded status      | `409 conflict`, message "Finish onboarding first." No new `ApiErrorCode`.                                                                   |
| V2  | Bucket-map slug guard     | Shared `TEMPLATE_PATTERN_SLUGS` constant used by the map, the integration fixture and the e2e seed, plus a recorded read-only dev-DB check. |
| V3  | Cook order                | 1, 2, 4, 3. Phase numbering unchanged; Phase 3 runs last because it is the deferrable unit.                                                 |
| V4  | Activation re-check scope | Generated cycles only (`plan_draft_id` set). Manual drafts activate exactly as today. Confirms decision 4.                                  |
| V5  | Generation trigger        | Inside the onboarding submit: save, generate, land on `/plan/[id]`. Error path shows a "Plan manually" link. Confirms the Phase 4 design.   |

**Propagated:** phase-01 (constant, fixture, dev-DB check, risk), phase-02
(status code, criteria), phase-03 (sequencing note), phase-04 (test file,
link copy, seed source, offline spec). Markers
`<!-- Updated: Validation Session 1 -->` sit at each edit.
