---
title: "Brainstorm: AI first cycle (Phase 3 step 4b)"
date: 2026-09-02
status: accepted 2026-09-02, user chose option A (review in the existing editor)
feeds: plan for Phase 3 step 4b
---

# Brainstorm: AI first cycle (Phase 3 step 4b)

## Summary

Onboarding today ends at `/today` with a link to the manual planner. 4b makes
onboarding end at a generated, validated 14-day draft the user reviews, edits
and activates. With `ENABLE_AI=false`, or when the model call fails, a
deterministic template produces the draft instead. Everything the draft passes
through (Zod, domain gates, `plan_drafts`, `ai_runs`, transactional
activation) is specified in `docs/AI_ARCHITECTURE.md` and `docs/AI_SAFETY.md`;
the schema for it already exists and is unwritten.

## Contract

**Outcome.** A newly onboarded user lands on a 14-day first cycle they did not
assemble by hand, sees why each day is shaped the way it is plus any warnings,
can change targets or swap exercises, and activates it. `/today` then shows a
workout. This works identically with AI on, AI off, and AI failing, and every
model call leaves an `ai_runs` row.

**Constraints (confirmed against source).**

- Safety chain is non-negotiable: AI output → Zod → domain gates → `plan_drafts`
  row → human approval → transactional write. AI never writes training rows.
- `ENABLE_AI=false` makes zero network calls to `AI_GATEWAY_BASE_URL`
  (`playwright.config.ts` and `tests/integration/setup.ts` pin it false).
- No new env vars needed: the AI block in `src/server/env.ts` and `.env.example`
  is complete. `AI_PLANNER_MODEL` must be set to a concrete model, never an
  `auto/*` alias (probe finding, 2026-08-25).
- OmniRouter facts from the live probe: send `stream: false` explicitly;
  `response_format: {type:"json_schema", strict:true}` is enforced; model,
  provider, cost, latency come back as `x-omniroute-*` headers.
- Cycle shape is the existing `cyclePlanSchema` (`src/lib/cycles/plan-input.ts`):
  14 days, `dayOffset` 0-13, planned exercises with the existing target fields.
  `src/server/ai/gateway/types.ts` still says `dayIndex` 1-14 and requires
  `allowedActionId`; both must change before the PlanDraft Zod schema exists.
- Activation stays non-optimistic and stays in `activateCycle`
  (`src/server/services/cycle-activation.ts`), which already re-validates the
  persisted tree inside the transaction.
- Exercise KB (dev DB, read-only): 3240 active exercises, every one has a
  primary equipment row (bodyweight is an equipment slug) and a rank-1 movement
  pattern. Push/pull/hinge/knee/carry patterns have 35 to 1301 exercises each.
  The e2e seed (`e2e/support/seed-catalog.ts`) inserts equipment and muscles
  but no movement patterns; the template needs patterns, so the seed grows.
- `movement_restrictions` has free-text `description` plus optional
  `movement_pattern_id` and `exercise_id`. Gate 5 is mechanically enforceable
  only for linked restrictions; free text can only be passed to the model as
  labeled data.
- Timebox 1.5 weeks (to about 2026-09-13). Overrun response is pre-decided:
  ship the template path plus approve-only review, defer the model call.
- Pure planning logic goes under `src/domain/` per `docs/ARCHITECTURE.md`; the
  directory does not exist yet.

**Non-goals.** Cycle reviews and `allowed_actions` (Phase 4/5); adapting a
second cycle; the diff-vs-previous-cycle UI; inspiration exercises; the video,
summary and embedding gateway methods over real HTTP; a background job
system; rescheduling; a Settings toggle for AI; streaming responses.

**Acceptance criteria.**

1. e2e, `ENABLE_AI=false`: new user → onboarding → lands on a generated draft
   with 14 day cards, days only on chosen weekdays, a source label and any
   warnings → edits one target → activates → `/today` shows a workout.
2. Unit: with `ENABLE_AI=false` a `fetch` stub that throws is never hit.
3. Integration with `fetch` mocked as OmniRouter, `ENABLE_AI=true`:
   - valid response → `ai_runs.status=succeeded`, `plan_drafts.status=draft`,
     cycle `source=ai`, `plan_draft_id` set, headers persisted;
   - malformed first response, valid repair → `repaired=true`,
     `repair_attempted=true`;
   - repair also fails → `failed_validation`, `plan_drafts.status=invalid`,
     template draft created instead;
   - timeout → `status=timeout`, template draft created.
4. Gate tests: one violating fixture per applicable gate (1, 2, 3, 4, 5, 7, 8, 9) is rejected with that gate named; a clean fixture passes.
5. Approval-time re-check: exercise deactivated after generation → activation
   refused.
6. Template: 2-3 days → full body, 4 → upper/lower, 5-6 → push/pull/legs+;
   respects `max_workout_minutes` and equipment; deterministic for one input.
