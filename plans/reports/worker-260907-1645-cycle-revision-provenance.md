# Cycle revision and offline start provenance

Status: DONE_WITH_CONCERNS

Implemented the accepted persistence foundation. New cycles start at revision 0;
draft replacement and activation preserve the complete original tree and append
the next revision inside the existing owned cycle transaction. Legacy cycles
capture their baseline before the first writer. Snapshots retain all cycle/day,
group and planned-exercise columns, historical IDs, numeric strings, individual
set targets, progression configuration, and original calendar dates. The
controller supplied additive migrations and a database UPDATE guard for history.

New workout snapshots include the stored plan revision. Materialization copies
that revision when known and always uses the cached plan date for `plannedFor`.
Parsing, IndexedDB, refresh and replay retain those values. Session admission
validates supplied values under the owned cycle lock and persists nullable
`originalPlanRevision` / `originalPlannedFor`. Legacy missing fields remain
unknown. The ten existing operation kinds and queue indexes remain unchanged.

## Validation

- Focused unit suites: 53 tests passed.
- Offline queue DOM suite: 20 tests passed, including durable reload and drain.
- PostgreSQL integration: 85 tests passed across the new provenance suite and
  existing cycle-builder-route / workout-snapshot suites.
- Global TypeScript check and focused ESLint passed.
- Verified immutable history UPDATE rejection, complete before-tree retention,
  concurrent revisions 0→1→2→3, injected transaction rollback, cross-owner
  rejection, activation baseline capture, legacy admission, stale revision/date
  conflict, and original provenance after queue refresh and accepted-ledger replay.
- Initial sandboxed DB connection failed; the authorized escalated run passed.

## Writer and lock audit

Production cycle updates occur in draft replacement and activation; both already
lock the owned cycle row and now capture before/after snapshots there. Creation
captures its baseline in the creation transaction. Existing first-generation
cleanup and draft deletion only delete unapproved drafts. Session start uses the
same cycle row lock. No network/model request was added inside these transactions.

## Release constraints

No reset, skip, recovery or active-plan-edit writer is enabled. Legacy starts
remain accepted on an unchanged active schedule even when draft editing and
activation previously increased the revision. Before enabling active controls,
implement the accepted recovery admission branches and owner-confirmed recovery;
revision alone cannot distinguish a draft-only history from active schedule
changes. Active snapshot assembly also currently reads metadata and tree in
separate queries: active controls require consistent read/validation so those
queries cannot produce a torn plan during rotation.

The controller owns docs, migrations, overall review and remaining phase gates.
No commits, deployment or background processes were created by this worker.

Unresolved questions: none for this foundation slice.
