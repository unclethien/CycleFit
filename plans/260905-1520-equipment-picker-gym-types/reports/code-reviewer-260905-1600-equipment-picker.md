# Code review: the gym-type equipment picker

Working tree vs `b436803`, read with `git diff`, `Read` and `Grep`. No source or
test file edited. Gates run: `pnpm typecheck`, `pnpm lint`,
`pnpm exec prettier --check` over the changed files, and one
`pnpm exec vitest run --project unit --project dom` limited to the four affected
files. No `pnpm verify`, no Playwright, no DB.

Note: the tree moved during the review. My first `git diff` showed
`.eqchips { gap: 8px }`; the second showed `gap: 12px 8px` with a comment about
row overlap. Everything below describes the later state.

## Verdict

The data model and the component are right. `gymTypeSelection` filtering through
the served catalog, and `matchesGymType` deriving the active button instead of
remembering a press, are both the correct shape and are tested where it counts.
The persistence wire is genuinely untouched. Three CSS findings and one logic
hole are worth fixing before this is called done; none of them is visible to the
test suite, because jsdom computes no layout and the one logic hole is masked by
the fixture that triggers it.

Gates: typecheck clean, lint clean, prettier clean on every changed file,
38/38 tests pass across the four affected files.

## Findings

### 1. `matchesGymType` returns true for an empty kit against an empty selection

`src/lib/onboarding/equipment-presets.ts:236-245`

```ts
return kit.length === chosen.size && kit.every((slug) => chosen.has(slug));
```

When the served catalog carries none of a gym type's slugs, `gymTypeSelection`
returns `[]`, so `0 === 0 && [].every(...)` is `true` and the type reports a
match against an empty selection. `EquipmentPicker` then lights the first such
type with nothing selected — a button asserting a gym the user never picked, on
a screen whose whole argument is that the button never lies.

This is not hypothetical: it is live in a fixture right now.
`tests/dom/onboarding-form.test.tsx:46-49` serves a two-row catalog
(`barbell`, `dumbbell`). `minimal`'s six slugs — `bodyweight`, `miniband`,
`resistance-band`, `sliders`, `superband`, `suspension-trainer` — are all absent,
so its kit filters to `[]`, and on first render `equipment-gym-minimal` carries
`aria-pressed="true"` while `equipment-count` reads "0 of 2 selected". Nothing
asserts the gym buttons in that file, so the suite stays green.

In production the shipped 39-row catalog makes every kit non-empty, so the user-
facing blast radius is limited to a catalog read that returns nothing or a
heavily reduced deployment. The guard is one clause: require `kit.length > 0`.
Worth a unit case for the empty-filtered-kit path at the same time — the current
`matchesGymType` block covers exact / short / extra / empty-selection /
reordered, but never an empty kit.

### 2. `.chip::before` is clipped inside the `.chips` scrollers, and grows them

`src/app/globals.css:862-897`

`.chips` sets `overflow-x: auto` and leaves `overflow-y` at `visible`. Per CSS
Overflow, when one axis is not `visible` the other computes to `auto`, so
`.chips` is a scroll container on both axes. The new
`.chip::before { inset: -6px 0 }` therefore behaves quite differently depending
on which container the chip is in:

- `.chips.wrap` sets `overflow: visible` (line 2301), so the extension works —
  onboarding day chips, `/library/new` muscle and equipment chips.
- `.eqchips` has no overflow at all, so it works — the picker.
- plain `.chips` clips it. The 6px above the chip is overflow toward the block
  start, which is clipped and unreachable; the 6px below survives only as
  scrollable overflow, ~4px past the 2px `padding-bottom`.

Two consequences for the unedited consumers, which is exactly what check (b)
asks about:

1. The weigh-in sheet's ±0.5 / ±1 row (`src/features/workouts/bodyweight-sheet.tsx:138`)
   and the library facet row (`src/features/exercises/library-screen.tsx:224`,
   `.chips libchips`) get no tap-area gain at all. Phase 3's success criterion
   "every chip answers a tap at 44px" is not met on either row.
