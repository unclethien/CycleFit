---
phase: 5
title: "AI Planner (M4 — MVP complete)"
status: in-progress
priority: P1
effort: "2w"
dependencies: [4]
---

# Phase 5: AI Planner (M4 — MVP complete)

## Overview

Review-driven AI adaptation: 14-day plan generation from cycle review +
allowed actions, plan diff vs previous cycle, full review UI, regenerate/edit
flows. The gateway, PlanDraft schema, validation gate, and transactional
approval ALREADY EXIST from Phase 3's AI first cycle (user re-sequencing
2026-08-24) — this phase extends them with review/allowed-action inputs.
Shipping this = MVP complete.

## Assumptions

- Phase 3's new [coach/control slice](../260907-1605-ai-coach-and-plan-controls/plan.md)
  plans conversation and explicit user-requested proposals. Reuse its owned threads,
  diff/approval, revision and idempotency contracts if shipped; do not rebuild chat.
  This phase alone adds cycle-review/allowed-action-driven adaptation. A friendly
  coach reply or a user-requested edit is not proof that a real cycle review exists.
- Coach edits use versioned on-demand permission bundles; those are not review
  `allowed_actions` IDs. Reuse the validation mechanics but require this phase's
  actual review/action provenance for adaptation. Transport limits are per role:
  bounded chat settings must not silently replace planner-generation budgets.

- docs/AI_ARCHITECTURE.md + docs/AI_SAFETY.md are design authority.
- Phase 3 shipped: OmniRouterGateway (probed against the live instance),
  ai_runs + plan_drafts, PlanDraft schema, validate-plan gate, transactional
  approval, first-cycle prompt. This phase adds review-context inputs, the
  adaptation prompt (plan-v2 with allowed actions), diff view, and richer
  review UI — it does NOT rebuild the pipeline.
- Phase 4 shipped: cycle_reviews + allowed_actions + deterministic draft path.
- PlanDraft Zod schema per PRODUCT_SPEC §18; verify the latest version and
  legacy readers after Phase 3 [slice 4c](./workout-planner-knowledge.md), rather
  than assuming version 1. One schema-repair attempt; domain-invalid plans fall
  back without a repair loop.
- Reuse slice 4c's reviewed evidence retrieval, citation/provenance contract,
  scheduling and prescription representations when shipped. Open WebUI remains
  a research dependency only; the adaptation request must work without it.
  User history remains private input, never shared training-knowledge content.
- A real cycle review from dogfood data exists (or Phase 4 risk response
  applies: seeded review for dev, real review before first real approval).

## Requirements

- Functional: OmniRouterGateway (generateWorkoutPlan, createEmbeddings;
  summarizeWorkout + analyzeExerciseMedia remain STUBS — no MVP consumer for
  summaries, red-team defect 16); planner input
  assembly (allowlist per AI_SAFETY — goal, experience, schedule, equipment,
  session length, previous cycle, review, progression state, allowed actions,
  pain flags, recovery, exercise history summary, preferences, approved
  inspiration [empty until P6], novelty); prompt versioning
  (adaptation prompt `src/server/ai/prompts/plan-v2.ts`); structured output → Zod → domain
  validation (full §18 gate list) → plan_drafts; plan diff vs previous cycle
  (precomputed into plan_drafts.diff); review UI (previous vs proposed, all
  change types, explanations, warnings); actions approve / edit / reject /
  regenerate / use-deterministic; approval = ONE transaction writing
  training_cycles + workout_days + exercise_groups + planned_exercises +
  status flips (draft→active, old active→completed); ai_runs row per call;
  ENABLE_AI=false hides AI actions, deterministic path fully functional.
- Non-functional: CI green with FakeGateway only; timeout + single retry;
  invalid drafts unapprovable at BOTH UI and service layer.

## Architecture

Safety chain per AI_SAFETY.md. Gateway calls from server services only; no AI
credentials or calls client-side. Regenerate = new ai_run + new draft row
(supersede old). Edit = user mutations on draft payload re-run the SAME
domain validation gate before approval.

## Related Code Files

- Modify (exist since Phase 3): omnirouter-gateway.ts, plan-draft schema,
  validate-plan (add review-context gates: allowed-action IDs, progression
  caps, inspiration eligibility), plan-generation service (review-input mode)
- Create: `src/server/ai/prompts/{plan-v2.ts,shared.ts}` (adaptation prompt,
  untrusted-data labeling per AI_SAFETY)
- Create: `src/domain/planning/diff-plan.ts` + tests
- Create: `src/app/api/plans/{generate,draft/[id]}/route.ts`
- Create: `src/app/(app)/review/[cycleId]/draft/[draftId]/page.tsx`,
  `src/features/reviews/draft-*` (diff view, change cards, warnings, actions)
- Modify: FakeGateway — realistic fixtures keyed by input hash incl.
  deliberately-invalid fixtures for gate tests
