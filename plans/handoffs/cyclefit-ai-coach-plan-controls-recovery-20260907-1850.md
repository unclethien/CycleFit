---
handoff-version: 1
generated: 2026-09-07T18:50:00-05:00
generator: ak:handoff@2.0.0
focus: "continue CycleFit AI coach plan controls and workout recovery"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 227abfdf57e415bf9be01d9d1958c1f869f273e4
---

# HANDOFF: CycleFit AI coach plan controls recovery

> Superseded the same evening. The remaining Phase 2 items below — rest-day
> apply, reset with replacement approval, and both interface controls behind
> the queue gate — landed afterwards; see
> `plans/reports/pm-260907-1955-plan-controls-ui.md` and the phase file's
> checkpoints for current state. Guardrails in this note still apply.

## Mission and current status

Focus: "continue CycleFit AI coach plan controls and workout recovery".

Desired outcome: continue the accepted AI Coach and plan-controls work, currently in Phase 2 of `plans/260907-1605-ai-coach-and-plan-controls/`, without losing offline workout data or overstating validation.

Done:

- Foundation coach preferences/provenance were committed earlier as `aee063f` and `227abfd`.
- Read-only reset/rest-day preview, consistent workout snapshots and explicit workout recovery have been implemented in the working tree.
- Recovery now uses original-schedule selection, signed approval and unchanged queued-group retry for retained offline data.
- Documentation and plan notes were partially updated to describe the preview and recovery checkpoints.

Remaining:

- Resolve or accurately record the full-integration training-knowledge failure before claiming a complete green integration gate.
- Finish Phase 2 active apply/replacement workflows and UI for reset/rest-day controls.
- Add journal/final PM updates for the recovery checkpoint if not already done.
- Do not claim complete Phase 2, phone validation, deployment, live model verification or knowledge-base publication.

Urgency: normal, but preserve queued workout data and current uncommitted work carefully.

## Scope and guardrails

Workspace: `/Users/thiennguyen/Documents/GitHub/CycleFit`

In scope:

- Phase 2 plan controls and workout recovery under `plans/260907-1605-ai-coach-and-plan-controls/`.
- Recovery route/UI/service/tests and the offline-sync/data-model docs that own this behavior.
- Focused fixes for the known verification issue if diagnosis proves it is in scope.

Out of scope:

- Deployment, production DB writes, knowledge-base upload, model rescans, OpenWebUI infrastructure changes, phone testing and full AI conversation release unless the user asks.
- Rewriting queued operations, changing historical snapshots to invent metadata or bypassing recovery by converting planned starts to ad-hoc starts.
- Killing the user's existing development server or database container.

Constraints:

- Preserve user changes in the dirty worktree.
- Never commit secrets, `.env.local`, tokens or private service endpoints.
- Keep reset/rest-day apply disabled until recovery, idempotency, concurrency and replacement gates are satisfied.
- User has previously allowed autonomous in-scope continuation, but this handoff invocation is capture-only.

Safety boundaries:

- No destructive git commands.
- No schema/data migration without backup and explicit scope.
- Do not stop processes unless they were started by the current agent and are stale.
- Treat private OpenWebUI endpoint details as `[REDACTED:internal-host]`; an API key exists locally but must not be printed or committed.

## Current state

Branch: `main`

HEAD: `227abfdf57e415bf9be01d9d1958c1f869f273e4`

Working tree: dirty

Changed files:

- `docs/DATA_MODEL.md`
- `docs/OFFLINE_SYNC.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-01-start.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md`
- `plans/260907-1605-ai-coach-and-plan-controls/plan.md`
- `src/features/today/today-sync-badge.tsx`
- `src/features/today/workout-card.tsx`
- `src/features/workouts/failed-operations.tsx`
- `src/features/workouts/start-workout.ts`
- `src/lib/cycles/plan-controls.ts`
- `src/lib/workouts/snapshot.ts`
- `src/server/db/schema/cycle-revisions.ts`
- `src/server/repositories/cycle-revisions.ts`
- `src/server/repositories/cycles.ts`
- `src/server/repositories/exercises.ts`
- `src/server/repositories/profile.ts`
- `src/server/repositories/sessions.ts`
- `src/server/services/previous-performance.ts`
- `src/server/services/workout-prescriptions.ts`
- `src/server/services/workout-snapshot.ts`

Untracked files:

