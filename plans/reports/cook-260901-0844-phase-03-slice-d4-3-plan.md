# Plan: Phase 3 slice D4.3 — `flag_pain` and `substitute_exercise`

Written 2026-09-01 08:44 America/Chicago, on `015453c`. Baseline verified green:
`pnpm verify` exit 0, 48 files, 574 tests, precache 36 URLs, `/workout` still
`○ (Static)`.

Two user decisions taken before planning:

1. **D4.3 is next**, `flag_pain` first so the commits stay separable.
2. **Offline substitution candidates ride in the existing `exerciseNames`
   snapshot key as a capped, ranked list** — not a new key, not online-only.

## Outcome, constraints, non-goals, acceptance

**Outcome.** A user mid-workout with no network can flag pain on an exercise and
swap an exercise for one they can actually perform, and both changes are visible
on the projected screen immediately rather than merely queued.

**Constraints.**

- `src/lib/offline/` is not modified.
- No migration. Both appliers already exist server-side
  (`flagPain` at `src/server/repositories/sessions.ts:532`, `substituteExercise`
  at `:366`), and `exercise_logs.pain_flag` / `.substituted` /
  `.substitution_reason` are already columns.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- **No new snapshot KEY.** Fields added to `snapshotExerciseName` carry
  `.default()`, which §2 makes free; a key would invalidate every cached
  snapshot.
- The client projection mirrors the server applier **exactly**, including its
  treatment of absent optional fields (see §3.2 — this is the one place the
  obvious code is wrong).
- `pnpm verify` green throughout; `pnpm format` before the gate.
- `PRODUCT_SPEC.md` §17: pain blocks progression; never encourage training
  through pain; never diagnose.

**Non-goals.** Progression logic (Phase 4). A substitution picker that searches
the whole 3,240-row catalog offline (§14 forbids a replica). `/history`, session
finish, the bottom nav (D5, D6).

**Acceptance criteria.**

1. Tapping "Flag pain" on an exercise card enqueues `flag_pain` and the card
   immediately shows the flag from the **projected** session, not from component
   state.
2. Flagging pain is reversible in one tap and the projection follows.
3. A queued substitution keeps its exercise log in the same superset block, with
   the same partner label, and `restSecondsFor` / `plannedExerciseFor` still
   resolve the **original** plan row.
4. Substituting to an exercise whose id equals a different plan row's
   `exerciseId` still binds the original row.
5. A substituted exercise renders with its new name and the same controls, with
   no network.
6. `pnpm verify` exit 0; every new behavioural claim mutation-tested.

## 1. What is already true (scouted, not assumed)

| Claim                                                                       | Evidence                                                                                |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Server applies both ops                                                     | `sessions.ts:366` (substitute), `:532` (flagPain)                                       |
| `plannedExerciseId` is never touched by a substitution                      | `sessions.ts:384-392` sets only `exerciseId`, `substituted`, `substitutionReason`       |
| The client projection handles only the four set ops                         | `SET_OPERATION_KINDS` at `active-session.ts:81`, consumed at `:126`                     |
| `painFlag`, `substituted`, `substitutionReason` are already in the snapshot | `snapshot.ts:88-97` on `snapshotExerciseLog`                                            |
| None of the three is rendered anywhere                                      | no hit for `painFlag` / `substituted` under `src/features/`                             |
| `plannedExerciseFor` falls back to `exerciseId`                             | `planned-exercise.ts:29-32` — the silent group-jump risk is real                        |
| Equipment / muscle / movement-pattern filters already exist                 | `hasEquipmentSlug`, `hasMuscleSlug`, `hasMovementPatternSlug` in `exercises.ts:104-147` |
| The user owns 13 equipment rows                                             | `select count(*) from user_equipment`                                                   |

**Why the candidate pool must be capped, with numbers.** The handoff recommended
bounding candidates by "same modality + same laterality". That does not bound
anything:

```
strength | unilateral                    1534
strength | bilateral                     1020
strength | unilateral | Knee Dominant     792
```

1,534 rows in IndexedDB is the replica `PRODUCT_SPEC` §14 and the comment at
`workout-snapshot.ts:248-251` both forbid. A hard per-anchor cap is required, and
category filters alone will not do it.

## 2. Step 1 — `flag_pain` (commit 1)

### 2.1 New module: exercise-log-scoped writes

