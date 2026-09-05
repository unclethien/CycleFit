# Code Review: auth + onboarding openGym rewrite

## Scope

- Files reviewed: `src/features/auth/login-form.tsx`, `register-form.tsx`;
  `src/features/onboarding/onboarding-form.tsx`, `equipment-picker.tsx`;
  `src/components/controls/field-error.tsx`, `index.ts`, `stepper.tsx`,
  `select-row.tsx`, `segmented.tsx`, `text-field.tsx` (context);
  `src/features/cycles/cycle-editor.tsx`, `day-card.tsx`,
  `src/features/today/checkin-form.tsx`, `src/features/workouts/finish-workout.tsx`
  (import-only); `src/lib/onboarding/profile.ts`; `src/app/globals.css` (new
  blocks); `tests/dom/onboarding-form.test.tsx`; `e2e/auth.spec.ts`,
  `e2e/planning.spec.ts`, `e2e/offline-workout.spec.ts`;
  `docs/DESIGN_SYSTEM.md`; `tests/unit/derived-file-headers.test.ts` (rule
  read, not executed — outside the `dom` project this pass is scoped to).
  Deletion of `src/features/forms/fields.tsx` verified with a repo-wide grep.
- Lines analyzed: ~1100 changed (`git diff --stat HEAD`).
- Focus: uncommitted slice per task brief; settings/security/preferences and
  auth ceremony logic already reviewed in a prior pass, not re-litigated here.
- Updated plans: none (no plan file supplied for this slice).

## Verification run

- `pnpm typecheck` — clean.
- `pnpm exec eslint <all touched files>` — no findings.
- `pnpm exec vitest run --project dom tests/dom/onboarding-form.test.tsx` — 11/11 pass.
- `tests/unit/derived-file-headers.test.ts` runs under the `unit` project,
  outside the `--project dom` allowance for this pass; verified manually
  instead (see below) rather than invoking a disallowed project.

## Overall Assessment

Mostly a clean rewrite, and every acceptance criterion in the brief checks out
against the actual diffs: headings preserved, PUT body shape unchanged
(mutation/onSuccess block is untouched — no diff hunk touches it),
day/segmented/pattern test ids match the openGym `pick-<testId>-<value>`
convention exactly as documented in `segmented.tsx`/`select-row.tsx` headers,
`MAX_RESTRICTIONS` gating intact, equipment picker's "selected bucket always
visible" recompute is correct, and accessibility (labels, `aria-pressed`,
full-day `aria-label`s, `role=alert`) is all present. No regressions in the
four import-only files — each is a pure import consolidation (`FieldError`
moved from `@/features/forms/fields` to `@/components/controls`), confirmed by
full diff. No lingering `features/forms/fields` consumers;
`five-point-scale.tsx` untouched.

However, a parallel review pass (the `code-review` skill, run in the
background against this same slice) surfaced one real functional regression I
missed on first pass: the restriction's "Movement pattern" row now opens via a
sheet that is never mounted on the onboarding route. See Critical Issues.

Derived-file headers on `login-form.tsx`, `register-form.tsx`,
`onboarding-form.tsx`, `stepper.tsx` all carry the exact 40-hex commit
(`c42ba6b98e3776af5981f20c05ba392238799670`), a `frontend/src/...` path, and
`AGPL-3.0-or-later` — satisfies `tests/unit/derived-file-headers.test.ts`'s
regexes. `equipment-picker.tsx` and `field-error.tsx` carry no openGym mention
at all, so neither test assertion applies to them; this is correct, not an
omission — `onboarding-form.tsx`'s own header explicitly disclaims "the day
chips, the equipment presets and the restrictions are CycleFit's own," and
these two files only consume already-attributed shared controls
(`Button`, `Section`, `Row`, `Segmented`, `FieldError`).

No plan IDs, phase numbers, or audit labels found in any touched
code/comments (grepped).

## Critical Issues

