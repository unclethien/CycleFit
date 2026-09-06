---
title: "CycleFit Whole-App Implementation"
description: "Full-app plan: self-hosted mobile-first PWA workout tracker with deterministic progression engine and AI-assisted 14-day cycles"
status: in-progress
priority: P1
effort: "11-15w"
tags: [cyclefit, pwa, offline, ai, drizzle, pgvector]
blockedBy: []
created: 2026-08-24
---

# CycleFit Whole-App Implementation

## Overview

Greenfield build of CycleFit per docs/PRODUCT_SPEC.md (authority) and the
accepted decisions in `plans/reports/2026-08-24-build-vs-opengym-decision.md`.
Whole-app planned upfront (user decision), executed phase by phase.
**MVP = Phases 1-5.** Phases 6-7 post-MVP.

Architecture authority: docs/ARCHITECTURE.md, docs/DATA_MODEL.md (all-phase
schema fixed now — additive-only after tables carry real data). Research
evidence: `plans/reports/researcher-260824-1805-foundation-stack.md`,
`plans/reports/researcher-260824-1805-pwa-offline.md`.

## Goals

| #   | Goal                                                                                                                                                                                                                       | Priority      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1   | Log real workouts offline at a no-internet gym on iPhone (installed PWA), zero lost sets, no duplicates on sync                                                                                                            | P1            |
| 2   | Deterministic engine produces a real cycle review + allowed actions from ≥14 days of the user's own logs                                                                                                                   | P1            |
| 3   | AI planner (via external OmniRouter): generates the FIRST cycle from onboarding (Phase 3) and adapts later cycles from reviews (Phase 5); every draft validated + user-approved; app fully functional with ENABLE_AI=false | P1            |
| 4   | ~3,240-exercise Knowledge Base imported from the Excel workbook with provenance + embeddings                                                                                                                               | P1            |
| 5   | Deployable on TrueNAS SCALE via docker compose from a git clone                                                                                                                                                            | P1            |
| 6   | Inspiration Inbox: video/URL → AI analysis → matched candidate → user-approved KB entry → future plans                                                                                                                     | P2 (post-MVP) |

## Phases

| #   | Phase                                                                                                            | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [Phase 1: Foundation (M0)](./phase-01-start.md)                                                                  | **Completed 2026-08-24**                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2   | [Phase 2: Excel Import and Exercise Knowledge Base (M1)](./phase-02-excel-import-and-exercise-knowledge-base.md) | **Completed 2026-08-25**                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 3   | [Phase 3: Workout Logger with Offline Sync (M2)](./phase-03-workout-logger-with-offline-sync.md)                 | In progress — backend, offline client, onboarding + manual planner, logger D1-D5, expired-session recovery, Today aggregate sync state, history convergence, the D6 UI finish pass (equipment presets, settings, bottom navigation, button scales), and the generated first cycle including the real OmniRouter gateway (4b) are complete; rescheduling, physical-device checks, the live smoke of the gateway against the user's own router, and dogfooding remain |
| 4   | [Phase 4: Deterministic Engine and Cycle Review (M3)](./phase-04-deterministic-engine-and-cycle-review.md)       | Partly done — the progression engine shipped 2026-09-05 as Phase 4 of `plans/260903-0934-opengym-look-on-cyclefit/` (`b0d8d53`, `a8769ae`; a port of openGym's progression module); cycle review and allowed actions stay here, pending                                                                                                                                                                                                                             |
| 5   | [Phase 5: AI Planner (M4 — MVP complete)](./phase-05-ai-planner.md)                                              | Pending                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 6   | [Phase 6: Inspiration Inbox (M5)](./phase-06-inspiration-inbox.md)                                               | Pending                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 7   | [Phase 7: Workout Refresh and Enhancements (M6)](./phase-07-workout-refresh-and-enhancements.md)                 | Pending                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Dependencies: strictly sequential 1→2→3→4→5; 6 depends on 2+5; 7 depends on 6.
Real-world gate: Phase 4 review needs ≥14 days of logs — build Phase 4 code
DURING the dogfooding window that starts the moment Phase 3 ships.

## Revision-pass protocol (user decision 2026-08-24)

1. When a phase completes: re-read the **Assumptions** section of every
   later phase file; diff against what actually shipped.
2. Update invalidated assumptions/tasks in later phase files BEFORE starting
   the next phase. Record notable changes in the phase file under
   `## Revision Log`.
3. Completed phase files are immutable records — never retro-edit.
4. **Escape hatch:** if 2 consecutive revision passes rewrite >50% of a future
   phase's tasks, drop Phases 6-7 to outline depth (decision report records
   this pre-approval).

