---
phase: 2
title: "Generation service, drafts and approval"
status: pending
priority: P1
effort: "1.5d"
dependencies: [1]
---

# Phase 2: Generation service, drafts and approval

## Overview

Write the two AI tables for the first time, add the generation service that
turns a profile into a draft cycle through the fallback ladder, expose it on
one route, and tie approval and rejection to activation and deletion. With
`ENABLE_AI=false` (every test, current dev) the ladder resolves to the
template; the gateway pipeline is exercised with `FakeGateway` bound as a
test seam. No UI in this phase.

## Requirements

- Functional:
  - `POST /api/cycles/generate` body `{ regenerate?: boolean }`:
    - 409 `already_active` when the user has an active cycle;
    - 200 `{ cycleId, existing: true }` when a generated draft exists and
      `regenerate` is not set;
    - otherwise runs generation and returns 201
      `{ cycleId, source, summary, warnings }`;
    - 409 `conflict` with the message "Finish onboarding first." when
      `onboarded_at` is null. No new `ApiErrorCode`; the route keeps a
      reason → code map like the activate route's `FAILURES`.
      <!-- Updated: Validation Session 1 - V1 -->
    - 409 for an active cycle keeps the message "You already have an active
      cycle." so the two conflicts read differently on screen.
  - Generation service `generateFirstCycle(userId, { regenerate })`:
    1. load profile, pool, restrictions (Phase 1 repository);
    2. `startsOn` = today in the user's timezone (`user_profiles.timezone`);
    3. if `env.ENABLE_AI` is false → template; else call
       `getAiGateway().generateWorkoutPlan`, validate, and on any failure
       (transport, timeout, Zod after repair, domain gates) → template;
    4. persist: `ai_runs` row (when a model was called), `plan_drafts` row
       (`status=draft` for the draft being materialized; `invalid` with
       `validation_errors` for a domain-rejected AI draft, which then also
       gets a separate template draft row), then `createCycle` with `source`
       and `planDraftId`;
    5. `regenerate`: mark the previous generated draft `superseded`, delete
       its draft cycle, then proceed. Manual drafts are never touched.
  - `activateCycle`: when the cycle carries `plan_draft_id`, re-run
    `validateFirstCycle` against the current pool and profile inside the
    transaction; on success set `plan_drafts.status=approved`,
    `decided_at`, and `ai_runs.user_approved=true` when linked. Cycles
    without `plan_draft_id` (manual) keep today's checks exactly; gates 2 and
    9 are not applied to them.
    <!-- Updated: Validation Session 1 - V4 confirmed generated-only scope -->
  - `deleteDraftCycle`: when the cycle carries `plan_draft_id`, set the draft
    `rejected`, `decided_at`, and `ai_runs.user_approved=false`.
  - `findEditableCycle` and `listCycles` return `draft: { summary, warnings } | null`
    read from `plan_drafts.payload` so the editor can show them (Phase 4).
- Non-functional: one transaction per persistence step; the gateway call
  happens outside any transaction; every `ai_runs` row is written even when
  the call fails.

## Architecture

```
POST /api/cycles/generate ──► generateFirstCycle (src/server/services/first-cycle-generation.ts)
   │ findPlanningCandidates + findPlannerProfile
   │ ENABLE_AI? ──no──► templateFirstCycle ──► validateFirstCycle ──► persistDraft(source=deterministic)
   │           ──yes─► gateway.generateWorkoutPlan ──► validateFirstCycle
   │                     ok ──► persistDraft(source=ai, aiRunId)
   │                     domain-invalid ──► plan_drafts(invalid) + template path
   │                     transport/timeout/zod-fail ──► template path (ai_runs already failed_*)
   └─► { cycleId, source, summary, warnings }
```

**Who writes `ai_runs`.** The gateway implementation (Phase 3 real, Phase 1
fake) owns the row for its own call: it inserts `running` before the request
and updates to a terminal status after, returning `runId` in `AiResult`. The
service only sets `user_approved` later. To keep `FakeGateway` deterministic
and IO-free in unit tests, the row writer is injected: `new FakeGateway({ runs })`
where `runs` is `src/server/repositories/ai-runs.ts` in integration tests and a
no-op recorder in unit tests. This keeps `docs/AI_ARCHITECTURE.md`'s "every
attempt is one `ai_runs` row" true for both bindings.

**Failure shape.** `generateWorkoutPlan` never throws for expected failures;
it returns `AiResult` extended with `outcome: "ok" | "failed_validation" |
"failed_error" | "timeout"` and `data: PlanDraftPayload | null`. The service
switches on `outcome`. `types.ts` gains this in the envelope.

**Repositories.** `src/server/repositories/ai-runs.ts` (`startRun`,
`finishRun`, `markUserDecision`), `src/server/repositories/plan-drafts.ts`
(`insertDraft`, `findGeneratedDraftCycle(userId)`, `markDecided`,
`supersede`). `createCycle(userId, plan, { source, planDraftId })` gains an
options argument defaulting to manual.