2. Both rows now have ~4px of vertical scrollable overflow they did not have
   before. Scrollbars are hidden (`scrollbar-width: none` plus the webkit rule),
   so nothing shows, but a vertical touch-drag starting on the chip row can be
   consumed by the row instead of scrolling the sheet or the page.

Phase 3's own risk section anticipates this ("the sheet's row grows a
scrollbar") and prescribes the response: scope the `::before` rather than
putting it on bare `.chip`.

### 3. The cross-row overlap was fixed for `.eqchips` only

`src/app/globals.css:2466-2472` gives `.eqchips` `gap: 12px 8px`, with a comment
explaining that at an 8px row gap two rows' 6px `::before` regions claim the same
4px band and the later-painted row wins the tap.

That reasoning applies verbatim to `.chips.wrap`, which inherits `.chips`'s
`gap: 8px` (line 862) and received no row-gap bump. Both of its consumers wrap
at 390px:

- `src/features/onboarding/onboarding-form.tsx:309` — seven day chips.
- `src/features/exercises/custom-exercise-form.tsx:184` and `:208` — the muscle
  and equipment grids, many rows.

So the picker is protected and the two screens that share the class are not. One
row-gap on `.chips.wrap` closes it, or scoping the `::before` per finding 2 makes
both moot.

### 4. The 44px arithmetic rests on a chip height the source does not produce

`src/app/globals.css:875-897`, and the phase-03 table that specifies it, both
assume a 32px chip, which is what makes `-6px` reach 44px.

From the stylesheet: `.chip` sets `padding: 6px 13px` and `font-size: 14px` and
no `line-height`. Tailwind preflight's `button { font: inherit }` pulls `body`'s
`line-height: 1.29` (line 219), giving a 18.06px line box and a 30.06px border
box — so the tap area is ~42px, two short.

The same arithmetic applies to the bulk actions: `.btn.xs` is
`padding: 5px 10px` at `font-size: 13px`, so 13 × 1.29 + 10 ≈ 26.8px, and
`inset: -8px 0` reaches ~42.8px. The comment at line 2452 assumes 30px, which
would give 46px.

I computed this from source rather than measuring a browser, so treat it as
"verify, then adjust". If the measurement confirms 30px and 27px, the durable
fix is an explicit `min-height` on the chip rather than a larger negative inset,
so the tap area stops depending on an inherited line-height.

### 5. `GYM_TYPES.find` can attribute the selection to a type the user did not press

`src/features/onboarding/equipment-picker.tsx:46`

`find` returns the first match. Against a partial catalog two types can filter to
the same kit — in the onboarding fixture, `commercial` and `home` both reduce to
`[barbell, dumbbell]`, so pressing "Home gym" lights "Commercial gym". On the
real 39-row catalog the four kits are distinct, so this is latent. Mentioned for
completeness under check (d); no change needed if the catalog is treated as
fixed.

### 6. The counts are the dimmest text on a card built around them

`src/features/onboarding/equipment-picker.tsx:87` and `:115` both use `.dim`
(`--label-3`: 32% white on `--surface` dark, 30% black on white) at 13px. That is
roughly 3:1, under AA for normal text, and it is one step dimmer than the
`h4.sec` label it annotates (`--label-2`, line 450). The plan calls the readout
"the memorable element". `.muted` / `--label-2` would match the heading and clear
AA.

### 7. Small things

- `tests/dom/equipment-picker.test.tsx:31` — `Harness`'s `initial` prop is now
  dead; no test passes it since the saved-answers case was rewritten.
- `docs/DESIGN_SYSTEM.md:294` names `equipment-gym-*` and `pick-equipment-*` but
  not `equipment-count`, `equipment-select-all`, `equipment-clear-all` or
  `equipment-group-*`. Neighbouring rows in that table do list the ids for their
  controls.
- The unit test pins gym-type slugs against the migration, which is the
  categorisation `UPDATE`, not the row source. A slug present in the migration
  but absent from the seeded `equipment` table would pass the test and silently
  shrink a gym's kit — `gymTypeSelection`'s catalog filter makes that safe but
  invisible.

