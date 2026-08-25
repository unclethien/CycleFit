# Implementation Plan

Canonical plan (index + per-phase task files, statuses, revision protocol):

**`plans/260824-1805-cyclefit-whole-app-implementation/plan.md`**

## Summary

| Phase | Milestone                            | Scope                                                                                                                                           | Status             |
| ----- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1     | M0 Foundation                        | Next.js + Drizzle/pgvector + passkeys + PWA shell + Docker/TrueNAS + AiGateway/FakeGateway                                                      | Pending            |
| 2     | M1 Exercise KB                       | Excel import (~3,240 exercises) + library + embeddings/search                                                                                   | Pending            |
| 3     | M2 Logger + Offline + AI first cycle | AI-generated first cycle at onboarding (template fallback), Today, all-modality logger, timers, IndexedDB op-queue, history — dogfooding starts | Pending            |
| 4     | M3 Engine                            | Progression strategies, stalls/deloads, PRs/e1RM, cycle review, allowed actions, deterministic next-cycle draft                                 | Pending            |
| 5     | M4 AI Adaptation                     | Review-driven drafts (allowed actions), plan diff, full review UI — **MVP complete**                                                            | Pending            |
| 6     | M5 Inspiration Inbox                 | Media pipeline, AI analysis, candidate matching, approval                                                                                       | Pending (post-MVP) |
| 7     | M6 Refresh + Enhancements            | Novelty refresh, push, importers, analytics                                                                                                     | Pending (post-MVP) |

Sequential 1→5; 6 needs 2+5; 7 needs 6. Phase 4 code is built during Phase 3's
14-day dogfood window (calendar-gated review data).

## Governance

- Whole-app planned upfront, phased execution, milestone-boundary revision
  passes over later phases' Assumptions sections (protocol in plan.md).
- Decision history: `plans/reports/2026-08-24-build-vs-opengym-decision.md`.
- Contingency: first dogfoodable workout (AI-generated cycle + offline
  logging) by 2026-10-15, else cut to the deterministic template first cycle;
  openGym remains deep fallback only.
- Design authorities: PRODUCT_SPEC, ARCHITECTURE, DATA_MODEL, plus per-domain
  docs in this directory. Plans reference docs; docs never duplicate plans.
