# Code Review: Stats Screen (Phase 6, client slice)

Scope: `/stats` route, the four segments (Overview, Body, Exercises, History),
`heatmap.tsx`/`heatmap-grid.ts`, `body-map.tsx`/`body-regions.ts`, `line-chart.tsx`,
`e1rm-series.ts`, the History-segment move (`history-segment.tsx`,
`session-detail.tsx`, `/history` redirect), `bottom-nav.tsx`, the CSS blocks in
`globals.css`, and the DOM/unit test suites for all of the above. Read-only
review; no `pnpm verify`/integration/e2e run per instructions. Also read
`tests/dom/body-segment.test.tsx`, which exists but was not in the file list —
included because it directly tests `body-segment.tsx`, which was in scope.

Ran `pnpm exec tsc --noEmit` (clean), `pnpm exec eslint` on all 21 listed
source files + 7 listed test files (clean), `pnpm exec vitest run --project dom`
on all six listed DOM suites plus `body-segment.test.tsx` (7 files, 78 tests,
all pass), `pnpm exec vitest run --project unit` on `stats-tabs.test.ts` (4/4)
and `derived-file-headers.test.ts` (2/2, confirms every header in this slice is
compliant).

## Overall assessment

Solid, and the server-review findings are genuinely fixed: `readHeatmap`'s
`volumeKg` now falls back to `bodyweightKg` (`coalesce(loadKg, bodyweightKg, 0)`,
`repository.ts:85`), and `pickMetric` in `e1rm-series.ts` is now a per-session
vote rather than a whole-history `.some()`, matching its own comment. The
segmented-tab shell, the heatmap/body-map/chart components, and the History
move are all well tested and match the phase's acceptance criteria, with the
three documented deviations present and explained in `docs/DESIGN_SYSTEM.md`
§6/§6.1 and `docs/ARCHITECTURE.md`. Found one real, always-triggered
accessibility defect in the body map, one accessible-name feature that the
code doesn't actually implement despite its own header claiming it does, one
unhandled-promise-rejection / no-retry gap in the body-paths chunk load, and
one React state/prop desync in the tab shell that a real (if easy-to-miss)
navigation path can trigger.

## High Priority Findings