- `plans/handoffs/cyclefit-ai-coach-plan-controls-recovery-20260907-1850.md`
- `plans/journals/2026-09-07-plan-preview-and-snapshot-consistency-checkpoint.md`
- `plans/reports/code-reviewer-260907-plan-previews.md`
- `plans/reports/code-reviewer-260907-workout-recovery.md`
- `plans/reports/pm-260907-plan-previews.md`
- `plans/reports/pm-260907-workout-recovery.md`
- `plans/reports/recovery-design-review.md`
- `plans/reports/tester-260907-1649-plan-control-preview.md`
- `src/app/api/cycles/[cycleId]/changes/`
- `src/app/api/workouts/recovery/`
- `src/domain/planning/rotate-rest-day.ts`
- `src/features/workouts/workout-recovery.tsx`
- `src/lib/workouts/recovery.ts`
- `src/server/services/plan-controls.ts`
- `src/server/services/workout-recovery.ts`
- `src/server/workouts/recovery-token.ts`
- `tests/dom/workout-recovery.test.tsx`
- `tests/integration/plan-control-preview.test.ts`
- `tests/integration/workout-recovery-drain.test.ts`
- `tests/integration/workout-recovery.test.ts`
- `tests/integration/workout-snapshot-consistency.test.ts`
- `tests/unit/rotate-rest-day.test.ts`
- `tests/unit/workout-recovery-contract.test.ts`

Intentional local modifications: yes, based on session context and active plan notes. Verify each file before editing because the tree is shared.

Process state:

- No live subagents remain according to `list_agents`.
- `lsof` shows the user-owned Next server on port `3000` and the Postgres container on `5433`; both were preserved.
- Escalated read-only `ps` showed no current `pnpm`, `vitest` or build process from this task.

## Decisions and rationale

- Decision: keep OpenWebUI as a research/workspace option, not the application runtime dependency. Rationale: accepted plan uses the existing OmniRouter gateway for app conversation. Alternative rejected: wiring the app directly to OpenWebUI now. Reference: `plans/260907-1605-ai-coach-and-plan-controls/plan.md`.
- Decision: recovery is explicit and user-approved, not automatic relabeling. Rationale: late offline starts from another device are unknowable and must not be silently moved onto a replacement or rotated plan. Alternative rejected: infer current IDs/date from today's plan. Reference: `plans/260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md`.
- Decision: preserve first-active baseline semantics for legacy starts. Rationale: draft edits before activation are not active-plan mutations. Alternative rejected: using `revision > 0` alone. Reference: `docs/OFFLINE_SYNC.md`.
- Decision: old immutable snapshots without historical canonical metadata remain unresolved. Rationale: backfilling with today's catalog could change historical exercise meaning. Alternative rejected: retroactive catalog interpretation. Reference: `plans/reports/code-reviewer-260907-workout-recovery.md`.
- Decision: do not mark Phase 2 complete from partial checkpoints. Rationale: reset/rest-swap apply and replacement approval are still pending. Alternative rejected: hand-editing CLI status/frontmatter to imply completion. Reference: `plans/reports/pm-260907-workout-recovery.md`.

## Work performed

- Read `ak-handoff` instructions and its artifact/redaction references.
- Ran required git probes: `git rev-parse --is-inside-work-tree`, `git rev-parse --show-toplevel`, `git rev-parse --abbrev-ref HEAD`, `git rev-parse HEAD`, `git status --short`.
- Read active plan files and reports: `plan.md`, `phase-02-plan-controls.md`, `pm-260907-plan-previews.md`, `pm-260907-workout-recovery.md`, `code-reviewer-260907-workout-recovery.md`, `docs/OFFLINE_SYNC.md`.
- Reconciled processes with `lsof` and escalated read-only `ps`; no owned long-running test/build process was found.
- Added this handoff artifact only.
- Session-captured implementation before this handoff includes preview services/routes/tests, recovery endpoint/service/token/UI/tests, snapshot consistency work, docs and reports. Verify with source before changing.
- 1 redactions applied.

## Verification

