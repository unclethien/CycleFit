---
phase: 3
title: "Repair Offline Recovery and Sync UI"
status: completed
priority: P1
effort: "1.5d"
dependencies: [2]
---

# Phase 3: Repair Offline Recovery and Sync UI

## Overview

Recover safely from expired authentication, reconcile successful independent
queue groups, and expose truthful aggregate sync state on Today.

## Requirements

- Same-user passkey reauthentication resumes pending operations.
- A fully drained group refreshes snapshot despite other failed groups.
- Today shows pending count and shared sync-status semantics.

## Architecture

Keep one engine per user. A provider-level prompt runs the existing WebAuthn
flow and verifies the returned session user matches the queue owner before
`markReauthenticated()`. Refresh snapshot at each fully drained group boundary.

## Related Code Files

- Modify: `src/lib/offline/sync-engine.ts`
- Modify: `src/features/offline/sync-engine-provider.tsx`
- Create: `src/features/offline/reauthentication-prompt.tsx`
- Create: `src/features/today/today-sync-badge.tsx`
- Modify: `src/features/today/today-screen.tsx`
- Modify: `tests/dom/offline-sync-engine.test.ts`
- Modify: `tests/integration/offline-drain.test.ts`
- Create/modify: focused reauthentication and Today DOM tests

## Implementation Steps

1. Test successful-group refresh followed by failed group, partial-group halt,
   and refresh-fetch failure.
2. Move snapshot refresh to the fully drained group boundary.
3. Test reauth cancellation/failure, same-user resume, and different-user halt.
4. Reuse passkey/session clients; compare authenticated user to provider owner
   before invalidating auth state and resuming drain.
5. Preserve the old user's IndexedDB and stop its engine on identity mismatch.
6. Render Today status/count from engine state; failed state opens the existing
   failed-operation recovery surface.

## Todo List

- [x] Per-group snapshot reconciliation implemented.
- [x] Same-user reauthentication implemented.
- [x] Cross-user queue delivery prevented.
- [x] Today aggregate badge implemented.
- [x] Offline/reauth regressions pass.

## Success Criteria

- [x] 401/403 keeps operations pending and resumes only after same-user login.
- [x] A parked group cannot resurrect a separately completed offline session.
- [x] Today never says Saved while any operation remains pending.

## Risk Assessment

Discoverable passkeys may authenticate another user. Mismatch must halt without
clearing either queue. Extract shared auth helpers rather than duplicate flows.

## Security Considerations

Queue owner identity is mandatory authorization, not a presentation check.
