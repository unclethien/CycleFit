# Code Review: Phase 4 "Check-in scales and readable labels" (D6 UI finish pass)

## Scope

- Base: HEAD `09356d1`. Reviewed `git diff HEAD` (18 files, +383/-131, excluding the two `plans/` files per
  instruction) plus untracked `src/lib/cycles/labels.ts`, `tests/dom/five-point-scale.test.tsx`,
  `tests/unit/labels.test.ts`.
- Touched: `src/features/forms/five-point-scale.tsx` (select → 5-button radiogroup, polarity/`scaleStep`),
  `src/features/forms/fields.tsx` (new `ChoiceField`), `src/features/today/checkin-form.tsx`,
  `src/features/workouts/finish-workout.tsx` (both moved from `register`+`setValueAs` to `useController`),
  `src/features/onboarding/onboarding-form.tsx` (experience/variety selects → `ChoiceField`),
  `src/features/cycles/{cycle-editor,day-card}.tsx` (raw enum → label maps), `src/lib/onboarding/labels.ts` (+2
  label maps), `src/lib/cycles/labels.ts` (new), `src/app/globals.css` (+5 `--color-scale-N` tokens), e2e specs
  and dom tests updated for the new `data-testid`s.
- ~330 net LOC across the above.
- Verified: `pnpm typecheck` clean, `pnpm lint` clean, `pnpm vitest run --project dom
tests/dom/five-point-scale.test.tsx tests/dom/checkin-form.test.tsx tests/dom/finish-workout.test.tsx
tests/dom/onboarding-form.test.tsx` → 4 files / 36 tests pass, `pnpm vitest run --project unit
tests/unit/labels.test.ts` → 7 tests pass. Did not run `pnpm verify`/`test:integration`/`test:e2e` per
  instruction (concurrent DB use).
- Not modified: no source file touched by me; this report is the only file I wrote.

## Overall Assessment

Matches the plan closely and the payload/schema contract is unchanged — `checkinFormSchema` / `finishFormSchema`
in `src/lib/workouts/{checkin-form,finish-form}.ts` were not touched, and both still receive `number | null`
from the new controllers exactly as they did from `setValueAs: nullableNumber` before, so `toCheckinPayload`'s
and `finishSession`'s null/undefined-stripping logic is unaffected. No critical issues found, but one real
accessibility-correctness gap (High, below) survived: the new controls advertise ARIA `radio` semantics they
don't fully implement, in a way that is a genuine regression from the `<select>` they replaced, not just a
polish nit.

## Critical Issues

None found.

## High Priority Findings

1. **`role="radio"` promises a keyboard/AT contract the buttons don't implement, and the required toggle-to-null
   behavior actively conflicts with radio semantics.** `FivePointScaleField`
   (`src/features/forms/five-point-scale.tsx:59-98`) and `ChoiceField` (`src/features/forms/fields.tsx:37-92`)
   both mark each option `role="radio"` inside `role="radiogroup"`, but neither has any `onKeyDown` or
   `tabIndex` management — confirmed by grep, there is no arrow-key handling in either file. Native `<select>`
   (what both replaced) and the ARIA radiogroup pattern both support Up/Down or Left/Right to move the
   selection with a single tab stop; here every option is its own tab stop and arrow keys do nothing, which is
   a real regression for keyboard/AT users, not merely non-conformance to a style guide. Worse for
   `FivePointScaleField` specifically: re-activating the checked button clears it
   (`onClick={() => onChange(selected ? null : score)}`, line 80) — this is the acceptance criterion working as
   designed (`tests/dom/five-point-scale.test.tsx:78-89` pins it), but native/ARIA radio semantics don't support
   unchecking a checked radio by reactivating it, so a screen-reader user who re-activates the checked score
   out of habit (e.g. to confirm it, as any other radio would tolerate) silently clears their answer with
   nothing but the same button re-announcing "not checked" as feedback. Because an unanswered question is
   silently omitted from the payload (`toCheckinPayload`, `finishSession`), this is a real, if narrow, data-loss
   path for screen-reader users specifically. The toggle-off behavior itself is correct and required — the fix
   is the role/interaction model (e.g. a toggle-button group with `aria-pressed` plus mutual exclusivity handled
   in code, or a radiogroup with arrow-key roving tabindex and a separate explicit "clear" affordance), not the
   behavior.

## Medium Priority Improvements

