---
phase: 4
title: "Preserve Workout and History Semantics"
status: completed
priority: P1
effort: "2d"
dependencies: [2, 3]
---

# Phase 4: Preserve Workout and History Semantics

## Overview

Make bodyweight, unilateral pairs, and displayed history reflect what was
performed across offline failures and later catalog edits.

## Requirements

- Unilateral add/remove is all-or-none in local durable storage.
- Bodyweight sets snapshot the best known weight without repetitive input.
- History uses immutable performed metadata and complete summaries.
- Old snapshots and queued operations continue parsing.

## Architecture

Add nullable-default bodyweight inside existing snapshot preferences. Extend
existing add/remove payloads with optional sibling metadata and batch-enqueue
both sides in one Dexie transaction. Add/backfill additive history snapshot
columns written from canonical server data.

## Related Code Files

- Modify: `src/lib/workouts/snapshot.ts`, `active-session.ts`, `operations.ts`
- Modify: `src/lib/offline/queue.ts`
- Modify: `src/features/workouts/set-operations.ts`, `set-row.tsx`
- Modify: `src/server/services/workout-snapshot.ts`
- Modify: `src/server/db/schema/workouts.ts`; create next migration/metadata
- Modify: `src/server/repositories/sessions.ts`, `session-history.ts`
- Modify: `src/lib/workouts/set-summary.ts`
- Modify: `src/features/history/unsynced-sessions.tsx`
- Modify: matching unit, DOM, integration, migration, and e2e tests

## Implementation Steps

1. Prove old snapshots default bodyweight null and pairless operations still parse.
2. Snapshot latest dated bodyweight; client prefers newest queued check-in by
   sequence, then cached value; include it on bodyweight/assisted complete/edit.
3. Generate/validate both unilateral operations before one Dexie transaction;
   project either remaining operation as the full logical pair.
4. Remove by logical set number and enqueue both sides atomically.
5. Migration A adds nullable day-name and exercise name/slug/modality/laterality
   snapshots and backfills legacy rows without adding `NOT NULL` constraints.
6. Deploy compatible writers for start/substitution and history reads using
   `coalesce(snapshot, current metadata)` during the transition.
7. After every active writer populates snapshots and a null audit passes,
   Migration B adds exercise-field `NOT NULL` constraints; keep read fallback
   through the rollback window.
8. Summarize bodyweight, added/assisted load, and explicit RIR/RPE.
9. On queued-end transition to zero, `router.refresh()` the server history list.

## Todo List

- [x] Bodyweight resolution/capture implemented.
- [x] Unilateral batch add/remove/projection implemented.
- [x] Additive history migration/backfill implemented.
- [x] History reads performed snapshots and complete summaries.
- [x] History refreshes automatically after drain.

## Success Criteria

- [x] Storage failure cannot leave one queued unilateral side.
- [x] Known bodyweight and effort survive into completed history.
- [x] Catalog edits cannot rewrite completed history.
- [x] Offline-finished workout appears after drain without reload.

## Risk Assessment

Legacy backfill can capture only current metadata; record that limitation.
Application rollback leaves columns in place. If rolling back to a writer that
does not populate them, drop only the `NOT NULL` constraints first; never drop
captured snapshot data.

## Security Considerations

Populate snapshots from owner-scoped canonical queries, never client labels.
