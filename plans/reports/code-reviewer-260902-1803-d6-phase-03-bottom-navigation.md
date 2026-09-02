# Code Review: Phase 3 "Bottom navigation" (D6 UI finish pass)

## Scope

- Base: HEAD `ac04bce` (pure `git mv` of six route dirs into `src/app/(app)/`, no code change).
- Reviewed uncommitted diff: `e2e/pwa.spec.ts`, `src/app/globals.css`, `src/features/today/today-screen.tsx`,
  `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/{plan.md,phase-03-bottom-navigation.md}` (modified);
  `src/app/(app)/layout.tsx`, `src/features/navigation/bottom-nav.tsx`, `tests/dom/bottom-nav.test.tsx` (new, untracked).
- ~200 LOC changed/added across the above (nav component ~60, layout ~20, test ~85, edits to today-screen/css/e2e ~35).
- Focus: functional/success-criteria conformance, regression risk on moved test ids, `force-static` contract,
  pattern consistency, accessibility/overlap risk, test quality.
- Verified: `pnpm lint` (clean), `pnpm typecheck` (clean), `pnpm test` = `vitest run --project unit --project dom`
  (71 files / 790 tests, all pass — includes a `/planning`-boundary case added to `bottom-nav.test.tsx` during
  this review, see note below). Did not run `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e` per
  instruction (controller already ran these: 71/789, 22/401, 30 e2e, all green — this review adds no server change).
- Not modified: no source file touched by me; this report is the only file I wrote.

**Concurrent-edit note**: `src/features/navigation/bottom-nav.tsx` and `tests/dom/bottom-nav.test.tsx` changed on
disk twice while this review was in progress (a live implementation session is iterating on this same slice).
One transient intermediate version of `bottom-nav.tsx` had `isActive` as bare `pathname.startsWith(href)` (no
`/`-boundary check) and had renamed the Library test id to `nav-library`. I did not act on that transient state;
the version below is what's on disk now, confirmed by two independent reads and a green test run immediately
before writing this report. The concurrent edits also added a `/planning`-does-not-light-Plan test case that
covers exactly the boundary risk this review was going to flag — that gap is now closed.

## Overall Assessment

Implementation matches the plan closely: route-group layout with no data access, client-only nav component,
exact+prefix active-match, moved test ids, trimmed Today header, CSS variable for content padding. Lint,
typecheck, and unit+DOM suites are green. One real, currently-open item and one test-quality nit; everything
else checked out.

## Critical Issues

None found in the current on-disk state.

## High Priority Findings

1. **Bottom-padding technique doesn't guarantee the last content is visible without an extra scroll on a
   short page — this is the plan's own open item, still unverified.**
   `src/app/(app)/layout.tsx:16` wraps `{children}` in `<div className="pb-[var(--bottom-nav-height)]">`,
   while the page's own `<main>` (e.g. `src/features/workouts/workout-screen.tsx:384`,
   `src/features/today/today-screen.tsx`) sets `min-h-dvh`. Padding-bottom is on the _wrapper_, outside the
   `min-h-dvh` box, not baked into `main`'s own height budget. Net effect: the document becomes exactly
   `--bottom-nav-height` taller than the viewport, which does make the tail content reachable by scrolling to
   the new bottom — but at initial scroll position (the common case for a page whose content fits one screen,
   e.g. `/today` before a cycle exists) the last ~56px of `main` sit exactly where the fixed bar overlays,
   with nothing on screen hinting the page is scrollable. This is exactly Success Criterion 4 in
   `phase-03-bottom-navigation.md:118-121`, explicitly left unchecked ("Not run on 2026-09-02: no browser
   session was available"). Confirmed: still unchecked, still not run, by me either (no browser session
   available here either, per the run constraints). Recommend either doing the manual/Playwright check at
   390px with `/workout`'s finish panel open before calling Phase 3 done, or switching to a technique that
   isn't scroll-dependent (`main`'s own `min-h-[calc(100dvh-var(--bottom-nav-height))]`, or move the padding
   inside `main` rather than around it). Not a regression from this diff — carried as-is from the plan's own
   risk assessment (`phase-03-bottom-navigation.md:132-134`) — but it is a real, still-open gap, not just
   paperwork.

## Medium Priority Improvements

