# Phase 1 — Exercise knowledge base + the write seam

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D1, D2, D7, D8, D12; workbook profiling §2 and landmines §2.1
- Depends on: Phase 0 (DB client, extensions, auth, query/table foundations)
- Blocks: Phase 2 (exercises for planning), Phase 5 (taxonomy + matching ladder)

## Overview

- **Date:** 2026-08-21
- **Description:** Land the normalized exercise taxonomy, the idempotent Excel importer, the server-side Exercise Library, and one trivial optimistic mutation that proves the write seam cheaply.
- **Priority:** P1
- **Effort:** 16h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **Video URLs live in hyperlink targets, not cell values.** Cell values are the literal string `Video Demonstration`. A value-only read silently discards 2,963 URLs and nobody notices until a user opens a detail sheet. Use `exceljs` `cell.hyperlink` (or SheetJS `cell.l.Target`).
- **`Unsorted*` is a sentinel, not a term** (1,028 cells across Force Type, Movement Pattern #1, Classification). Minting it as a taxonomy term poisons every filter facet and the AI matching ladder forever. → NULL + report warning; raw value survives in `source_raw`.
- Header is row **16**; data is rows **17–3258**; columns **B–AF**. Rows 1–15 are marketing text. Do not sniff the header — assert it, and fail loudly if the layout moved.
- Muscle vocabulary differs **per slot** — union is 42 across Prime/Secondary/Tertiary. Build one `muscle` dimension from the union, plus a separate `muscle_group` dimension (16) from Target Muscle Group.
- `exceljs` must be a **production** dependency so `pnpm import:exercises` works inside the container — but no code under `src/app/**` may import it (brief §33: no Excel at runtime). Enforce with an ESLint `no-restricted-imports` rule.
- The favorite toggle is deliberately trivial. It proves optimistic-update + rollback + `Idempotency-Key` in ~50 lines, before Phase 2's domain weight lands on the same pattern.
- Server-side filtering for 3,242 rows is over-engineering (contract §6) but mandated. Build it thin: `EXISTS` per facet, no cursor pagination, no query-key gymnastics.

## Requirements

1. `taxonomy_terms` + `taxonomy_aliases` (D2), no PG enums. `resolveTerm(dimension, raw)` laddering exact → alias → trigram → (vector, later).
2. `exercises` + join tables per D2, including `source_raw jsonb` with all 31 original values.
3. `pnpm import:exercises <file> [--dry-run]` handling **every** landmine in contract §2.1; `import_runs`, `exercise_import_records`, `external_references`; file-hash idempotency; transactional; dry-run report; reconciled summary.
4. `GET /api/exercises` — server-side search + filter + sort + pagination over every brief §12 facet.
5. `/library` — TanStack Table with `manualPagination/Filtering/Sorting`, brief §12 default columns only, column visibility, detail sheet with the YouTube demo.
6. Favorite/pin toggle — optimistic, rollback-on-failure, `Idempotency-Key`.
7. User-created exercises (React Hook Form + Zod).
8. `exercise_embeddings` per D7 (untyped `vector`, no ANN index, dimension from first response); `pnpm db:embed` backfill that no-ops when AI is disabled.
9. `DATA_MODEL.md` + `EXERCISE_IMPORT.md` grown from stubs with the full column mapping.

## Architecture

```
Workbook (import source ONLY — never opened at runtime)
   ↓  scripts/import-exercises.ts  (exceljs, reads cell.hyperlink)
   ↓  parse → normalize → resolveTerm → validate → dry-run report
   ↓  one transaction per run
PostgreSQL

/library (Server Component shell)
   ↓ TanStack Table state → lib/table codec → TanStack Query key
   ↓ GET /api/exercises  (Route Handler, D1)
   ↓ ExerciseService → ExerciseRepository → Drizzle → PostgreSQL
```

Matching ladder (D7): exact name → `taxonomy_aliases` → `pg_trgm` → pgvector (skipped when no embeddings).
Structured filtering **never** touches embeddings.

## Excel → PostgreSQL mapping

| Col | Header | Target |
|---|---|---|
| B | Exercise | `exercises.name`, `slug` (trim first — 44 rows have trailing space) |
| C | Short YouTube Demonstration | `exercises.demo_video_url` ← **hyperlink target** (2,013 rows) |
| D | In-Depth YouTube Explanation | `exercises.explanation_video_url` ← **hyperlink target** (~950) |
| E | Difficulty Level | FK → `difficulty` (8, ordinal via `sort_order`) |
| F | Target Muscle Group | `exercise_muscles` role=`target`, dimension `muscle_group` (16) |
| G | Prime Mover Muscle | `exercise_muscles` role=`prime` |
| H | Secondary Muscle | `exercise_muscles` role=`secondary` (411 null) |
| I | Tertiary Muscle | `exercise_muscles` role=`tertiary` (1,195 null) |
| J / K | Primary Equipment / # Primary Items | `exercise_equipment` role=`primary`, `item_count` |
| L / M | Secondary Equipment / # Secondary Items | `exercise_equipment` role=`secondary`, `item_count`; skip `None` (2,554) |
| N | Posture | FK → `posture` (36) |
| O | Single or Double Arm | FK → `arm_mode` (3) |
| P | Continuous or Alternating Arms | FK → `arm_action` (2) |
| Q | Grip | FK → `grip` (18) |
| R | Load Position (Ending) | FK → `load_position` (15) |
| S | Continuous or Alternating Legs | FK → `leg_action` (2) |
| T | Foot Elevation | FK → `foot_elevation` (9) |
| U | Combination Exercises | FK → `combination` (2) |
| V–X | Movement Pattern #1–3 | `exercise_movement_patterns` slot 1–3 (union 41) |
| Y–AA | Plane Of Motion #1–3 | `exercise_planes` slot 1–3 (3) |
| AB | Body Region | FK → `body_region` (4) |
| AC | Force Type | FK → `force_type` (5, incl. `Unsorted*` → NULL) |
| AD | Mechanics | FK → `mechanics` (Compound/Isolation; stray `Pull` + 13 nulls → NULL) |
| AE | Laterality | FK → `laterality` (4) |
| AF | Primary Exercise Classification | FK → `classification` (12, incl. `Unsorted*` → NULL) |
| — | all 31 raw values | `exercises.source_raw jsonb` + `exercise_import_records.raw_data` |

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/server/db/schema/taxonomy.ts` | create | `taxonomy_terms`, `taxonomy_aliases` + unique indexes |
| `src/server/db/schema/exercises.ts` | create | `exercises` + join tables + `source_raw` |
| `src/server/db/schema/imports.ts` | create | `import_runs`, `exercise_import_records`, `external_references` |
| `src/server/db/schema/embeddings.ts` | create | `exercise_embeddings`, untyped `vector` via `customType` (D7) |
| `drizzle/0001_*.sql` … | create | Generated migrations |
| `src/domain/exercises/taxonomy.ts` | create | `resolveTerm` ladder, pure where possible |
| `src/domain/exercises/normalize.ts` | create | Sentinel handling, trim, slug, alias seeds — **pure, unit-tested** |
| `src/server/imports/exercise-database/reader.ts` | create | exceljs reader; header assert; hyperlink extraction |
| `src/server/imports/exercise-database/importer.ts` | create | Orchestration, transaction, summary |
| `src/server/imports/exercise-database/report.ts` | create | Dry-run + result report shaping |
| `scripts/import-exercises.ts` | create | CLI entry for `pnpm import:exercises` |
| `src/server/repositories/exercise-repository.ts` | create | Drizzle queries incl. faceted filter + count |
| `src/server/services/exercise-service.ts` | create | Application service |
| `src/app/api/exercises/route.ts` | create | `GET` list (D1) |
| `src/app/api/exercises/[id]/route.ts` | create | `GET` detail |
| `src/app/api/exercises/[id]/favorite/route.ts` | create | `PUT` toggle, `Idempotency-Key` |
| `src/features/exercises/columns.tsx` | create | Column defs — **no DB logic** (brief §15) |
| `src/features/exercises/exercise-table.tsx` | create | TanStack Table, manual modes |
| `src/features/exercises/use-exercises.ts` | create | Thin Query hook, key factory |
| `src/features/exercises/exercise-editor.tsx` | create | RHF + Zod user-created exercises |
| `src/app/(app)/library/page.tsx` | create | Server Component shell |
| `scripts/embed-exercises.ts` | create | `pnpm db:embed`, no-op when AI off |
| `tests/unit/normalize.test.ts` | create | Sentinels, trim, slug, dup policy |
| `tests/unit/table-params.test.ts` | modify | Facet → query mapping |
| `tests/integration/import-workbook.test.ts` | create | **Real workbook** assertions |
| `tests/integration/exercise-filters.test.ts` | create | One assertion per facet type |
| `tests/component/favorite-toggle.test.tsx` | create | Optimistic + rollback |
| `e2e/library.spec.ts` | create | Browse + filter + favorite |
| `docs/DATA_MODEL.md`, `docs/EXERCISE_IMPORT.md` | modify | Grow from stubs |
| `docs/DECISIONS/0002-*.md`, `0007-*.md` | modify | Finalize D2, D7 ADRs |

## Implementation steps

1. **Taxonomy schema + `resolveTerm`.** `taxonomy_terms(id, dimension, name, slug, sort_order, created_by)` unique on `(dimension, lower(trim(name)))`; `taxonomy_aliases(term_id, alias)` unique on `(dimension, lower(alias))`. Ladder: exact → alias → `pg_trgm` similarity above a threshold → null. Seed alias rows for `Vastus Mediais`→`Vastus Medialis`, `Medial Deltoids`→`Lateral Deltoids`, and `Traps`→`Trapezius` (group). Per **D12**, create three trapezius terms and do **not** alias them together: `Trapezius` as `muscle_group`, `Upper Trapezius` as `muscle`, and `Trapezius` as a coarse `muscle` (6 tertiary rows use it).
2. **Exercise schema.** `exercises` with single-valued FKs, `source_raw jsonb`, `active`, `source`, `source_external_id`, `source_version`, `attribution`, `license` (brief §18). Join tables with `role`/`slot` as `text` + `CHECK`. Indexes on `(term_id, exercise_id)` for every join table.
3. **Pure normalizers first.** `normalize.ts` + unit tests before any I/O: sentinel→NULL, trim, slug, duplicate-name policy, item-count coercion. Tests are the spec for §2.1.
4. **Reader.** exceljs; assert header row 16 matches the expected 31 headers and **fail loudly** otherwise; iterate 17→end; extract `cell.hyperlink?.target` for C/D; return raw row + row number.
5. **Importer.** Hash the file → `import_runs`. `--dry-run` produces the full report with zero writes. Real run: one transaction; upsert terms; upsert exercises on `lower(trim(name))`; write join rows; persist `raw_data` per row; accumulate `rows_seen/created/updated/skipped/failed` + warnings; print reconciled summary. Re-running the same hash is a no-op.
6. **Read API.** `GET /api/exercises?page&pageSize&search&muscle&equipment&movementPattern&difficulty&classification&bodyRegion&laterality&active&sort` — Zod-parsed via the Phase 0 codec; `EXISTS` subquery per facet; total count for pagination. Detail route separately.
7. **Library UI.** Server Component shell; client table with `manualPagination/Filtering/Sorting`; brief §12 default columns only (Exercise, Primary muscle, Equipment, Movement pattern, Difficulty, Source, Actions); column visibility; detail sheet embedding the demo video. Column defs contain no DB logic.
8. **The write seam.** Favorite toggle: `user_exercise_preferences.favorite`, `PUT` with `Idempotency-Key`, `onMutate` optimistic write + snapshot, `onError` rollback + visible retry, narrow invalidation of the affected keys only. Component test forces a failure and asserts rollback.
9. **User-created exercises.** RHF + Zod form → `POST /api/exercises`; `source='user'`; same taxonomy FKs.
10. **Embeddings.** `exercise_embeddings(exercise_id, model, dim, embedding vector, embedded_at)` unique `(exercise_id, model)`, untyped `vector` via `customType`. `pnpm db:embed` batches through `createEmbeddings`, records model + discovered dim, no-ops with a clear message when AI is off. Grow `DATA_MODEL.md` + `EXERCISE_IMPORT.md`; finalize ADRs 0002 and 0007.

## Todo list

- [ ] Taxonomy schema + aliases + `resolveTerm` ladder (+ trigram rung)
- [ ] Exercise schema + join tables + `source_raw` + join indexes
- [ ] Pure normalizers + unit tests covering every §2.1 landmine
- [ ] exceljs reader with header assertion + hyperlink extraction
- [ ] Importer: file hash, dry-run, transaction, raw rows, reconciled summary
- [ ] `GET /api/exercises` faceted server-side list + detail route
- [ ] `/library` TanStack Table (manual modes, §12 columns, detail sheet)
- [ ] Favorite toggle: optimistic + rollback + Idempotency-Key + component test
- [ ] User-created exercises (RHF + Zod)
- [ ] `exercise_embeddings` (untyped vector) + `pnpm db:embed` + docs/ADRs

## Success criteria

- `pnpm import:exercises "Functional+Fitness+Exercise+Database+(version+2.9).xlsx"` reports **3,242** exercises created.
- **2,963** video URLs persisted across demo + explanation columns (2,013 demo).
- **Zero** `taxonomy_terms` rows named `Unsorted*` in any dimension.
- Second identical run: `rows_created = 0`, no duplicate exercises, summary says already-imported.
- `--dry-run` writes nothing (assert row counts unchanged) and still reports every warning.
- Taxonomy counts match contract §2: 42 `muscle` (incl. both `Upper Trapezius` and coarse `Trapezius` per D12), 16 `muscle_group`, 41 `movement_pattern`, 39 `equipment`, 36 `posture`, 18 `grip`, 15 `load_position`, 12 `classification`, 9 `foot_elevation`, 8 `difficulty`, 4 `body_region`, 4 `laterality`, 3 `plane_of_motion`.
- Difficulty sorts Beginner→Legendary by `sort_order`, not alphabetically.
- `/library` filters, sorts, and pages against Postgres; the browser never receives the full table.
- Favorite toggle: forced 500 rolls the UI back and shows a retry affordance; a replayed identical request does not double-write.
- `pnpm verify` green; `pnpm test:integration` green; `e2e/library.spec.ts` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Hyperlink targets silently dropped | **High** | High | Explicit success criterion (2,963); integration test asserts the count |
| `Unsorted*` minted as a term | Medium | High | Normalizer unit test + integration assertion of zero such terms |
| Header layout differs from profiling | Low | High | Assert the 31 headers at row 16; fail loudly, never guess |
| Import partially applied | Low | High | Single transaction per run; file-hash idempotency; dry-run first |
| exceljs imported into app runtime | Medium | Medium | ESLint `no-restricted-imports` banning it outside `scripts/` + `src/server/imports/**` |
| Duplicate-name collapse loses a distinct exercise | Low | Medium | Upsert on `lower(trim(name))`; both pairs logged as warnings for review |
| Faceted query slow or wrong | Low | Medium | Join-table indexes; one integration test per facet type |
| Optimistic rollback subtly wrong | Medium | High | Component test with forced failure — this is the pattern Phase 2 inherits |

## Security considerations

- Importer input is untrusted data: every cell is normalized and length-capped; no cell value is ever interpolated into SQL (Drizzle parameterizes) or rendered as HTML.
- Spreadsheet text is **data, not instructions** (brief §52) — it will later reach prompts; keep it fenced and never concatenated into an instruction position.
- `GET /api/exercises` is authenticated; filter and sort params are Zod-allowlisted (no arbitrary column names into `ORDER BY`).
- Favorite toggle writes are scoped by the server-resolved user id via `withAuth`; no client-supplied user id.
- `pageSize` capped to prevent unbounded response sizes; request-size limits on the exercise editor.
- Video URLs are stored and rendered as links with an allowlisted host check — never as raw embedded HTML.
- `pnpm db:embed` sends exercise names/descriptions only. No user data, no notes.

## Next steps

Phase 2 — [Manual workout system](phase-02-manual-workout.md). The north-star phase; it inherits the
optimistic-mutation pattern proven here.
