# Phase 3: Offline Recovery and Sync UI

Status: completed on 2026-09-02.

## Outcome

Offline delivery now recovers from expired sessions only after the provider
verifies the same queue owner, reconciles every fully drained independent group,
and exposes the engine's aggregate status and pending count on Today. The three
accepted findings assigned to this phase are closed.

## Implemented

- Moved snapshot reconciliation to each fully drained queue-group boundary.
  Partial groups do not refresh, and a failed refresh cannot block later groups.
- Added a provider-owned, non-modal passkey prompt. Cancellation and verification
  failure leave the queue parked; same-user verification updates the shared auth
  query and resumes delivery.
- Added an engine-level reauthentication gate. Online, visibility, and ordinary
  drain triggers cannot bypass the identity check.
- Bound operation and snapshot requests to the immutable per-user IndexedDB owner
  through `x-cyclefit-queue-owner`. Both endpoints reject a mismatch before
  applying an operation or returning snapshot data.
- Scoped cached-snapshot, live-snapshot, and pending-operation TanStack Query keys
  by queue owner so one shared browser QueryClient cannot reuse another account's
  offline state.
- Added Today's aggregate badge using the shared sync labels and count. The
  initial state says `Checking sync…` until IndexedDB has been read, and the
  failed state discloses the existing retry/discard recovery surface.
- Corrected aggregate failure copy so it does not imply that one failed group
  prevents independent groups from syncing.
- Updated `docs/OFFLINE_SYNC.md` with the identity, reconciliation, cache-key, and
  Today-state contracts.

No database schema or data changes were required in this phase.

## Verification

- `pnpm test`: 62 files, 705 tests passed.
- `pnpm test:integration`: 21 files, 380 tests passed against the migrated
  `cyclefit_test` Postgres database on `localhost:5433`.
- `pnpm typecheck`: passed.
- `pnpm lint`: passed.
- Targeted Prettier checks and `git diff --check`: passed.
- `pnpm exec next build --webpack`: passed, including TypeScript, page-data
  collection, and static generation.
- `pnpm exec serwist build`: passed; 74 URLs (1.44 MB) precached.

Native `pnpm build` reached a Turbopack worker-port bind denied by the execution
environment (`Operation not permitted`) even after escalation. The established
webpack production-build path passed and was followed by the Serwist build.

## Review

Independent UI review shaped the non-modal prompt, truthful count wording, and
accessible failed-state disclosure. Independent code review found and verified
fixes for the cross-tab session race, pre-hydration `Saved` flash, stale auth
query, snapshot reconciliation race, and owner-agnostic Query keys. Final review
status: `DONE`, with no remaining Phase 3 concerns or blockers.

## Key Regression Coverage

- Complete group followed by failed independent group still refreshes cache.
- Partial group halt does not refresh; refresh failure does not stop later groups.
- Ordinary triggers remain gated after 401/403.
- Cancelled, unverifiable, same-user, and different-user reauthentication paths.
- Old engine stops and its IndexedDB remains intact on identity mismatch.
- Operation and snapshot endpoints reject queue-owner/session mismatch.
- POST success followed by a cross-tab session switch cannot contaminate the old
  user's snapshot.
- One shared QueryClient cannot expose user A's snapshot or queue to user B.
- Today covers initializing, saved, saving, offline, pending, and failed states;
  failure opens the existing recovery controls.
