# Strong CSV workout importer

Phase: `phase-03-strong-csv-workout-importer.md`
Plan: `plans/260909-0947-workout-refresh-and-enhancements/`
Status: completed

## What changed

New, all owned by this phase:

| Lines | File                                                             | What                                                           |
| ----- | ---------------------------------------------------------------- | -------------------------------------------------------------- |
| 160   | `src/server/imports/csv.ts`                                      | hand-written RFC 4180 reader, delimiter sniffed off the header |
| 129   | `src/server/imports/workouts/contract.ts`                        | `WorkoutImporter`, parsed shapes, counts helpers               |
| 26    | `src/server/imports/workouts/registry.ts`                        | first importer whose `detect` claims the file wins             |
| 492   | `src/server/imports/workouts/strong.ts`                          | both Strong shapes (comma/semicolon, `.`/`,`, unit columns)    |
| 1003  | `src/server/services/workout-import.ts`                          | staging, matching, whole-workout writing, mapping answers      |
| 630   | `src/server/repositories/workout-imports.ts`                     | runs, records, mappings, session writes, deletes               |
| 273   | `src/app/api/imports/**`                                         | upload, read, discard, mapping decision, refusal mapping       |
| 298   | `src/lib/imports/**`                                             | wire shapes, limits, `countsBalance`, fetch client             |
| 444   | `src/features/history/{import-screen,import-link,imported-chip}` | the screen, the entry row, the chip                            |
| 34    | `src/app/(app)/history/import/page.tsx`                          | server shell, profile unit system                              |
| 256   | `docs/WORKOUT_IMPORT.md`                                         | the file, the matching, the arithmetic                         |

Edited, in the parts this phase owns:

- `src/server/repositories/session-history.ts` (+11): `SessionSummary.imported`, from `import_run_id IS NOT NULL`.
- `src/lib/query/keys.ts` (+40): `importKeys` only, added by Edit.
- `docs/DATA_MODEL.md` (+56): "Domain: imports" behaviour — the identity asserted in-transaction, `raw_data` as replay, a `pending_mapping` row that already has an `exercise_id`, the migration-0008 trigger workaround.
- `docs/PRODUCT_SPEC.md`: §26 rewritten (no longer "(future)"), journey **36** appended to §27.

Tests: `tests/fixtures/strong-{comma,semicolon}.csv` (the same three workouts, thirteen data rows, in both shapes), `tests/unit/{csv-parser,strong-importer,workout-import-route}.test.ts`, `tests/dom/import-screen.test.tsx`, `tests/integration/workout-import.test.ts`, `e2e/workout-import.spec.ts` (written, not run).

## Deviations

1. **The chip and the entry link are not mounted.** The real history list is
   `src/features/stats/history-segment.tsx`, owned by phase 4 and off limits
   here (`/history` only redirects to `/stats?tab=history`, and
   `unsynced-sessions.tsx` returns null). `ImportedChip` and
   `HistoryImportLink` ship and are mounted on the import screen's own session
   rows; two one-line mounts remain for whoever owns that segment:
   `<ImportedChip sessionId={s.id} />` on a row where `s.imported`, and
   `<HistoryImportLink />` above the list. The browser journey asserts both
   (`history-imported-*`, `history-import-link`), so it fails until they land.
2. **Journey 36, not 35.** §27 already had 34 and 35 from phases 4 and 5 by the
   time this phase wrote its line.
3. **Two out-of-ownership one-liners.** `tests/dom/history-unsynced.test.tsx`
   and `tests/dom/stats-screen.test.tsx` each got `imported: false,` in their
   `summary()` builder, because `SessionSummary.imported` is required. No
   assertion changed.
4. **`unknown_taxonomy` added to the refusals.** `createCustomExercise`
   silently ignores unknown muscle and equipment slugs, so a `createNew`
   decision with a typo would have written an exercise belonging to no region.
   The route now validates against the real taxonomy first, as
   `POST /api/exercises` does.
5. **A pending name is asked about once.** Rows whose own name is known but
   which wait on another name in the same workout are excluded from
   `pendingNames` (`PendingRecordRow.exerciseId`). Found by an integration
   assertion that expected one question and got two.
6. **The e2e client address is local.** `192.0.2.20` is declared in the spec
   rather than registered in `e2e/support/client-address.ts`, to add no edit to
   a module every spec shares.
7. Two phase requirements were vacuous and are noted rather than met:
   `exercise_logs` has no `completed` column, and `set_logs` has no note column
   — per-set notes are joined onto `exercise_logs.notes` as `Set N: …` lines,
   with the verbatim text kept in `raw_data`.

## Follow-up: the browser journey's session count

The controller's Playwright run failed expecting 2 written sessions and finding 3. The service was right — the page snapshot lists exactly two workouts and the
counts read `5 imported · 5 waiting for a name`, so the workout containing the
unanswered name was correctly held back. The third match was the list's own
container, `data-testid="import-session-list"`, which the row prefix
`/^import-session-/` also matches.

- The container is now `import-written`, with a comment saying why its id must
  not share the rows' prefix. Nothing else referenced the old id.
- `e2e/workout-import.spec.ts` scopes the row locator inside that container and
  reuses it for the post-answer count of 3.
- `tests/dom/import-screen.test.tsx` now asserts the prefix matches exactly one
  element for a run with one written session, which is the regression guard.

No service or repository change; no new integration case, because the
whole-workout invariant it would cover is already asserted (Push Day held back
with pending rows `[2,3,4,6,7]` and only two sessions written).

## Tests

| Gate                                                                    | Result                                                                                                                                                  |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                                        | clean, whole repo                                                                                                                                       |
| `pnpm lint`                                                             | clean, whole repo                                                                                                                                       |
| `pnpm prettier --check` (touched files)                                 | clean                                                                                                                                                   |
| `pnpm vitest run --project unit --project dom`                          | 187 files, 2651 tests, all passed                                                                                                                       |
| `pnpm vitest --project integration` (whole project, `cyclefit_test_p3`) | 52 files, 896 tests; 1 unrelated failure in `workout-recovery.test.ts` that passed on re-run — a concurrent phase was editing progression files mid-run |
| `e2e/workout-import.spec.ts`                                            | written, not run (out of scope here)                                                                                                                    |

New tests: 21 CSV parser, 35 Strong importer, 23 route, 17 screen, 40
integration, 2 browser journeys.

The counts identity `rows_seen = imported + pending + skipped + failed` is
asserted three ways: `assertBalanced` inside the import transaction,
`countsBalance` on the wire shape, and an integration test that reads the
stored records back for both fixtures (`{13, 5, 5, 0, 3}` before the answer,
`{13, 10, 0, 0, 3}` after). A separate test proves no data row is missing from
both `set_logs` and `workout_import_records`.
