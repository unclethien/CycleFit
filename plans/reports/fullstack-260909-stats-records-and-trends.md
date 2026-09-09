# Stats: records timeline, weekly volume trend, record markers

Phase 4 of `plans/260909-0947-workout-refresh-and-enhancements/`
(`phase-04-analytics-records-timeline-and-trends.md`). Wave B, one agent, no
schema change.

## What changed

**Domain (new, pure, browser-safe — no Drizzle, no `server-only`)**

- `src/domain/stats/weekly-volume.ts` — `bucketWeeklyVolume` folds
  exercise-week rows onto one body region each (specific muscle beats the broad
  group; ties by body order) and sums per week, so a stack adds up to real
  tonnage instead of the spread `loadByRegion` does. Plus `VOLUME_WINDOWS`
  (4/8/12), `isVolumeWindow`, `isoWeekStart`, `weekStartsEndingOn`.
- `src/domain/stats/records.ts` — `RECORD_LABELS`, `RECORD_UNITS`,
  `summarizeRecords` (total, count in a window, latest) and `recordDaysOf`
  (which days a stored estimate beat everything before it).

**Server**

- `src/server/stats/repository.ts` — `readRecordTimeline(userId, { limit = 50 })`,
  `readExerciseRecordHistory(userId, exerciseId)`,
  `readWeeklyVolume(userId, sinceDay)`.

**Routes**

- `src/app/api/stats/records/route.ts` (`limit`, 1–200, default 50).
- `src/app/api/stats/volume/route.ts` (`weeks` 4|8|12, default 8; resolves the
  profile's zone, returns `weekStarts` so an untrained week is still a column).
- `src/app/api/stats/exercise/[exerciseId]/e1rm/route.ts` now answers with
  `records` beside the series, read in one `Promise.all`.
- `src/lib/query/keys.ts` — `statsKeys.records(limit)`, `statsKeys.volume(weeks)`.

**Screens**

- `records-timeline.tsx` (new), `volume-trend.tsx` (new), a Records tile in
  `summary-tiles.tsx`, the timeline card in `overview-segment.tsx`, the trend in
  `body-segment.tsx` (now takes `unit`, passed from `stats-screen.tsx`), and
  record markers on the e1RM line in `exercises-segment.tsx`.

**Docs**

- `docs/PRODUCT_SPEC.md` — a "Stats readings" bullet in §13 and journey 34.
- `docs/FRONTEND_DATA_ARCHITECTURE.md` — a `statsKeys` paragraph in §2.

## Deviations from the phase text

- **`readWeeklyVolume(userId, sinceDay)`** takes a `YYYY-MM-DD` local day, not
  an instant, matching `readHeatmap`'s existing window contract.
- **`setSummary` is structured** (`loadKg`, `reps`, `durationSeconds`,
  `distanceM`) rather than a formatted string, so a pounds user reads pounds.
  The endpoint holds no display preference, as `e1rm-series.ts` requires.
- **Record markers match on the UTC calendar day.** `estimated_1rms` carries no
  session id, so a stored record is tied to a plotted session by day. Noted in
  the code; the honest compromise.
- **Volume counts external load only** (`load + added − assisted`, floored at
  zero, × reps). Bodyweight, timed and distance sets therefore count sets with
  zero volume, as required — they are kept and reachable behind the
  `volume-show-zero` toggle rather than dropped, which is how "hidden-by-default
  regions with zero volume" was read: a colour standing for a bar with no height
  explains nothing, but the sets are real training.
- **`weeks`, not `days`, and `status = 'completed'`** — an unfinished workout is
  excluded, so a bar cannot grow while it is being read.
- **Journey number is 34, not 36.** §27 is a strictly sequential ordered list
  and prettier renumbers gaps (verified), so 36 was impossible without 34 and 35
  existing. Appended at the end, which keeps the number stable as later phases
  append theirs. `playwright.config.ts` (phase 5's edit) still refers to
  "journey 37" for push — the controller should reconcile §27 numbers once every
  wave-B docs edit has landed.
- **`e2e/stats.spec.ts`'s client address** was inline while four agents were
  editing that shared table; it is now `CLIENT_ADDRESS.stats = 192.0.2.14`
  (see the follow-up below). `e2e/workout-import.spec.ts` still holds an inline
  `192.0.2.20`, which is phase 3's to fold in.
- **Stats DOM tests I do not own outright were edited** only where the
  components I own changed their props or their fetches:
  `tests/dom/heatmap.test.tsx` (SummaryTiles' new `records`),
  `tests/dom/body-segment.test.tsx` (`unit` prop, the volume stub, a scoped
  Loading assertion), `tests/dom/overview-segment.test.tsx` and
  `tests/dom/exercises-segment.test.tsx` (the new reads).
- **The fixture catalog's modality stride matters**: index 5 is isometric, so a
  load/reps session there sets no record. The records cases use indices 0 and 6,
  both strength.

## Tests

| Gate                                         | Result                                |
| -------------------------------------------- | ------------------------------------- |
| `tests/unit/stats-aggregations.test.ts`      | 23 passed (new)                       |
| DOM `records-timeline` / `volume-trend`      | 7 + 9 passed (new)                    |
| DOM stats suites (8 files)                   | 95 passed                             |
| `tests/integration/stats-repository.test.ts` | 23 passed (10 new)                    |
| Full integration project                     | 50 files, 853 passed                  |
| `pnpm eslint` on owned files                 | clean                                 |
| prettier                                     | written and clean                     |
| `pnpm typecheck`                             | no errors in any file this phase owns |

Integration ran against `cyclefit_test_p4` only (created and migrated here;
left in place for re-verification). `pnpm build`, `pnpm verify` and Playwright
were not run, per the phase constraints — `e2e/stats.spec.ts` is written, not
executed.

`pnpm typecheck` and `pnpm vitest --project unit --project dom` do report
failures elsewhere in the shared tree (review-metrics contract shape,
`workout-imports.ts`, progression fixtures, `review-screen` DOM). All belong to
other wave-B phases in flight; none touch a file this phase owns.

The phase file's checkboxes are checked; its `status:` frontmatter is left for
the controller, since plan status is not edited directly.

## Follow-up: phase 3's history pieces wired into the segment

- `src/features/stats/history-segment.tsx` renders `<HistoryImportLink />` above
  the list — inside the list container when there are workouts so the 8px row
  gap holds, and in its own container above the empty state, where it is the
  only action that fills the screen — and `<ImportedChip sessionId={s.id} />`
  after the pain chip on any row with `imported: true`.
- `tests/dom/stats-screen.test.tsx`: three cases (the link on an empty history
  with its `href`, the link above a populated list, and the chip on the
  imported row only, asserted through its accessible name). 11 passed in that
  file; whole DOM project 69 files, 711 passed. Lint and prettier clean, and
  typecheck reports nothing in the touched files.
- `e2e/support/client-address.ts` gained `stats: "192.0.2.14"` and
  `e2e/stats.spec.ts` now reads it from `CLIENT_ADDRESS`.

One loose thread for the controller: `src/features/history/import-link.tsx`
(phase 3) documents itself as "PRODUCT_SPEC §27 journey 36", and §27 currently
ends at 35 — the same numbering reconciliation noted above.