1. **`src/features/onboarding/onboarding-form.tsx:402-418` — the restriction's
   "Movement pattern" `SelectRow` opens a sheet that is never rendered on
   `/onboarding`, so the picker is dead in production.**
   `SelectRow` (`src/components/controls/select-row.tsx:47-74`) opens its
   option list exclusively through `openSheet()` from
   `src/features/ui/sheet-store.ts`. That store's own doc comment says
   `<Sheets />` "in the signed-in layout are the only readers." `<Sheets />` is
   mounted only in `src/app/(app)/layout.tsx`. `/onboarding` is
   `src/app/onboarding/page.tsx` — a route **outside** the `(app)` group, with
   no layout of its own, falling through to the root `layout.tsx` (which
   renders none of `Sheets`/`Toast`). This picker previously used a native
   `<select>` (no sheet needed) — the e2e diff confirms the conversion:
   `await user.selectOptions(getByTestId("restriction-pattern-0"), ...)` became
   `await user.click(getByTestId("restriction-pattern-0")); await user.click(getByTestId("pick-restriction-pattern-0-vertical-push"))`.
   No `e2e/*.spec.ts` file exercises this picker (grepped — zero hits for
   `restriction-pattern`/`pick-restriction`), so the gap ships undetected by
   e2e. `tests/dom/onboarding-form.test.tsx` passes only because it manually
   renders `<Sheets />` next to `<OnboardingForm />` (line ~11-14), which does
   not reflect the real render tree.
   **Fix**: either mount `<Sheets />`/`<Toast />` on the `/onboarding` route
   too (e.g. hoist them to the root layout, or give `/onboarding` its own thin
   layout that renders them), or keep the restriction pattern picker on a
   sheet-free control (revert to `<select>`, or use the same `ChoiceSection`/
   inline-buttons pattern already used elsewhere in this same form) so it
   doesn't depend on the signed-in chrome.

## High Priority Findings

None.

## Medium Priority Improvements

None.

## Low Priority Suggestions

1. **`src/features/onboarding/equipment-picker.tsx` chip button and
   `onboarding-form.tsx`'s day-chip button are hand-rolled and near-identical**
   (`className={on ? "chip on" : "chip"}`, `aria-pressed`, manual
   `data-testid`) rather than sharing one control — unlike `FieldError`, which
   this same diff did extract into `@/components/controls`. Not a bug, but a
   future change to chip semantics (disabled state, focus-visible styling) has
   to be applied by hand in both places.
2. **`onboarding-form.tsx`'s "How you log" `Section` footer** (unit/effort)
   always renders both `FieldError`s _and_ the static hint text together,
   unlike the day-picker and session-length sections in the same form, which
   hide their hint when an error is present. Since `unitSystem`/`effortScale`
   are enums seeded directly from server state (not through a fallback that
   could go missing), this is unlikely to ever actually trigger — but if it
   did, the error and the unrelated hint would stack in one footer line.

## Positive Observations

- `onboarding-form.tsx`'s restriction-pattern handling correctly bridges the
  UI sentinel (`""` for "No specific pattern") to an absent key rather than an
  empty-string slug, exactly matching the schema's `slug.optional()` and the
  brief's "absent, not empty string" requirement — verified against
  `src/lib/onboarding/profile.ts`.
- `EquipmentPicker`'s "visible buckets" set is recomputed from
  `revealed ∪ bucketsOf(catalog, selected)` on every render rather than seeded
  once, correctly handling a selection that arrives after mount.
- Import-only touch-ups (`cycle-editor.tsx`, `day-card.tsx`,
  `checkin-form.tsx`, `finish-workout.tsx`) are exactly that — single-line
  import path changes, nothing else moved.
- e2e/DOM test updates track the new test-id scheme precisely
  (`max-minutes-input-value`, `pick-unit-system-*`, `pick-effort-scale-*`,
  `pick-restriction-pattern-<i>-<slug>`); no stale `unit-system-select`-style
  ids remain in `e2e/*.spec.ts`, and no test still asserts login's old
  "Welcome back" heading.

## Metrics

- Type Coverage: `pnpm typecheck` clean, 0 errors.
- Test Coverage: `tests/dom/onboarding-form.test.tsx` 11/11 passing (masks the
  Critical finding above — see there for why).
- Linting Issues: 0 (eslint on all touched files).

## Unresolved Questions

None — the Critical finding's evidence trail (route file locations, the
sheet-store doc comment, the e2e diff, the grep for `restriction-pattern` in
`e2e/`) is conclusive; recommend fixing before merge rather than asking.

Status: DONE_WITH_CONCERNS
Summary: Typecheck, eslint, and the onboarding DOM test all pass, and every acceptance criterion in the brief checks out — but the restriction's "Movement pattern" picker is non-functional on the real `/onboarding` route because it now depends on `<Sheets />`, which is only mounted in the signed-in `(app)` layout; the DOM test hides this by rendering `<Sheets />` manually and no e2e spec exercises the picker.
Concerns/Blockers: Fix the Critical finding (mount Sheets on /onboarding, or move the restriction-pattern picker off the sheet-based SelectRow) before merge. The two Low items are optional cleanup.
