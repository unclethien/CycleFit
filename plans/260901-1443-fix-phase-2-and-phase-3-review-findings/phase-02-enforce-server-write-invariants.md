---
phase: 2
title: "Enforce Server Write Invariants"
status: completed
priority: P1
effort: "2d"
dependencies: [1]
---

# Phase 2: Enforce Server Write Invariants

## Overview

Make the server authoritative for session state, plan coherence, measurements,
substitutions, and cycle activation under concurrent clients.

## Requirements

- Only active owned sessions mutate; terminal state is irreversible.
- Validate canonical plan/exercise metadata at apply time.
- Keep operation kinds and ledger idempotency unchanged.

## Architecture

Add a pure server-side workout validator and owner-scoped `FOR UPDATE` helpers.
Lock session/cycle first, then validate stable child/reference rows in the
existing ledger transaction. Keep status-qualified writes as defense in depth.

## Related Code Files

- Modify: `src/server/repositories/sessions.ts`
- Create: `src/server/services/workout-domain-validation.ts`
- Modify: `src/server/services/cycle-activation.ts`
- Modify: `tests/integration/workout-ops-appliers.test.ts`
- Modify: `tests/integration/offline-drain.test.ts`
- Modify: `tests/integration/cycle-builder-route.test.ts`

## Implementation Steps

1. Add red tests for every post-terminal mutation and finish-versus-set races.
2. Lock the owning session from session/exercise/set IDs; retain 404 for
   absent/cross-user and use permanent 409 for terminal conflicts.
3. Validate modality, laterality, effort, and supplied measurement coherence.
4. Make planned start require the owning cycle to be active, load its exact
   owned day tree, and reject duplicate, missing, extra, cross-day, mismatched,
   inactive, or malformed rows.
5. Validate ad-hoc starts against active canonical exercises.
6. Require active same-modality/same-laterality substitutions.
7. Lock and revalidate draft offsets 0-13, rest/group/target rules, and active
   exercises before activation.

## Todo List

- [x] Terminal locking covers every applier.
- [x] Shared domain validator covers every modality.
- [x] Planned/ad-hoc start coherence enforced.
- [x] Substitution and activation revalidation enforced.
- [x] Race and replay regressions pass.

## Success Criteria

- [x] Two devices cannot mutate or reclassify finalized history.
- [x] Stale/crafted clients cannot persist incoherent workout rows.
- [x] Concurrent activation/edit/deactivation cannot activate an invalid draft.

Verification: [Phase 2 server-write invariant report](./reports/phase-02-server-write-invariants.md).

## Risk Assessment

Prevent deadlocks with session/cycle-first locks and stable child ID order.
Rollback is application-only; this phase adds no schema.

## Security Considerations

Owner-scope before revealing existence; cross-user targets remain 404.
