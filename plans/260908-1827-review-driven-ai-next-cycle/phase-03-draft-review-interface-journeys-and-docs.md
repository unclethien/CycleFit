---
title: "Phase 3: Draft review interface, journeys and docs"
status: completed
---

# Phase 3: Draft review interface, journeys and docs

## Overview

What the user sees: the AI entry point on the review screen, the diff panel and
the five actions on the drafted plan, the browser journeys against the model
stub, and the documentation. One agent, in parallel with phase 2, coding against
the contracts in `plan.md` (`EditableCycle.previousCycleId`/`diff`, `postAiPlan`,
`postDeterministicPlan`, the `next_cycle_plan` stub scenario).

## Requirements

- `src/app/(app)/review/[cycleId]/page.tsx` passes `aiEnabled={env.ENABLE_AI}` (as `plan/[cycleId]/page.tsx` does) to `ReviewScreen`.
- `src/features/reviews/review-screen.tsx` (and its actions component): when `aiEnabled`, an "Ask AI to plan the next cycle" primary button (`data-testid="use-ai-plan"`) beside "Use deterministic plan"; it calls `postAiPlan(cycleId, {})`, then navigates to `/plan/<cycleId>` and refreshes. Disabled with the same reasons as the deterministic button (stale review). When a draft already exists both buttons become one "Open the drafted plan" link. Refusal reasons render as the existing inline error, `ai_disabled` included.
- `src/features/cycles/plan-diff-panel.tsx`: props `{ diff: PlanDiff; unit: Unit; warnings: string[]; source; fallbackReason?: string | null }`. Header "Changes from your last cycle" with the summary counts as chips (`plan-diff-summary`), then one card per day that has changes (`plan-diff-day-<dayOffset>`), each change a row (`plan-diff-change-<exerciseId>`): kind chip (Added / Removed / Changed / Moved / Kept), exercise name, before → after targets formatted in the profile's unit with the existing load helpers (`src/lib/workouts/load-units.ts` or wherever `formatLoad` lives — read first), the allowed-action kind label (reuse `KIND_CHIP` copy from `src/features/reviews/why-copy.ts`) and the explanation. Kept exercises collapse behind "N unchanged" (`plan-diff-kept-toggle`). Warnings listed under the cards (`plan-diff-warnings`). A `fallbackReason` renders one line: "The model's plan was unavailable / did not parse / failed the safety checks, so this is the engine's plan." The panel is pure presentation: no fetching, nothing computed beyond formatting.
- `src/features/cycles/cycle-editor.tsx`: render the panel above the editor for a draft with `previousCycleId !== null && diff !== null`. The Discard button reads "Reject this plan" on such a draft (same handler). Add "Use the deterministic plan instead" (`data-testid="use-deterministic-instead"`, secondary) for an `ai`-sourced review draft: `postDeterministicPlan(previousCycleId, { replaceDraft: true })`, then navigate to the returned `cycleId`. `GeneratedDraftBanner` keeps its Regenerate button; the regenerate hook in `src/lib/cycles/generate.ts` posts `ai-plan` with `regenerate: true` when the cycle has a `previousCycleId`, else `/api/cycles/generate` as today (extend the hook's input; keep the existing callers compiling).
- `src/lib/cycles/labels.ts`: no label change. The deterministic next cycle stays "Starter template" in the source chip but the banner shows the deterministic draft's own summary, which names what moved.
- Journeys (`e2e/ai-next-cycle.spec.ts`, project `chromium-ai`): extend `playwright.config.ts` so `chromium-ai` matches this file too. Reuse `e2e/cycle-review.spec.ts` helpers for register → onboard → manual plan back-dated fifteen days → one workout finished → review computed (copy the helpers into a shared `e2e/support/` module if both specs need them; do not duplicate more than a screenful). Set the stub scenario `next_cycle_plan` the way `coach-conversation.spec.ts` sets scenarios, click `use-ai-plan`, land on the plan screen: `draft-source` reads the AI label, `plan-diff` visible with at least one `plan-diff-change-*` and an explanation, Activate → plan list shows the old cycle Completed and the new one Active, Today shows the new cycle. Second journey: scenario `down` → the plan screen shows the deterministic source chip, the fallback line and the diff panel; `use-deterministic-instead` is absent; Activate works. Third: `chromium` project (AI off) review screen shows no `use-ai-plan`.
- DOM tests: `tests/dom/plan-diff-panel.test.tsx` (each change kind renders, unit formatting, kept toggle, warnings, fallback line), `review-screen.test.tsx` gains the AI button states, `cycle-editor` test gains the panel and the "use deterministic instead" action.
- Docs: `docs/PRODUCT_SPEC.md` §18 (what the model receives, the three gates in user terms, loads from the engine, the five actions, the fallback), §27 journeys 17 and 18 rewritten for the review-driven flow, new journey 33 "AI next cycle approved against the stub"; `docs/AI_ARCHITECTURE.md` (review mode, `next-cycle-v1`, the stub scenario, `plan_drafts.diff`); `docs/AI_SAFETY.md` (gates 11–13 as shipped, gate 10 deferred with the reason from `plan.md`, gate 13 refusing inspiration until the pipeline exists); `docs/DATA_MODEL.md` (`plan_drafts.diff` shape and when it is written). Read each section before editing; change only the owning paragraphs.

## Implementation Steps

1. Read `plan.md`, `review-screen.tsx`, `review-actions.tsx`, `cycle-editor.tsx`, `generated-draft-banner.tsx`, `src/lib/cycles/generate.ts`, `src/lib/reviews/{contract,review-client}.ts` (phase 2 adds the two post helpers; code against the names in `plan.md` and stub them locally if phase 2 has not landed when you start — the controller reconciles), `src/lib/cycles/plan-diff.ts`, `e2e/cycle-review.spec.ts`, `e2e/coach-conversation.spec.ts`, `playwright.config.ts`, DESIGN_SYSTEM §1–3.
2. Panel and DOM tests, then screen wiring, then journeys (written, not executed), then docs.
3. `pnpm typecheck`, `pnpm lint`, prettier on touched files, dom + unit projects. No build, no Playwright, no integration.

## Todo

- [x] Review screen AI entry point with enabled/disabled/existing states.
- [x] Diff panel with every change kind, kept toggle, warnings, fallback line.
- [x] Editor wiring: panel, reject label, use-deterministic-instead, regenerate routing.
- [x] Journeys written; DOM tests green.
- [x] PRODUCT_SPEC, AI_ARCHITECTURE, AI_SAFETY, DATA_MODEL updated.

## Success Criteria

- DOM tests, typecheck and lint green; the three journeys pass on the controller's worktree run after phase 2 lands.
- Every number and sentence in the panel traces to a field in `PlanDiff` or the draft digest; nothing is computed in the component beyond unit formatting.

## Checkpoint 2026-09-08

Shipped in `e0bd8bb`. The diff panel renders only on a draft that follows a
reviewed cycle (an activated cycle shows the editor alone, as written here);
the plan page passes the profile's unit system so loads read in the user's
unit. Shared journey helpers moved to `e2e/support/cycle-journey.ts` and
`cycle-review.spec.ts` gained the AI-off assertion. Evidence: Playwright from a
worktree build of `cd85fb3`, 57 journeys passed (55 existing plus the two new
ones: the model's fortnight read as a diff with the moved load and the engine's
explanation, approved, old cycle Completed and new Active on the plan list and
on Today; a model that is down leaves the engine's plan with its reason line and
no "use deterministic instead" action). DOM suite green; no phone check.
Report: `plans/reports/fullstack-260908-ai-next-cycle-c1-interface-journeys.md`.
