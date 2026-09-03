---
phase: 6
title: "Stats: heatmap, muscle map, 1RM, history"
status: pending
priority: P2
effort: "3d"
dependencies: [4, 5]
---

# Phase 6: Stats: heatmap, muscle map, 1RM, history

## Overview

Add openGym's Stats screen at `/stats`: the training heatmap, the MuscleMap
body figure coloured by recent volume, estimated-1RM line charts per
exercise from the Phase 4 engine, and the session History moved under Stats
as a segment. The Stats tab from Phase 2 stops pointing at `/history`.
Under the plan's timebox rule only the heatmap and the history segment are
mandatory; body map and 1RM charts are the first cut.

## Requirements

- Functional:
  - **Route** `src/app/(app)/stats/page.tsx` (client-rendered, not static);
    `/history` keeps working and redirects to `/stats?tab=history` so old
    bookmarks and the Phase 2 Stats slot survive; `nav-stats` routes to
    `/stats`.
  - **Segmented** at the top: Overview | Body | Exercises | History.
  - **Overview**: openGym's `Heatmap` (weeks × days squares, intensity from
    sets logged, `--acc` scale) over the last 26 weeks; summary tiles
    (sessions this cycle, sets, volume, streak).
  - **Body**: `src/components/body-map.tsx` ported from openGym's
    `BodyMap` + `lib/body-paths.js` (MIT MuscleMap paths, header credits
    both licences), front/back Segmented, colour by sets per primary muscle
    over the selected range (7 / 14 / 28 days Segmented); tap a region →
    sheet listing exercises that hit it.
  - **Exercises**: search sheet picks an exercise; `LineChart` (ported,
    SVG, no chart library) of estimated 1RM per session using
    `src/domain/progression/one-rm.ts`; for timed or bodyweight exercises
    plot best duration or best reps instead; "PR" markers.
  - **History**: existing `history-list.tsx` and `unsynced-sessions.tsx`
    move under the segment; `/history/[sessionId]` stays a server-rendered
    route (the finish flow links to it) restyled with Section/Row; existing
    test ids kept.
    <!-- Updated: Validation Session 1 - detail pages stay routes -->
  - **Server**: `GET /api/stats/heatmap?weeks=26`,
    `GET /api/stats/muscles?days=14`, `GET /api/stats/exercise/:id/e1rm`
    aggregate on the server with SQL over `exercise_logs` and `set_logs`
    (indexes exist on session, exercise and exercise-log; add one on
    `set_logs.completed_at` only if `EXPLAIN` shows a seq scan on the dev
    dataset). Repository functions unit-tested against
    the integration DB.
- Non-functional: no charting dependency; SVG charts pass the reduced-motion
  rule; queries under 100 ms on the dev dataset; suites green; screenshots
  into `reports/screens-phase-06/`.

## Architecture

```
/stats page → Segmented → Overview | Body | Exercises | History
  stats/heatmap.tsx      ← GET /api/stats/heatmap
  components/body-map.tsx + body-paths.ts ← GET /api/stats/muscles
  stats/e1rm-chart.tsx   ← GET /api/stats/exercise/:id/e1rm (server uses one-rm.ts)
  history/*              ← existing history queries
server/stats/repository.ts  aggregate SQL; route handlers validate with zod
```

## Related Code Files

- Create: `src/app/(app)/stats/page.tsx`, `src/features/stats/stats-screen.tsx`,
  `src/features/stats/heatmap.tsx`, `src/features/stats/summary-tiles.tsx`,
  `src/features/stats/e1rm-chart.tsx`, `src/features/stats/line-chart.tsx`,
  `src/components/body-map.tsx`, `src/components/body-paths.ts`,
  `src/server/stats/repository.ts`, `src/app/api/stats/heatmap/route.ts`,
  `src/app/api/stats/muscles/route.ts`,
  `src/app/api/stats/exercise/[exerciseId]/e1rm/route.ts`
- Create tests: `tests/dom/heatmap.test.tsx`, `tests/dom/body-map.test.tsx`,
  `tests/dom/line-chart.test.tsx`, `tests/dom/stats-screen.test.tsx`,
  `tests/integration/stats-repository.test.ts`,
  `tests/integration/stats-routes.test.ts`
- Modify: `src/app/(app)/history/page.tsx` (redirect),
  `src/features/navigation/bottom-nav.tsx` (Stats → `/stats`),
  `src/features/history/session-detail.tsx` (restyle), e2e specs that visit
  `/history`, `docs/ARCHITECTURE.md`, `docs/DESIGN_SYSTEM.md`,
  `docs/DATA_MODEL.md` (any new index), `NOTICE.md` (MuscleMap already
  listed in Phase 1; confirm)
- Delete: nothing (`/history` route stays as a redirect)

## Implementation Steps

1. Server aggregates + integration tests with seeded sets (heatmap counts,
   muscle totals excluding warm-ups, e1RM series uses Epley with the rep cap).
2. Stats screen shell with Segmented and the History segment (move, keep
   ids); update the `/history` redirect and the tab; run affected e2e.
3. Heatmap + summary tiles; DOM tests with fixed dates.
4. Body map port (header credits openGym AGPL and MuscleMap MIT) + muscle
   sheet; DOM test for colouring buckets and region tap.
5. Line chart + exercise picker sheet; DOM test for axis scaling and PR
   markers.
6. Screenshots; docs; `pnpm verify`, integration, e2e. Commits:
   `feat(stats): add server aggregates for heatmap, muscles and e1rm`,
   `feat(stats): add the stats screen with heatmap, body map and 1rm charts`.

## Success Criteria

- [ ] `/stats` shows heatmap, body map, e1RM chart and history in openGym's
      look (screenshots both themes).
- [ ] `/history` redirects; history e2e still passes.
- [ ] Aggregates are integration-tested and use `one-rm.ts` for e1RM.
- [ ] No new runtime dependency.

## Risk Assessment

- **Muscle name mapping.** openGym's body regions are its own names;
  CycleFit's knowledge base has its own muscle vocabulary. Response: a
  mapping table in `body-map.tsx` covered by a test that every KB primary
  muscle used in the seed maps to a region or to `null` (skipped),
  documented in DESIGN_SYSTEM.md.
- **Timebox cut.** If invoked, ship steps 1-3 only (heatmap + history), leave
  Body and Exercises segments hidden behind a `TODO` in the plan, not in
  code; record the cut in plan.md.
- **Redirect in a static shell context.** `/history` is not one of the
  precached shells, so a client redirect is safe; verify `docs/PWA.md` lists
  only `/today` and `/workout`.
