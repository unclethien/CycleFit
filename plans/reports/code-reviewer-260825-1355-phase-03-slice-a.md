# Code Review: Phase 3 Slice A — Workout Logger Backend (Offline Sync)

## Scope note — review run terminated early (read this first)

This review was delegated to the `code-review` skill as a background fork, which
in turn spawned five verifier subagents against the eight adversarial targets
and ten acceptance criteria in the brief. Only **one** verifier's result reached
this context before the run stopped (no live children, no report written). The
other four verifiers' verdicts never arrived — they are gone, not merely slow.

Per the coordinator's explicit instruction, this report is compiled **only**
from what is already in this context: the task brief itself, and the single
returned verifier result below. No source files were re-read to backfill this
(the coordinator is about to edit them), and no further subagents were spawned.

**Practical consequence: this is a partial review.** Most of the eight
adversarial targets and most of the ten acceptance criteria have no
independent verification from this pass. Where the coordinator's message
already supplies mutation-proof evidence, that is noted as coordinator-supplied,
not re-verified here. Everything else below is marked NOT CHECKED rather than
guessed at.

### Scope

- Files reviewed: none re-read independently in this compiled pass (see above)
- Review focus: compiling the one surviving verifier finding + honest gap report
- Updated plans: none (advisory only; no files modified)

---

## Findings

### Medium Priority

**1. Possible duplicated column/select list in the previous-performance "ranked" query**