2. **Duplicate cycle-status label map.** `src/features/cycles/cycle-list.tsx:16-21` already has its own
   `STATUS_LABELS: Record<CycleSummary["status"], string>` (pre-existing, not touched by this diff), and this
   phase adds a second one, `TRAINING_CYCLE_STATUS_LABELS` in `src/lib/cycles/labels.ts:22-30`, for the same
   four-value enum. The wording differs on purpose (`"Draft"` for a status chip vs `"a draft"` to complete "This
   cycle is …" in `cycle-editor.tsx:185`), so this isn't a straight copy — but it is two sources of truth for
   one enum's words, exactly what `src/lib/onboarding/labels.ts`'s own doc comment ("the words live here once
   rather than drifting between two forms") argues against. Not a regression (the duplicate already existed
   before this diff started), and out of the stated acceptance criteria (which only requires experience/variety
   in onboarding), so not blocking — but worth folding `cycle-list.tsx` onto the new map (or exporting both
   phrasings from one place) in a follow-up so a fifth `TRAINING_CYCLE_STATUSES` member is only a type error in
   one place, not two.
3. **`ChoiceField` and `FivePointScaleField` duplicate the entire radiogroup scaffold.** Both
   (`fields.tsx:37-92`, `five-point-scale.tsx:59-98`) independently render `<fieldset role="radiogroup"
aria-label data-testid><legend>` plus a per-option `<button type="button" role="radio" aria-checked
data-testid={`${testId}-${value}`}>` — structurally the same control (options, a selected value, a callback)
   with different visual content and, for the scale, a toggle-off. The High finding above (missing arrow-key
   nav, role/toggle mismatch) now has to be fixed in two places with nothing enforcing they stay in sync. A
   shared option-group primitive — parameterized by per-option rendering and by whether re-selecting the
   current value clears it — would remove the duplication and fix Finding 1 once.
4. **Scale copy (labels + polarity) is duplicated between the check-in and finish forms.**
   `src/features/today/checkin-form.tsx:39-59` defines a typed `SCALES` array with `label`/`polarity`/
   `lowLabel`/`highLabel` for energy, soreness and sleep; `src/features/workouts/finish-workout.tsx:169-186`
   re-states the identical energy and soreness strings/polarities inline at the two `FivePointScaleField` call
   sites instead of reusing that data. A future wording or polarity change to "Energy" or "Soreness" has to be
   found and edited in both files by hand — exactly what a shared `SCALES`-like source (exported from
   `five-point-scale.tsx` or a labels module, filtered per form) would prevent.

## Low Priority Suggestions

5. **`fieldset` carries both a `<legend>` and a matching `aria-label`** (`five-point-scale.tsx:70-71`,
   `fields.tsx:45-46`) — on reflection this is likely defensive rather than redundant: once `role="radiogroup"`
   overrides the fieldset's implicit `group` role, whether the `<legend>` still contributes the accessible name
   is implementation-dependent across browser/AT combinations, so the explicit `aria-label` is a reasonable
   belt-and-suspenders choice rather than dead weight. No action needed.
6. Actual color-contrast of the five unselected/selected button states (`--color-scale-1..5` against
   `--color-ink` unselected, `--color-accent-ink` selected) was not visually verified — no browser session was
   available here, same constraint as the referenced Phase 3 review. The `oklch` lightness values look
   reasonable on paper (steps 1-5 span L 0.62-0.75, ink is 0.97, accent-ink is 0.16), but this is worth a
   from-a-browser check before calling the visual/contrast side of this phase fully done.

## Positive Observations

- **Payload contract genuinely preserved.** Confirmed by reading (not just diffing) `toCheckinPayload` in
  `src/lib/workouts/checkin-form.ts:53-73` and the finish-session equivalent in `src/lib/workouts/finish-form.ts`
  — neither file is in this diff, both still spread `{}` for a `null` scale value, and the new
  `useController`-driven `field.value ?? null` / `onChange` path feeds them exactly the `number | null` shape
  `optionalScale` already expected. The switch from `register`+`setValueAs` parsing a select's string value to a
  controller reporting the score directly is a real simplification, not a silent behavior change.
- **Polarity is correct and tested both ways.** `scaleStep` (`five-point-scale.tsx:29-34`) inverts only for
  `"higher-is-worse"`, `checkin-form.tsx` wires soreness to `"higher-is-worse"` and energy/sleep to
  `"higher-is-better"`, `finish-workout.tsx` does the same for its energy/soreness pair, and
  `tests/dom/five-point-scale.test.tsx:91-101` pins both directions plus a bijection check
  (`tests/dom/five-point-scale.test.tsx:103-110`) that every score maps to a distinct step under both
  polarities.
- **Toggle-off/null-stays-reachable is directly tested**, including through the button DOM
  (`tests/dom/five-point-scale.test.tsx:78-89`) and through the existing check-in/finish-workout DOM suites
  updated to click `checkin-energy-N` / `finish-energy-N` instead of `selectOptions` — all four affected `.test.tsx`
  files pass.
- **Label-map exhaustiveness is enforced twice**: the `Record<(typeof TUPLE)[number], …>` type shape (compile-time)
  and `tests/unit/labels.test.ts:39-41`'s `Object.keys(labels).sort()` vs. tuple check (runtime), covering all six
  maps across both `src/lib/onboarding/labels.ts` and the new `src/lib/cycles/labels.ts` — a renamed or added enum
  member breaks both.
- **No raw enum value renders as user-visible text.** Grepped `src/features` for direct interpolation of
  `TRAINING_EXPERIENCES`/`NOVELTY_PREFERENCES`/`EXERCISE_GROUP_KINDS`/`TRAINING_CYCLE_STATUSES` members or
  `cycle.status`/`{kind}`/`{level}`/`{preference}` — every remaining hit routes through a label map
  (`day-card.tsx:141` now reads `EXERCISE_GROUP_KIND_LABELS[kind]`, `cycle-editor.tsx:185` reads
  `TRAINING_CYCLE_STATUS_LABELS[cycle.status]`).
- **`/today` and `/workout` are still `force-static`** (`src/app/(app)/today/page.tsx:14`,
  `src/app/(app)/workout/page.tsx:21`), and neither of the two changed form components nor `AppLayout` were
  touched in a way that adds request-time data access — this phase's changes are presentational/state-only.
- **`e2e/*.spec.ts` and all four modified DOM tests were updated consistently** with the new
  `${testId}-${score}` / `${testId}-${value}` id scheme (`experience-select-intermediate`, `checkin-energy-4`,
  `finish-energy-2`, etc.) — grepped for any leftover `selectOptions` call against a scale/choice field and found
  none.
- **`ChoiceField` correctly has no toggle-off** (unlike the scale), matching that these are required fields, not
  optional ones — `onChange={(value) => onChange(option.value)}` never clears to `undefined`.
- `cycle-editor.tsx:180`'s added `cycle !== undefined` guard is a type-narrowing improvement (needed once the
  branch indexes `TRAINING_CYCLE_STATUS_LABELS[cycle.status]`), not a logic change: `isDraft` already defaults to
  `true` when `cycle` is `undefined` (`cycle-editor.tsx:123`), so the branch was already unreachable with
  `cycle === undefined` before this diff.