- Create: gateway tests (mock HTTP: valid, invalid JSON, schema failure,
  domain failure, timeout, unavailable, wrong exercise ID, invalid action ID,
  repair success/failure, deterministic fallback)

## Implementation Steps

1. Extend validate-plan with review-context gates (allowed-action IDs,
   progression caps, inspiration eligibility); table-driven tests, each gate
   failing individually.
2. Adaptation prompt (plan-v2) + review-input assembler (allowlist test:
   assert NO fields outside allowlist serialize into the prompt); FakeGateway
   fixtures for review-driven drafts incl. invalid ones.
3. Generation service review mode: call → parse → validate → repair-once →
   persist draft (+ ai_runs transitions); deterministic fallback = Phase 4
   builder.
4. diff-plan (added/removed/moved workouts; exercise/load/rep/set/RIR/rest
   changes; inspiration additions) + tests.
5. Full review UI (diff view, change cards, warnings) extending Phase 3's
   inline-edit flow (already RHF + server-side re-validation).
6. Approval integration test on AI drafts (approve twice → second fails;
   mid-transaction error → no partial writes; old cycle completed).
7. e2e: fake-AI adaptation journey (review → generate → diff → edit →
   approve → new cycle active on Today).
8. Real run against OmniRouter with real review data; hand-check the draft;
   approve the first review-adapted AI cycle. **MVP checkpoint.**

## Success Criteria

- [ ] FakeGateway CI covers all 10 failure/repair paths; CI has zero OmniRouter dependency
- [ ] Every §18 validation gate has a failing-input test and blocks activation
- [ ] Input allowlist test proves no unrelated private data reaches prompts
- [x] Approval is atomic (integration-tested); previous cycles/logs immutable
- [x] ENABLE_AI=false: full loop still works via deterministic drafts
- [x] ai_runs rows record model/latency/validation counts/approval
- [ ] Real AI draft generated, reviewed, approved on real data (MVP gate)
- [x] `pnpm verify` + e2e green

## Risk Assessment

- **OmniRouter response-shape surprises** (least-verified assumption): signal =
  step 1 probe mismatch; response = adapt gateway only — schema/validation/UI
  are gateway-agnostic by design.
- **Model output quality poor** (drafts fail validation repeatedly): response =
  prompt iteration (versioned), NOT gate loosening; deterministic fallback
  keeps product usable; ai_runs data shows failure rates.
- **Edit-flow scope creep**: full plan editor is post-MVP; MVP edit = per-
  exercise target adjustments + swap from allowed substitutions only.

## Revision Log

### 2026-09-08 — review-driven next cycle shipped, MVP gate still open

The child plan landed (`e09da67`, `e0bd8bb`, `cd85fb3`): gates 11–13 with
failing-input tests and an activation re-check, the next-cycle prompt, loads
copied from the engine's action, `plan_drafts.diff`, the `ai-plan` route, the
drafted-plan actions and two stub-backed browser journeys. Ticked above only
what those runs prove: approval atomic (integration), the AI-off loop (chromium
project), `ai_runs` accounting (gateway tests and the real gateway in the AI
project), and the verify components run from a worktree build. Left open: the
ten-path count of the fake gateway was not audited against this list; gate 10
(volume limits) is deferred because the allowed-action cap bounds what the
engine offers; the allowlist claim rests on the prompt tests rather than a
dedicated proof; and the real-data approval has not happened.

### 2026-09-08 — child plan for the review-driven next cycle

Delivery is planned in
[`260908-1827-review-driven-ai-next-cycle`](../260908-1827-review-driven-ai-next-cycle/plan.md):
review gates 11–13 (gate 10 deferred, the allowed-action cap bounds what the
engine offers), a next-cycle prompt selected by `cycleReviewId`, loads copied
from the engine's action rather than the model, a precomputed diff in
`plan_drafts.diff`, the `ai-plan` route and the drafted-plan actions. The
14-day real-data criterion stays open; nothing below is ticked by planning.

### 2026-09-07 — reuse coach without weakening review requirements

Conversation, profile personality and safe online plan controls move into the
ongoing Phase 3. Extend their actual shipped proposal pipeline with review-driven
inputs here. Existing pain/progression guards and the real-review approval gate
still apply; no Phase 5 acceptance criterion is satisfied by the new plan.

Readiness amendment: Phase 3 now explicitly owns deterministic edit permissions,
legacy offline-start provenance/recovery, and coach-specific transport controls.
This resolves the ownership gap without inventing reviews or weakening this phase's
review-driven numerical limits.

### 2026-09-05 — inherit knowledge, retain adaptation ownership

The user added planner knowledge to the existing Phase 3 as slice 4c. This
phase extends that planner with actual cycle-review context and allowed actions;
it does not rebuild knowledge storage, retrieval or Open WebUI integration.
Carry groups, planned-set targets and evidence versions through the diff/edit/
approval flow. Validate all numerical adaptation against Phase 4 allowed actions,
even if retrieved material suggests a different progression. Recheck the shipped
contracts at phase start; no future capability is claimed implemented here.
