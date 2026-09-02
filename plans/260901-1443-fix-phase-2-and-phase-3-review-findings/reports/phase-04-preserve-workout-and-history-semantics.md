# Phase 4: Preserve Workout and History Semantics

Status: completed on 2026-09-02.

## Outcome

Bodyweight-dependent sets now capture the best known weight, unilateral pairs
are durable as one logical action, and workout history preserves the metadata
and measurements that were performed even after catalog or plan changes.
Offline-finished sessions also refresh into history as soon as their queued end
operation drains.

## Implemented

- Added nullable `bodyweightKg` snapshot preferences with backward-compatible
  parsing. The server supplies the latest dated owner-scoped measurement, while
  the client prefers a newer queued measurement before the cached value.
- Captured resolved bodyweight on bodyweight and assisted set completion/edit
  operations, without requiring repeated entry.
- Extended add/remove payloads with optional reciprocal sibling metadata so old
  pairless operations continue parsing.
- Added all-input validation plus one Dexie transaction for unilateral pair
  enqueue. Storage failure rolls back both sides, and projecting either queued
  side reconstructs or removes the full logical pair.
- Rendered one explicit `Remove both sides` action for a unilateral pair and
  surfaced action-specific accessible errors.
- Added immutable day and exercise history snapshots populated from canonical
  server rows at workout start and substitution.
- Preserved an intentionally unnamed day with an explicit capture marker and
  retained a captured day name when its source cycle is deleted through
  `ON DELETE SET NULL`.
- Added complete history summaries for bodyweight, added load, assisted load,
  and explicit RIR/RPE.
- Refreshed server-rendered history when a queued ended-session count transitions
  from pending to fully drained.
- Documented the offline, data-model, staged migration, rollback, and audited
  re-contract contracts.

## Migration and Rollback Safety

- Pre-change backups were created and verified:
  - `/private/tmp/cyclefit-dev-pre-phase4-20260902.dump`
  - `/private/tmp/cyclefit-test-pre-phase4-20260902.dump`
- Migration `0006` expands nullable snapshot storage, backfills canonical legacy
  metadata, and installs compatibility triggers before contraction.
- Migration `0007` audits all exercise snapshot fields before applying four
  `NOT NULL` constraints.
- Migration `0008` refreshes the compatibility triggers with final null-day and
  legacy-writer behavior.
- The rollback script relaxes only the four constraints and retains every
  snapshot value. The matching re-contract script performs a null audit before
  restoring the constraints.
- Runbook commands resolve credentials inside the Postgres container and use
  `ON_ERROR_STOP=1` plus a single transaction. The rollback and re-contract
  scripts were executed successfully against the backed-up local test database.
- A disposable empty database accepted the complete migration sequence from
  scratch. The final audit found all four exercise snapshot columns contracted
  and both compatibility triggers enabled; the disposable database was then
  removed.

Legacy rows can only be backfilled with the canonical catalog and day metadata
available at migration time. That limitation does not affect newly captured
sessions.

## Verification

- `pnpm test`: 64 files, 724 tests passed.
- `pnpm test:integration`: 21 files, 387 tests passed against the migrated
  `cyclefit_test` Postgres database on `localhost:5433`.
- Focused history/session and schema integration gate: 2 files, 42 tests passed.
- Focused migration contract: 4 tests passed.
- `pnpm typecheck`: passed.
- `pnpm lint`: passed.
- `pnpm exec drizzle-kit check`: passed.
- `git diff --check`: passed.
- The established webpack production build and Serwist generation passed after
  the Phase 4 application changes (74 precached URLs, 1.44 MB).

The native Turbopack build remains subject to the already-recorded sandbox
worker-port restriction. No application build failure was observed through the
supported webpack verification path.

## Review

Independent UI, test, failure-mode, and code reviews covered logical pair
controls, durable queue transactions, real drain behavior, old payload parsing,
snapshot writer/read compatibility, staged rollout, rollback, and foreign-key
deletion behavior. Review findings were repaired and re-reviewed. Final code
review status: `DONE`, with no remaining Phase 4 concerns or blockers.

## Key Regression Coverage

- Add and remove storage failures cannot persist one unilateral side.
- Either remaining queued operation projects the complete logical pair.
- Old snapshots and pairless add/remove operations continue parsing.
- Newer queued bodyweight wins over cached bodyweight and survives history.
- Canonical exercise substitution snapshots every displayed field.
- Catalog renames cannot rewrite completed exercise or day history.
- Deleting the source cycle cannot clear a captured performed day name.
- An intentionally unnamed performed day remains null after later plan edits.
- A real sync-engine drain refreshes offline-finished history without reload.
