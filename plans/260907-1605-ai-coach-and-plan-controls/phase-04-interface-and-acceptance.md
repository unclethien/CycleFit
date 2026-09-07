---
title: "Phase 4: Interface, acceptance and rollout"
status: pending
---

# Phase 4: Interface, acceptance and rollout

## Context

Depends on packages 1–3. Estimate: 1–3 days. Complete the user-facing workflow,
then verify regressions. This package is not whole-app Phase 4's cycle-review work.

Foundation carry-in: package 1 adds saved coach name/personality/length controls
to Settings with an explicit upcoming-AI-chat disclosure. Reuse those controls;
cross-screen name propagation, coach entry points and conversation/plan-control
journeys remain unimplemented and their acceptance evidence remains unchecked.

## Interface contract

- Today: visible **Ask Kai** entry, context-aware current workout questions; on an
  eligible workout day, **Take rest today**. Use the configured name everywhere.
- Plan list/detail: visible coach entry for existing manual/generated cycles, not
  only the first-cycle empty state. **Reset plan** explains eligibility and preservation.
- Profile: coach name, four personality choices, concise/detailed responses; save,
  reload and cross-screen updates follow existing preferences patterns.
- Coach: AI disclosure, owned message history, clear pending/error/retry states,
  thread deletion confirmation, useful workout question starters and preserved input
  on failure. Keyboard navigation and accessible live status without stealing focus.
- Proposals: before/after diff, reasons/warnings, explicit approve/reject. Distinguish
  server-computed suggestions from exact values confirmed in the user's form. Render
  affected exercises, groups and set targets, not only a generic “plan changed.”
- Reset: confirmation → replacement planning → draft review → approve. Clearly say
  the old plan stays available until replacement approval; cancel returns to it.
- Skip preview: today's rest, moved dates, one-off unavailable dates and consecutive
  workouts. No “make up” guilt language. When no eligible rest exists, explain why.
- Offline: controls/conversation disabled with explanation; workout logging continues.
  Sync conflicts provide a visible retained-data recovery action, not a dismiss-only error.
- No extra bottom-nav slot, voice interface, push notifications or avatar system.

## Source owners and proposed files

Existing: `src/features/cycles/{cycle-list,cycle-editor,generated-draft-banner,day-card}.tsx`,
`src/features/settings/preferences-screen.tsx`,
`src/features/navigation/bottom-nav.tsx`,
`src/features/today/`, `src/features/workouts/use-workout-snapshot.ts`,
`src/app/(app)/plan/[cycleId]/page.tsx`.

Proposed: `src/app/(app)/coach/page.tsx`, `src/features/coach/`,
`src/features/cycles/plan-change-preview.tsx` and focused DOM/e2e tests.
Reuse existing dialog, form, loading and error components.
Before writing Next.js code, read relevant installed guides in `node_modules/next/dist/docs/`.

## Execution

1. Build profile settings and shared named-coach entry; wire Today/Plan.
2. Add conversation route/history/errors and validated proposal review.
3. Add guarded reset/skip confirmations and sync-conflict recovery UI.
4. Check small/large layouts, keyboard focus, labels and double-click behavior.
5. Run narrow tests first, then shared regression suite below. Use production-mode
   browser verification for offline/PWA behavior; do not substitute dev mode.
6. Update smallest owning docs after implementation: `docs/PRODUCT_SPEC.md`,
   `docs/AI_ARCHITECTURE.md`, `docs/AI_SAFETY.md`, `docs/DATA_MODEL.md`
   and existing offline/setup documentation where actual contracts changed.
   Do not duplicate generated schemas or claim unpublished knowledge is live.
7. Update parent Phase 3 and whole-app Phases 4–5 assumptions from what shipped.
   Keep phone, real-gym and qualified-review gates unchecked until real evidence exists.

## Acceptance matrix

| Journey                                   | Required evidence                                                |
| ----------------------------------------- | ---------------------------------------------------------------- |
| Existing manual plan → Ask Kai → question | Visible entry; owned plan context; no writes                     |
| Change personality/name                   | Saved and consistent across screens; no safety change            |
| No workout history                        | Honest no-history answer; no invented load/progression           |
| Ask to change future plan                 | Validated diff; reject leaves state unchanged; approval atomic   |
| Started workout → reset/affected edit     | UI explains block; forged API request also rejected              |
| Reset → provider failure/cancel           | Old plan remains usable; no lost preferences/history             |
| Skip → nearest same-week rest             | Exact rotation/order, unchanged cycle dates, snapshot refresh    |
| Skip → no rest/unavailable day            | Explanation or explicit date exception, never silent move        |
| Two tabs/devices and stale proposal       | Deterministic conflict/replay handling; no double mutation       |
| Late offline start/sets after plan change | Retained data; owner-confirmed recovery against old prescription |
| AI off/provider down/offline              | Honest state; deterministic/manual planning and logging survive  |
| Delete thread                             | Content removed; necessary plan audit/history retained           |

## Validation checklist

- [ ] Focused domain, DOM, route and DB integration tests pass.
- [ ] Existing preferences, first-cycle generation/activation, structured prescriptions
      and offline queue/snapshot regression tests stay green.
- [ ] Typecheck, lint, changed-file formatting, repository verify and production build pass.
- [ ] Desktop production browser journeys cover the acceptance matrix, including offline reconnect.
- [ ] Security/data-integrity review covers proposal authority, locks and retained late logs.
- [ ] Pre-upgrade offline start after a rest swap reaches recovery; recovery never duplicates the moved workout.
- [ ] Empty-history requests explain why no numeric increase is offered; valid deterministic options remain selectable.
- [ ] Cancel/deleted thread cannot receive late replies or proposals; chat timeout does not shorten plan generation.
- [ ] Authorized live smoke uses synthetic input and records actual model/latency/errors.
- [ ] Phone/passkey/airplane-mode real-device checks remain visibly deferred.
- [ ] Parent plan updated with evidence; knowledge publication not falsely marked complete.

## Rollout and rollback

Back up before migrations; deploy additive schema before enabling writers. Keep new
entry points/endpoints disabled until recovery and concurrency tests pass. Reuse an
existing capability switch if one fits; otherwise one narrowly scoped coach/controls
rollout switch is sufficient. AI-off must not disable deterministic controls.

On failure, disable affected new entry points/endpoints, retain original cycles and
change audit, keep late-log recovery reachable, and leave existing logger available.
Record command/PID/port for any test server; reuse existing listeners and stop only
processes started by this task. No production deployment is authorized by this plan-only turn.

## Remaining release prerequisites

Plan readiness re-review passed; implementation still must prove late-device
recovery and all acceptance tests. Real phone/gym testing remains deferred under
the parent. Qualified policy review/publication belongs to the separate knowledge
slice, not this feature's completion claim.
