# Workout-frequency implementation checkpoint

## Context and outcome

Continuation of [step D](./workout-planner-knowledge.md#d-frequency-and-structured-prescriptions).
User authorized implementation after confirming OmniRouter remains the planner.
First delivery slice: distinguish available weekdays from requested workouts per
week in onboarding/settings, persistence, planner input, fallback and validation.
Structured prescriptions remain subsequent work, not completed by this slice.

Constraints: existing 2–7 contract; count cannot exceed distinct available days;
nullable preference with legacy selected-day-count resolution; future drafts
only; preserve active cycles/history/queued operations; no initial AI loads;
no unreviewed knowledge injection or new physiological defaults.

## Current implementation evidence

The worktree now contains the additive schedule contract, persisted preference,
shared form controls, count-aware deterministic date selection, versioned planner
instructions and generation/approval gates. The evergreen rationale and owner
links are in [Data Model](../../docs/DATA_MODEL.md)
and [AI Safety](../../docs/AI_SAFETY.md).
The additive artifact is [migration 0012](../../drizzle/0012_workout-frequency.sql);
its presence does not establish application to any database.

Local verification and review are complete; see the
[verification report](./reports/test-260906-1437-workout-frequency.md) for final
tests, build limitation and private backup locations. The additive migration was
applied to verified local development/test databases after backup. No production
rollout or whole-phase completion is claimed.

## Execution checklist

- [x] Trace existing profile, settings, planner and approval-time schedule gates
- [x] Read installed framework guides before code changes
- [x] Review additive input/persistence design, especially omitted fields from
      old clients and approval of legacy drafts; do not silently reset preferences
- [x] Add nullable frequency column and migration artifact; database execution is a separate verification step
- [x] Add shared count/availability validation and explicit planner allowlist field
- [x] Add onboarding/settings controls with clear future-draft-only explanation
- [x] Select the requested number of eligible dates deterministically before
      choosing the existing template rotation; do not trim a prebuilt six-day split
- [x] Version prompt; add weekly-count gates in both seven-day cycle blocks;
      reject unsupported generation rather than silently accepting fewer workouts
- [x] Verify old profiles, old clients, old drafts and active cycles explicitly
- [x] Test normalized availability, count bounds, schedule counts, fallback,
      prompt privacy, form behavior, persistence and approval-time preference changes
- [x] Run focused tests then shared-contract regressions, lint, typecheck and build
- [x] Review changes, update owning docs and record actual verification results

Back up and verify the exact target before running migrations or
database-changing tests; record the target and results in the verification
report. Do not assume a local development database is disposable or copy
personal data into repository artifacts.

## Resolved guide access and compatibility decision

The user approved a narrow context-filter exception. Hook inspection identified
the project override as `.claude/.ckignore` (the initially suspected global
`.codex/.ckignore` does not exist). Installed Next.js forms and server/client
component guides were read before implementation. Other dependency/build paths
remain excluded. No long-running process was started during this work.

Reviewed design: omitted fields from old clients preserve stored values. Both
profile writers lock the profile row before merging schedule fields; incompatible
partial updates are refused, not clamped. Explicit counts require exact weekly
counts in generation and approval. New generation also resolves null/omitted
frequency to the available-day count before AI, fallback and validation; it
cannot store an underscheduled or all-rest replacement for the default.
Null/omitted legacy profiles retain the old
approval gate (availability only), avoiding rejection of legacy drafts that used
fewer available days; deterministic fallback still uses every available day.
Active cycles and workout history are not modified. Human knowledge-review gates
remain separate. The frequency slice is locally verified; structured prescriptions
and grounding remain pending.

## Whole-plan mapping

All seven phase files were swept for current acceptance/status ownership.
This slice maps to Phase 3 step 4c and its combined requested-frequency,
structured-prescription, grounded-generation and compatibility criterion.
That criterion and step D remain unchecked because frequency alone cannot
complete them. Phases 4–7 gain no completed work from this slice; completed
Phase 1/2 records and deferred phone/dogfood gates were not reopened.

Existing status discrepancy reported to the controller: Phase 2 frontmatter
says `in-progress`, while its criteria and the parent table say completed.
No phase-wide checkbox command was used; it would overstate completion.
