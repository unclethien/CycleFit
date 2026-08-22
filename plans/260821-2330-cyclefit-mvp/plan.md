---
title: "CycleFit MVP — self-hosted adaptive workout planner"
description: "Seven-phase build of a self-hosted, mobile-first 14-day-cycle workout planner with deterministic progression and a validated AI planner."
status: pending
priority: P1
effort: 104h
branch: main
tags: [feature, frontend, backend, database, api, auth, infra, critical]
blockedBy: []
blocks: []
created: 2026-08-21
---

# CycleFit MVP

Executable phase breakdown. **Decision record lives in [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md)** —
contract (§1), workbook profiling (§2), decisions D1–D12 (§3), slice exits (§4).
This file does not duplicate that rationale. Phase files cite decisions by id.

> **North star:** log a real workout from a phone, at the gym, by end of Phase 2.
> Docs in `docs/` are stubbed in Phase 0 and grown per phase — never a prerequisite for running code.

## Phases

| # | Phase | Effort | Status | Progress | Depends on |
|---|---|---|---|---|---|
| 0 | [Keel — infra, auth, gateway, Docker](phase-00-keel.md) | 8h | pending | 0/9 | — |
| 1 | [Exercise knowledge base + write seam](phase-01-exercise-kb.md) | 16h | pending | 0/10 | 0 |
| 2 | [Manual workout system](phase-02-manual-workout.md) | 24h | pending | 0/12 | 1 |
| 3 | [Review + deterministic progression](phase-03-review-progression.md) | 16h | pending | 0/9 | 2 |
| 4 | [AI planner](phase-04-ai-planner.md) | 12h | pending | 0/8 | 3 |
| 5 | [Inspiration Inbox](phase-05-inspiration.md) | 20h | pending | 0/11 | 1, 4 |
| 6 | [Exercise refresh](phase-06-exercise-refresh.md) | 8h | pending | 0/6 | 3, 5 |

Phase 5 needs Phase 1 (taxonomy + matching ladder) and Phase 4 (gateway + validated AI output).
Phase 6 needs Phase 3 (progression) and Phase 5 (approved inspiration exercises).

## Global gate — every phase

Ends with the app running, migrated, and `pnpm verify` green (lint + typecheck + build + unit).
No phase may leave the repo unbuildable. No phase may weaken a test to pass.

## Acceptance criteria (brief §79)

App builds; migrations + pgvector work; first-user setup + onboarding work; Excel import works and is
idempotent; Exercise Library works with server-side filter/page/sort; TanStack Table used for
data-heavy exercise views only; TanStack Query holds interactive workout state with safe optimistic
rollback; manual 14-day plans, Today screen, logging, partial-session resume, history all work; cycle
reviews + deterministic progression work; OmniRouter integration works and `FakeGateway` works in
tests; AI drafts + validation + approval work; inspiration submission, candidates, matching, and
participation in future plans work; pain rules enforced; history preserved; Dockerfile + Compose work;
TrueNAS deployment and backup/restore documented; OmniRouter stays external; tests pass; production
build passes; no secrets committed.

## Verification commands

```bash
pnpm verify            # lint + typecheck + build + unit — the per-phase gate
pnpm test:integration  # template-DB harness against pgvector container (D8)
pnpm test:e2e          # 15 mandated flows, ~6 journey specs, FakeGateway (D8)
pnpm db:migrate        # generated migrations incl. vector + pg_trgm (D7)
pnpm import:exercises "Functional+Fitness+Exercise+Database+(version+2.9).xlsx"
docker compose config && docker compose build && docker compose up -d && docker compose ps
```

## Open questions

None. Both prior questions resolved with evidence — see `docs/IMPLEMENTATION_PLAN.md` D12 and D5.

- `Trapezius` vs `Upper Trapezius` → kept **distinct**, 3 terms across 2 dimensions (D12). Decided
  from the workbook's own slot usage, not a default. Implemented in Phase 1 step 1.
- Log corrections → immutability trigger **scoped to finished sessions** (D5), because a blanket
  trigger contradicted brief §22's required edit/remove mutations. Implemented in Phase 2 step 3.