## Recommended Actions

1. Decide on a keyboard/ARIA fix for Finding 1 before treating the accessibility acceptance criterion as fully
   met: either (a) add arrow-key roving-tabindex navigation across each group's five/N buttons to match the
   `radiogroup`/`radio` roles they already declare, and separately handle the toggle-to-null case (e.g. a
   distinct "clear" control, or switch the scale specifically to `aria-pressed` toggle buttons rather than
   `role="radio"`), or (b) consciously accept the current tab-per-button model as sufficient for this app's
   needs and drop the `radio`/`radiogroup` roles in favor of a role that matches what's actually implemented
   (e.g. a plain `group` with toggle buttons). Either choice resolves the semantic mismatch; the current state
   (radio roles, no radio keyboard model, radio-incompatible toggle-off) is the one option that leaves the
   contract broken.
2. Optional follow-up: extract the shared radiogroup scaffold behind `ChoiceField` and `FivePointScaleField`
   into one primitive so Finding 1's fix lands once (Finding 3), and hoist `finish-workout.tsx`'s inline
   energy/soreness copy to reuse `checkin-form.tsx`'s `SCALES` data (Finding 4).
3. Optional follow-up: fold `cycle-list.tsx`'s `STATUS_LABELS` onto `TRAINING_CYCLE_STATUS_LABELS` (Finding 2).
   Not blocking this phase.
4. No action required on Findings 5-6; noted for awareness. Finding 6 (visual contrast) is worth a from-browser
   check when one is available, same caveat as the prior Phase 3 review.

## Plan File Status

Per instructions, `plans/` changes were out of scope for this review and were not inspected or edited.

## Unresolved Questions

- Does Finding 1's keyboard/ARIA gap block calling this phase's accessibility criterion done, or is
  tab-per-button with working `aria-checked`/labels an acceptable bar for this app, with full radiogroup
  keyboard conformance deferred? This is a product/process call the repo evidence doesn't resolve on its own —
  the acceptance criteria as written ("role, aria-checked, keyboard reachable, label association") are
  satisfied literally, but the roles chosen imply a stronger contract than what's implemented.
- Is consolidating the two cycle-status label maps (Finding 2) worth doing now, or is it acceptable to carry as
  a known, minor duplication into a later phase?

## Resolution (controller, after review)

- **Finding 1 (High) — fixed.** Both controls now describe what they do: `role="group"` fieldsets of toggle buttons with `aria-pressed`, matching the day and equipment pickers already in the repo. No arrow-key contract is claimed, every button is a native tab stop, and a pressed button that clears on re-activation is exactly what a toggle promises. The re-tap-clears behaviour is unchanged; the scale test now asserts `aria-pressed` on all five buttons. Verify, integration and e2e green after the change.
- **Finding 4 (Medium) — fixed.** Scale copy and polarity live once in `SCALE_COPY` (`five-point-scale.tsx`); the check-in builds its list from it and the finish panel reads energy and soreness from it.
- **Finding 2 (Medium) — deferred.** The cycle-list chip ("Draft") and the editor sentence ("a draft") are different phrasings of one enum; folding them into one map is a follow-up outside this slice's criteria.
- **Finding 3 (Medium) — not taken.** The two controls share a fieldset and a button loop but differ in option shape, layout and toggle-off; a shared primitive would add a render-prop abstraction for ~20 shared lines. Revisit if a third option group appears.
- **Finding 6 (Low) — open.** Contrast of the five colour steps still wants a look in a browser during the first phone session.
