# Code Review: Library Screens Rebuild (openGym grammar)

## Scope

- Files reviewed: `src/features/exercises/{library-screen,exercise-list,filter-sheet,semantic-search,exercise-detail,custom-exercise-form}.tsx`, `src/app/globals.css` (new library block), `e2e/library.spec.ts`, `tests/dom/{library-server-ops,filter-sheet,semantic-search,custom-exercise-form}.test.tsx`, `docs/{ARCHITECTURE,DESIGN_SYSTEM,FRONTEND_DATA_ARCHITECTURE}.md`, `package.json`/`pnpm-lock.yaml` (react-table removal). Context read: `src/components/controls/{list,select-row,segmented,text-field,button,check}.tsx`, `src/features/ui/{sheet-store,sheets}.tsx`, `src/lib/exercises/list-params.ts`, `src/lib/query/keys.ts`, `src/server/repositories/{exercises,taxonomy}.ts`, `src/app/(app)/library/**`, `e2e/support/seed-catalog.ts`, `tests/unit/derived-file-headers.test.ts`.
- Lines analyzed: ~700 changed/added lines across 4 modified components, 2 new components, 4 test files.
- Review focus: this diff/untracked slice only (no full-codebase scan).
- Updated plans: none (no plan file was given for this review; nothing under `plans/` was touched, per instruction).

## Overall Assessment