## Contingency (amended 2026-08-24 after red-team + user decision)

User decision: the FIRST cycle is **AI-generated at onboarding** (Phase 3) —
no manual first cycle, no openGym stopgap as the planned path. Trigger: first
dogfoodable workout (AI-generated cycle, offline logging) by **2026-10-15**;
if AI-first-cycle work threatens that date, cut to the deterministic template
first cycle (built anyway as the ENABLE_AI=false fallback) and keep the date.
openGym stopgap remains only as a deep fallback if Phase 3 itself slips badly.
Never let Phase 4 wait on raw material.

## Success Criteria

- [ ] Real workout logged in CycleFit at the gym (airplane-mode verified) — target: by end of Phase 3
- [ ] 0 lost sets, 0 duplicates across first dogfood cycle (op-ledger audit)
- [ ] First deterministic cycle review from ≥14 days of real data, acted on
- [ ] AI plan draft validated, reviewed, transactionally approved; invalid drafts cannot activate; FakeGateway covers all CI paths
- [ ] `pnpm verify` green; e2e suite covers the PRODUCT_SPEC.md §27 journey list (incl. offline cold-start)
- [ ] TrueNAS compose deploy: persistence survives `down` (no `-v`) + `up`
- [ ] Zero breaking migrations to Phase 2-3 tables during Phases 4-5

## Red Team Review

Adversarial review 2026-08-24 (kongming, full doc+plan sweep): conditional GO;
19 defects, all resolved same day. Highlights: offline cold-start client-shell
for /today+logger (was RSC-contradicted), 401-safe drain + discard escape
hatch, 4 schema-ownership holes closed, embeddings-dimension probe moved to
Phase 2, e2e journeys materialized (PRODUCT_SPEC §27), contingency re-derived.
Evidence: task transcript + decision-report amendment.

## Validation Log

### Session 1 — 2026-08-24

Verification: greenfield repo (no code paths to check); external claims
verified live by 2 researchers; workbook verified by direct inspection;
cross-file sweep clean (3 stale refs fixed). Claims checked: cross-doc
consistency full pass. Failed: 0.

Decisions (user, via interview):

1. **Registration**: invite-only after first user → user_invites table,
   admin invite links (Phase 1).
2. **Exposure**: PUBLIC domain (e.g. Cloudflare Tunnel) → rate limiting +
   request-size caps IN MVP (Phase 1); PASSKEY_RP_ID = public domain.
3. **First-cycle draft editing**: inline target edits in Phase 3 (not just
   approve/regenerate); Phase 5 extends the same flow.
4. **Template first cycle**: shape auto-picked by available days
   (2-3 full-body / 4 upper-lower / 5-6 PPL+).

Earlier same-session user re-sequencing (recorded in decision report):
FIRST cycle is AI-generated at onboarding (Phase 3); contingency re-derived
to 2026-10-15 with template-cut (not date-slip) response.

### Whole-Plan Consistency Sweep

Post-propagation grep sweep over plan + docs for superseded terms
(old contingency date, old enum names, manual-first-cycle wording, stale
§-refs, prompt names): clean. `ak plan validate`: OK. Unresolved
contradictions: none.

<!-- slug: cyclefit-whole-app-implementation -->
