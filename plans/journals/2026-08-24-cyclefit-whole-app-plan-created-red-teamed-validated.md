---
title: "CycleFit whole-app plan created, red-teamed, validated"
date: 2026-08-24
summary: "Full 7-phase plan + 15 architecture docs from brainstorm contract; kongming red-team fixed 19 defects; validation interview settled 4 decisions (invites, public domain, inline draft edits, template-by-days)"
---

# CycleFit whole-app plan created, red-teamed, validated

## What happened

Planned entire CycleFit app upfront (user decision) from the accepted brainstorm
contract (build-from-scratch vs openGym, PWA-not-native, MVP incl. offline sync

- AI planner). Produced:

* 15 docs in docs/: PRODUCT_SPEC (master-spec distillation), DATA_MODEL
  (all-phase schema, additive-only policy), ARCHITECTURE, PROGRESSION_ENGINE,
  OFFLINE_SYNC, PWA, FRONTEND_DATA_ARCHITECTURE, AI_ARCHITECTURE, AI_SAFETY,
  INSPIRATION_PIPELINE, EXERCISE_IMPORT (workbook verified: header row 16,
  ~3,240 rows, hyperlink-relationship URLs), DATA_SOURCES (found real license:
  personal-use, Strength to Overcome — workbook stays untracked),
  TRUENAS_DEPLOYMENT, BACKUP_RESTORE, IMPLEMENTATION_PLAN.
* Plan: plans/260824-1805-cyclefit-whole-app-implementation/ — plan.md + 7
  phase files (M0 foundation → M1 KB import → M2 logger+offline+AI first cycle
  → M3 engine → M4 AI adaptation = MVP → M5 inspiration → M6 refresh), each
  with Assumptions + Revision Log per milestone-revision protocol.
* 2 researchers verified Aug-2026 stack (Next 16.3, Drizzle 0.45/never-push
  HNSW bug, pgvector 0.8.6-pg17, simplewebauthn v13, Serwist 9.5, Dexie,
  uuidv7, SheetJS-from-CDN).

## Red team (kongming): conditional GO, 19 defects, all fixed

Critical: (1) /today as RSC contradicted offline cold-start — now client-shell

- Dexie-snapshot-first, SW-precached; (2) contingency date 2026-09-14
  unreachable by plan's own math. Also: 401-parked queue → reauth-required
  handling; 4 schema-ownership holes; embeddings vector(N) needs live probe
  before Phase 2 migration (HNSW 2000-dim cap); e2e journeys materialized as
  PRODUCT_SPEC §27; decision-enum vocab unified.

## Decisions (user)

- FIRST cycle is AI-generated at onboarding (pulled into Phase 3; template
  fallback by available days; inline target edits in the review screen).
- Contingency re-derived: dogfoodable by 2026-10-15 else cut to template
  first cycle; openGym = deep fallback only.
- Registration invite-only after first user (user_invites table).
- PUBLIC domain deployment → rate limiting + body caps IN MVP (Phase 1).

## Next steps

/ak:cook plans/260824-1805-cyclefit-whole-app-implementation/plan.md (Phase 1),
ideally after /clear for fresh context. Revision pass over later phases at
every milestone boundary.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
