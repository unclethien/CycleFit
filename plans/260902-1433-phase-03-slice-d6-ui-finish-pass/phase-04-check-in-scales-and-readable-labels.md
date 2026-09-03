---
phase: 4
title: "Check-in scales and readable labels"
status: completed
priority: P1
effort: "1d"
dependencies: [2]
---

# Phase 4: Check-in scales and readable labels

## Overview

Turn the shared five-point `<select>` into the decided five-button row with
end labels and per-scale colour direction, give every enum a human label with
a one-line explanation where the choice shapes the programme, sweep the rest
of the UI for raw enum values, and close the slice against the parent plan.

## Requirements

- Functional (design §5 build contract, verbatim):
  - Five buttons per scale, not a select and not a drag.
  - Colour runs along each scale's OWN polarity: red→green for Energy and
    Sleep, green→red for Soreness. Never one shared gradient.
  - End labels so meaning survives without colour ("Drained"…"Fresh",
    "None"…"Very sore", "Poor"…"Great"). Colour-blind users can still answer.
  - No default selection. Tapping the selected button again clears it. `null`
    stays reachable; `setValueAs: nullableNumber` semantics are unchanged in
    payload terms (absent, never 0).
  - Same names, columns and 1–5 range. No migration, no payload change.
- Functional (labels):
  - Training experience and variety render as labelled choices with a one-line
    explanation each; units and effort scale keep their existing labelled
    selects. Settings (Phase 2) uses the same label maps.
  - Sweep: no enum tuple is rendered by mapping the raw value to text anywhere
    in `src/features`.
- Non-functional: the control stays presentation-only and shared by
  `checkin-form.tsx` and `finish-workout.tsx`.

## Architecture

**Control** `src/features/forms/five-point-scale.tsx` — new props, RHF-agnostic:

```tsx
export type ScalePolarity = "higher-is-better" | "higher-is-worse";
export function FivePointScaleField({
  label,
  testId,
  value, // number | null
  onChange, // (next: number | null) => void
  lowLabel,
  highLabel, // end labels
  polarity, // decides which end is green
});
// <fieldset role="radiogroup" aria-label={label} data-testid={testId}>
//   five <button type="button" role="radio" aria-checked data-testid={`${testId}-${score}`}
//        style={{ "--scale-step": stepFor(score, polarity) }}>
//   end labels as two <span>s under the row
```

Colour via five new tokens in `globals.css` `@theme`:
`--color-scale-1` … `--color-scale-5` (red → amber → green, oklch, muted so the
selected state — filled — reads clearly against the unselected outline). For
`higher-is-worse` the button at score `s` uses token `6 - s`. Selected: filled
with the token, ink from `--color-accent-ink`; unselected: outline only.

**Callers** switch from `register(name, { setValueAs })` to `useController`:

```tsx
const energy = useController({ control: form.control, name: "energy" });
<FivePointScaleField value={energy.field.value} onChange={energy.field.onChange} … />
```

The Zod schemas (`checkinFormSchema`, the finish form) already type these as
`number | null`; `nullableNumber` is no longer needed for the three scales
(keep it for bodyweight). `finishSession` still strips `undefined`; the form
should map `null` → omitted exactly as it does today (`tests/unit/finish-form.test.ts`
guards this — run it).

Scale copy (`SCALES` in `checkin-form.tsx`, and the two in `finish-workout.tsx`):

| Scale    | polarity         | low     | high      |
| -------- | ---------------- | ------- | --------- |
| Energy   | higher-is-better | Drained | Fresh     |
| Soreness | higher-is-worse  | None    | Very sore |
| Sleep    | higher-is-better | Poor    | Great     |

**Labels** `src/lib/onboarding/labels.ts` (browser-safe; move
`EFFORT_SCALE_LABELS` here from the form):

```ts
export const TRAINING_EXPERIENCE_LABELS: Record<
  TrainingExperience,
  { label: string; description: string }
>;
// beginner: "New to lifting" — "Under a year of consistent training."
// intermediate: "A few years in" — "Comfortable with the main lifts; progress has slowed."
// advanced: "Experienced" — "Many years; small, hard-won gains."
export const NOVELTY_PREFERENCE_LABELS: Record<
  NoveltyPreference,
  { label: string; description: string }
>;
// consistent: "Same lifts, keep going" — "Repeat the core movements cycle after cycle."
// balanced: "Mostly the same, a little new" — "Core lifts stay; accessories rotate."
// fresh: "Change things up" — "New variations most cycles."
// experimental: "Surprise me" — "Try unfamiliar movements when they fit."
export const UNIT_SYSTEM_LABELS, EFFORT_SCALE_LABELS;
```

