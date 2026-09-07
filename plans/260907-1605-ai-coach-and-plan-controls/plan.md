---
title: "AI Coach and plan controls — Phase 3 continuation"
description: "Kai conversation and profile personality, safe plan restart, and same-week rest-day rotation"
status: in-progress
priority: P1
effort: "10–16 engineering days, provisional after safety review"
tags: [cyclefit, coach, planning, phase-3]
created: 2026-09-07
---

# AI Coach and plan controls

## Outcome

Execution slice within [whole-app Phase 3](../260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md).
User accepted the outcome on 2026-09-07; package 1's foundation checks are complete.
Packages 2–4 remain planned. The default-build environment limitation is recorded
in the execution evidence below.
The four packages below do not replace whole-app Phases 1–7.

- Ask **Kai**, a friendly AI workout coach, from Today and Plan, including existing manual plans.
- Customize coach name, personality and response length in Profile.
- Reset an untouched cycle and restart planning without losing preferences or history.
- Take rest today by bringing the nearest future rest day in the same plan week forward, preserving workout order.

## Accepted boundaries

- Coach is explicitly AI: practical, encouraging, never guilt-driven. Tone does not change safety.
- Existing OmniRouter gateway handles conversation. Open WebUI stays a research workspace;
  no model rescan, uploads, infrastructure changes or new runtime dependency.
- Suggestions are proposals: preview → explicit approval → server validation.
  No direct AI mutations, autonomous progression, diagnosis or general-purpose chatbot.
- Reset requires no known started workout in the cycle. Skip cannot move started workouts,
  drop a session, silently cross a plan week or override availability.
- Online-only controls preserve offline logging. Unknown starts on another disconnected
  device require explicit reconciliation; see package 2, not an impossible global guarantee.
- Preserve 14-day cycles, 2–7 weekly frequency, prescriptions and AI-disabled use.
  Phone testing remains deferred, not passed. No commit or deployment is included
  in the current foundation delivery.

## Phases

| #   | Package                                                              | Status  |
| --- | -------------------------------------------------------------------- | ------- |
| 1   | [Contracts, profile and persistence](./phase-01-start.md)            | Pending |
| 2   | [Reset and same-week controls](./phase-02-plan-controls.md)          | Pending |
| 3   | [Coach conversation and proposals](./phase-03-coach-conversation.md) | Pending |
| 4   | [Interface and acceptance](./phase-04-interface-and-acceptance.md)   | Pending |

Dependencies: 1 → 2 → 3 → 4. Existing logger, preferences, gateway and validation
are prerequisites already present; reverify at execution. Knowledge appraisal,
qualified review, publication and grounding remain separate unfinished Phase 3 gates.
Coach release must not imply those gates passed. Whole-app Phase 4 still owns cycle
reviews; Phase 5 owns review-driven adaptation. Re-estimate after package 1 and
surface any conflict with the unchanged 2026-10-15 dogfood target.

## Acceptance

- [ ] Today/Plan expose conversation and old profiles default to Kai/supportive/concise.
- [ ] Coach preferences persist; questions are read-only and changes require approval.
- [ ] Invalid, stale or unapproved proposals cannot change plans.
- [ ] Reset preserves profile/history and a recoverable old plan if replacement fails.
- [ ] Skip previews dates, availability conflicts and consecutive workouts; preserves order/identity.
- [ ] Concurrent starts, replayed confirmations and late offline operations lose no logged data.
- [ ] AI-disabled/offline/error paths and regression suites pass; no device verification claims.

## Review and handoff

The [readiness review](../reports/code-reviewer-260907-1624-coach-plan-readiness.md)
found three contract gaps. User accepted the corrections: explicit legacy offline
provenance/recovery, server-computed numeric edit permissions, and enforced chat
budgets/cancellation. All four packages now include those contracts and test requirements.
The independent [re-review](../reports/code-reviewer-260907-1637-coach-plan-recheck.md)
reports READY at plan level; whole-plan consistency found no blocking contradiction.
Package 1 now implements profile controls, persistence and original-plan provenance;
its execution evidence is recorded in [phase 1](./phase-01-start.md) and the
[foundation closeout report](../reports/pm-260907-coach-foundation.md).
The remaining packages are provisionally **8–13 engineering days**: controls/recovery
3–4, conversation/permissions 4–6, interface/acceptance 1–3. This is a scope estimate,
not a productivity forecast or promise of the unchanged 2026-10-15 dogfood target.
Recovery, consistent snapshot reads and transport/permission verification remain
the principal uncertainties; reassess when package 2's recovery gate is proven.
Progress stays in these files; no external task board, upload or deployment.

<!-- slug: ai-coach-and-plan-controls -->