1. **`src/components/body-map.tsx:74,93-116` — the body map's regions are
   real, correctly-labelled `role="button"` elements nested inside an `<svg
role="img">`, which hides them from assistive technology.** Per the
   `img` role's semantics, an element with `role="img"` is presented to
   screen readers as a single flattened image named by its `aria-label`; its
   subtree is not exposed as separate accessible-tree nodes. `BodySegment`
   always renders `<BodyMap onRegion={openRegion} />` (the only call site,
   `body-segment.tsx:108`), so the interactive branch — `role="button"`,
   `tabIndex={0}`, `aria-pressed`, `aria-label={name}`, the `Enter`/`Space`
   handler — is live on every mount, not a hypothetical. A screen-reader user
   in browse mode hears "Front of the body, image" and has no way to
   discover or announce "Chest, button" underneath it; a sighted keyboard
   user can still physically Tab onto the `<g>` (raw DOM tab order is
   independent of the ARIA tree), but a screen-reader user tabbing there
   typically hears nothing useful, which is worse than not being reachable at
   all. This directly undercuts the component's own stated adaptation goal
   ("the regions are tapped as real buttons... so the map is reachable from a
   keyboard" — true for a mouse/keyboard-only user, false for an AT user).
   Not caught by `body-map.test.tsx`, which queries by test id and
   `getByLabelText` (both bypass the accessibility tree's actual
   parent/child exposure rules).
   Fix: drop `role="img"` when `onRegion` is supplied (use `role="group"`
   with the same `aria-label`, or no explicit role and rely on the `<title>`
   the interactive `<g>`s already carry), and add `aria-hidden="true"` to the
   decorative `INERT_REGIONS` `<path>`s so they don't become stray
   unlabelled nodes once the subtree is exposed. Keep `role="img"` only for a
   future read-only (no `onRegion`) rendering, if one is ever added.

## Medium Priority Findings

2. **`src/features/stats/heatmap.tsx:1-9` vs `:56-64` — the header comment
   claims an accessible name the implementation does not add.** The
   derived-from-openGym header says: "the squares carry an accessible name
   rather than a `title` alone." The cell markup is:

   ```
   <div ... data-testid={...} data-level={cell.level} title={describeCell(cell)} />
   ```

   — only `title`, no `aria-label`, no `role`, nothing else. `title` on a
   non-interactive, non-focusable, roleless `<div>` is not reliably exposed
   by screen readers and is never reachable on a touch device (no hover).
   This is either a stale comment (the intended accessible-name work was
   dropped without updating the header) or a missed implementation step; both
   are worth fixing before this ships, since the header is the thing a future
   maintainer or licence audit reads to understand what was adapted and why.
   Mitigated in practice by `SummaryTiles` carrying the same totals in an
   accessible form above the grid, so no information is fully lost — but the
   per-day detail (which day, how many sets) is heatmap-only and currently
   reaches nobody using a screen reader.
   Fix: either add `aria-label={describeCell(cell)}` to each cell (cheap,
   matches the comment) or correct the header to stop claiming it.

3. **`src/components/body-map.tsx:34-58` — a failed `body-paths` chunk load
   is an unhandled promise rejection with no retry for the rest of the
   session.** `pending ??= import("@/components/body-paths").then((module) => {...})`
   has no `.catch` anywhere in the chain, and the caller does
   `void pending.then((loaded) => { if (alive) setPaths(loaded); })` — also
   no rejection handler. If the dynamic `import()` rejects (a classic
   `ChunkLoadError`: a deploy evicts the old chunk from the CDN/cache while a
   tab is still open, or a genuine network blip), this throws an unhandled
   promise rejection (visible as a browser console error, and something
   Vitest/some browsers treat more seriously). Worse, `cache` stays `null`
   and `pending` stays pinned to the rejected promise for the lifetime of the
   page load: every future mount of `BodyMap` in the same session (e.g.
   leaving the Body tab and coming back) sees `if (cache) return;` fall
   through to `pending ??= ...`, which is a no-op since `pending` is already
   set, so the placeholder never resolves and never retries until a hard
   reload. The comment ("a body map is a reading, not a control, and there
   is nothing for the reader to do about it") justifies not showing an error
   UI, but doesn't address the unhandled-rejection noise or the
   permanently-stuck state for what may have been one transient failure.
   Not covered by `body-map.test.tsx` (no test simulates a rejected import).
   Fix: give the `pending` chain a `.catch` that resets `pending = null`
   (so the next mount retries) and resolves to `null` rather than throwing,
   e.g. `pending = pending ?? import(...).then(onOk, () => { pending = null; return null; })`,
   and guard `setPaths` against a `null` result.

4. **`src/features/stats/stats-screen.tsx:58,68-71` — `tab` is seeded from
   `initialTab` once and never resynced, so a same-route navigation that only
   changes `?tab=` leaves the rendered segment disagreeing with the URL.**
   `useState<StatsTab>(initialTab)` uses `initialTab` purely as the lazy
   initial value; React does not re-run it when the prop changes on a later
   render of the same component instance. The only in-app links that target
   `/stats?tab=X` are from a _different_ route (`/history` redirect,
   `session-detail.tsx`'s back link), which always causes a full segment
   remount — those are fine. But `bottom-nav.tsx`'s Stats tab links to plain
   `/stats` (no query), and its `isTabActive` already treats `/stats` and
   `/history*` as the same "on" tab (`bottom-nav.tsx:47-56`), meaning it stays
   highlighted while the reader is anywhere under Stats — including while
   sitting on `/stats?tab=body`. Clicking it there is a same-route,
   search-params-only navigation: Next.js re-renders the Server Component
   (`initialTab` becomes `"overview"`) but does not remount the already-
   mounted `StatsScreen` client component, so `tab` state stays `"body"`.
   Result: the address bar shows `/stats` while the Body segment stays on
   screen — the segmented control's own pressed state and the URL now
   disagree, and a bookmark/share of the URL at that moment would open
   Overview instead of what's actually showing. Not covered by
   `stats-screen.test.tsx` (all its cases construct one `StatsScreen`
   instance and never change its `initialTab` prop post-mount).
   Fix: `useEffect(() => setTab(initialTab), [initialTab])`, or better, drop
   the local echo of `initialTab` entirely and derive the displayed tab from
   `useSearchParams()` directly (keeping local state only if an optimistic
   pre-`replace` flash needs it).

## Low Priority / Notes

5. **`src/features/stats/body-segment.tsx:36-41` — ships a fourth range,
   `90d`, beyond the phase's "7 / 14 / 28 days Segmented".** Harmless (the
   `/api/stats/muscles` route already validates `1..365`, `days.ts:21`) and
   not in the task's known-deviations list, so flagging only so it's a
   deliberate call rather than a drive-by addition nobody signed off on. No
   test exercises the `90` option either (`grep` for `"90"` only turns up
   the option literal itself).
6. **Coverage gap: `OverviewSegment` and `ExercisesSegment` have no
   component-level DOM test** (only `BodySegment` gained one, not in the
   original file list). Their pure logic is well covered elsewhere
   (`heatmap-grid.ts`, `e1rm-series.ts`, `LineChart`), but the wiring itself —
   the picker-to-chart hookup in `ExercisesSegment` (fallback to
   most-recently-trained exercise, the metric-title/units mapping in
   `SeriesCard`), and the query-to-grid hookup in `OverviewSegment` — is
   exactly the kind of glue a unit test for the pure functions cannot catch
   (e.g. a renamed prop would break the picker while every existing test
   still passes). Not blocking; read the code directly and found no actual
   bug in either, just an untested seam.

## Verification of the specific checks requested

**(a) Acceptance criteria.** All four Success Criteria items are met:
Overview/Body/Exercises/History all render in the openGym grammar (segmented
shell, `.tiles`, `.hm-*`, `.bm-*`, `.chart-i`/`.ctip` all present and inside
`@layer components`, `globals.css:391` onward); `/history` redirects
(`history/page.tsx`) and the one e2e that exercises it
(`e2e/offline-workout.spec.ts:306,323-341`) already navigates via
`/stats?tab=history` and still passes through `history-list` →
`/history/[sessionId]` → `detail-*` ids; aggregates are integration-tested
(confirmed by the already-reviewed server report) and `e1rm-series.ts` visibly
reuses `one-rm.ts` (`bestEstimateOf`, `e1rm-series.ts:7`); no new runtime
dependency was added (`LineChart` and `Heatmap` are both hand-rolled SVG, no
import beyond React/Next). The three known deviations (fourth `/api/stats/
exercises` endpoint, `SelectRow` picker instead of a search sheet, male-only
figure) are all present and each is explained in-repo — the endpoint in
`docs/ARCHITECTURE.md:62-63`, the male-only decision in
`docs/DESIGN_SYSTEM.md` §6.1's closing line. One additional, unflagged
deviation found: the `90d` range option (Low finding #5).

**(b) Regression check.** `history-list`, `history-session-*`,
`history-pain-*`, `history-empty` test ids are unchanged
(`history-segment.tsx:58-105`); `UnsyncedSessions` still renders inside its own
`SyncEngineProvider` scoped by `userId` (`history-segment.tsx:44-46`), and
`history-unsynced.test.tsx` (renamed to import `HistorySegment` rather than a
`/history` page component, 358 lines, all passing) still asserts the mirror
obligation and the "queue is not a history entry" rule. `session-detail.tsx`
keeps every test id the offline e2e clicks (`detail-exercise-list`,
`detail-name-*`, `detail-notes`, `detail-scales`) — confirmed against
`e2e/offline-workout.spec.ts:340-350`. The tab bar's `nav-stats` now points at
`/stats` and claims `/history` via `owns` (`bottom-nav.tsx:47-56`), tested
directly in `bottom-nav.test.tsx:113-121` ("keeps Stats lit on a workout
opened from History"); `library-link` and the other four ids are unchanged.

**(c) Public contracts.** `statsKeys` (`lib/query/keys.ts:118-124`) matches
what every segment calls (`heatmap`, `muscles`, `exercises`, `series`), one key
per input that affects the result, consistent with the file's own stated
convention. Route response shapes line up with client types with no `as`
casts needed beyond the declared response types (`tsc --noEmit` clean).
`Row`/`Section`/`SelectRow`/`Segmented` are consumed with their existing
prop shapes, nothing new added to those primitives. No test id used by an
e2e spec was renamed (checked `nav-stats`, `history-list`, `history-session-`,
`detail-*` against actual e2e usage above).

**(d) openGym-derived conventions.** Every file in scope carries a compliant
derived-file header (name, pinned commit, source path, AGPL-3.0), confirmed
both by inspection and by `derived-file-headers.test.ts` passing against the
whole `src/` tree. CSS lives inside `@layer components` (`globals.css:391`
opens the layer; the `.hm-*`/`.bm-*`/`.chart-i`/`.ctip` blocks are all inside
it). Controls are reused, not reinvented (`Segmented`, `SelectRow`, `Row`,
`Section`, `Icon` throughout — no bespoke buttons or pickers found). TS strict
with `exactOptionalPropertyTypes` is honoured via the established
conditional-spread idiom (`...(cond ? {x} : {})`) everywhere an optional prop
is set conditionally (`body-map.tsx`, `session-detail.tsx`,
`exercises-segment.tsx`).

**(e) Accessibility.** Reduced motion: the global `@media (prefers-reduced-motion:
reduce) { * { animation: none !important; transition: none !important; } }`
rule (`globals.css:297-301`) is unscoped, so it also silences `.bm-m`'s
`transition: fill var(--med) var(--ease)` — no separate override was needed
and none was added, which is correct. `LineChart` is `role="img"` with a
computed `aria-label` naming the point count and unit
(`line-chart.tsx:207-208`), tested directly
(`line-chart.test.tsx:144-150`) — and unlike the body map, `LineChart` has
no interactive descendants inside that `role="img"`, so the same anti-pattern
does not recur there; the hover tooltip is mouse/touch-only supplementary
detail, not the chart's only channel of information. The body map and the
heatmap each have a real gap — High finding #1 and Medium finding #2 above.

**(f) React correctness.** Hook dependency arrays are correct everywhere
except the one case flagged (Medium #4): `heatmap.tsx`'s scroll effect
depends on `[columns]` only, appropriately (a ref doesn't need to be listed);
`body-map.tsx`'s import effect runs once (`[]`) and guards against
post-unmount `setState` via the `alive` flag; `overview-segment.tsx`'s
`useMemo` computes `today` fresh inside the callback so it's never a stale
capture. No unnecessary client bundle growth: `stats-tabs.ts` and
`body-regions.ts` both deliberately avoid `"use client"` so they stay
importable from the Server Component page and from client segments alike (own
header comments explain why); the ~45 KB `body-paths` geometry is the only
thing behind a dynamic `import()`, gated to first render of `BodyMap`
specifically (not eagerly loaded with the route), correctly implementing the
"no charting dependency, load the heavy geometry lazily" intent — modulo the
failure-path gap in Medium finding #3.

## Positive observations

- The fix to `pickMetric` (now a per-session vote, `e1rm-series.ts:92-107`)
  directly closes the server review's Medium finding #2 and its own comment
  now accurately describes what the code does — a real improvement, not just
  a patch.
- `docs/DESIGN_SYSTEM.md` §6.1 documents all three of the body-map's
  mapping-table decisions (written-not-derived, two-weight fold, relative
  shading) plus the male-only-figure call, closing the server review's Low
  finding #3 about the documentation gap.
- The segmented-tab shell is genuinely well tested for the subtle stuff:
  `replace` vs `push` (so Back doesn't walk segments), one segment mounted at
  a time (so the other three don't fire requests nobody asked for), and
  keyboard navigation through the `Segmented` control all have direct
  assertions in `stats-screen.test.tsx`.
- `heatmap-grid.ts`'s calendar arithmetic is entirely tested against a fixed
  date (`TODAY = new Date("2026-03-12T09:00:00")`), which is exactly the
  discipline that catches "passes on Wednesday, fails on Monday" bugs before
  they ship.

## Metrics

- Type check: clean (`pnpm exec tsc --noEmit`, no output).
- Lint: clean (`pnpm exec eslint` on 21 source + 7 test files, no output).
- DOM tests run: `heatmap.test.tsx`, `body-map.test.tsx`, `line-chart.test.tsx`,
  `stats-screen.test.tsx`, `bottom-nav.test.tsx`, `history-unsynced.test.tsx`,
  `body-segment.test.tsx` — 7 files, 78/78 pass.
- Unit tests run: `stats-tabs.test.ts` (4/4), `derived-file-headers.test.ts`
  (2/2).
- Integration/e2e: not run (shared test DB / another process owns e2e per
  instructions); read `e2e/offline-workout.spec.ts`'s Stats/History-relevant
  section in full instead.

## Unresolved questions

- Is the `90d` range on the Body segment (Low #5) an intentional scope
  addition, or should it be trimmed to match the phase's stated "7/14/28"
  before this ships?
- Should `OverviewSegment`/`ExercisesSegment` get a component-level DOM test
  matching what `BodySegment` already has (Low #6), or is the current mix of
  pure-function tests + e2e considered sufficient coverage for those two?

Status: DONE_WITH_CONCERNS
Summary: The two server-review findings (bodyweight volume, whole-history
metric selection) are genuinely fixed, and the phase's acceptance criteria,
regression surface and public contracts all check out clean. Found one real,
always-triggered accessibility defect (body-map regions hidden from
assistive tech by their own `role="img"` parent), one doc/code mismatch that
is also a real a11y gap (heatmap cells promise an accessible name they don't
have), an unhandled-rejection/no-retry gap in the body-paths lazy import, and
a state/prop desync in the Stats tab shell reachable via the bottom nav — the
first is worth fixing before this ships, the rest are non-blocking but real.