- File: `src/server/services/previous-performance.ts` (exact line not confirmed — see note)
- Status: **REPRODUCED** (partially, by a verifier subagent, empirically)
- What the verifier established: the shipped query builds a `ranked` subquery/CTE
  (almost certainly the `dense_rank()` window-function query from adversarial
  target #7) and then re-lists an apparently duplicated column/select list in
  the outer query. The verifier confirmed **empirically** that a simplified
  outer query — `db.select().from(ranked)` — compiles clean under `tsc` against
  the pinned `drizzle-orm 0.45.2`, meaning the duplication is not structurally
  required by the type system.
- Failure scenario: not established. This is a DRY/maintainability finding as
  reported, not a demonstrated correctness bug — the verifier confirmed the
  _simpler form compiles_, not that the _current form produces wrong results_.
  Do not read this as "previous performance returns wrong data" — that was not
  what was checked.
- Risk if left as-is: two column lists (inner `ranked` select and outer select)
  that must be kept in sync by hand; they can silently drift (e.g., a column
  added to one and not the other) with no compiler error to catch it.
- Gap: exact file:line, and whether the duplication is cosmetic or hides an
  actual mismatch, were not confirmed before the run stopped. I did not re-read
  the file to pin this down, per instruction.

No other findings reached this context with enough detail to report as either
REPRODUCED or INFERRED. I am deliberately not inventing findings for the four
adversarial targets whose verifiers never reported back — that would violate
the REPRODUCED/INFERRED discipline the coordinator asked for.

---

## Adversarial targets — coverage status

1. **Single-transaction ledger** (`ON CONFLICT DO NOTHING` blocking + READ COMMITTED replay semantics) — **NOT CHECKED**. Verifier assigned to this never returned a result.
2. **Ownership scoping** (`addSet`, `upsertCheckin` scoped-read justification; `startSession` cycle/workoutDay/plannedExercise validation) — **NOT INDEPENDENTLY CHECKED** in this pass. Coordinator-supplied mutation evidence (not re-verified here): removing `userId` scoping from applier subqueries and the two session updates turned 8 tests red (one per cross-user case); removing cycle/planned-exercise ownership checks in `startSession` turned 2 tests red. This is real evidence the checks exist and are load-bearing, but does not by itself rule out an untested cross-user path outside those 8+2 cases.
3. **`checkin` upsert null-erasure on conflict** — **NOT CHECKED**.
4. **`flag_pain` overwriting `exercise_logs.notes`** — **NOT CHECKED**.
5. **Numeric handling / Postgres `numeric` overflow via `String(value)`, Zod bounds per column precision** — **NOT CHECKED**.
6. **Snapshot "today" computation (timezone/DST/`daysBetween` UTC-midnight arithmetic)** — **NOT CHECKED**.
7. **Previous performance `dense_rank()` tiebreak / cross-user leak** — **PARTIALLY CHECKED**: only the duplicated-select-list sub-issue above was confirmed. The actual tiebreak correctness (does it ever blend two sessions, pick the wrong one, or leak another user's row) was **NOT CHECKED**.
8. **"Green tests that couldn't execute" pattern (mocked-into-uselessness tests)** — **NOT CHECKED**.

None of the eight targets can be reported CLEAN from this pass — "not checked" is not the same as "checked and clean," and I'm not willing to assert the latter without evidence.

## Acceptance criteria — coverage status

Not independently checked in this pass. Coordinator-supplied mutation-proof evidence (already validated by the coordinator, not re-verified here) covers parts of criteria 2 (partial unique indexes: dropping both → 2 tests red), 3/4 (ledger replay: disabling the replay branch → 4 tests red; a rejected op keeping its ledger row instead of rolling back → 1 test red), 5 (ownership 404s, see adversarial target 2 above), and 6 (startSession active-session/ownership checks, see above). Criteria 1, 7, 8, 9, 10 have no evidence either way from this pass.

## Known accepted gaps (per coordinator — do not re-raise)

- No HTTP-level test of the two route handlers (`/api/workouts/ops`, `/api/workouts/snapshot`) — already identified by a separate audit, coordinator is fixing.
- The `Promise.all` race in the ledger-replay test does not deterministically force lock contention — already identified, coordinator is fixing.
- The two known no-phase-number violations (`src/lib/exercises/list-params.ts:99`, `src/server/db/schema/exercises.ts:34`) — excluded per instruction.
- The 41 pre-existing `prettier --check` failures at HEAD — excluded per instruction.

## Positive Observations

None independently observed in this pass — no source was read directly.

## Recommended Actions

1. Re-run the four missing verifiers (single-transaction ledger interleaving, checkin/flag_pain data-loss questions, numeric overflow bounds, snapshot timezone arithmetic, dense_rank tiebreak correctness, mocked-test pattern audit) once the coordinator's own edits land — this review does not clear those targets, it just failed to reach them.
2. Confirm and fix the previous-performance duplicated select list (`src/server/services/previous-performance.ts`) if the coordinator's edits don't already touch it — cheap to fix, low risk, but currently unverified whether it's cosmetic or a real drift hazard.
3. Treat the ten acceptance criteria as unverified except where the coordinator's own mutation testing already covers them (noted above); re-check the remainder in a follow-up pass.

## Metrics

- Type Coverage: not measured this pass
- Test Coverage: not measured this pass
- Linting Issues: not measured this pass

## Unresolved questions

1. What exactly did the "duplicated select list" verifier see — is the `ranked` CTE's column list literally repeated in the outer select (safe redundancy) or is there a mismatch between the two (real bug)? Needs a direct read of `previous-performance.ts`.
2. Were the four missing verifiers ever dispatched, or did the fork orchestrator crash/stop before spawning them? Worth checking the harness/task history if this recurs — it affects how much to trust "background verifier" reviews going forward.
3. Should this review be re-run in full once the coordinator's current edit pass is done, given ~7 of 8 adversarial targets and most acceptance criteria have zero coverage from this attempt?

---

Status: NEEDS_CONTEXT
Summary: Only 1 of 5 verifier results survived the background run; the report above contains one Medium (unconfirmed-precise) DRY finding on the previous-performance query and an honest gap map — 7 of 8 adversarial targets and most acceptance criteria are unverified, not "clean."
Concerns/Blockers: This review is materially incomplete through no fault of the review logic — the verification infrastructure (background fork + verifier subagents) stopped before returning most results. Recommend re-running the full adversarial check list once the coordinator's in-flight edits settle, especially targets 1 (ledger concurrency), 5 (numeric overflow), and 6 (snapshot timezone), which are the highest blast-radius items and got zero coverage here.
