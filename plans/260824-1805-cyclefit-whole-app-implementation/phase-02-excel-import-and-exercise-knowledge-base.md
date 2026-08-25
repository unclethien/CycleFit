---
phase: 2
title: "Excel Import and Exercise Knowledge Base (M1)"
status: pending
priority: P1
effort: "1.5w"
dependencies: [1]
---

# Phase 2: Excel Import and Exercise Knowledge Base (M1)

## Overview

Normalized Exercise Knowledge Base seeded from the v2.9 workbook (~3,240
exercises), browsable/searchable library UI, embeddings + semantic search.
The logger (Phase 3) depends on this catalog.

## Assumptions

- Workbook facts as verified 2026-08-24: sheet `Exercises`, header row 16,
  data rows 17+, 31 cols B..AF, hyperlink-relationship URLs, `Unsorted*`
  sentinels, duplicate `Continuous or Alternating` headers. If a different
  workbook version is supplied, re-run inspection before import.
- SheetJS installed from cdn.sheetjs.com tarball (npm `xlsx` frozen at 0.18.5).
- Modality derived (no modality column) per docs/EXERCISE_IMPORT.md rules;
  low-confidence rows flagged, not blocked.
- Embeddings require OmniRouter reachable OR are deferred: import must succeed
  with `ENABLE_AI=false` (embeddings become a backfill command).
- Phase 1 shipped users/auth + db plumbing unchanged.

**Revision pass 2026-08-24 (after Phase 1 completed).** Assumptions re-checked;
all still hold. Confirmations and one addition:

- Phase 1 shipped auth + db plumbing as assumed. Schema conventions are live in
  `src/server/db/schema/columns.ts` (UUIDv7 app-generated, `timestamptz`,
  `bytea` custom type) — reuse them rather than re-deriving.
- **pgvector 0.8.6 is already installed and registered** by migration
  `0000_enable_extensions.sql`, so this phase's embedding-dimension probe is
  unblocked and the `exercise_embeddings` migration needs no extension step.
- Migrations are `generate` + `migrate` only, run via `pnpm db:migrate`
  (`node scripts/db-migrate.ts`, Node-native TS — no tsx). Keep new scripts to
  type annotations only so they run without a build step.
- Adding a script that must run inside the deployed image (an import command,
  for instance) may need `outputFileTracingIncludes` in `next.config.ts` if it
  imports a package the request path does not — see `docs/DECISIONS/0004`.

## Requirements

- Functional: `pnpm import:exercises <file>` with dry-run + transactional
  import + summary report + idempotent re-run (file_hash); exercise library at
  `/library` with server-side filter/sort/search (TanStack Table + Query);
  structured filters (muscle, equipment, movement pattern, difficulty,
  category, body region, laterality, modality, active); exercise detail page;
  semantic search endpoint (pgvector cosine, model-filtered); embeddings
  backfill command.
- Non-functional: import of 3,240 rows < 60 s; raw rows preserved as JSONB;
  provenance stored per DATA_SOURCES.md.

## Architecture

Import pipeline per docs/EXERCISE_IMPORT.md: parse (column-index mapping) →
validate headers (hard fail on diff) → normalize taxonomies (upsert muscles/
equipment/movement_patterns) → derive modality → dedupe (slug → alias) →
transactional write → import_runs/exercise_import_records. Library reads via
Route Handler with manual table modes per docs/FRONTEND_DATA_ARCHITECTURE.md.

## Related Code Files

- Create: `src/server/db/schema/` — KB tables (exercises, muscles,
  exercise_muscles, equipment, exercise_equipment, movement_patterns,
  exercise_movement_patterns, exercise_planes, exercise_aliases,
  exercise_variants, exercise_sources, exercise_media,
  user_exercise_preferences, exercise_embeddings) + import tables
  (import_runs, exercise_import_records, external_references) per DATA_MODEL.md
