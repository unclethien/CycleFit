---
phase: 5
title: "Harden Exercise Knowledge Base"
status: completed
priority: P1
effort: "2d"
dependencies: [1]
---

# Phase 5: Harden Exercise Knowledge Base

## Overview

Repair embedding inputs/contracts, enforce workbook boundaries, support all
valid custom names, and make user provenance concurrency-safe.

## Requirements

- Embedding text includes deterministic muscles, equipment, and patterns.
- Calls are bounded, cancellable, ordered, and model-safe.
- Workbook used range is exactly B:AF before writes.
- Exactly one global `kind='user'` source survives concurrency.

## Architecture

Keep the Node backfill independent from server-only modules. Qualify outer SQL
columns and order aggregates. Validate provider responses before returning
vectors. Deploy advisory-lock source acquisition before adding the partial
unique index; the index becomes the final database arbiter afterward.

## Related Code Files

- Modify: `scripts/backfill-embeddings.ts`
- Modify: `src/server/ai/embeddings.ts`, `src/server/services/exercise-search.ts`
- Modify carefully after Phase 1 reconciliation: `src/server/env.ts`,
  `.env.example`, `docker-compose.yml`, `docs/AI_ARCHITECTURE.md`,
  `docs/TRUENAS_DEPLOYMENT.md`
- Modify: `src/server/imports/exercise-database/parser.ts`
- Modify: `src/server/repositories/exercises.ts`
- Modify: `src/server/db/schema/exercises.ts`; create source-index migration
- Modify: embedding, import, exercise-create, and schema tests

## Implementation Steps

1. Add red tests for taxonomy SQL, response indexes, timeout/cancellation,
   model mismatch, empty slugs, sheet extent, and concurrent custom creates.
2. Qualify correlations to `exercises.id`; order muscle/equipment by name and
   patterns by rank/name so content hashes are deterministic.
3. Accept all-indexed or all-unindexed responses. Require indexed rows to be an
   exact `0..n-1` permutation, reorder them, and reject mixed/invalid indexes.
4. Add bounded per-endpoint timeout combined with caller cancellation; caller
   abort stops fallback while primary timeout may try fallback.
5. Reject non-empty reported model identity unequal to configured model.
6. Keep workbook `slugify` unchanged; custom create uses deterministic hash
   fallback only when the derived slug is empty.
7. Require worksheet used range to end at AF, including extra data after blank AG.
8. First deploy a schema-compatible acquisition path that takes a constant
   transaction advisory lock, selects/reuses the singleton, and maps a uniqueness
   race back to the existing row rather than `slug_taken`.
9. After old writers are drained, use a maintenance transaction/table lock to
   consolidate duplicate user sources, repoint all FK owners, and add partial
   unique `kind='user'`; keep the compatible writer or simplify it to
   insert-on-conflict-return/select afterward.

## Todo List

- [x] Embedding projection and deterministic hashes fixed.
- [x] Index/model/timeout/cancellation contract hardened.
- [x] Unicode-safe custom fallback slug implemented.
- [x] Exact workbook extent enforced.
- [x] User-source migration/acquisition implemented.

## Success Criteria

- [x] Embedding input includes every required taxonomy facet.
- [x] Invalid/stalled providers cannot corrupt or hang search/backfill.
- [x] Import fails before writes for used columns outside B:AF.
- [x] Concurrent first custom creates leave one user source.
- [x] Disabled embeddings still bypass config/network; import still works.

Verification: [Phase 5 implementation and evidence report](./reports/project-manager-260902-1126-phase-05-evidence.md).

## Risk Assessment

Endpoint aliases and unexpected source FKs are Phase 1 gates. If they differ,
adjust config/migration before execution. Keep embeddings disabled on failure.
Before rolling the app back to the old select-then-insert writer, drop the new
partial index; otherwise concurrent custom creates can be misreported as slug conflicts.

## Security Considerations

Never log provider credentials; preserve caller cancellation and bound errors.