Clean, well-executed rebuild. `pnpm typecheck` and `pnpm eslint` on every changed file are both silent. Traced the full server-side-ops invariant end to end (query key = whole `ExerciseListParams`, page index lives only in `useInfiniteQuery`'s pageParam, every non-paging change resets to page 0, URL round-trips through the same Zod schema that validates the Route Handler) and found it intact. Test-id schemes (`pick-<testId>-<value>` from `Segmented`/`SelectRow`, `filter-<facet>-<value>` from the facet sheet) match what the DOM tests and e2e spec assert. Docs claims (`ARCHITECTURE.md` "Table views", `FRONTEND_DATA_ARCHITECTURE.md` §5/screens-table, `DESIGN_SYSTEM.md` §6) match the shipped code. TanStack Table and the three deleted files have zero dangling references (`grep` across src/tests/e2e/docs/package.json is empty). Derived-file headers on all five carrying files pass `tests/unit/derived-file-headers.test.ts`'s regexes (commit hash, `frontend/src/...` path, AGPL-3.0 mention).

No Critical or Major findings. One Medium finding (a no-op exhaustiveness check, currently harmless but a silent-drift risk) and two Minor cosmetic/type-safety nits.

## Critical Issues

None found.

## High Priority Findings

None found.

## Medium Priority Improvements

1. **`src/features/exercises/filter-sheet.tsx:232-234`** — the comment "Every sort key has a label; the array above is what the sheet shows" is backed by a check that doesn't actually check anything:
   ```ts
   const _everySortKeyLabelled: readonly ExerciseSortKey[] = EXERCISE_SORT_KEYS;
   void _everySortKeyLabelled;
   ```
   This assigns `EXERCISE_SORT_KEYS` (already typed `readonly ExerciseSortKey[]`) to a variable of that same type — it type-checks unconditionally and never inspects `SORT_OPTIONS` (line 223), which is a plain `readonly {value: ExerciseSortKey; label: string}[]` with no exhaustiveness constraint of its own. Today the six values genuinely match (verified by inspection), so this isn't a live bug. But if `EXERCISE_SORT_KEYS` in `list-params.ts` ever gains a key, both declarations still compile and the sort sheet silently omits the new key from `More → Sort by` with no type error and no test failure to catch it — exactly the drift the comment claims is prevented. Fix: derive `SORT_OPTIONS` from `EXERCISE_SORT_KEYS.map(...)` with a `Record<ExerciseSortKey, string>` label map (same pattern as `MODALITY_LABELS` in `custom-exercise-form.tsx:44` or `STRATEGY_POLICIES` elsewhere in the codebase), which gives a real compile-time guarantee in both directions instead of an assignment that can't fail.

Other areas flagged in the review brief (facet sheet stale-closure risk, useInfiniteQuery/keepPreviousData correctness, nested-interactive a11y, `SearchField` className spread, exactOptionalPropertyTypes) were all checked and are handled correctly; details below under Positive Observations.

## Low Priority Suggestions

1. **`src/features/exercises/library-screen.tsx:165`** — `applyParams({ [facet]: values } as Partial<ExerciseListParams>)` uses an `as` cast to bridge the computed-key object into `Partial<ExerciseListParams>`. It's safe in practice (`ListFacet` is exactly the array-valued keys of `ExerciseListParams`), but a cast like this silently stops catching a future facet whose value type isn't `string[]`. Fix: a small `satisfies`-based helper or a `Record<ListFacet, string[]>` intermediate would let the compiler verify it instead of trusting the cast.

2. **`src/app/(app)/library/page.tsx:24-26`** (not part of this diff, pre-existing, only noticed in passing) — the shell's doc comment still says "The table itself is a client component" and "Only the non-search detail page is a Server Component," language left over from the TanStack Table days. Not wrong (LibraryScreen is still `"use client"`), just stale wording now that there's no table. Worth a follow-up comment tidy since this file wasn't in scope for this slice.

## Positive Observations

- **Server-side-ops invariant**: `exerciseKeys.list(params)` keys the infinite query on the whole param object with `pageIndex` pinned at 0 in state (paging lives only in the infinite-query `pageParam`), so distinct filter/sort states get distinct cache entries while pages under one key concatenate correctly (`library-screen.tsx:130-144`, confirmed via `tests/dom/library-server-ops.test.tsx`'s "gives each distinct list state its own cache entry" and "Show more" tests).
- **`getNextPageParam`** correctly matches `ExerciseListResult`'s shape (`(last.pageIndex+1)*last.pageSize < last.totalCount`), verified against the repository's actual `{rows, totalCount, pageIndex, pageSize}` return type.
- **Facet sheet stale-closure risk**: `FacetSheet`'s local `picked` state is intentionally captured once at mount (documented in-code) because each `openFacetSheet` call creates a brand-new sheet entry; the backdrop (`sheets.tsx`) blocks pointer events reaching the underlying "All" chip while a sheet is open, so the scenario "parent resets via All while a sheet is open" can't actually happen through the UI. Verified via `sheets.tsx`'s `.mback` backdrop + `onBackdrop` close-only behavior.
- **Dedup/sort invariant**: `normalise()` in `filter-sheet.tsx:111-113` dedupes+sorts before calling `onChange`, matching `tests/dom/filter-sheet.test.tsx`'s "reports a deduped, sorted selection on every toggle."
- **Semantic search 503 vs 500 split**: `semantic-search.tsx` correctly latches only on `HttpError.status === 503` to call `onUnavailable`, leaves other errors visible via `semantic-error`; `library-screen.tsx` unmounts the whole Segmented + retires the mode. Matches both the DOM test and e2e assertions.
- **Test-id schemes cross-checked**: `Segmented`/`SelectRow` stamp `pick-<testId>-<value>` per option (`select-row.tsx:47`, `segmented.tsx:71`); library-screen wires `testId="search-mode"/"status"/"sort-key"/"sort-direction"` exactly as the e2e spec and dom tests expect (`pick-search-mode-meaning`, `pick-status-false`, `pick-sort-key-modality`, `pick-sort-direction-desc`).
- **`SearchField`'s `...rest` after `className="field"`**: confirmed no caller (`library-screen`, `filter-sheet`, `semantic-search`, plus pre-existing `exercise-picker`/`substitute-picker`) passes `className`, so the prop-spread ordering concern is moot.
- **`exactOptionalPropertyTypes` pitfalls**: checked `Row`'s `value?`/`subtitle?: ReactNode` accepting explicit `undefined` (`exercise-detail.tsx`'s `value={item.quantity > 1 ? ... : undefined}`) — `ReactNode`'s own type union already includes `undefined`, so this compiles cleanly under `exactOptionalPropertyTypes: true`; `tsc --noEmit` confirms zero errors.
- **CSS class audit**: every new class in the "library (CycleFit)" globals.css block (`libmode`, `libchips`, `.chips.wrap`, `.facet-list`, `.semantic-form`, `.btn.more`, `.btn.formsubmit`, `.detail-tags`, `.hdr.back .thumb`) is used verbatim by the corresponding TSX, and pre-existing classes it composes with (`.thumb`, `.thumb-x`, `.chip`, `.tag.acc`, `.searchf`, `.seg`, `.lrow`) already exist elsewhere in the stylesheet.
- **e2e/seed correctness**: walked the 30-row seed (18 chest/barbell/strength "Bench Variation 00-17", 12 quadriceps/bodyweight "Air Squat Variation 18-29") against every e2e assertion — ascending/descending sort-order first-row checks, the "Muscle · 1" chip text after picking exactly one facet value, and `facet-all` resetting the chip text to exactly "Muscle" (label with 0 picked renders no suffix) all line up.
- **Nested interactive elements / a11y**: `ExerciseItem` is a single `<Link>` with no nested buttons/anchors; `role="checkbox"` buttons in the facet sheet contain only an `aria-hidden` icon span; `Row`'s `href` variant renders a single `<Link>`, never button-in-anchor. `Row` (a `"use client"` component) rendered from the Server Component detail page is explicitly called out as fine by the acceptance criteria and is architecturally identical to how Server Components already render client leaves elsewhere in the app.

## Recommended Actions

1. Fix the no-op exhaustiveness check in `filter-sheet.tsx:232-234` — derive `SORT_OPTIONS` from `EXERCISE_SORT_KEYS` via a label map so a future sort key can't silently drop out of the sheet.
2. Optional: replace the `as Partial<ExerciseListParams>` cast in `library-screen.tsx:165` with a type-checked construction if a future facet ever has a non-array value type — no action required now.
3. Optional, out-of-scope-for-this-slice: refresh the stale "table" wording in `src/app/(app)/library/page.tsx`'s doc comment in a follow-up docs pass.

## Metrics

- Type Coverage: `pnpm typecheck` — 0 errors.
- Lint: `pnpm eslint` on all 11 changed/new source+test files — 0 issues.
- Test Coverage: not run (another process holds the test lock per instructions); read-through of `tests/dom/library-server-ops.test.tsx`, `tests/dom/filter-sheet.test.tsx`, `tests/dom/semantic-search.test.tsx`, `tests/dom/custom-exercise-form.test.tsx`, and `e2e/library.spec.ts` shows they exercise every acceptance-criteria behavior (default params, sort key/direction, next-page offset, filter slug + page reset, cache-key distinctness, URL restore, debounced `q`, status filter, 503 retirement, dedupe/sort/clear, `Show more` to 30, chip→sheet→Done, `facet-all`, `pick-modality-cardio`, `pick-search-mode-meaning`).
- Findings: 0 Critical, 0 Major, 1 Medium, 2 Minor. (Corrected from the initial pass after a separate whole-repo `/code-review` background scan surfaced the `filter-sheet.tsx` no-op check, which was verified in-scope and folded in here; that scan's other 17 candidates concern unrelated files and are out of scope for this report.)

## Unresolved Questions

None.

Status: DONE
Summary: Full read-through of the library rebuild against all 8 acceptance criteria plus the "check specifically" list found no security or a11y defects and no functional bugs; typecheck and eslint are clean. One Medium finding — a no-op exhaustiveness check in `filter-sheet.tsx` that currently matches but gives no compile-time guarantee — plus two Minor cosmetic/type-safety nits.
Concerns/Blockers: none.