**Profile read.** `findPlannerProfile(userId)` in
`src/server/repositories/profile.ts` returns the `PlannerProfile` fields plus
`timezone` and `onboardedAt`, assembled from named columns (privacy
allowlist in `docs/AI_SAFETY.md`); a unit test asserts the object has exactly
the allowlisted keys.

## Related Code Files

- Create: `src/server/services/first-cycle-generation.ts`,
  `src/server/repositories/ai-runs.ts`,
  `src/server/repositories/plan-drafts.ts`,
  `src/app/api/cycles/generate/route.ts`
- Create tests: `tests/integration/first-cycle-generation.test.ts`,
  `tests/integration/cycle-generate-route.test.ts`,
  `tests/unit/planner-profile-allowlist.test.ts`
- Modify: `src/server/ai/gateway/types.ts` (envelope `outcome`),
  `src/server/ai/gateway/fake-gateway.ts` (injected run writer),
  `src/server/ai/gateway/index.ts` (pass the real writer; keep the throw for
  `ENABLE_AI=true` until Phase 3),
  `src/server/repositories/cycle-editor.ts` (`createCycle` options, draft
  summary in reads, rejection on delete),
  `src/server/services/cycle-activation.ts` (first-cycle re-check, approval
  marks), `src/server/repositories/profile.ts` (`findPlannerProfile`),
  `src/lib/query/keys.ts` (no change expected; verify),
  `tests/integration/cycle-builder-route.test.ts` (new `draft` field in
  responses)
- Delete: nothing

## Implementation Steps

1. Add `outcome` to `AiResult` in `types.ts`; make `FakeGateway` accept a run
   writer and return `outcome: "ok"`. Add a test-only `FakeGateway` option
   `failWith: "zod" | "timeout"` so the service's fallback branches can be
   driven without a network mock. Update the unit test.
2. Write `ai-runs.ts` and `plan-drafts.ts` repositories with the functions
   above. Integration test: insert, finish, mark decided; `supersede` flips
   only drafts for that user.
3. Add `findPlannerProfile` and its allowlist unit test.
4. Extend `createCycle` with `{ source, planDraftId }`; extend the read
   shapes with `draft`. Update the cycle-builder integration test for the new
   field (manual cycles return `draft: null`).
5. Write `first-cycle-generation.ts` following the diagram. Integration
   tests with the fixture catalog, `ENABLE_AI=false`: template draft created
   with `source=deterministic`, `plan_drafts.status=draft`, `ai_run_id` null,
   14 days, only available weekdays; second call returns `existing`; regenerate
   supersedes and replaces; an active cycle blocks with `already_active`.
   Then bind `FakeGateway` through `resetAiGateway` plus a test seam
   `setAiGatewayForTests(gateway)` in `index.ts` and assert: `failWith: "zod"`
   → run `failed_validation`, template draft; `failWith: "timeout"` → run
   `timeout`, template draft; a fake returning an exercise outside the pool →
   draft `invalid` with `validation_errors`, plus a template draft.
6. Write the route with `requireApiUser`, `MUTATION_RATE_LIMIT`
   (`"cycle-generate"`), `parseJsonBody` on a tiny schema, the status codes
   above, `force-dynamic`. Route integration test for each status.
7. Activation: inside the existing transaction, after the persisted-plan
   parse, when `planDraftId` is set load pool and profile and run
   `validateFirstCycle` on the persisted tree (through a `fromCyclePlan`
   adapter so the same gates run on stored rows); refuse with `invalid` on
   failure; on success mark draft and run. Integration tests: an exercise
   deactivated after generation → `invalid`; a day moved to an unavailable
   weekday in the editor → `invalid`; success marks `approved`,
   `decided_at`, `user_approved=true`.
8. Deletion marks `rejected` and `user_approved=false`. Test.
9. `pnpm verify`, `pnpm test:integration`. Commit:
   `feat(planning): generate, validate and approve the first cycle`.

## Success Criteria

- [ ] `POST /api/cycles/generate` returns 201 with a 14-day
      `source=deterministic` draft under `ENABLE_AI=false`; 200 `existing` on
      repeat; 409 with an active cycle; 409 "Finish onboarding first." before
      onboarding.
- [ ] Every fallback branch (zod fail, timeout, domain-invalid) ends in a
      template cycle and the matching `ai_runs.status` / `plan_drafts.status`.
- [ ] Activation of a generated draft re-validates and marks `approved`;
      deactivating an exercise beforehand makes it refuse with `invalid`.
- [ ] Draft delete marks `rejected`; regenerate marks `superseded`.
- [ ] Manual cycles behave exactly as before (existing integration suite
      green with only the additive `draft: null`).
- [ ] `pnpm verify` and `pnpm test:integration` green.

## Risk Assessment

- **Activation re-check needs the pool inside a transaction.** Pool
  selection is one query; run it with the transaction's `tx`. Signal: the
  activation test's timing grows noticeably. Response: cache nothing, the
  query is bounded.
- **Two drafts per failure** (invalid AI draft plus template draft) could
  confuse `findGeneratedDraftCycle`. Only the template draft has a cycle;
  `invalid` drafts have none. The finder joins through `training_cycles`.
- **Timezone.** `startsOn` from `user_profiles.timezone` with `Intl`; a test
  pins a date near midnight UTC.
