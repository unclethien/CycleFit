---
title: Phase 5 exercise knowledge-base hardening
date: 2026-09-02
summary: "Hardened embeddings, workbook boundaries, custom slugs, and singleton user provenance with verified migration recovery."
---

# Phase 5 exercise knowledge-base hardening

## What happened

Phase 5 closed five accepted knowledge-base findings. Embedding taxonomy SQL now qualifies outer exercise correlations and orders every aggregate. Provider responses enforce exact indexed permutations or fully unindexed order, matching model identity, fixed vector width, bounded primary/fallback deadlines through body consumption, and authoritative caller cancellation. Malformed or structurally invalid responses fail closed.

Workbook import now requires an exact B:AF used range before knowledge-base writes. Custom names whose workbook slug normalization is empty receive a deterministic hash fallback without changing importer slug behavior.

## Database decision

Custom-exercise writers acquire one transaction-scoped advisory lock and reuse the global user source before the partial unique index exists. Migration 0009 locks all known owner tables, repoints exercises, exercise_media, and external_references to one survivor, then creates the singleton index. Conflicting external references abort rather than lose provenance. Rollback drops only the index; re-contract reconsolidates transactionally.

## Verification

- 752 unit/DOM tests and 393 integration tests passed.
- Typecheck, lint, Drizzle consistency, diff check, webpack build, and Serwist passed.
- Fresh Phase 5 dev/test backups were verified.
- A restored pre-migration scratch database proved lossless three-owner consolidation; rollback and re-contract scripts also executed successfully.
- Final code review reported no findings.

## Next steps

Phase 6 remains: keep semantic search disabled, regenerate/verify affected exercise and embedding data, run the final e2e/full-data gates, and reconcile the parent plan. No Phase 6 regeneration occurred here.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
