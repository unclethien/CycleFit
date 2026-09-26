---
version: 1
slug: "src-app-app-stats-page-tsx"
primary_target: "src/app/(app)/stats/page.tsx"
related_targets: []
---

## Scope

Stats, `/stats` (`StatsScreen`): the underline tabs and the four tabs under them, Overview, Body, Exercises and History (`?tab=`). Mode: Operate. Read seated and online, between cycles; History is outside the offline scope.

## Audience and task

The owner and invitees, looking back. How much have I trained and when, what are my standing bests, how is one lift moving, how is my body weight and muscle balance, and what did I do on a given day.

Constraints:

- Every test id, role and accessible name is kept: `pick-stats-tab-*` with `aria-pressed`, `stats-exercise` and `pick-stats-exercise-<id>`, `records-timeline`, `record-value-<id>`, `history-session-<id>`, `tile-*`, `summary-tiles`, the chart and volume ids.
- Nothing new is fetched: the same endpoints and query keys. A column may read a query another tab already makes (the records read) under its existing key.
- Chart data semantics are unchanged; `heatmap-grid.ts` stays untouched. The body-weight chart shows from the first reading (the one approved behaviour change).
- Figures keep their current text (`61,870 lb`, `220.5 lb`, `—` for an unknown record count).
- 44px targets; 4.5:1 text contrast in both themes and every accent; data series 3:1 against the chart ground.

## Direction contract

THESIS: the training ledger, the same one the cycle review keeps. Every figure stands in a ruled table you can run a finger down; the charts sit in boxes above the tables that explain them.

OWN-WORLD: the contribution-log world as recorded in `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey heads, pill labels, Mona Sans with tabular numerals, the four-level green ramp for work, blue for now, red only for errors and pain.

STRUCTURE (locked 2026-09-25, surface round key 320a2cdf, card `ledger`):

- **Header and tabs:** `Stats` page header, then underline tabs Overview · Body · Exercises · History across a hairline, the current tab in full ink with a 2px underline (pinned by the approved Body comp).
- **Overview:**
  - Figures box: head `Training` with the window (`Last 26 weeks`) on the right; body ruled into five cells, Workouts, Sets, Week streak, Volume, Records, small label over a large tabular figure; three over two below 600px, five across above.
  - Activity box: head `Activity · by sets logged`; the 26-week contribution graph, `Less ▢▢▢▢ More` legend under it.
  - Records table: head `Records · your standing bests`; a visual column header (Lift, Value, Date), one ruled row per record: the lift name, its record kind small and muted under it, the value right-aligned tabular, the date small. Empty and error states as a line in the box.
- **Body (pinned):** the approved comp `contrib-stats` / `contrib-stats-first`: body-weight box (readout with change badge, line chart from the first reading, last readings with their step change, `Log weight` in the head), muscle-balance box (Week · 14d · 28d, front and back map on the ramp, region bars, not-trained chips), then the volume-trend box.
- **Exercises:**
  - Chart box first: head is the chosen lift; the metric line (`Estimated 1RM per workout`), the chart, `Best 287 lb`, the estimate note.
  - Lifts table under it (`stats-exercise`): column header (Lift, Workouts, Best); one row per trained lift, most recent first, as a button (`pick-stats-exercise-<id>`, `aria-pressed` on the chosen one, which also carries the blue "now" edge). Best comes from the records read, `—` where none.
  - Empty state as a box: finish your first workout.
- **History:** unsynced note first, then one table box: column header (Date, Workout, Sets); one ruled row per workout, a link into its detail: date, the day name (or `Unplanned workout`) with the imported chip, completed sets right-aligned, a pain label when flagged, chevron.

FIRST VIEWPORT: at 375px on Overview: header, tabs, the figures box, and the top of the Activity box.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.

## Signature interaction and motion

Choosing a lift in the table swaps the chart above it in place, instantly under reduced motion. No other motion.

## Reference artifacts

- Decision record: `/Users/thiennguyen/Documents/GitHub/CycleFit/plans/260925-0938-impeccable-frontend-redesign/reports/direction/payload-stats-round-1.json`, answer `ledger`, code-led. Round keys in `surface-rounds.md` beside it.
- Body comp: `out/density-proof/contrib-stats.html`, `contrib-stats-first.html`, `-light` in the worktree.