| Check                 | Command                                  | Outcome                                                                                                                     | When                       |
| --------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Git repository probe  | `git rev-parse --is-inside-work-tree`    | Passed, inside repo                                                                                                         | 2026-09-07 18:50 CT        |
| Git toplevel          | `git rev-parse --show-toplevel`          | `/Users/thiennguyen/Documents/GitHub/CycleFit`                                                                              | 2026-09-07 18:50 CT        |
| Branch                | `git rev-parse --abbrev-ref HEAD`        | `main`                                                                                                                      | 2026-09-07 18:50 CT        |
| HEAD                  | `git rev-parse HEAD`                     | `227abfdf57e415bf9be01d9d1958c1f869f273e4`                                                                                  | 2026-09-07 18:50 CT        |
| Worktree status       | `git status --short`                     | Dirty, files listed in Current state                                                                                        | 2026-09-07 18:50 CT        |
| Process listeners     | `lsof -nP -iTCP -sTCP:LISTEN ...`        | Project Next on `3000`, Postgres on `5433`; preserved                                                                       | 2026-09-07 18:49 CT        |
| Process snapshot      | `ps -axo pid,ppid,command ...`           | No active project `pnpm`/`vitest`/build process found                                                                       | 2026-09-07 18:49 CT        |
| Full unit/DOM         | Session-captured `pnpm test`             | 133 files / 1,734 tests passed                                                                                              | Captured before compaction |
| New UI/contract tests | Session-captured focused runs            | 16 DOM + 13 contract tests passed                                                                                           | Captured before compaction |
| Broad affected DB     | Session-captured integration run         | 9 files / 236 tests passed                                                                                                  | Captured before compaction |
| Full integration      | Session-captured integration run         | 647 passed / 7 failed, all in `tests/integration/training-knowledge.test.ts` with `Knowledge review cannot be future-dated` | Captured before compaction |
| Production build      | Session-captured webpack + Serwist build | Passed; default Turbopack build was not retested                                                                            | Captured before compaction |

Not run:

- No new tests were run during this handoff because `ak-handoff` is capture-only.
- No default `pnpm build` success is claimed; prior default Turbopack worker-bind `EPERM` remains an environment limitation.
- No browser, phone, live AI, deployment or production database verification was performed.

## Open risks and blockers

- Type: blocker. Owner: next coding agent. Impact: full integration cannot be called green until the seven `training-knowledge` failures are diagnosed and either fixed in scope or explicitly reported as unrelated/environmental.
- Type: risk. Owner: next coding agent. Impact: `plans/reports/pm-260907-workout-recovery.md` still says full integration was pending, so it likely needs a final status update after resolving the integration evidence.
- Type: risk. Owner: next coding agent. Impact: recovery supports only verifiable immutable snapshots with retained metadata; metadata-free historical revisions, deleted/incompatible identities and current completed cycles stay unresolved.
- Type: risk. Owner: next coding agent. Impact: reset/rest-day apply and replacement approval remain unimplemented; the UI must stay gated until those server paths and tests are complete.
- Type: question. Owner: user/product. Impact: later AI Coach personality/name controls are accepted in the plan, but conversation UI is Phase 3 and depends on Phase 2 controls finishing first.

## Exact next actions

1. **First safe step** - verify the Current state section against the repo with `git status --short`, then read `plans/260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md` and `plans/reports/pm-260907-workout-recovery.md`.
2. Diagnose the full-integration failure in `tests/integration/training-knowledge.test.ts`; compare host/DB clock behavior and avoid weakening the future-date trigger.
3. If the failure is a test fixture clock issue, fix the fixture to use DB-safe current time or otherwise align with the trigger, then rerun the focused knowledge suite and full integration.
4. Update `plans/reports/pm-260907-workout-recovery.md`, the active plan notes and a recovery journal with the final truthful verification result.
5. Run formatting/link checks after doc updates, plus `git diff --check`; rerun focused tests for any touched code.
6. Continue Phase 2 by implementing locked reset/rest-day apply and replacement approval only after recovery verification is trustworthy.

## Source pointers

- `AGENTS.md`
- `plans/260907-1605-ai-coach-and-plan-controls/plan.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-01-start.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-02-plan-controls.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-03-coach-conversation.md`
- `plans/260907-1605-ai-coach-and-plan-controls/phase-04-interface-and-acceptance.md`
- `plans/reports/pm-260907-plan-previews.md`
- `plans/reports/code-reviewer-260907-plan-previews.md`
- `plans/reports/pm-260907-workout-recovery.md`
- `plans/reports/code-reviewer-260907-workout-recovery.md`
- `docs/OFFLINE_SYNC.md`
- `docs/DATA_MODEL.md`
- `src/app/api/workouts/recovery/route.ts`
- `src/features/workouts/workout-recovery.tsx`
- `src/features/workouts/failed-operations.tsx`
- `src/server/services/workout-recovery.ts`
- `src/server/workouts/recovery-token.ts`
- `src/server/repositories/sessions.ts`
- `src/server/repositories/cycle-revisions.ts`
- `src/lib/workouts/recovery.ts`
- `tests/dom/workout-recovery.test.tsx`
- `tests/unit/workout-recovery-contract.test.ts`
- `tests/integration/workout-recovery.test.ts`
- `tests/integration/workout-recovery-drain.test.ts`
- `tests/integration/training-knowledge.test.ts`