A unit test pins each map's keys to the enum tuple (same pattern as
`onboarding-schema.test.ts`). A `ChoiceField` (radio group of label +
description rows, `data-testid={`${testId}-${value}`}`) in
`src/features/forms/fields.tsx` replaces the experience and variety selects in
onboarding; `experience-select` and `novelty-select` test ids move to the
group. `e2e/planning.spec.ts:60` and `e2e/offline-workout.spec.ts:71` change
from `selectOption("intermediate")` to clicking
`experience-select-intermediate`.

**Sweep**: `grep -rn "{level}\|{preference}\|{status}\|\.status}" src/features`
and read every `<option>`/text node that prints a value from an enum tuple.
Known today: `onboarding-form.tsx` 208 and 308 only. Anything else found is
labelled through `labels.ts` or an existing label map (`SYNC_STATUS_LABELS`).

**Parent plan sync** (end of slice): revision-log entry in
`plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
("D6 — the UI reads finished"), re-mark its success criteria, update the Phase 3
row in `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
(remove "D6 polish" from the remaining list), and mark this plan completed with
`ak plan update`.

## Related Code Files

- Modify: `src/features/forms/five-point-scale.tsx` (rewrite),
  `src/features/forms/fields.tsx` (`ChoiceField`), `src/app/globals.css`
  (scale tokens)
- Modify: `src/features/today/checkin-form.tsx`,
  `src/features/workouts/finish-workout.tsx` (useController + copy)
- Create: `src/lib/onboarding/labels.ts`; Modify:
  `src/features/onboarding/onboarding-form.tsx` (ChoiceField for experience
  and variety; import labels), `src/features/settings/preferences-screen.tsx`
  (use the same label maps)
- Modify tests: `tests/dom/checkin-form.test.tsx` (6 `selectOptions` → click
  `checkin-energy-N`), `tests/dom/finish-workout.test.tsx` (2, lines 239–240),
  <!-- Updated: Validation Session 1 - counts corrected -->
  `tests/dom/onboarding-form.test.tsx`, `e2e/planning.spec.ts` (60, 91),
  `e2e/offline-workout.spec.ts` (71)
- Create: `tests/dom/five-point-scale.test.tsx`, `tests/unit/labels.test.ts`
- Modify: parent Phase 3 file and whole-app `plan.md` (sync-back)

## Implementation Steps

1. Rewrite the control with its DOM test: five radios; none checked initially;
   click sets `aria-checked`; clicking the checked one calls `onChange(null)`;
   polarity flips the token order; end labels render.
2. Migrate `checkin-form.tsx` and `finish-workout.tsx` to `useController`;
   update their DOM tests. Run `tests/unit/checkin-form.test.ts` and
   `tests/unit/finish-form.test.ts` unchanged — they are the payload guard:
   an unanswered scale must still be absent.
3. Mutation check (record the result in the commit body): make the control
   default to `3` — `tests/dom/checkin-form.test.tsx`'s "unanswered stays
   absent" path must fail. If nothing fails, add the test that does before
   proceeding (design §10 of the D5 handoff: a test that cannot fail asserts
   nothing).
4. `labels.ts` + unit pin; `ChoiceField`; swap the two onboarding selects;
   update onboarding DOM test and both e2e specs; use the maps in the settings
   screen.
5. Sweep `src/features` for raw enum renders; fix any found.
6. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit.
7. Parent-plan sync-back and `ak plan update … --status completed`. Commit.

## Success Criteria

- [x] Energy/Soreness/Sleep and finish Energy/Soreness answer with one tap;
      re-tap clears; no default.
- [x] Soreness colours run opposite to Energy and Sleep (DOM test on tokens).
- [x] Unit payload tests unchanged and green; mutation in step 3 is lethal.
- [x] Experience and variety show labels with one-line explanations in
      onboarding; Settings has neither field and shares the same label module
      for units and effort; unit test pins label keys to enum tuples.
- [x] Sweep finds no raw enum text in `src/features`.
- [x] Both e2e specs drive the new controls; full suites green.
- [x] Parent Phase 3 file and whole-app plan updated; this plan completed.

## Risk Assessment

- **The button control silently manufactures a default.** This is the failure
  §5 exists to prevent. Guarded by the payload unit tests and the step 3
  mutation; signal: an "unanswered" test passes with a defaulted control.
  Response: fix before any commit, no exceptions.
- **Colour alone carries meaning.** End labels are required by the contract;
  DOM test asserts they render.
- **jsdom cannot distinguish some interaction races** (D5 handoff decision 10).
  Not relevant here — the control is synchronous state — but keep the e2e
  check-in step (`planning.spec.ts:91`) as the integration guard.
- **Label copy is opinion.** Kept short and neutral; the user can rewrite in
  `labels.ts` without touching any component.