- Create: migration incl. HNSW index (`vector_cosine_ops`) via generated SQL
- Create: `src/server/imports/exercise-database/{parser.ts,normalize.ts,`
  `modality.ts,dedupe.ts,importer.ts,report.ts}`
- Create: `scripts/import-exercises.ts` (tsx CLI; wired to pnpm script)
- Create: `src/server/repositories/{exercises.ts,taxonomy.ts,embeddings.ts}`
- Create: `src/server/services/exercise-search.ts` (structured + semantic)
- Create: `src/server/ai/embeddings.ts` (createEmbeddings via AiGateway;
  content_hash; backfill command `scripts/backfill-embeddings.ts`)
- Create: `src/app/(app)/library/{page.tsx,[slug]/page.tsx}`,
  `src/features/exercises/*` (table columns, filter bar, search box)
- Create: `src/app/api/exercises/route.ts` (list w/ manual
  pagination/sort/filter), `src/app/api/exercises/search/route.ts` (semantic)
- Create: test fixture workbook `tests/fixtures/exercises-fixture.xlsx`
  (preamble + dup headers + hyperlinks + sentinels + dupes)

## Implementation Steps

1. **Probe the live embedding endpoint first** (curl OmniRouter
   AI_EMBEDDING_MODEL: record model name + vector dimensions) — sets
   `vector(N)` in the migration. HNSW only if N ≤ 2000 (hard cap); at ~3,240
   rows exact scan is fine, so skip HNSW rather than fight it. If endpoint
   unreachable: defer the exercise_embeddings table to the backfill command's
   own additive migration and proceed.
2. Remaining schema files + migration (generate/migrate; never `push`).
2. Parser: SheetJS read, header-row-16 validation, column-index map,
   hyperlink extraction (`cell.l.Target`).
3. Normalizers: muscle/equipment/movement upserts into controlled taxonomy;
   sentinel→null; laterality/difficulty/mechanics enum mapping.
4. Modality derivation + confidence flag; dedupe by slug then alias.
5. Importer: dry-run (report only) and transactional modes; import_runs +
   raw-row records; summary report (created/updated/skipped/failed + warnings).
6. Run REAL import; hand-verify 20 random exercises against workbook; record
   file hash + source entry in docs/DATA_SOURCES.md.
7. Library UI: server-side table, filters, detail page (media links, muscles,
   equipment, variants); mobile-friendly list view.
7b. **Minimal create-custom-exercise form** (name, modality, muscles,
   equipment; `exercise_sources.kind='user'`, `created_by` set) — required
   because the workbook derives only strength/bodyweight/isometric; without
   this, Phase 3's timed/distance/cardio logging UIs would have no exercises
   to log (red-team defect 6).
8. Embeddings: text template (name + muscles + equipment + pattern +
   description), backfill command, semantic search endpoint + minimal UI.
9. Tests: parser fixtures, normalization, dedupe, idempotent re-run, dry-run
   parity, raw-row preservation, search endpoint params, e2e browse+filter.

## Success Criteria

- [ ] Real workbook imports: ≥3,200 exercises created, failures itemized in report
- [ ] Re-running import = 0 created, all skipped (idempotency)
- [ ] Dry-run vs real-run row counts match
- [ ] Library filters + search return correct results (spot-checked); server-side pagination verified via request params
- [ ] Semantic search returns sensible neighbors for 5 hand-picked queries (with embeddings backfilled)
- [ ] Import succeeds with ENABLE_AI=false
- [ ] `pnpm verify` green

## Risk Assessment

- **Workbook dirtier than sampled** (only rows 17-18 inspected): signal =
  validation failures >5%; response = extend normalizers, never hand-edit the
  workbook; failures land in exercise_import_records for reprocessing.
- **SheetJS CDN install friction with pnpm**: signal = install/lockfile errors;
  response = vendor tarball into `vendor/`, document in EXERCISE_IMPORT.md.
- **Embedding model unavailable**: backfill deferred; semantic search hidden
  behind capability check — never blocks Phase 3.

## Revision Log

(empty)
