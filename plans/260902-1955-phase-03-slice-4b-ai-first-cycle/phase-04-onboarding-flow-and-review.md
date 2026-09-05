---
phase: 4
title: "Onboarding flow, review banner, e2e, docs"
status: completed
priority: P1
effort: "1.5d"
dependencies: [2]
---

# Phase 4: Onboarding flow, review banner, e2e, docs

## Overview

Make onboarding end on the generated draft, let the editor present a
generated draft as something to review (source, summary, warnings,
regenerate), give the empty plan state a "Generate my first cycle" action,
extend the e2e catalog seed with movement patterns, drive the whole journey
in Playwright, and sync the parent plan and docs. Works with or without
Phase 3.

Cross-plan dependency (recorded 2026-09-03): this phase also waits for Phase 2
of `plans/260903-0934-opengym-look-on-cyclefit/` (design foundation). The
review banner, the draft-review affordances in the cycle editor and the empty
plan state's "Generate my first cycle" action are built with that phase's
primitives (`Section`, `Row`, `Button`, sheets, toast) in openGym's grammar,
and the test ids they emit must match the rebuilt Plan screen. Phases 1-3 of
this plan are unaffected.

## Requirements

- Functional:
  - Onboarding save success: if the user has no cycles (`GET /api/cycles`
    empty), call `POST /api/cycles/generate` and `router.push` to
    `/plan/[cycleId]`; otherwise push `/today` as today. The submit button
    reads "Planning your first cycle…" while generating; a generation error
    shows inline with a "Plan manually" link to `/plan/new` so the user is
    never stuck. (Trigger inside the submit confirmed: Validation Session 1,
    V5.)
    <!-- Updated: Validation Session 1 - V5 -->
  - `/plan/[cycleId]` for a cycle whose `source` is not `manual` renders a
    review banner above the form: source label ("Suggested by AI" /
    "Starter template"), the draft summary, each warning as a list item, and
    "Regenerate" when `aiEnabled` (passed from the server page from
    `env.ENABLE_AI`). Regenerate calls `POST /api/cycles/generate` with
    `{ regenerate: true }` and navigates to the new id. The manual editor is
    otherwise unchanged; the activation button stays "Start this cycle".
  - `/plan` empty state: "Generate my first cycle" (calls generate, navigates)
    beside the existing link, whose copy changes from "New cycle" to "Plan
    manually" in the empty state only. Existing `no-cycles` and
    `new-cycle-link` test ids stay.
    <!-- Updated: Validation Session 1 - copy verified against cycle-list.tsx -->
  - `/today`'s plan link copy becomes "Go to plans" unchanged; no other Today
    change.
  - Labels: `src/lib/cycles/labels.ts` gains the source map (`manual`,
    `deterministic`, `ai`) so the cycle list's status chip can show the
    source too (no raw enum on screen, D6 rule).
  - e2e seed: `seed-catalog.ts` inserts the movement patterns from
    `TEMPLATE_PATTERN_SLUGS` (`src/domain/planning/pattern-slugs.ts`, Phase 1;
    imported by relative path, the seed has no `@/` alias) and one
    `exercise_movement_patterns` rank-1 row per exercise, distributing
    exercises across patterns so every bucket has at least two with each of
    the two seeded equipment items.
    <!-- Updated: Validation Session 1 - V2 -->
  - Playwright `planning.spec.ts`: after onboarding the journey now lands on
    `/plan/[id]` with 14 day cards, workouts only on the chosen weekdays
    (`pick-day-1/3/5`), the banner with the template label, then edits one
    target, activates, and sees the workout on `/today`. The manual-builder
    steps move into a second test that starts from "Plan manually" so the
    manual path stays covered. `offline-workout.spec.ts` (lines 74-78)
    onboards and asserts `/today`, so it must change: its helper waits for
    `/plan/` instead and `buildAndActivateCycle` keeps going to `/plan/new`;
    check `workouts.spec.ts` for the same pattern.
    <!-- Updated: Validation Session 1 - offline spec dependency verified -->
- Non-functional: no new snapshot key; `/today` and `/workout` remain
  `force-static`; DOM tests for the onboarding redirect and the banner.

## Architecture

```
onboarding-form.tsx  onSuccess ──► GET /api/cycles ──empty──► POST /api/cycles/generate ──► push /plan/[id]
                                               └──not empty──► push /today
plan/[cycleId]/page.tsx  ──► <CycleEditor cycle aiEnabled={env.ENABLE_AI} />
cycle-editor.tsx         ──► <GeneratedDraftBanner source summary warnings onRegenerate? />
cycle-list.tsx           ──► empty state: <GenerateFirstCycleButton /> + new-cycle-link
src/features/cycles/generated-draft-banner.tsx, generate-first-cycle-button.tsx
src/lib/cycles/generate.ts   useGenerateFirstCycle() mutation shared by the three call sites
```

`useGenerateFirstCycle` invalidates `cycleKeys.all` and primes
`cycleKeys.detail(cycleId)` from the response so the editor opens without a
refetch flash.

## Related Code Files

- Create: `src/features/cycles/generated-draft-banner.tsx`,
  `src/features/cycles/generate-first-cycle-button.tsx`,
  `src/lib/cycles/generate.ts`
- Create tests: `tests/dom/generated-draft-banner.test.tsx`,
  `tests/dom/generate-first-cycle-button.test.tsx`
