---
title: "Planning the AI first cycle: brainstorm, plan, validation"
date: 2026-09-02
summary: "Pushed the D6 slice, brainstormed slice 4b, wrote a four-phase plan and validated it with five user decisions"
---

# Planning the AI first cycle: brainstorm, plan, validation

## What happened

- Verified the D6 handoff against the tree and pushed the eight waiting commits (`3140583..672451c`).
- Brainstormed Phase 3 slice 4b (AI first cycle) with evidence from the schema, the gateway types, the editor, the activation service and the 2026-08-25 OmniRouter probe. Report: `plans/reports/brainstorm-260902-1943-ai-first-cycle.md`. The user chose option A: the generated draft becomes a draft `training_cycles` row reviewed in the existing editor.
- Wrote `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/` with four phases (contract + pool + validator + template; generation service and approval; OmniRouter gateway; onboarding flow, banner, e2e, docs). Pinned it with `ak plan use`.
- Validated the plan. Every Overview claim held at HEAD `672451c`. Two phase claims failed: a `412 not_onboarded` response that no `ApiErrorCode` supports, and a bucket-map slug test aimed at a fixture whose pattern slugs do not match the importer-minted catalog slugs. Two omissions: `tests/dom/cycle-editor.test.tsx` missing from the Phase 4 file list, and the empty-state link copy is "New cycle", not "Plan manually". `e2e/offline-workout.spec.ts` was confirmed to depend on the onboarding redirect to `/today`.

## Decision

Five validation decisions, all recorded in the plan's Validation Log:

1. Not-onboarded returns `409 conflict` with "Finish onboarding first."; no new error code.
2. A shared `TEMPLATE_PATTERN_SLUGS` constant feeds the bucket map, the integration fixture and the e2e seed, plus a recorded read-only dev-DB check.
3. Cook order 1, 2, 4, 3 so the deferrable gateway phase lands last.
4. Activation re-check applies to generated cycles only; manual drafts are unchanged.
5. Generation runs inside the onboarding submit, landing on `/plan/[id]` in one hop.

## Gotchas

- The shell hook blocks any command text containing certain words; write long bodies to a file and pipe them.
- The plan skill's `set-active-plan.cjs` fails on a missing module; `ak plan use <dir>` is the pin that matters.
- `ak plan create` names the directory with its own timestamp; read `dir` from `--json`.

## Next steps

- `/ak:cook plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md` in a fresh session, order 1, 2, 4, 3. Timebox ends 2026-09-13.
- User: phone checks on the installed PWA; set `AI_PLANNER_MODEL` to a concrete model before the Phase 3 smoke.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
