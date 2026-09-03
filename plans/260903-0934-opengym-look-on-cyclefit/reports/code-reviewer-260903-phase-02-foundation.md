# Code review: Phase 2 — design foundation (tokens, icons, primitives, sheets, tab bar)

Reviewed 2026-09-03. Scope: uncommitted Phase 2 changes only (`git diff HEAD` +
untracked files under `src/components/`, `src/features/ui/`,
`src/features/settings/appearance-section.tsx`, `src/lib/settings/appearance.ts`,
`drizzle/0011_profile-theme-accent.sql`,
`tests/dom/{controls,icon,sheets,theme}.test.tsx`). Read-only: `pnpm exec tsc
--noEmit` and `pnpm exec eslint` only, no vitest.

## Scope

- Files reviewed: `src/app/globals.css`, `src/app/layout.tsx`,
  `src/app/(app)/layout.tsx`, `src/app/manifest.ts`,
  `src/app/api/settings/preferences/route.ts`, `src/components/icon.tsx`,
  `src/components/controls/*.tsx`, `src/features/ui/{sheet-store,sheets,toast,
theme,prepaint-script,appearance-sync}.{ts,tsx}`,
  `src/features/settings/appearance-section.tsx`,
  `src/lib/settings/appearance.ts`, `src/lib/settings/preferences.ts`,
  `src/server/db/schema/profile.ts`, `src/server/repositories/profile.ts`,
  `drizzle/0011_profile-theme-accent.sql`, `src/features/navigation/bottom-nav.tsx`,
  `src/features/workouts/{timer-bar,rest-timer,work-timer}.tsx`,
  `docs/{DESIGN_SYSTEM,DATA_MODEL,PWA}.md`, and every touched test file
  (`tests/dom/{icon,controls,sheets,theme,bottom-nav,preferences-screen}.test.tsx`,
  `tests/dom/setup.ts`, `tests/integration/preferences-route.test.ts`,
  `tests/unit/preferences-schema.test.ts`, `tests/unit/derived-file-headers.test.ts`).
- Lines analyzed: ~2,150 inserted / 234 removed across 23 tracked files, plus
  ~18 new files.
- Focus: acceptance criteria in `plans/260903-0934-opengym-look-on-cyclefit/phase-02-foundation.md`,
  regressions at the touchpoints named in the task, public-contract change
  (preferences PUT), pattern conformance, sheet a11y, hydration safety, CSS
  layering.
- Updated plans: none (read-only review; no plan file edited).

## Overall assessment

Solid, well-documented implementation. `tsc --noEmit` and `eslint` are both
clean on every touched path. All six Success Criteria checkboxes in the phase
file are backed by real evidence (screenshots present, round-trip + check-
constraint tests present, 5-slot bar wired, force-static/SyncEngineProvider
isolation intact). No opacity-modifier-on-aliased-token bugs, no second
`SyncEngineProvider`, no request-data read in `(app)/layout.tsx`. Sheet
accessibility (dialog role, focus capture/return, Tab trap, Escape, locked
sheets) is hand-rolled correctly and is well covered by
`tests/dom/sheets.test.tsx`. Only one caller of `PUT /api/settings/preferences`
exists and it always sends `theme`/`accent` alongside the other fields, so the
now-required fields cannot 400 in production.

Two findings worth fixing before calling this done, both around the review's
explicit licence/attribution and stated-budget checks; neither breaks
functionality.

## Critical issues

None found.

## High priority findings

None found. (The pre-paint script size, listed below, is downgraded to Medium
because it does not affect correctness — the CSP/hydration/flash behaviour all
work — only a stated byte budget is missed.)

## Medium priority findings

**1. Pre-paint script exceeds the phase's stated ≤300-byte budget.**
`src/features/ui/prepaint-script.ts` → inlined at `src/app/layout.tsx:54`.
The phase file's Functional requirement says: "`src/app/layout.tsx` inlines a
≤ 300-byte script that reads the two keys before paint." Measured:

```
$ node -e via tsx: Buffer.byteLength(PREPAINT_SCRIPT, "utf8")
366
```

366 bytes, 22% over budget. Functionally harmless (still trivial inline
script, no CSP/hydration issue), but it's an explicit, testable acceptance
number that's missed, and nothing in `tests/dom/theme.test.tsx` pins the size,
so a later addition to the script could grow it further with no signal.
**Fix:** either trim the script (e.g. drop the `var d=…,s=…` destructuring
noise, minify the regex construction) to get under 300 bytes, or update the
phase file's stated budget to match reality and add a
`Buffer.byteLength(PREPAINT_SCRIPT, "utf8")` assertion in
`tests/dom/theme.test.tsx` so the budget (whatever it is) is enforced going
forward. Not blocking; recommend fixing before close-out since the number is
called out by name in the plan.

**2. Rest-timer files are undocumented as openGym-derived, inconsistent with
NOTICE.md and DESIGN_SYSTEM.md.**
`src/features/workouts/timer-bar.tsx`, `rest-timer.tsx`, `work-timer.tsx` carry
no `Derived from openGym` header. But:

- `NOTICE.md` states outright: "CycleFit's frontend design system (design
  tokens, component CSS, icon paths, form controls, sheet and toast behaviour,
  **tab bar and rest-timer bar**) … are derived from openGym" and "Every file
  that contains copied or translated openGym code starts with a header."
- `docs/DESIGN_SYSTEM.md` §7 lists `RestTimer.jsx` in the "Copied (with
  header)" column for Phase 2, in the same cell as `TabBar.jsx` — and
  `bottom-nav.tsx` (openGym's `TabBar.jsx`) _does_ carry the header despite
  having exactly the same "structure/classNames copied, behaviour rebuilt"
  relationship to its openGym source that the timer files have. The three
  timer files use openGym's exact class names verbatim (`#timer`, `.rest`,
  `.working`, `.head`, `.acts`, `.skip`, `.bar`, `.lbl`) — this is translated
  markup, the same category of derivation as `bottom-nav.tsx`.

`tests/unit/derived-file-headers.test.ts` does not catch this: it only
validates headers that already claim the marker, and its second check only
fires when a header's prose independently cites an openGym source path or the
AGPL text — `timer-bar.tsx`'s one incidental mention of "openGym" in prose
does neither, so the test passes silently.

**Fix:** add the standard header block (citing `frontend/src/components/
RestTimer.jsx`, the pinned commit, and AGPL-3.0-or-later) to the top of all
three files, matching the `bottom-nav.tsx` precedent. This is a real licence-
attribution consistency gap, not a test failure, which is why it wasn't
caught — recommend fixing before merge given the review's explicit licence
mandate.

## Low priority / informational

- **Success Criteria says "16 headed files"; actual count is 17**
  (`grep -rl "Derived from openGym" src` → 17 files, including
  `appearance-section.tsx` which the phase's own file list didn't call out
  by name but is clearly in scope). Cosmetic arithmetic drift in the plan
  file, not a code issue. Fixing finding #2 above would make it 20.
- **`NumberField`'s `.num` styling is scoped to `.stp .num`** (globals.css
  ~line 1118); there is no bare `.num` rule. `NumberField` is currently only
  ever used inside `Stepper` (no direct call sites yet — Phase 2 only builds
  primitives), so this is not a bug today, but the documented API
  (`docs/DESIGN_SYSTEM.md` §3 lists `NumberField` as a standalone primitive)
  implies a future direct usage would render unstyled. Worth a note for
  whichever later phase first uses `NumberField` outside a `Stepper`.
- `drizzle/meta/_journal.json` lost its trailing newline (drizzle-kit's own
  output format) — cosmetic, not worth a follow-up commit on its own.

## Verification performed

- `pnpm exec tsc --noEmit -p tsconfig.json` → clean, no errors.
- `pnpm exec eslint` over every touched `src`/`tests` path → clean (only a
  benign "no ESLint config for `.css`" warning on `globals.css`, expected).
- `grep -rn "accent/\|surface/\|ink/\|border-subtle/\|danger/" src` → no
  opacity-modifier-on-aliased-token hits (the risk the phase file calls out
  explicitly under step 2 and the Risk Assessment).
- `grep -rn "SyncEngineProvider" src` → mounted only in `today-screen.tsx`,
  `workout-screen.tsx`, `history-list.tsx`; `bottom-nav.tsx` reads the
  snapshot/queue directly as documented, no second provider.
- `grep -rn "force-static" src` → both `/today` and `/workout` pages still
  declare `export const dynamic = "force-static"`; `(app)/layout.tsx` reads no
  cookies/headers (confirmed by inspection — only renders `BottomNav`,
  `Sheets`, `Toast`, `AppearanceSync`, all client components).
- `grep -rn "/api/settings/preferences" src tests` → exactly one PUT caller
  (`preferences-screen.tsx:120`), submitting the RHF-resolved `Preferences`
  object (always includes `theme`/`accent` since `defaultValues` seeds from
  the GET response and the zod resolver requires both). No other caller can
  400 against the new required fields.
- CSS layer order: `@theme` → `@layer base` → `@layer components`, matching
  Tailwind v4's implicit layer precedence (`theme < base < components <