- Modify: `src/features/onboarding/onboarding-form.tsx`,
  `src/features/cycles/cycle-editor.tsx`, `src/features/cycles/cycle-list.tsx`,
  `src/app/(app)/plan/[cycleId]/page.tsx`, `src/lib/cycles/labels.ts`,
  `tests/dom/onboarding-form.test.tsx`, `tests/dom/cycle-editor.test.tsx`
  (banner shown for a generated cycle, absent for `source: "manual"`),
  `tests/unit/labels.test.ts`, `e2e/support/seed-catalog.ts`,
  `e2e/planning.spec.ts`, `e2e/offline-workout.spec.ts` (and
  `e2e/workouts.spec.ts` if it onboards the same way),
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`,
  `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`,
  `docs/AI_SAFETY.md`, `docs/DATA_MODEL.md`
- Delete: nothing

## Implementation Steps

1. Add the source label map to `labels.ts` and its unit test; show it in
   `cycle-list.tsx` next to the status chip.
2. Write `generate.ts` (mutation hook) and the two components with DOM tests:
   the banner renders summary and each warning, hides Regenerate when
   `aiEnabled` is false; the button disables while pending and surfaces the
   API error text.
3. Wire the banner into `CycleEditor` behind `cycle?.source !== "manual"`
   and thread `aiEnabled` from the server page.
4. Change onboarding success per the diagram; update the onboarding DOM test
   for both branches (no cycles → generate → `/plan/[id]`; has cycles →
   `/today`) and the error path.
5. Wire the empty-state button in `cycle-list.tsx`.
6. Extend `seed-catalog.ts` with patterns and rank-1 rows; keep the counts
   the library spec asserts (`E2E_CATALOG_SIZE`) unchanged.
7. Rewrite `planning.spec.ts` into the generated-first journey plus the
   manual journey. Run `pnpm verify` then `pnpm test:e2e`; fix any spec that
   assumed the `/today` redirect.
8. Docs: `AI_SAFETY.md` and `DATA_MODEL.md` sentences from `plan.md` Docs
   impact. Parent Phase 3 file: tick criterion line 196, add the revision-log
   entry "2026-09-xx — 4b: the first cycle is generated"; whole-app `plan.md`
   Phase 3 row. `ak plan check` for this plan's phases.
9. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit:
   `feat(onboarding): land on a generated first cycle and review it in the
editor`; a second `docs(plan): …` commit for the sync-back.

## Success Criteria

- [x] e2e: onboarding → `/plan/[id]` with 14 day cards, workouts only on
      chosen weekdays, template banner visible → target edit saved →
      activation → `/today` shows the workout.
- [x] e2e: the manual path from "Plan manually" still creates and activates
      a cycle.
- [x] DOM: banner and button behaviours; onboarding success branches.
- [x] No raw `source` enum rendered anywhere.
- [x] `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` green.
- [x] Parent plan and whole-app plan updated; docs sentences added.

## Implementation Notes

Recorded 2026-09-05, on completion.

**The landing runs as its own mutation.** Onboarding's `PUT` and the
cycles-read-then-generate that follows it are two mutations, not one: the
profile is saved the moment the `PUT` returns, and folding the slower half into
it would report a generation failure as a lost answer. The submit button reads
"Planning your first cycle…" for the second half, and a failure there shows
inline with a link to the manual builder rather than stranding the user.

**The source label sits on the facts line, not in a second chip.** A
phone-width row in the cycle list has space for one tag before the title starts
losing words, so "Starter template" joins the dates and counts instead.

**The empty plan screen changes its manual link, not its test ids.**
`new-cycle-link` keeps its id and its `/plan/new` href but reads "Plan
manually" and drops to a secondary button when there is nothing planned yet;
`no-cycles` is unchanged.

**Every bucket could not have two of each equipment.** The plan asked the e2e
seed for at least two exercises per template role per equipment item, which the
fixed 18/12 catalog split cannot give: seven roles need fourteen of each, and
there are only twelve bodyweight rows. The seed distributes round-robin
instead — at least two barbell and one bodyweight per role — which is enough
for the template to fill every slot, and `E2E_CATALOG_SIZE` is untouched.

**Registration is invite-only after the first user,** so the second journey
cannot simply register. The identity reset moved from `beforeAll` to
`beforeEach`; `workers: 1` and `fullyParallel: false` make that safe.

**The planning journey pins the browser to America/Chicago,** the default
`user_profiles.timezone`. Without it the weekday the test picks and the weekday
the server plans on disagree for a few hours a day, and it asks to train on
today's weekday as well as Mon/Wed/Fri so day 0 is a session — otherwise
"the plan starts today" is untestable four days a week.

**The manual journey reaches the empty state by discarding the proposal.**
Onboarding now always leaves a cycle behind, so "Plan manually" is only visible
after the user turns the generated one down — which is the real path to it, and
covers the draft-rejected write on the way.

## Risk Assessment

- **Other e2e specs depend on onboarding landing on `/today`.** Signal: they
  fail after step 4. Response: those specs create a manual cycle already, so
  they proceed from the generated draft's page to `/plan/new`, or the seed
  helper pre-creates a cycle so onboarding takes the `/today` branch.
- **Generation latency inside the onboarding submit.** With AI off it is one
  query plus inserts. With AI on it can approach 45 s; the button copy and
  disabled state cover it, and the inline error offers the manual path.
- **Seed change alters library counts.** Patterns add rows to other tables
  only; `E2E_CATALOG_SIZE` is untouched. Signal: `library.spec.ts` fails.
  Response: adjust the filter expectations, never the exercise count.
