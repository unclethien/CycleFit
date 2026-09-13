---
phase: 3
title: "Coach and supporting surfaces"
status: complete
priority: P1
effort: "1–2d"
dependencies: [2]
---

# Phase 3: Coach and supporting surfaces

## Overview

Keep one conversation across panel/full-screen presentation, then inspect
offline, recovery and history surfaces against the rendered design baseline.

## Requirements

- Expand/minimize/back preserve selected thread and cycle, composer text,
  pending reply, failure/retry and unapproved proposal.
- There must be one active conversation controller; changing presentation must
  not create another sender, polling lifecycle or approval path.
- No cross-user state leakage. Logout/account change clears private UI state;
  no transcript/proposal serialization into generic browser storage.
- Preserve coach AI disclosure, disabled/offline states, cancellation, deletion
  confirmation, preview and explicit approval. No expanded backend persistence.
- Inspect offline fallback and unsynced-history notices for token palette,
  grouped hierarchy and controls. Modify only where fresh evidence shows a
  mismatch; allowed layout utilities are not proof of a defect. All mapped
  screens remain subject to final visual review, including unchanged screens.

## Architecture

Add one client `CoachHost` beneath the existing `AppSyncProvider` in the app
layout. It owns one persistent frame and one `CoachConversation` subtree.
Change frame classes, visibility and semantics for panel/full-screen mode;
keep the same React parent/key and do not move it between portal containers.
Refactor `CoachDock` into bubble/frame controls without its own conversation.

Keep `/coach` server auth guard and metadata. Its `CoachScreen` becomes a route
bridge passing verified user ID, coach name and AI availability to the host.
Direct route entry activates the host without a previous panel opening. Keep
a header/loading fallback until ready, with only one visible main landmark.
Mount lazily on first panel opening or verified route entry, then retain it
while minimized or hidden on `/workout`. A status refetch failure must not
discard it. Keep the entire proposal-review subtree alive, including local
acknowledgement, replacement draft and busy/error state.

The app layout intentionally has no server data/cookie access: Today and
Workout must remain prerenderable offline shells. Keep this property.
Identity changes/logout invalidate the host generation, reset panel context
and discard late completions before rendering another account. Scope Coach
query keys to user ID and cancel/remove the old user's Coach cache as needed;
do not clear unrelated offline storage. Observe explicit session/owner updates
as well as route transitions; a no-op cookie subscription is insufficient.

Use existing `.page`, `.hdr`, `.card`, `Section`, `Row` and `Button` where
they express the content. Utility layout remains allowed. Keep sync severity,
pending counts, safe recovery actions and data-preservation copy visible.

## Related Code Files

- Modify: `src/features/coach/coach-dock.tsx`, `coach-screen.tsx`,
  `coach-conversation.tsx`, `coach-panel-store.ts`.
- Create: `src/features/coach/coach-host.tsx`; one owner for host, route bridge,
  framing CSS and Coach key changes in `src/lib/query/keys.ts`.
- Inspect/modify frame if required: `src/app/(app)/layout.tsx`,
  `src/app/(app)/coach/page.tsx`; preserve server guard and static sibling routes.
- Inspect; modify only for a demonstrated visual mismatch:
  `src/app/~offline/page.tsx`, `src/features/history/unsynced-sessions.tsx`.
- Read/protect: `src/features/coach/coach-proposal-review.tsx`,
  `src/features/offline/app-sync-provider.tsx`, auth/sign-out and session query.
- Tests: `tests/dom/coach-panel.test.tsx`, `coach-screen.test.tsx`,
  `coach-proposal-review.test.tsx`, `history-unsynced.test.tsx`,
  `offline-cold-start.test.tsx`; `e2e/coach-conversation.spec.ts`,
  `workout-recovery.spec.ts`, `offline-workout.spec.ts`.

Consumer inventory at `57c76e8`: `coachKeys` has nine external references, all
in `coach-conversation.tsx` (two queries and seven invalidation/removal calls).
Thread user identity through each; do not change only the list query. The
conversation component has two mounts, in `coach-dock.tsx` and `coach-screen.tsx`.
Their entry points are `(app)/layout.tsx` and `(app)/coach/page.tsx`; DOM harnesses
are `coach-panel.test.tsx` and `coach-screen.test.tsx`. Update these concrete
consumers when introducing the host, then re-run the inventory against the diff.

## Implementation Steps

1. Add a panel → full-screen → panel test with unsent text, selected thread,
   generated proposal and in-flight response. Assert one send and one approval.
2. Implement the single-controller presentation seam; keep the component mounted
   across view switches and clear it on actual identity change.
3. Validate direct `/coach`, refresh, back navigation, AI-disabled and offline
   cases. A reload need only restore server-persisted data; do not promise durable
   unsent drafts or proposals beyond the existing contract.
4. Compare offline fallback and unsynced-history hierarchy; adapt only where
   evidence warrants it. Preserve retry, recovery, count and destructive-action
   behavior; no data operations. Record a keep disposition if already aligned.
5. Run relevant tests and capture open panel, full-screen, minimized pending
   proposal, error, disabled AI, offline and history-with-pending-work states.

## Todo

- [x] Expansion preserves composer, context, pending reply and proposal.
      ([report §2, §5](./reports/phase-03-coach-and-supporting-surfaces.md))
- [x] Exactly one sender/controller and explicit approval path exists.
- [x] Account switch never exposes another user's conversation or resumes its work.
- [x] Direct route and disabled/offline states still explain available actions.
      Rendered captures of those states are deferred to phase 4, which owns every
      capture in this plan; the states themselves are asserted in the DOM suites.
- [x] Supporting surfaces match the existing hierarchy with visible safe recovery.
      Two radius-system defects fixed; everything else recorded as a keep
      ([report §4](./reports/phase-03-coach-and-supporting-surfaces.md)).
- [x] Static offline shells remain static in the production build.
      `pnpm build:next`: `○ /today`, `○ /workout`, `ƒ /coach`.

## Success Criteria

Tests and captures cover host transitions, failure/retry, approval, account
switch and offline states. No new model call or proposal application is caused
by changing views.

## Risk Assessment

Sharing state can create duplicate requests or private-state leakage. Test these
boundaries before polishing. If the fix requires server proposal persistence,
stop and replan that contract rather than adding a migration. Roll back the
presentation change if static shell output or ownership verification regresses.