## Checks that came back clean

**(a) Persistence wire.** `EquipmentPicker`'s signature is unchanged
(`{ catalog, selected, onChange, error }`), and both call sites are unedited:
`onboarding-form.tsx:363-368` and `preferences-screen.tsx:326-333`, each writing
`equipmentSlugs` into its own form state. The repository path
(`src/server/repositories/profile.ts:351-355`, delete-then-insert into
`user_equipment`) is untouched. `tests/dom/onboarding-form.test.tsx` asserts the
PUT body still carries `equipmentSlugs: ["barbell"]` after a gym press and one
untick, which is the whole wire end to end.

**(b) Shared-`.chip` consumers.** Beyond findings 2-4: `position: relative` on
`.chip` is safe — no chip anywhere has an absolutely positioned child. The two
deleted rules had no other consumer. `custom-exercise-form.tsx`'s `.chips wrap`
grids sit _outside_ its `.card` (the section closes at line 180), so
`.card .chips.wrap` only ever styled the old picker; and `exercise-list.tsx:107`'s
`.more` is a sibling of `.list`, not a `.card` child, so it keeps its
`margin-top` from `.btn.more` at line 2324. The 7px → 8px gap is cosmetic on all
three consumers. `.mchip` in the stats body map is a separate class and untouched.

**(c) Slug catalog.** Every slug in all four types exists in
`drizzle/0010_categorise-equipment.sql` — checked programmatically against the 39
slugs that file writes (14 + 9 + 15 + 1). Each list is alphabetically sorted with
no duplicates, and the lengths are 26 / 20 / 7 / 6, matching the pinned test.
`gymTypeSelection` filters through the runtime catalog, so a future typo can only
drop a slug, never emit one the catalog lacks.

**(d) Staleness.** `active` is recomputed from props on every render with no
state anywhere in the component, so a stale active button is structurally
impossible. False positives: finding 1.

**(e) Uncategorised rows.** `groupByBucket` iterates `[...EQUIPMENT_CATEGORIES,
null]` and keeps any bucket with rows; the picker renders every entry with no
gating left; `countByBucket` walks the same map; `allSlugs` maps the whole
catalog. The DOM test pins `equipment-group-other` at `Other · 0/1` and the
select-all case includes `mystery-widget`.

**(f) No caller left behind.** A repo-wide grep across `src/`, `tests/`, `e2e/`
and `docs/` finds zero references to `EquipmentPreset`, `EQUIPMENT_PRESETS`,
`selectPreset`, `bucketsOf`, `equipment-preset-`, `equipment-add-more` or
`.presets`. `e2e/` never referenced any picker test id at all, so the removed ids
break nothing there. Every surviving export (`EquipmentCategory`,
`EquipmentBucket`, `bucketLabel`, `toBucket`, `groupByBucket`,
`EquipmentCatalogItem`, `UNCATEGORISED_LABEL`) is unchanged.

**(g) Test quality.** Stronger than average. Three things it does right:
`REAL_SLUGS.size === 39` means a broken parse fails loudly instead of turning
the slug loop into a no-op; every sorted expectation is in a different order from
the fixture, so `.sort()` is genuinely exercised rather than accidentally
satisfied; and `matchesGymType` is probed from five directions including
reordering. The DOM harness writes `onChange` back into state, so the click flows
are real. Gaps: the empty-filtered-kit path (finding 1) is untested and actively
masked; the 26/20/7/6 size test is a pure change detector; pressing an already-
active gym is never exercised; and no CSS finding in this report is reachable by
any test, since jsdom computes no layout.