`set-operations.ts` documents itself as "the four set mutations" and every
function there targets a SET id. Both D4.3 operations target an EXERCISE LOG id.
Create `src/features/workouts/exercise-operations.ts` rather than widening the
set module — the boundary already exists and is the one that keeps entity ids
straight.

```
export async function flagPain(db, { sessionId, exerciseLogId, painFlag, note? })
export async function substituteExercise(db, { sessionId, exerciseLogId, exerciseId, reason? })
```

Same shape as the set writers: one awaited `enqueueOperation`, `newOperationId()`
for the envelope, `sessionQueueGroup(sessionId)`, no draining and no reporting.

### 2.2 Projection

`projectSetOps` becomes a lie the moment it applies a non-set operation. Rename
it **`projectPendingOps`**, extend the kind set, and add the two appliers in the
same single `seq`-ordered pass — not a second pass, so ordering stays global and
a flag set then cleared cannot land out of order.

Call sites to update: `active-session.ts:40`, `tests/unit/rest-timer.test.ts:3`
and `:495`, and the doc reference in `rest-timer.ts:26`.

```
function applyFlagPain(exerciseLogs, op) {
  const log = exerciseLogs.find((l) => l.id === op.entityId);
  if (log === undefined) return;
  const payload = op.payload as OperationOf<"flag_pain">["payload"];
  log.painFlag = payload.painFlag;
  if (payload.note !== undefined) log.notes = payload.note;
}
```

**The `notes` guard is not defensive, it is the server's behaviour.** `flagPain`
writes `...(payload.note === undefined ? {} : { notes: payload.note })`, so an
absent note leaves the column alone. Writing `log.notes = payload.note ?? null`
would erase a note the server would have kept — the projection and the server
would then disagree about the same row, and the disagreement would only surface
after a drain.

The existing copy-before-write at `active-session.ts:135-140` already clones each
log object, so mutating `log` in place is safe. No change needed there.

The UI ships no note input this slice (see §5), but the guard goes in now: the
payload schema admits a note, and a projection that mishandles a payload the
contract allows is wrong whether or not this slice's UI produces one.

### 2.3 UI

On `ExerciseCard`, beside "Add set": a toggle reading `log.painFlag` — the
**projected** value, which is what makes acceptance criterion 1 meaningful.

- `aria-pressed={log.painFlag}`, `data-testid={`pain-${log.id}`}`.
- Unflagged label: "Flag pain". Flagged: the card carries a visible marker.
- Marker copy: **"Pain flagged — this exercise will not be progressed."**
  States the §17 rule, diagnoses nothing, and never suggests continuing.
- Same failure handling as `add`: enqueue, `engine?.refreshState()`,
  `void engine?.triggerDrain()`, and a spoken error if the durable write throws.

## 3. Step 2 — substitution candidates in the snapshot (commit 2)

### 3.1 Snapshot shape

Add one field to `snapshotExerciseName` (`snapshot.ts:159`):

```
substitutionFor: z.array(z.uuid()).default([]),
```

The anchor exercise ids this row is offered as a substitute for. Free under §2's
rule because of the `.default()`: a snapshot cached by an earlier build parses,
reads back `[]` on every row, and simply offers no candidates until the next
online refresh — which is correct, since an older snapshot carries no candidate
rows either.

**Why an explicit list rather than re-deriving candidacy on the device.**
Client-side matching on modality + laterality would merge every anchor's pool:
with a bench press and a squat in the same day, squat variations would be offered
as substitutes for the bench. Adding `movementPattern` and matching on three
fields fixes that case but breaks on an exercise with no rank-1 pattern, where
`null === null` matches every other pattern-less row. The server already knows
which anchor it picked each candidate for; saying so costs one array and removes
the whole class of question.

A row can be both a planned exercise and a candidate for another. Merge on `id`;
never emit it twice.

### 3.2 Server query

In `workout-snapshot.ts`, after `referenced` is built:

```
const anchors = await findExerciseNames([...referenced]);   // already has modality, laterality
const candidates = await findSubstitutionCandidates(userId, anchors);
exerciseNames: mergeCandidates(anchors, candidates)
```

`findSubstitutionCandidates` — two queries, not N+1:

1. The anchors' rank-1 movement pattern ids
   (`exercise_movement_patterns where rank = 1`).