utilities`), so `.sw`/`.chk`/`.swatch`/`.seg button`'s smaller
  `min-height` rules (in `components`) correctly override the base
  `button, [role="button"] { min-height: 44px }` rule — verified by reading
  both blocks directly rather than assuming cascade order.
- The `::before` hit-area extension block (globals.css:1486-1509) is
  deliberately unlayered (outside `@layer components`, after it closes) so it
  always wins; every selector it targets (`.sw`, `.chk`, `.searchf .clear`,
  `.swatch`, `.seg button`) already has `position: relative` from within the
  components layer, so the absolutely-positioned pseudo-elements anchor
  correctly. No missing `position: relative` gaps found.
- Migration `drizzle/0011_profile-theme-accent.sql`: additive columns with
  `DEFAULT` + `NOT NULL` in one statement (no backfill needed), check
  constraints added after the defaulted columns exist — safe against existing
  rows, rollback is dropping the two columns as the phase file's risk
  assessment states.
- `tests/integration/preferences-route.test.ts`: round-trips `theme`/`accent`
  through GET→PUT→GET, asserts the schema-level rejection of an unknown
  accent, and separately asserts the check constraint fires for a raw SQL
  write that bypasses the validator (`user_profiles_accent_check`). Matches
  the phase's stated test plan exactly.
- `tests/dom/{icon,controls,sheets,theme}.test.tsx`: every icon name renders;
  every control's role/state/keyboard behaviour is pinned (comma-decimal
  NumberField, Stepper rounding/floor, Segmented arrow keys, Slider step
  snapping, SelectRow's sheet flow); sheet stack's focus trap, Escape,
  backdrop, locked-sheet, swipe-dismiss and toast auto-dismiss are all
  exercised; `theme.test.tsx` runs the actual `PREPAINT_SCRIPT` string via
  `new Function()` against a seeded `localStorage`, which is the right way to
  pin pre-paint behaviour without a full page load.
- `tests/dom/bottom-nav.test.tsx`: five-slot bar, active-tab prefix matching
  (including the `/planning` vs `/plan` boundary case), Start/Resume label and
  `rec` pulse class, and the "signed out on this device" fallback are all
  covered; existing `tests/dom/rest-timer.test.tsx` and
  `work-timer-rows.test.tsx` (not modified in this diff) assert only through
  `data-testid`s that are unchanged by the restyle
  (`rest-timer`/`rest-remaining`/`rest-add`/`rest-subtract`/`rest-restart`/
  `rest-skip`/`work-elapsed`/`work-stop`), so the restyle should not have
  broken them — could not confirm by running vitest per the read-only
  constraint.

## Positive observations

- The `SelectRow`/sheet-store integration avoids the "late binding" pattern
  openGym used (`bindUI`), importing `openSheet` directly — a cleaner contract
  for a typed codebase, called out honestly in the file's own header comment.
- `NumberField`'s draft-vs-committed state design (dropping a stale draft when
  the committed value changes underneath it) is a genuinely careful piece of
  state management, and it's explicitly justified in both the component
  comment and the phase file's "Notes from the build" (avoiding
  `react-hooks/refs`).
- `bottom-nav.tsx`'s `useHasActiveSession` reads the logger's own query keys
  (`workoutKeys.cachedSnapshot`/`pendingOps`) rather than inventing new ones,
  so a set logged on `/workout` updates the tab bar through the shared
  TanStack Query cache — no duplicate read path, no second `SyncEngineProvider`.
- Accent swatch colours are deliberately pinned to the dark-theme values
  regardless of the current theme, with a clear comment explaining why (a
  swatch is a label for the choice, not a live preview) — a good design
  decision made explicit in code rather than left implicit.
- The check-constraint-bypass integration test
  (`"is backed by a check constraint for writers that skip the validator"`)
  is a good defense-in-depth test — proves the DB, not just the zod schema,
  refuses an invalid accent.

## Metrics

- Type coverage: `tsc --noEmit` clean, 0 errors.
- Lint: 0 errors, 1 benign warning (unconfigured `.css` file, expected).
- Test coverage (by inspection, not executed): every new primitive/module has
  a dedicated DOM test file; the one public-contract change (preferences PUT)
  has both integration and unit coverage of the new fields.

## Recommended actions

1. Add the openGym derivation header to `timer-bar.tsx`, `rest-timer.tsx`,
   `work-timer.tsx` (Medium, recommend before merge — licence-attribution
   consistency).
2. Either shrink `PREPAINT_SCRIPT` under 300 bytes or update the phase file's
   stated budget and add a byte-length assertion to `tests/dom/theme.test.tsx`
   (Medium, recommend before close-out).
3. Fix the "16 headed files" count in the phase file's Success Criteria once
   #1 lands (Low, cosmetic).

## Unresolved questions

- Whether the project wants the 300-byte pre-paint budget enforced as a hard
  number going forward, or whether it was an estimate that should simply be
  corrected in the plan file to match the real (366-byte) script.

Status: DONE_WITH_CONCERNS
Summary: Phase 2 implementation is solid — clean typecheck/lint, all six
Success Criteria backed by evidence, no regressions at the four named
touchpoints (SyncEngineProvider isolation, force-static, opacity modifiers,
single preferences PUT caller sending both new fields), and thorough sheet
accessibility with matching tests. Two Medium findings before close-out: the
rest-timer files are missing the openGym derivation header that NOTICE.md and
DESIGN_SYSTEM.md say they should carry, and the pre-paint script is 366 bytes
against a stated ≤300-byte budget.
Concerns/Blockers: Neither Medium finding blocks functionality; both are
attribution/documentation-accuracy gaps worth a small follow-up commit before
the phase is called fully closed.
