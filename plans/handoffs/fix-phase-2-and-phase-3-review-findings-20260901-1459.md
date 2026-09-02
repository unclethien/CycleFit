---
handoff-version: 1
generated: 2026-09-01T19:59:41Z
generator: ak:handoff@2.0.0
focus: "validate, then implement the Phase 2 and Phase 3 review-fix plan"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a
---

# HANDOFF: validate and implement the Phase 2 and Phase 3 review fixes

## Mission and current status

Focus: "validate, then implement the Phase 2 and Phase 3 review-fix plan".

Done:

- Phase 1 review findings were fixed and verified in the working tree; its plan
  is marked completed, but changes are intentionally uncommitted.
- Phase 2 and Phase 3 through D5 were reviewed in parallel.
- A six-phase remediation plan was created, red-teamed, corrected from NO-GO to
  GO, format-validated, reindexed, and pinned as the worktree's current plan.
- An 18-row finding-to-test matrix captures every accepted review finding.

Remaining:

- Run plan validation to settle the active-cycle start policy.
- Execute remediation Phases 1-6; no implementation from this plan has started.
- Preserve deferred AI-first-cycle, reschedule, D6, TrueNAS, and device-smoke scope.

Urgency: P1. The remediation blocks the whole-app plan from advancing to Phase 4.

## Scope and guardrails

Workspace: `/Users/thiennguyen/Documents/GitHub/CycleFit`.

In scope: accepted Phase 2/3 correctness, integrity, offline recovery, history,
embedding/import, migration, data-repair, and regression-test findings recorded
in the active plan.

Out of scope: new features, AI first cycle, rescheduling, Phase 3 D6 polish,
TrueNAS deployment, physical-device testing, commits, pushes, and publication.

Constraints:

- Preserve all intentional Phase 1 changes; reconcile overlapping env/Compose/docs hunks.
- Keep all ten public workout operation kinds.
- Schema changes are additive; back up before every schema or data change.
- Follow KISS/DRY and existing local patterns; do not weaken tests.

Safety boundaries: no destructive database action without verified backup and
explicit plan step; no secrets or user/passkey data in logs, plans, or handoffs.

## Current state

Branch: `main`.

HEAD: `54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a`.

Remote relation: local `main` is one commit ahead of `origin/main` (`0 1`).

Working tree: dirty by design.

Changed files:

- Phase 1 fixes: `Dockerfile`, `README.md`, `docker-compose.yml`, deployment/PWA/
  backup docs, PWA e2e, package scripts, import/restore scripts, service worker,
  env validation, and associated unit tests.
- Parent plan: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
  now records this remediation as a blocker.
- Pre-existing Phase 3 plan/report edits remain in the working tree.

Untracked files:

- `plans/260901-1356-fix-phase-1-review-findings/`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/`
- `plans/journals/2026-09-01-plan-phase-2-and-phase-3-review-fixes.md`
- `scripts/build-image.sh`
- `tests/unit/node-cli-env-contract.test.ts`
- `tests/unit/restore-script-contract.test.ts`

Intentional local modifications: yes.

Active plan status: pending, 6 phases, 51 unchecked tasks, 0% complete.

Runtime: no app/test server remains. OrbStack PostgreSQL is listening on port
5433; do not stop it unless the user asks or the executing session started it.

Plan-store note: `ak plan reindex --apply` and `ak plan use` succeeded with
permission outside the workspace sandbox. A normal-sandbox `ak plan resolve`
could not read the index under `~/.agentkit`; direct-path `ak plan status` works.

## Decisions and rationale

| Decision                                    | Rationale                                                 | Alternative rejected           | Reference             |
| ------------------------------------------- | --------------------------------------------------------- | ------------------------------ | --------------------- |
| Lock session/cycle before child validation  | Prevent finish/edit and activation/edit races             | Status predicate alone         | Active plan Phase 2   |
| Keep operation kinds                        | Preserve durable old queued rows and ledger contract      | New pair/reschedule operations | Active plan overview  |
| Stage history migration                     | Old writers cannot satisfy immediate `NOT NULL` snapshots | Schema-first constraint        | Phase 4/6 + red team  |
| Stage source uniqueness writer-first        | Old select/insert maps index races incorrectly            | Index-first migration          | Phase 5/6 + red team  |
| Bodyweight from queued check-in then cache  | Works offline without repetitive set input                | Per-set bodyweight prompt      | Active plan Phase 4   |
| Disable embeddings during full regeneration | Avoid mixed old/new semantic corpus                       | Incremental live repair        | Active plan Phase 5/6 |

## Work performed

- Ran Phase 2/3 code and edge-case reviews; no application files changed.
- Backed up isolated test databases before test activity.
- Ran unit/DOM, integration, and full Playwright suites successfully.
- Ran `ak plan create`, added six phases, completed mandatory stub read pass,
  and filled the canonical Markdown plan files.
- Planner delegate produced no usable content and was stopped; controller wrote
  the plan from two completed design briefs.
- Initial red team returned NO-GO for two unsafe rollout sequences and missing
  traceability; plan was corrected and follow-up returned GO.
- `ak plan validate` passed; `ak plan reindex --apply` recognized the plan; `ak
plan use` pinned it for this worktree.
- Created the automatic planning journal.

0 redactions applied.

## Verification

| Check         | Command                                                                             | Outcome                    | When       |
| ------------- | ----------------------------------------------------------------------------------- | -------------------------- | ---------- |
| Unit/DOM      | `pnpm test`                                                                         | 58 files, 688 tests passed | 2026-09-01 |
| Integration   | `pnpm test:integration`                                                             | 21 files, 320 tests passed | 2026-09-01 |
| Browser e2e   | `pnpm test:e2e`                                                                     | 30 tests passed            | 2026-09-01 |
| Plan format   | `ak plan validate plans/260901-1443-fix-phase-2-and-phase-3-review-findings --json` | valid                      | 2026-09-01 |
| Plan index    | `ak plan reindex --apply --json`                                                    | recognized, 6 phases       | 2026-09-01 |
| Red team      | plan review + follow-up                                                             | NO-GO corrected to GO      | 2026-09-01 |
| Markdown diff | `git diff --check`                                                                  | passed                     | 2026-09-01 |

Not run:

- Interactive plan validation interview: deferred to the successor because one
  product-policy question remains.
- Remediation tests/code/migrations/backfill: implementation has not started.
- Deployment and device smoke: explicitly out of scope.

## Open risks and blockers

- Type: question. Owner: user. Impact: decide whether planned workouts can start
  only from the active cycle or also from a completed/stale cycle.
- Type: risk. Owner: implementer. Impact: Phase 5 overlaps intentional Phase 1
  changes in env/Compose/deployment docs; preserve both intents at hunk level.
- Type: risk. Owner: implementer/operator. Impact: source-deduplication migration
  depends on live FK inventory; embedding regeneration depends on served-model identity.
- Type: blocker. Owner: implementer. Impact: the parent whole-app plan must not
  advance to Phase 4 until all 18 traceability rows and Phase 6 gates pass.
- Type: environment. Owner: runtime. Impact: `ak plan resolve` may require read
  access to `~/.agentkit`; use the absolute plan path if sandboxed.

## Exact next actions

1. **First safe step** — read the active `plan.md`, every phase file, and
   `reports/accepted-review-findings.md`; verify this Current state against
   `git status --short` and `git rev-parse HEAD` before acting.
2. Run `/ak:plan validate /Users/thiennguyen/Documents/GitHub/CycleFit/plans/260901-1443-fix-phase-2-and-phase-3-review-findings`
   and settle the active-cycle start policy.
3. Start Phase 1 only: record worktree ownership, create/verify fresh DB backups,
   inventory user-source references, and probe served-model identity safely.
4. Run the baseline tests before implementation; preserve the current green counts.
5. Execute Phases 2-5 in dependency order, then Phase 6 migrations, full
   embedding regeneration, verification, and parent-plan reconciliation.
6. Do not mark completion until every row in the 18-finding matrix has named proof.

## Source pointers

- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/plan.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-01-start.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-02-enforce-server-write-invariants.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-03-repair-offline-recovery-and-sync-ui.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-04-preserve-workout-and-history-semantics.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-05-harden-exercise-knowledge-base.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/phase-06-regenerate-data-and-verify.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/reports/accepted-review-findings.md`
- `plans/260901-1443-fix-phase-2-and-phase-3-review-findings/reports/red-team-review.md`
- `plans/260901-1356-fix-phase-1-review-findings/plan.md`
- `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
- `plans/handoffs/phase-03-d5-next-smoke-deferred-20260901-1059.md`
- `docs/PRODUCT_SPEC.md`, `docs/DATA_MODEL.md`, `docs/OFFLINE_SYNC.md`,
  `docs/EXERCISE_IMPORT.md`
- Primary owners: `src/server/repositories/sessions.ts`,
  `src/lib/offline/sync-engine.ts`, `scripts/backfill-embeddings.ts`,
  `src/server/ai/embeddings.ts`
