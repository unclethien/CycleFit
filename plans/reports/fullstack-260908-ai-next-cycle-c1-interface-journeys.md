# Draft review interface, browser journeys and docs

Agent C1. Tree: `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`,
uncommitted (B1 working concurrently in `src/server/**`, `src/app/api/**`,
`src/lib/reviews/**`, `src/domain/**`, `tests/integration/**`, `tests/unit/**`).

## Files

Created

| File                                      | Lines |
| ----------------------------------------- | ----- |
| `src/features/cycles/plan-diff-panel.tsx` | 370   |
| `tests/dom/plan-diff-panel.test.tsx`      | 283   |
| `e2e/ai-next-cycle.spec.ts`               | 191   |
| `e2e/support/cycle-journey.ts`            | 201   |

Modified

| File                                                                                         | Diff                                                    |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `src/features/reviews/review-screen.tsx`                                                     | +95 (AI button, refusal line, collapse)                 |
| `src/app/(app)/review/[cycleId]/page.tsx`                                                    | +11 (`aiEnabled={env.ENABLE_AI}`)                       |
| `src/features/cycles/cycle-editor.tsx`                                                       | +115 (panel, reject copy, swap action)                  |
| `src/features/cycles/generated-draft-banner.tsx`                                             | +8 (`showWarnings`)                                     |
| `src/lib/cycles/generate.ts`                                                                 | +42 (regenerate routing)                                |
| `src/app/(app)/plan/[cycleId]/page.tsx`                                                      | +3 (`unitSystem` pass-through)                          |
| `tests/dom/cycle-editor.test.tsx`                                                            | +192                                                    |
| `tests/dom/review-screen.test.tsx`                                                           | +123                                                    |
| `e2e/cycle-review.spec.ts`                                                                   | helpers extracted, one AI-off expectation added         |
| `e2e/support/client-address.ts`                                                              | +1 (`aiNextCycle: "192.0.2.11"`)                        |
| `playwright.config.ts`                                                                       | `chromium` ignores / `chromium-ai` matches the new spec |
| `docs/PRODUCT_SPEC.md`, `docs/AI_ARCHITECTURE.md`, `docs/AI_SAFETY.md`, `docs/DATA_MODEL.md` | +196/-40                                                |

`src/app/(app)/plan/[cycleId]/page.tsx` was **not** in my ownership list. Three
lines: it passes `unitSystem={status?.unitSystem ?? "imperial"}` into the editor
so panel loads read in the profile's unit. Flagged for the controller.

## Test ids

Panel (fixed by the brief): `plan-diff`, `plan-diff-summary`,
`plan-diff-day-<dayOffset>`, `plan-diff-change-<exerciseId>`,
`plan-diff-kept-toggle`, `plan-diff-warnings`, `plan-diff-fallback`.

Review screen: `use-ai-plan` (new), `use-deterministic-plan` (kept),
`ai-plan-error` (new — kept apart from `deterministic-plan-error` so a refusal
from one button never appears under the other), `open-drafted-plan` (new — the
single link both buttons collapse into once a draft exists).

Editor: `use-deterministic-instead` (new), `use-deterministic-instead-error`
(new), `discard-draft` / `regenerate-cycle` / `activate-cycle` unchanged.

Fallback copy is exact: `model_unavailable` → "The model was unavailable, so
this is the engine's plan."; `invalid_output` → "The model's answer did not
parse, so this is the engine's plan."; `failed_gates` → "The model's plan failed
the safety checks, so this is the engine's plan."; any other value → "The
model's plan could not be used, so this is the engine's plan." (so an older or
newer draft never puts a wire value on screen).

## How regenerate routes

`useGenerateFirstCycle` in `src/lib/cycles/generate.ts` now takes
`{ regenerate?: boolean; previousCycleId?: string | null }`:

- `previousCycleId === null` → `POST /api/cycles/generate` with `{ regenerate }`,
  exactly as before, so `generate-first-cycle-button.tsx` and `onboarding-form.tsx`
  are untouched (hook name deliberately unchanged);
- otherwise → `postAiPlan(previousCycleId, { regenerate })`.

The editor's banner passes `previousCycleId` from the cycle, so Regenerate on a
review draft re-asks the model about the measured cycle and never hits the
first-cycle route. Test id stays `regenerate-cycle`. Covered by a DOM test that
asserts the URL is `/api/cycles/<previous>/review/ai-plan` and that
`/api/cycles/generate` is never called.

`use-deterministic-instead` posts `postDeterministicPlan(previousCycleId,
{ replaceDraft: true })`, then `router.push('/plan/<new>')` +
`router.refresh()`. It renders only when the open draft descends from a cycle
(`previousCycleId !== null`) **and** `cycle.source === "ai"` — there is nothing
to swap for when the engine already wrote it.

## Journeys