2. One query for every active exercise matching **any** `(modality, laterality,
rank-1 pattern)` triple present among the anchors, **and** requiring either no
   equipment row at all or at least one the user owns — reuse
   `hasEquipmentSlug`'s `exists` shape against `user_equipment`. Project
   `id, name, modality, laterality` plus the triple it matched, ordered by
   `exercises.name`.

Then bucket per anchor in JS and cap:

```
const SUBSTITUTION_CANDIDATES_PER_EXERCISE = 12;
```

Twelve is a picker a thumb can scan, and six exercises in a day yields at most 72
extra rows of four small fields against a 3,240-row catalog — the ratio §14 is
about. Named as a constant with that reasoning beside it.

**Order by name, deterministically.** An unstable ranking would hand back a
different candidate set on every refresh and rewrite the snapshot for no reason.

Exclude the anchor itself. Exclude inactive exercises.

### 3.2.1 Measured, not assumed

The equipment predicate is **"every equipment row this exercise needs is owned"**,
not "at least one is". With a barbell but no rack, an exercise needing both is not
performable, and offering it is exactly the lie the D6 equipment work is also
trying to avoid.

Measured against the live database (13 owned equipment rows):

```
performable exercises                        1350 of 3240 active
worst pre-cap pool  strength/unilateral/Knee Dominant   259   (792 unfiltered)
typical pool        strength/bilateral/*                 38-58
```

Three consequences, all of which simplify the plan:

- **The picker will not be empty** — risk 2's failure mode is disproved. 1,350
  performable exercises is not a near-total filter.
- **No SQL window function.** 259 rows is the worst case reaching Node before the
  cap, which is nothing server-side. Cap in JS and stop there.
- **62 active exercises have no rank-1 movement pattern** (2%). For those anchors
  the pattern narrowing yields nothing, so narrow by **shared primary muscle**
  instead — `hasMuscleSlug` already exists at `exercises.ts:105`. Without that
  branch, 2% of exercises get a control that opens an empty list.

### 3.3 Client read

`src/lib/workouts/substitution.ts`:

```
export function substitutionCandidatesFor(
  exerciseNames: SnapshotExerciseNamePayload[],
  log: Pick<ExerciseLog, "exerciseId">,
): SnapshotExerciseNamePayload[]
```

Rows whose `substitutionFor` includes `log.exerciseId`, excluding the log's own
exercise, already name-ordered by the server. A pure function, unit-tested.

## 4. Step 3 — `applySubstitute` and its three guard tests (commit 3)

**Write the three tests first.** They are the whole reason the projection is
risky, and two of them fail against code that looks correct.

```
function applySubstitute(exerciseLogs, op) {
  const log = exerciseLogs.find((l) => l.id === op.entityId);
  if (log === undefined) return;
  const payload = op.payload as OperationOf<"substitute_exercise">["payload"];
  log.exerciseId = payload.exerciseId;
  log.substituted = true;
  if (payload.reason !== undefined) log.substitutionReason = payload.reason;
}
```

Mutating the existing log object — never re-minting it, never touching
`plannedExerciseId`, `id`, `position` or `setLogs`. Losing the plan link drops
rest to the profile default, drops `targetAssistedLoadKg` so an assisted row
becomes bodyweight, and stops `blocksFor` resolving the group, so the superset
visibly ungroups mid-workout.

**`substitutionReason` needs the same `undefined` guard as `notes`, for the same
reason.** `sessions.ts:389` passes `substitutionReason: payload.reason` straight
to Drizzle, and Drizzle omits an `undefined` value from the `SET` clause — so
server-side an absent reason **leaves the existing reason in place**. Writing
`?? null` on the client would clear it. This is the single most plausible place
for the projection to silently diverge from the server, and it looks right.

### The three tests (risk 2 of the handoff, verbatim in intent)

- **(a) The plan link survives.** A queued substitution keeps its log in the same
  block with the same `partnerLabel`, and `restSecondsFor` / `plannedExerciseFor`
  still resolve the original plan row.
- **(b) The fallback-ordering guard.** Substitute log 1 to an exercise whose id
  equals **plan row 2's** `exerciseId`; assert log 1 still binds row 1. Only this
  test keeps the silent group-jump at `planned-exercise.ts:31` dead — the fallback
  is correct for an added exercise and lethal for a re-minted log.
- **(c) DOM.** A superset stays grouped, labelled, and zero-rest-between-partners
  through a queued substitution.

### Mutations to run

Each must be confirmed RED before the fix and green after:

1. `log.plannedExerciseId = null` inside `applySubstitute` → (a) and (b) fail.
2. Re-mint the log object instead of mutating → (a) and (c) fail.
3. `log.substitutionReason = payload.reason ?? null` → the reason-preservation
   test fails.
4. `log.notes = payload.note ?? null` in `applyFlagPain` → the note-preservation
   test fails.
5. Drop `flag_pain` from the kind set → the projected-flag test fails.
6. Have `substitutionCandidatesFor` match on modality+laterality instead of
   `substitutionFor` → the cross-anchor test fails (bench offered squats).
7. Remove the self-exclusion → the picker offers the exercise being replaced.
8. Remove the cap → a candidate-count test fails.

## 5. Step 4 — the substitution UI (commit 4)

`src/features/workouts/substitute-picker.tsx` — its own file: it owns a filter
input and a selection, which is state `ExerciseCard` has no business holding.

- Opened from a "Substitute" control on the card.
- Lists `substitutionCandidatesFor(...)`; empty state says so plainly rather than
  rendering an empty box.
- An optional single-line reason (`shortNote`, part of the payload contract, and
  the field a Phase 4 progression decision would want to read).
- Choosing one enqueues via `substituteExercise`, then `refreshState()` and
  `triggerDrain()`.
- The card shows a "Substituted" marker and the **new** name — which already
  works, because the candidate row is in `exerciseNames` and
  `workout-screen.tsx:296` resolves the name from `exercisesById` off the
  projected `exerciseId`.

**The invariant that makes this safe:** candidates share the anchor's modality
and laterality, so `setVariantFor` and `sidesFor` return the same answers after
the swap. The set rows do not change shape mid-exercise. This is the whole reason
the restriction was chosen and it belongs in a comment, because widening the
candidate rule later would break the controls under a set someone is performing.

## 6. Verification

- `pnpm verify` after each commit; expect exit 0 and a rising test count from the
  574 baseline.
- `pnpm test:integration` — expect 20 files / 292 tests unchanged. The appliers
  are untouched, so a change here means something leaked.
- Confirm `/workout` is still `○ (Static)` and count precached **routes** (3), not
  URLs — the URL count moves with chunking and is not an invariant.
- Each commit staged with explicit paths, `git diff --cached --name-only`
  checked, and verified in isolation with
  `git stash --keep-index --include-untracked`.
- Mutation-test every behavioural claim (§4).

## 7. Risks

1. **The `undefined`-vs-`null` divergence in both appliers** (§3.2, §4) — the
   obvious code is wrong in a way no type checks and no existing test catches.
   Mitigated by tests 3 and 4 above; it is the reason they exist.
2. ~~**Candidate pool size.**~~ **Measured and closed** (§3.2.1): 1,350 of 3,240
   exercises are performable with the owned equipment, worst pre-cap pool 259.
   The picker will not be empty and no window function is needed. What the
   measurement did surface is the 62 pattern-less exercises, now handled by the
   primary-muscle branch.
3. **`substitutionFor` grows `exerciseNames` on every refresh.** Bounded by the
   cap, but worth checking the actual snapshot byte size once, since this is the
   payload a phone re-downloads.
4. **`plannedExerciseFor`'s fallback stays live.** Test (b) pins the substitution
   case; the fallback itself is still correct for a mid-workout addition and is
   not being removed.
5. **§17 copy.** "This exercise will not be progressed" describes a Phase 4
   behaviour that does not exist yet. It is the spec's rule and the honest thing
   to promise, but if Phase 4 lands differently the copy must follow.
6. **Hardware still untested** (handoff risk 1, unchanged, user-owned). This
   slice adds two more offline write paths that have never run on a phone.

## 8. Sequencing

| Commit | Contents                                                                           | Gate                       |
| ------ | ---------------------------------------------------------------------------------- | -------------------------- |
| 1      | `exercise-operations.ts`, `projectPendingOps` rename, `applyFlagPain`, pain UI     | verify + mutations 4, 5    |
| 2      | `substitutionFor` field, `findSubstitutionCandidates`, `substitutionCandidatesFor` | verify + mutations 6, 7, 8 |
| 3      | the three guard tests, then `applySubstitute`                                      | verify + mutations 1, 2, 3 |
| 4      | `substitute-picker.tsx`, card control                                              | verify, then review gate   |

Commit 1 is independently shippable and depends on nothing in 2-4.