**(h) Specificity and tokens.** Resolves as intended. `.chip.on` is (0,2,0) at
line 901; `.eqchips .chip` is (0,2,0) at 2481; `.eqchips .chip.on` is (0,3,0) at
2487 and therefore wins on specificity regardless of order. It deliberately
overrides only `background`, so `color: var(--on-acc)` and `font-weight: 500`
still arrive from `.chip.on` — correct in both themes.
`.eqchips .chip:active` (2484) and `.eqchips .chip.on` (2487) tie at (0,3,0) and
the later `.on` wins, which mirrors the base pair's ordering, so a ticked chip
does not flash to `--surface-3` under the finger. Tokens are defined in both
themes: `--surface-2` / `--surface-3` at lines 24-25 (`:root`, dark default) and
90-91 (`:root[data-theme="light"]`), `--acc` / `--on-acc` at 62-65 and 113-114
plus the per-accent overrides at 119-140. `.gymtypes .btn.on` at (0,3,0) beats
`.btn.tinted` at (0,2,0) on both specificity and order.

## Suggested order

1. Guard the empty kit in `matchesGymType` and add the unit case.
2. Decide the `::before` scope: either `.chips.wrap .chip, .eqchips .chip`
   (which drops findings 2 and 3 together), or keep it broad and give
   `.chips.wrap` a row gap and the `.chips` scrollers something that is not
   clipped.
3. Measure the chip and the `xs` button in a browser at 390px; if they are 30px
   and 27px, give them explicit heights rather than deeper insets.
4. The rest are one-liners.

---

## Implementer's resolution (2026-09-05, added after the review)

**1. Empty kit — fixed.** `matchesGymType` now requires `kit.length > 0`, with a
comment explaining why set equality alone is not enough: a catalog missing every
slug of a gym type would otherwise light that button on a blank form. Pinned by
a unit case (`gymTypeSelection` empty and `matchesGymType` false for all four
types against a one-row foreign catalog) and a DOM case (`aria-pressed="false"`
on all four buttons for the same catalog). Both were mutation-checked: they fail
with the guard removed.

**2, 3 and 4 — fixed together, by deleting `.chip::before`.** Finding 4 is
correct and it invalidates the rule the other two were about. `globals.css:277-281`
carries a global `button, [role="button"] { min-height: 44px }`; every chip and
every `.btn` is a `<button>`; a browser measurement at 390px puts a library chip
and an equipment chip at exactly 44px, and the `xs` bulk actions likewise. The
pseudo-element bought nothing, so it is gone along with `.chip { position:
relative }`, the `.eqbar .acts .btn` copy of it, and the two row-gap widenings
that existed only to keep the grown areas from overlapping. `.chips.wrap` and
`.eqchips` are back to a plain `gap: 8px`, which also removes the phantom scroll
in finding 2. Suggested-order step 3 was the right instruction and is what
settled it — the measurement, not the arithmetic.

**5. `find` attributing to the wrong type — no change.** Latent only against a
partial catalog; the four kits are distinct on the real 39 rows, and the guard
from finding 1 removes the empty-catalog case that made it reachable in practice.

**6. Contrast — half taken.** The "N of M selected" readout dropped `.dim`; it is
the plan's declared memorable element and had no business at `--label-3`. The
per-group `· 3/14` qualifier keeps `.dim`, because a dim qualifier inside a
`.sec` heading is an existing house pattern (`stats/overview-segment.tsx:76`,
`stats/body-segment.tsx:84`) and changing it here alone would make this card the
odd one out. The contrast concern is real and app-wide — `--label-3` is
`rgba(235,235,245,0.32)` on dark and `rgba(60,60,67,0.3)` on light — but it is a
design-system question, not this plan's.

**7. Small things — first two fixed.** `Harness`'s dead `initial` prop is gone;
`docs/DESIGN_SYSTEM.md:294` now names `equipment-count`, `equipment-select-all`,
`equipment-clear-all` and `equipment-group-*` alongside the ids it already had.
The third (migration-as-slug-source) is acknowledged and left: `gymTypeSelection`'s
catalog filter is the actual safety, and the alternative is a test that seeds the
database from a unit project that has no database.

Gates after the changes: `pnpm verify` green (111 files, 1326 tests),
`pnpm exec playwright test` green (31), and the measurement pass described above.