`e2e/ai-next-cycle.spec.ts`, project `chromium-ai` (booted with
`ENABLE_AI=true` against `e2e/support/model-stub.mjs`), serial, 240 s,
`America/Chicago`, `X-Forwarded-For 192.0.2.11`. `beforeEach` resets identity
and sets the stub to `not_json` so onboarding's first-cycle ask falls back to
the engine's template — a known starting point, and it stops a first-cycle
prompt from ever being answered as a next-cycle one.

Shared prologue `reviewFinishedCycle(page)`: `buildAndActivate(page, TARGETS)`
with `TARGETS = { progression: "linear", reps: 8, targetLoadKg: 60 }` →
`logAndFinishToday` → `ageCycle` → `/review/<id>` → `compute-review` →
`review-tiles` visible, `review-tile-workouts` = "1 of 1". The targets matter:
the picker's defaults are manual with a rep range and no load, `applyActionLoads`
only writes a load where the previous row carried one, so without them every
change would honestly be `kept` and the diff would show nothing.

1. **"the model's fortnight is read as a diff and approved"** — scenario
   `next_cycle_plan`; `use-ai-plan` enabled → click → URL `/plan/<uuid>` (new
   id) → `draft-source` contains "Suggested by AI" → `plan-diff` visible with
   "Changes from your last cycle" → `plan-diff-summary` visible → first
   `plan-diff-change-*` contains "60 kg →" (the engine's number), "Add weight"
   (the action the review offered) and "the app allowed here" (the model's own
   sentence) → `activate-cycle` → `/today` → DB statuses
   `{old: completed, new: active}` → `/plan` chips read Completed/Active →
   `/today` shows `cycle-progress` and no `cycle-ended`.
2. **"a model that is down leaves the engine's plan, with the reason said out
   loud"** — scenario `down`; click `use-ai-plan` → `/plan/<uuid>` →
   `draft-source` contains "Starter template" → `plan-diff-fallback` contains
   "the engine's plan" → `plan-diff` visible → `use-deterministic-instead`
   absent → `activate-cycle` → `/today` → statuses
   `{old: completed, new: active}`.

`e2e/cycle-review.spec.ts` keeps the AI-off case as one added expectation
before its deterministic click: `expect(getByTestId("use-ai-plan")).toHaveCount(0)`
— with no model bound the offer is absent rather than present and refusing. Its
local helper block moved verbatim into `e2e/support/cycle-journey.ts`
(`CYCLE_DAYS`, `ALL_WEEKDAYS`, `AGE_DAYS`, `withPool`, `ageCycle`,
`cycleStatuses`, `register`, `onboard`, `buildAndActivate`, `logAndFinishToday`),
`buildAndActivate` gaining an optional `ExerciseTargets` argument that is a
no-op when empty, so the existing journey's behaviour is unchanged.

Playwright was not run — the controller runs it.

## Assumptions about B1's contract

Verified against B1's landed code unless marked otherwise.

- `postAiPlan(cycleId, { regenerate }, signal?)` and
  `postDeterministicPlan(cycleId, { replaceDraft }, signal?)` in
  `src/lib/reviews/review-client.ts`, both resolving `NextCycleResult` with a
  `z.uuid()` `cycleId`. Verified.
- `NEXT_CYCLE_FALLBACK_REASONS = model_unavailable | invalid_output |
failed_gates` and `NEXT_CYCLE_REFUSALS` (which also carries `draft_exists`,
  not in my brief) in `src/lib/reviews/contract.ts`. Verified.
- A refusal arrives as `HttpError(status, message)` from `fetchJson`, and the
  screen prints the server's sentence unchanged (including `ai_disabled`).
  Verified against the route's error shape.
- `EditableCycle.previousCycleId: string | null` and `EditableCycle.diff:
PlanDiff | null` (lenient `readPlanDiff`, so an unparsable shape hides the
  panel rather than throwing). Verified.
- `PlanDiff`, `DIFF_TARGET_FIELDS`, `DiffTargets`, `PlanDiffChange`,
  `PlanDiffDay` from `src/lib/cycles/plan-diff.ts`; `kept` changes carry
  `allowedActionKind` as `string`, so the panel's action lookup is total over
  strings. Verified.
- **NOT yet true:** `PlanDraftDigest` is still
  `{ summary: string; warnings: string[] }` and
  `storeNextCycle(...)` in `src/server/services/ai-next-cycle.ts` takes no
  fallback reason, so nothing persists it. The editor reads it defensively:
  ```ts
  const fallbackReasonSchema = z.object({ fallbackReason: z.string().nullish() });
  ```
  `fallbackReasonOf(draft)` in `src/features/cycles/cycle-editor.tsx` returns
  `null` today and starts returning the reason the moment the field is written
  into the draft payload and surfaced on the digest — no interface change needed
  on my side. Until then the panel's fallback line never renders and journey 2's
  `plan-diff-fallback` assertion cannot pass.
- The panel renders whenever `previousCycleId !== null && diff !== null`,
  including on an already-activated cycle. That follows the Interface wording
  rather than phase-03's "on a draft"; deliberate, and reversible with one
  `isDraft &&`.

## Docs

- `PRODUCT_SPEC.md` §18: new "**The next cycle, planned from a review.**" block
  — inputs (including rotation), the three rules in user terms, weights coming
  from the engine, the stored diff and what the panel shows, the five actions,
  the fallback with its reason, and `ENABLE_AI=false` behaving as before. §27:
  journeys 17 and 18 rewritten for the review-driven flow, new journey 33 (the
  model down → engine's plan with the reason), mapping line now "17-18 and 33 by
  Phase 5".
- `AI_ARCHITECTURE.md`: structured-output strategy gains the two-mode
  explanation (`next-cycle-v1`, `plan-rules.ts`, three labelled untrusted
  blocks, previous fortnight as one-line JSON) and a paragraph on
  `apply-action-loads.ts` → `diff-plan.ts` → `plan_drafts.diff` →
  `plan-diff.ts`. FakeGateway section gains a review-mode bullet
  (`forged_action`, `over_cap`, `outside_pool`) and a paragraph on the stub's
  `next_cycle_plan` scenario and why a misrouted first-cycle prompt is answered
  with prose.
- `AI_SAFETY.md`: safety chain gains a paragraph on the next cycle (panel above
  the plan, activation completing the measured cycle in one transaction, the
  fallback naming which of three happened). Gates 10-13 rewritten as shipped —
  10 deferred with its reason and a revisit signal; 11 with the gated targets,
  the held no-action row and the substitution caps, noting loads are excluded by
  design; 12 unblocked / same-exercise / once-per-day; 13 refusing inspiration
  outright until the pipeline exists. The old "gates 10-13 do not apply to a
  first cycle" paragraph is replaced by one that says gates 11-13 apply only to
  a plan drafted from a review, linking `validate-first-cycle.ts` and
  `validate-next-cycle.ts`.
- `DATA_MODEL.md`: the `cycle_review_id` paragraph rewritten (drops the now-false
  "the two are never both set", explains the review-id/run-id combinations
  including the fallback), plus a new `diff` paragraph (when it is written, the
  `schemaVersion: 1` envelope, the counts, per-day and per-exercise change
  kinds, kilograms, computed once against the rotated previous cycle, and that
  an unparsable shape hides the panel).

## Commands

| Command                                       | Result                         |
| --------------------------------------------- | ------------------------------ |
| `pnpm typecheck`                              | clean                          |
| `pnpm lint`                                   | clean                          |
| `pnpm prettier --check` on every touched file | clean                          |
| `pnpm vitest run --project dom`               | 63 files, 635 tests, all pass  |
| `pnpm vitest run --project unit`              | 97 files, 1487 tests, all pass |

New DOM coverage: `plan-diff-panel.test.tsx` 11 tests (summary counts, source
note, before→after for changed fields only, imperial reading
"132.3 lb → 137.8 lb", added/removed/moved contents, progression named "Linear",
kept collapse/expand including a day card that appears only when expanded,
warnings, all three fallback sentences, the generic line for an unknown reason);
`review-screen.test.tsx` +4 (no `use-ai-plan` with AI off; ask → push + refresh

- collapse to `open-drafted-plan`; a stale review disables both buttons with one
  reason line; a refusal renders `ai-plan-error` with the server's sentence, no
  navigation, deterministic still offered); `cycle-editor.test.tsx` +6 (panel above
  the editor with banner warnings suppressed, no panel for a draft that follows
  nothing, reject label and confirm heading and DELETE, the deterministic swap
  posting `{replaceDraft:true}` to the previous cycle then push+refresh, no swap
  offered on a deterministic-sourced review draft, regenerate hitting the ai-plan
  route and never the generate route).

No commits, no `git add`, no build, no `pnpm verify`, no Playwright, no
integration project, no files touched under B1's paths.

Status: DONE_WITH_CONCERNS
Summary: The AI ask button, the plan-diff panel, the reject/swap/regenerate
actions, both browser journeys and all four docs are in and green (typecheck,
lint, prettier, 635 DOM and 1487 unit tests); one cross-agent field is still
missing and one file outside my ownership got a three-line change.
Concerns/Blockers: (1) Nothing persists the fallback reason —
`PlanDraftDigest` is still `{summary, warnings}` and `storeNextCycle` takes no
reason — so `plan-diff-fallback` cannot render and e2e journey 2 will fail until
B1 writes it into the draft payload and exposes it on the digest;
`fallbackReasonOf` reads it defensively and needs no further change here.
(2) I edited `src/app/(app)/plan/[cycleId]/page.tsx` (3 lines, `unitSystem`
pass-through) although it was not in my ownership list. (3) The panel renders on
any cycle with a `previousCycleId` and a `diff`, activated ones included.
