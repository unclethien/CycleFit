---
title: "Phase 1: Schema, media store and matching ladder"
status: completed
---

# Phase 1: Schema, media store and matching ladder

## Overview

The storage and the pure logic everything else codes against, built by two
agents on disjoint files in parallel with phase 2. A1: the four tables and
their migration, the repository, the media store, private serving of
inspiration media. A2: the shared contract, the matching ladder, the URL
resolvers and the frame extraction helpers. Nothing here calls a model or
renders a screen.

## Requirements

### A1 — schema, repository, media

- `src/server/db/schema/inspirations.ts` exactly as `plan.md` §"Schema": the
  four tables, four enums, cascades, indexes, additive columns
  (`resolver`, `needs_upload`, `size_bytes`, `position`, nullable `ai_run_id`).
  Export from `schema/index.ts`. Generate `drizzle/0018_inspiration-inbox.sql`
  with `pnpm db:generate` and rename the file to that tag (keep `meta/`
  consistent). Do NOT apply it to any database; the controller does, after a
  dump.
- `src/server/repositories/inspirations.ts` with every function `plan.md`
  §"Repository" names. `claimNextPending` is one statement with
  `FOR UPDATE SKIP LOCKED`; `listApprovedInspirationExercises` is one query
  (candidates joined to exercises, anti-joined to planned exercises in cycles
  starting on or after the decision date). jsonb columns are parsed through
  `matchResultsSchema` and `normalizedCandidateSchema` from
  `src/lib/inspiration/contract.ts` (A2 writes it; code against the names in
  `plan.md` and, if it has not landed when you need it, write the import and
  let the controller reconcile).
- `src/server/media/store.ts` per `plan.md` §"Media store". Paths are built
  with `path.join` under the root and re-checked with the confinement helper
  in `serve.ts`; a write goes to `<name>.tmp` then `rename`.
- `serve.ts`: add `.mov` → `video/quicktime` and `.webm` → `video/webm`.
- `src/app/media/[...path]/route.ts`: when the first segment is
  `inspirations`, resolve the owner with `findInspirationOwner(secondSegment)`;
  404 unless it is the session user; header
  `Cache-Control: private, max-age=86400` (still `nosniff`). Public exercise
  media keeps `public, immutable`.
- `src/app/sw.ts`: the media route's matcher excludes paths starting with
  `/media/inspirations/`; extend `tests/unit/service-worker-routes.test.ts`.
- Tests: `tests/unit/media-store.test.ts` (extension from mime, hash naming,
  temp-then-rename, unsupported mime refused) against a temp directory;
  `tests/unit/media-path-confinement.test.ts` additions for the two new
  extensions; `tests/integration/inspiration-repository.test.ts` (create →
  attach media → claim → second claim returns null → stale processing
  reclaimed after ten minutes → candidates inserted → decide → roll-up rules →
  `listApprovedInspirationExercises` excludes an exercise planned after its
  approval). Write the integration file; do not run the integration project
  (the migration is not applied yet) — the controller runs it.

### A2 — contract, ladder, resolvers, frames

- `src/lib/inspiration/contract.ts` exactly as `plan.md` §"Shared contract",
  including the list, detail and candidate wire schemas and their inferred
  types. Client-safe: no server imports.
- `src/domain/exercises/matching.ts` per `plan.md` §"Matching ladder". Import
  `normalizeAlias` from `src/server/imports/exercise-database/normalize.ts`
  only if that module has no `server-only` import (check); otherwise move the
  string helper into a small pure module both can import and leave the import
  path in `normalize.ts` intact.
- `src/server/media/resolvers/{types,public-url,generic,youtube,tiktok,instagram,index}.ts`
  per `plan.md` §"Resolvers". `fetch` and `lookup` injected through
  `resolveInspirationUrl`'s deps with the real ones as defaults.
- `src/server/media/processing/{frames,ffmpeg}.ts` per `plan.md` §"Frames".
  `run` defaults to `execFile` from `node:child_process` (promisified); tests
  inject a fake.
- Tests: `tests/unit/exercise-matching.test.ts` (a fixture catalog of eight
  exercises with aliases and taxonomy; one case per rung hitting at that rung
  and not earlier; a no-match case that lists low-confidence structured
  results; normalization of muscle/equipment synonyms and `unresolved`; `ranked`
  dedupe and ordering; `vector: null` recorded as skipped),
  `tests/unit/inspiration-resolvers.test.ts` (routing per URL shape; instagram
  → upload_needed without calling fetch; youtube oEmbed title with an injected
  fetch and upload_needed; generic happy path, redirect re-check, private host
  refused before any fetch, unsupported type, over cap, unreachable),
  `tests/unit/media-frames.test.ts` (timestamps spread and count, zero/unknown
  duration, ffprobe parsing, ffmpeg args, `FfmpegUnavailableError` on ENOENT
  via an injected runner, and — only when `ffmpeg` is on PATH — one real
  extraction from a two-second clip the test synthesises with ffmpeg's
  `testsrc`, skipped otherwise).

## Implementation Steps

1. Both read `plan.md` here, `docs/INSPIRATION_PIPELINE.md`, `docs/DATA_MODEL.md`
   "Domain: inspiration", `src/server/db/schema/{exercises,ai,reviews}.ts`,
   `src/server/repositories/{exercises,plan-drafts,reviews}.ts`,
   `src/server/media/serve.ts`, `src/app/media/[...path]/route.ts`,
   `src/app/sw.ts`, `src/server/imports/exercise-database/normalize.ts`,
   `src/server/repositories/embeddings.ts`, `tests/integration/setup.ts`.
2. Tests first for the ladder, the URL rules and the frame timestamps; then
   code.
3. `pnpm typecheck`, `pnpm lint`, `pnpm prettier --check` on touched files,
   `pnpm vitest run --project unit`. No integration, no build, no Playwright.

## Todo

- [x] A1: schema + migration generated; repository; media store; private media serving; worker exclusion; unit tests; integration file written.
- [x] A2: contract; ladder with rung tests; resolvers with injected fetch; frames and ffmpeg helpers with tests.

## Evidence (2026-09-08)

- Reports: `plans/reports/fullstack-260908-inspiration-schema-media.md`,
  `plans/reports/fullstack-260908-inspiration-contract-ladder.md`.
- Dev database dumped to `backups/cyclefit-dev-pre-0018-20260908T2258.dump`
  (listed inside the container: 50 table-data entries) before
  `0018_inspiration-inbox` was applied to `cyclefit`, `cyclefit_test` and
  `cyclefit_e2e`; all three report the four tables.
- Controller gates after both agents landed: `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check` clean; `pnpm vitest run --project unit --project dom`
  167 files / 2310 tests; `pnpm vitest run --project integration` 48 files /
  799 tests including `tests/integration/inspiration-repository.test.ts`.
- Beyond the plan's list: repository `clearNeedsUpload(tx, id)` (for the
  upload step), `listApprovedInspirationExercises` also requires
  `exercises.active`; contract adds `INSPIRATION_MEDIA_KINDS` and
  `inspirationMediaViewSchema`; `parseFfprobe` throws `MediaProbeError`
  (service maps it to `media_unreadable`).

## Success Criteria

- Typecheck, lint, prettier and the unit project green for both agents; no file touched by both.
- The migration applies cleanly to a dump-backed dev database and the integration file passes once the controller applies it.
- The ladder's fixture proves each rung in isolation and never auto-resolves: `matchCandidate` returns scores, never writes.