2. **`tests/dom/today-screen.test.tsx:135`'s `library-link` assertion is still true but no longer tests what
   its comment says it tests.** The comment (lines 128-134) argues the assertion matters because "leaving the
   nav up here is how a user ends up somewhere they did not choose" — i.e. it used to prove `TodayScreen` does
   not render its History/Library links while the onboarding redirect is in flight. Now `TodayScreen` never
   renders `library-link` in _any_ state (the id lives only in `BottomNav`, and `renderScreen()` at line 87-91
   mounts bare `<TodayScreen/>` with no layout/`BottomNav` in the tree), so the assertion is vacuously true
   regardless of redirect state and would not catch a real regression here. This matches the plan's own
   instruction to "confirm, do not weaken" (`phase-03-bottom-navigation.md:89-91`) — it is confirmed, not
   weakened, but it's dead weight now. Low-cost cleanup: drop the `library-link` line from that assertion (the
   other four ids in the same block still meaningfully cover `TodayScreen`'s own render surface), or add a
   short comment noting it's now a belt-and-suspenders check on an id `TodayScreen` never owned. Not blocking.

## Low Priority Suggestions

3. Phase file's non-functional note ("Tap targets ≥44px (globals.css rule already enforces min-height)",
   `phase-03-bottom-navigation.md:27`) is slightly inaccurate for the bar specifically: `globals.css`'s
   `button, [role="button"] { min-height: 44px }` rule (line 40-43) doesn't apply to the bar's `<a>` tags — the
   44px+ target is actually met by `bottom-nav.tsx`'s own explicit `min-h-[var(--bottom-nav-height)]` (56px)
   class on each `Link`. No code issue, just a documentation nuance if anyone edits the bar later and assumes
   the global rule has them covered.
4. `isActive` prefix logic (`bottom-nav.tsx:23-26`) is correct and now has a matching boundary test
   (`/planning` should not light Plan) — no action needed, noting only because it was the one piece of this
   diff I'd have most wanted covered, and it is.

## Positive Observations

- `AppLayout` (`src/app/(app)/layout.tsx`) is exactly what the plan/constraints asked for: no `cookies()`,
  `headers()`, or session/auth call; plain server component. `/today` and `/workout` still declare
  `dynamic = "force-static"` in their page files and `pnpm typecheck` is clean, consistent with the guard
  staying in pages, not the layout.
- No new dependency, no icon library — confirmed via the diff itself (only existing `next/link`,
  `next/navigation` imports).
- Route-group move is proven pure: `git show --stat ac04bce` is a 12-file rename with `0 insertions, 0
deletions`; directory listing confirms all six route dirs now live under `src/app/(app)/`, and `(auth)/`,
  `onboarding/`, `~offline/`, `api/` are untouched and outside the group, so the bar correctly won't render on
  login/register/onboarding/offline.
- Test-id migration is exactly as scoped: `library-link`/`history-link` now resolve on `BottomNav`
  (`bottom-nav.tsx:19-20`), `e2e/planning.spec.ts:84`'s `library-link` click and
  `tests/dom/today-screen.test.tsx:147`'s `settings-link` check both still line up with current code.
- `e2e/pwa.spec.ts`'s added assertion (`nav-today` visible on both `/today` and `/workout` while offline) is a
  correct, minimal proof that the shared layout precaches with the shell — checked in both loop iterations,
  not just once.
- `tests/dom/bottom-nav.test.tsx` covers tab set + ids, exact match, nested-route prefix match, a non-matching
  route, and (as of the latest on-disk version) the `/planning`-vs-`/plan` boundary — good coverage for a
  presentational component this size.
- z-index: bar is `fixed bottom-0 z-20`; the workout logger's only fixed/sticky element is
  `timer-bar.tsx:140`'s `sticky top-0 z-10`. They occupy opposite ends of the viewport and never compete for
  the same screen region under normal phone-height viewports, so no stacking conflict — the real risk in this
  area is the scroll-to-reveal padding issue in Finding 1, not z-index.

## Recommended Actions

1. Do the manual (or Playwright) check at 390px width on `/workout` with the finish panel open, and on a
   short-content `/today`, before marking Phase 3's success criteria fully closed — or switch the padding
   technique so it isn't scroll-dependent (Finding 1).
2. Optionally trim the now-vacuous `library-link` line from `tests/dom/today-screen.test.tsx:135` (Finding 2).
3. No action required on Findings 3-4; noted for awareness only.

## Plan File Status

`plans/260902-1433-phase-03-slice-d6-ui-finish-pass/phase-03-bottom-navigation.md` already reflects reality
accurately as of this review: front-matter `status: completed`; Success Criteria correctly show the
manual-check item unchecked with an honest note; Risk Assessment already names the exact overlap risk this
review confirms is still open. `plan.md`'s Phase 3 row is `Completed`, matching the other four success-criteria
checkboxes that are genuinely met. I made no edits — both files already state the true status, including the
one open gap, so no update was needed.

## Unresolved Questions

- Should the manual/browser check for Finding 1 block calling Phase 3 "done", or is it acceptable to carry
  into Phase 4 as a known, documented gap (as the plan currently does)? This is a product/process call, not
  something the repo evidence resolves either way.