7. `FakeGateway` emits a valid first-cycle draft (0-13) from a candidate pool.
8. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` green; no migration
   expected (tables and enums exist); `compose-env-contract` untouched.
9. Manual: `ENABLE_AI=true` against the user's OmniRouter with a pinned model
   produces a draft end to end on the phone.

## Shared design (both options)

**Server-selected candidate pool.** The generation service selects a bounded
pool of KB exercises per movement-pattern bucket, filtered by the user's
equipment, linked restrictions, and difficulty ≤ experience. The template picks
from that pool deterministically; the model receives the same pool (ids, names,
pattern, equipment) and may only reference ids in it. One pool, one gate set,
so gates 3/4/5 are nearly guaranteed for both paths and the prompt stays small
(a few hundred candidates, not 3240).

**One validator.** `validateFirstCycle(draft, profile, pool)` in
`src/domain/planning/` runs at generation and again inside activation.
Gates 10-13 do not apply to cycle 1 (no allowed actions, no inspiration);
gate 14 is structural.

**Fallback ladder.** `ENABLE_AI=false` → template (`source=deterministic`,
`ai_run_id` null). AI on: call with timeout → Zod fail → one repair → still
failing or domain-invalid → store as `plan_drafts.status=invalid` and produce
the template draft. Transport failure or timeout → template. The user always
gets a draft.

**Trigger.** Onboarding success calls the generation endpoint when the user has
no draft or active cycle, then routes to the draft. `/today`'s no-cycle state
and `/plan`'s empty state offer "Generate first cycle" and "Plan manually".
Regenerate supersedes the previous draft.

## Options for the review surface

### A. Materialize the draft as a draft `training_cycle`, review in the existing editor (recommended)

Generation writes `ai_runs` + `plan_drafts`, validates, then creates a
`training_cycles` row with `status=draft`, `source=ai|deterministic`,
`plan_draft_id` set, via the existing `createCycle` (gains `source` and
`planDraftId` parameters). User is sent to `/plan/[cycleId]`, which is already
the RHF editor with exercise picker, target fields, delete and "Start this
cycle". Activation marks `plan_drafts.status=approved` and
`ai_runs.user_approved=true`; deleting the draft marks `rejected`.

- New UI: a generating state, a banner on the editor for non-manual drafts
  (source, summary, warnings, regenerate), empty-state buttons.
- Depends most on: the editor being an acceptable review surface. The
  2026-08-25 handoff already recorded "the review screen's edit surface is the
  manual builder".
- Fails first if: the doc phrase "approval writes cycle rows in ONE
  transaction" is read literally. Here rows exist as a draft before approval,
  exactly as manual drafts already do; activation is still the one
  transaction that makes anything live. One sentence in `DATA_MODEL.md` and
  `AI_SAFETY.md` records this.
- Worst case: user edits break a first-cycle gate; activation refuses with the
  gate's message. Acceptable and already how invalid manual drafts behave.

### B. Keep the draft in `plan_drafts` until approval, dedicated review screen

A `/plan/review/[draftId]` screen renders the payload with inline target
edits, posting to draft-update and approve/reject/regenerate endpoints; the
approval service materializes cycle rows in one transaction.

- Matches the documented chain word for word.
- Depends most on: writing a second editor (or adapting `CycleEditor` to a
  second backend) plus four endpoints inside the timebox.
- Fails first if: the timebox slips, which triggers the pre-decided cut to
  approve-only review. That cut is exactly what A avoids by reusing the
  editor.
- Worst case: two edit surfaces for one tree diverge in validation.

### C. Template only now, no model call

The documented overrun response, not an opening choice. Kept as the fallback
if A overruns.

## Recommendation

**A.** Smallest change that delivers the full 4b scope including inline edits,
reuses the tested editor and activation, and keeps the timebox realistic.

## Decisions to carry into the plan

- `types.ts`: `dayIndex` → `dayOffset` 0-13; `allowedActionId` nullable for
  cycle 1; add `schemaVersion`, `warnings[]`, per-exercise `sourceType`
  (`established` only for cycle 1), `progressionStrategy`, `restSeconds`,
  modality-appropriate targets. Update `FakeGateway` and its unit test.
- `OmniRouterGateway` implements `generateWorkoutPlan`; the other three
  methods throw "not implemented" (nothing calls them; failing loudly beats
  silently faking).
- Per-day duration estimate: sets × (work + rest) per exercise; also fills
  `estimatedMinutes`.
- Progression strategy defaults by modality: strength `double_progression`,
  bodyweight `repetition_progression`, isometric `time_progression`.
- Free-text restrictions go to the prompt as labeled data only; the template
  cannot honor them, and the banner says so.
- Extend `seed-catalog.ts` with movement patterns so the template has buckets.
- Planner timeout about 45 s, single call, synchronous; the UI shows a
  generating state.

## Unresolved questions

1. Review surface: **decided, option A** (user, 2026-09-02).
2. Which concrete model goes in `AI_PLANNER_MODEL`? The agent cannot read
   `.env`; the user sets it before the live smoke test.
3. Should regenerate be visible with `ENABLE_AI=false` (it would produce the
   same template again)? Recommend hiding it there.
