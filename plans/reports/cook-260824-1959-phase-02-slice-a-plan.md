# Phase 2 — Slice A implementation plan (import pipeline)

Date: 2026-08-24 19:59 · Mode: ak:cook interactive, plan-driven
Phase file: `plans/260824-1805-cyclefit-whole-app-implementation/phase-02-excel-import-and-exercise-knowledge-base.md`

## Session decisions (user, 2026-08-24)

| #   | Decision                                                    | Consequence                                                                                                                                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Probe OmniRouter for the embedding dimension (not deferred) | `exercise_embeddings` ships in Phase 2. Needs `AI_GATEWAY_BASE_URL` / `AI_GATEWAY_API_KEY` / `AI_EMBEDDING_MODEL`, absent from `.env`. Requested from user; **does not block Slice A** — the KB migration lands first, `exercise_embeddings` follows as an additive migration in Slice B (matches DATA_MODEL's additive-only policy). |
| S2  | Vendor the SheetJS 0.20.3 tarball                           | `vendor/xlsx-0.20.3.tgz` committed, installed via `file:`. npm's `xlsx@0.18.5` rejected (prototype-pollution/ReDoS advisories fixed in 0.19.3+). CDN latest confirmed 0.20.3 (0.20.4/0.21.0 → 404).                                                                                                                                   |
| S3  | Delegate review + tests to subagents                        | `code-reviewer` and `tester` spawned at the ak:cook gates, overriding the standing no-subagent rule for this phase.                                                                                                                                                                                                                   |
| S4  | Two slices with a gate between                              | Slice A = steps 1-6 + import tests. Slice B = steps 7, 7b, 8 + UI/e2e tests.                                                                                                                                                                                                                                                          |

## Workbook re-verification (this session)

`shasum -a 256` = `7cc598ea3db24124ace9c602477d4cae34dba46244dcbbc416964b66ba4e1d0c`

- Sheet `Exercises`, header row 16, columns B..AF (31) — exact match to `docs/EXERCISE_IMPORT.md`, trailing-space and Arms/Legs near-duplicate headers included.
- Data rows 17-3258 = **3,242** (the doc's "3,241" was off by one). 0 blank names.
- 2 duplicate normalized names → expected created count **3,240**.
- Mechanics violations: `Pull` x2, blank x13. `Unsorted*`: force_type 364, category 602. Secondary equipment `None` 2,554.
- Hyperlinks present on col C for 2,013 rows, col D for 950 rows (`.l.Target`).

Conclusion: every phase-file assumption holds; no re-derivation of the mapping is needed.

## Deviation from docs/EXERCISE_IMPORT.md

The doc specifies `tsx scripts/import-exercises.ts`. Decision 0004 (accepted, Phase 1) mandates `node scripts/<name>.ts` with Node-native type stripping and no `tsx` in the runtime path, because the deployed image ships traced standalone output. Slice A follows Decision 0004; `docs/EXERCISE_IMPORT.md` is corrected in the same slice. Script stays type-annotation-only (no enums/namespaces/parameter properties).

## Slice A scope

### 1. Dependency

- `vendor/xlsx-0.20.3.tgz` + `pnpm add file:vendor/xlsx-0.20.3.tgz`.
- `.gitignore` must not swallow `vendor/`; `*.xlsx` stays ignored.

### 2. Schema (`src/server/db/schema/`)

New files, reusing `columns.ts` builders and the `pgEnum` convention:

- `exercises.ts` — `muscles`, `equipment`, `movement_patterns`, `exercises`, `exercise_muscles`, `exercise_equipment`, `exercise_movement_patterns`, `exercise_planes`, `exercise_aliases`, `exercise_variants`, `exercise_sources`, `exercise_media`, `user_exercise_preferences`
- `imports.ts` — `import_runs`, `exercise_import_records`, `external_references`
- Barrel export from `schema/index.ts`
- Excluded from this slice: `exercise_embeddings` (see S1)
  Shapes come verbatim from `docs/DATA_MODEL.md`; no invented columns.

### 3. Migration

`pnpm db:generate` → review generated SQL → `pnpm db:migrate` against dev Postgres. Never `push`.

### 4. Pipeline (`src/server/imports/exercise-database/`)

- `parser.ts` — SheetJS read, row-16 header assertion (hard fail + unified diff), positional B..AF map, `cell.l.Target` hyperlink extraction, terminator on empty B **and** J.
- `normalize.ts` — trim, `Unsorted*` → null, `None` secondary-equipment skip, difficulty 8→4 collapse, plane/laterality/mechanics enum mapping with warning-on-violation, taxonomy upserts.
- `modality.ts` — the 3 ordered rules; never emits `timed`/`distance`/`cardio`.
- `dedupe.ts` — match order: `external_references` → `slug` → `normalized_alias` → create. Identical vs field-divergent duplicates both `skipped_duplicate`; divergent records the differing fields as a warning.
- `importer.ts` — one transaction for the whole file; dry-run persists `import_runs` + `exercise_import_records` only; file-hash idempotency with `--force`.
- `report.ts` — the `import_runs.report` jsonb envelope from EXERCISE_IMPORT.md.

### 5. CLI

`scripts/import-exercises.ts` + `"import:exercises": "node scripts/import-exercises.ts"`. Flags: `<file.xlsx>`, `--dry-run`, `--force`.

### 6. Real import

Backup first (`./scripts/backup.sh`), dry-run, then real run against dev Postgres. Hand-verify 20 random exercises against the workbook. Record the file hash in `docs/DATA_SOURCES.md`.

### 7. Tests

Fixture `tests/fixtures/exercises-fixture.xlsx` generated by a committed script (workbook itself is never committed). Integration tests against real Postgres: header hard-fail (zero writes, `status='failed'`, non-empty diff), idempotent re-run, dry-run parity, mechanics enum violation, ambiguous duplicate names, raw-row preservation. Unit tests: modality derivation, difficulty collapse, sentinel handling, slug/normalization.

## Acceptance criteria for the Slice A gate

- [ ] Real workbook imports ≥3,200 exercises (expected exactly 3,240); failures itemized in the report
- [ ] Re-run without `--force` refuses at the file-hash check; with `--force` creates 0
- [ ] Dry-run and real run produce identical per-row status/warnings
- [ ] Import succeeds with `ENABLE_AI=false`
- [ ] 20 hand-verified exercises match the workbook
- [ ] `pnpm verify` green; integration suite green
- [ ] No changes to M0 tables or public contracts

## Out of scope (Slice B)

Library UI + detail page, custom-exercise form, `/api/exercises` + search routes, repositories/search service, `exercise_embeddings` + backfill + semantic search, e2e browse/filter.

## Open question

`AI_GATEWAY_BASE_URL`, `AI_GATEWAY_API_KEY`, `AI_EMBEDDING_MODEL` needed before the Slice B embedding probe.
