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
Package 2 has read-only preview, consistent snapshots, late-device recovery,
server-side application of both controls — rest-day rotation and reset with
replacement approval — and the gated Today/Plan controls that call them.
Package 3 has the coach turn, the edit permission layer and the shared apply
path on the server; package 4 has the conversation surface, the proposal review
and the named entry points. Structural edits, the acceptance-matrix browser
journeys and the live smoke test remain. The default-build environment
limitation is recorded in the execution evidence below.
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
  Phone testing remains deferred, not passed. The foundation was committed as
  `aee063f` and `227abfd`; the current preview/recovery checkpoints are uncommitted and no
  deployment is included.

## Phases

| #   | Package                                                              | Status      |
| --- | -------------------------------------------------------------------- | ----------- |
| 1   | [Contracts, profile and persistence](./phase-01-start.md)            | Complete    |
| 2   | [Reset and same-week controls](./phase-02-plan-controls.md)          | In progress |
| 3   | [Coach conversation and proposals](./phase-03-coach-conversation.md) | In progress |
| 4   | [Interface and acceptance](./phase-04-interface-and-acceptance.md)   | In progress |
| 5   | [Coach bubble and panel](./phase-05-coach-bubble-and-panel.md)       | Todo        |

Dependencies: 1 → 2 → 3 → 4 → 5. Phase 5 (decided 2026-09-08) moves the
conversation into a floating panel mounted in the app layout so a proposal survives
navigation; it changes no server contract. Existing logger, preferences, gateway and validation
are prerequisites already present; reverify at execution. Knowledge appraisal,
qualified review, publication and grounding remain separate unfinished Phase 3 gates.
Coach release must not imply those gates passed. Whole-app Phase 4 still owns cycle
reviews; Phase 5 owns review-driven adaptation. Re-estimate after package 1 and
surface any conflict with the unchanged 2026-10-15 dogfood target.

## Acceptance

- [x] Today/Plan expose conversation and old profiles default to Kai/supportive/concise.
- [x] Coach preferences persist; questions are read-only and changes require approval.
- [x] Invalid, stale or unapproved proposals cannot change plans.
- [x] Reset preserves profile/history and a recoverable old plan if replacement fails.
- [x] Skip previews dates, availability conflicts and consecutive workouts; preserves order/identity.
- [x] Concurrent starts, replayed confirmations and late offline operations lose no logged data.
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
Recovery and transport/permission verification remain the principal uncertainties;
reassess when package 2's recovery gate is proven. Its
[preview checkpoint](../reports/pm-260907-plan-previews.md) implements consistent
snapshot reads and read-only previewing without completing the application workflow.
The [recovery checkpoint](../reports/pm-260907-workout-recovery.md) adds original
schedule approval and retained queue draining. Metadata-free historical revisions
and current completed cycles remain unresolved; no full recovery release gate is
claimed. The [rest-day apply](../reports/pm-260907-1857-rest-day-apply.md) and
[reset/replacement](../reports/pm-260907-1940-plan-replacement.md) checkpoints
complete package 2's server workflow, and the
[controls checkpoint](../reports/pm-260907-1955-plan-controls-ui.md) puts both
controls on Today and the active cycle page behind the queue gate. The two
acceptance boxes above are checked on test evidence only — no browser or phone
run. Package 2's simultaneous-edit writer now exists in package 3, so its last
checklist item is closed. Package 3's
[conversation checkpoint](../reports/pm-260907-2110-coach-conversation.md) adds
the coach turn end to end on the server, the deterministic edit permission layer
and the shared apply path for edits. The third acceptance box above is checked on
test evidence only. Package 4's
[interface checkpoint](../reports/pm-260907-2145-coach-interface.md) adds the
coach route, the conversation with its pending/failure/retry and deletion
states, the proposal review that approves through the same recorded-request
path as a manual control, and the named entry points on Today, the plan list and
a saved cycle. The first two acceptance boxes are now checked on test evidence
only — nothing has been opened in a browser or on a phone. The last two boxes
stay open: the acceptance-matrix journeys have not been run in a production
browser, so the AI-disabled, provider-down and offline paths were proven by DOM
and route tests alone. The
[browser-journey checkpoint](../reports/pm-260907-2227-browser-journeys.md)
closes part of that: ten journeys now run against the production standalone
bundle with the AI switch off, the whole browser suite is green at 42 tests, and
the production bundle itself passed `pnpm verify`. The sixth acceptance box is
now checked on that evidence — two tabs apply a move once, a forged apply with
an unrecorded request id is refused, and a workout started on a disconnected
device against a moved plan is recovered into history exactly once. The seventh
box stays open: AI-off and offline have browser evidence, but a provider-down
run in a browser needs a real model call or a new deterministic-gateway boot
seam, so that path is still proven by DOM and route tests only. Four
acceptance-matrix rows are covered end to end, four in part and four not at all;
every gap needs a model turn. Also still open: a proposal is reviewable only in
the session that produced it, an offline cold start shows no coach entry until
the status read answers, structural group/order/frequency edits are
unimplemented, the legacy pre-upgrade queue shape is integration-tested rather
than browser-tested, and no phone run, deployment or authorized live smoke test
has happened.
Progress stays in these files; no external task board, upload or deployment.

<!-- slug: ai-coach-and-plan-controls -->
