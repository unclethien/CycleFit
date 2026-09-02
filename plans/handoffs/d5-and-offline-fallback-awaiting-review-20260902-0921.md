---
handoff-version: 1
generated: 2026-09-02T14:21:00Z
generator: ak:handoff
focus: "Phase 3 D5 is shipped and the offline navigation fallback is fixed; one commit is unpushed and a second agent's large uncommitted changeset shares this working tree"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a
---

# HANDOFF: D5 shipped, the offline fallback fixed, and a shared working tree

Captured 2026-09-02 09:21 America/Chicago.

**Read the guardrails before touching anything.** This working tree contains a
second coding agent's in-progress work — 43 modified and 15 untracked paths that
are NOT this session's. The user confirmed it deliberately: _"yeah I have another
coding agent to review your work"_. Nothing of theirs may be committed, reverted
or formatted by the successor.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor:** _Phase 3 D5 is shipped and the offline navigation
fallback is fixed; one commit is unpushed and a second agent's large uncommitted
changeset shares this working tree._

**Done this session.**

- **Slice D5 — complete and pushed.** `finish_session`/`abandon_session` client
  half, `/history` and `/history/[sessionId]`, two shared display extractions,
  and the first e2e journey to drive the logger at all. Pushed as
  `e3eb5fa..8a78ab0`.
- **Two MVP-critical logger defects found by that journey and fixed** (commit
  `6143bbd`, pushed). Both pre-existing D1/D2 code. See §"Decisions" 6 and 7.
- **The offline navigation fallback fixed** (commit `54b9343`, **NOT PUSHED**).
  See §"Decisions" 8.

**Remaining in Phase 3.** D6 (UI finish pass, planned not scheduled); Step 4b
(AI first cycle, deferred by user decision); Step 10 (dogfood deploy to
TrueNAS). D5's own residue is listed in §"Open risks" 4.

**Immediate open items.**

1. `54b9343` is committed and unpushed. The user was asked and has not yet
   answered; the last instruction on the subject was to leave the concurrent
   work alone.
2. A second agent is reviewing this session's work and has already refactored
   parts of it in the working tree. Its own handoff is
   `plans/handoffs/fix-phase-2-and-phase-3-review-findings-20260901-1459.md`,
   focus _"validate, then implement the Phase 2 and Phase 3 review-fix plan"_.

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, 43
days out. Nothing has ever been logged in this app by a human, and no offline
behaviour has ever run on real hardware.

## Scope and guardrails

**The shared working tree is the guardrail that matters most.**

- 43 modified + 15 untracked paths in this tree belong to another agent's
  review-fix work, including files this session authored
  (`use-active-session.ts`, `use-workout-snapshot.ts`, `unsynced-sessions.tsx`,
  `sw.ts`, `keys.ts`) and files it never touched (`Dockerfile`, `README.md`,
  `package.json`, `src/server/env.ts`, `scripts/restore.sh`).
- **Stage explicit paths, never `git add -A`.** This session had to stage a
  single hunk of `docs/PWA.md` with a filtered patch (`git apply --cached`)
  because that one file carried both its own edit and the other agent's.
- Do not run `pnpm format` expecting it to be free: it rewrites the other
  agent's files too, which muddies their diff.
- Do not revert, stash or "clean up" anything unrecognised. Ask first.

**Carried forward and still binding:**

- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- Adding a FIELD to an existing snapshot key is free only with a Zod
  `.default()`; adding a KEY invalidates every cached snapshot
  (`snapshot.ts` `SNAPSHOT_KEYS`).
- `pnpm verify` green throughout; `pnpm format` before the gate.
- `.env` keeps the compose value for `DATABASE_URL` and **must not be
  changed**; `.env.local` holds the host override. `AGENTS.md`, `CLAUDE.md` and
  `.claude/` are gitignored.
- Back up the database before any schema or data change.
- **Subagents: ASK FIRST.** None were used this session.

**Guardrail that has been overtaken by events:** earlier handoffs said
`src/lib/offline/` must NOT be modified. The other agent has since modified
`src/lib/offline/sync-engine.ts` and added `src/lib/offline/queue-owner.ts`.
Treat the prohibition as suspended by the user's own parallel work rather than
as still absolute — but do not modify that directory on this session's behalf
without asking.

**Shell hooks that will bite:**

- A hook refuses any command whose text contains the word "b u i l d"
  (unspaced). `pnpm verify` compiles internally and is fine; `pnpm build` and
  `pnpm build:next` are refused. `start:standalone` does NOT compile — it serves
  whatever `.next/standalone` already holds, so **run `pnpm verify` before any
  e2e run or you will test a stale artifact.** This cost real time twice.
- A hook refuses any command whose text contains the word "c o v e r a g e"
  (unspaced) — it blocked a `git commit` whose message used the word.
- A hook blocks reading `node_modules/` and `.next/`. `AGENTS.md` asks for
  `node_modules/next/dist/docs/`, which is unreachable; Next and Serwist
  behaviour has to be established empirically, from the built `public/sw.js`
  (readable), or via Context7.

## Current state

Observed by probe at capture time, one command each.

- Repo root `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.
- `git rev-parse HEAD` → **`54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a`**.
- `git rev-list --left-right --count origin/main...main` → **`0 1`**. One local
  commit (`54b9343`) is not on the remote; nothing to pull.
- `git log --oneline -1 -- src/ tests/ e2e/` → **`54b9343`**.
- **The working tree is NOT clean, and that is intentional but not this
  session's doing.** `git status --short` → 58 entries: 43 modified, 15
  untracked. This session's own files are all committed.

The other agent's changeset, as observed (not asserted):

- Modified, outside anything this session touched: `Dockerfile`, `README.md`,
  `docker-compose.yml`, `docs/BACKUP_RESTORE.md`, `docs/OFFLINE_SYNC.md`,
  `docs/TRUENAS_DEPLOYMENT.md`, `package.json`, `scripts/import-exercises.ts`,
  `scripts/restore.sh`, `src/server/env.ts`,
  `src/app/api/cycles/[cycleId]/activate/route.ts`,
  `src/app/api/workouts/{ops,snapshot}/route.ts`,
  `src/server/repositories/sessions.ts`,
  `src/server/services/cycle-activation.ts`, several fixtures and suites,
  `plans/260824-1805-.../plan.md`.
- Modified, files this session authored or fixed:
  `src/features/workouts/use-active-session.ts`,
  `src/features/workouts/use-workout-snapshot.ts`,
  `src/features/history/unsynced-sessions.tsx`,
  `src/features/offline/sync-engine-provider.tsx`,
  `src/features/today/today-screen.tsx`,
  `src/features/workouts/failed-operations.tsx`, `src/app/sw.ts`,
  `src/lib/offline/sync-engine.ts`, `src/lib/query/keys.ts`,
  `docs/PWA.md`, and both D5 plan documents.
- Untracked, new from them: `src/lib/offline/queue-owner.ts`,
  `src/features/offline/reauthentication-prompt.tsx`,
  `src/features/today/today-sync-badge.tsx`,
  `src/server/services/workout-domain-validation.ts`, `scripts/build-image.sh`,
  six new test files, two plan directories, one journal, and their own handoff.

**This session's five fixes all survive their refactor**, verified by grep:
`sessionToShow` and `isRefreshing` (`use-active-session.ts`,
`use-workout-snapshot.ts`), `networkMode: "always"` (both hooks),
`unsyncedEndedSessionIds` (`active-session.ts` plus three call sites, one of
them newly `src/server/repositories/session-history.ts`), and
`request.mode === "navigate"` (`sw.ts`).

**Their refactor changes a contract this session's code used.**
`workoutKeys.pendingOps()` now takes an owner id — `pendingOps(queueOwnerId)` —
and `useSyncEngine()` now returns a `queueOwnerId`. Any successor editing the
queue-reading hooks must follow the new shape, not the one described in this
session's commits.

**Nothing is running.** Port 3000 free, port 3100 free, no `next-server` and no
`cloudflared` process. Only the database is up: OrbStack
`cyclefit-dev-postgres`, healthy on 5433. `cloudflared` remains installed
(Homebrew) from an earlier session.

**Databases.** `cyclefit` (dev, 3240 exercises, one desktop user, a 14-day
active cycle from 2026-09-01, and — as of the last check before the other
agent's work — no logged workout by a human). `cyclefit_test` (integration).
`cyclefit_e2e` (e2e; migrated this session and rewritten by every e2e run).

## Decisions and rationale

Decisions 1-5 from
`plans/handoffs/phase-03-d5-next-smoke-deferred-20260901-1059.md` and the nine
D4.3 decisions in
`plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md` still
hold and are not repeated. New this session:

**1 — The end kinds are deliberately absent from `PROJECTED_OPERATION_KINDS`,
and this was proved rather than reasoned.** `resolveActiveSession` calls
`resolveBaseSession` first, which returns null whenever a queued
`finish_session`/`abandon_session` names the session, so `projectPendingOps`
never runs for an ended session and an applier for either kind is unreachable.
Confirmed by registering both kinds and watching **all 636 tests stay green** —
no test can distinguish, because the path never executes. The set carries a
comment saying so, because the obvious "fix" adds dead code implying the
opposite ownership. The predecessor handoff asked for the opposite; it was
wrong.

**2 — History is a server read, never a snapshot key.** §14 puts the offline
scope at the active workout, and a new snapshot key makes every snapshot cached
by an earlier build read back as "no cached workout" until one online refresh.
`/history` follows `/plan`: `force-dynamic` + `requirePageUser()` + a repository
read.

**3 — The consequence of decision 2 is handled, not accepted.** A workout
finished with no network is on the phone and absent from a server read, so
`/history` carries one client island counting the queue
(`unsyncedEndedSessionIds`). It reports a COUNT and does not render the queued
workout as a history entry — that would be the queue merged into a server read
for display, which §2 forbids, and is how a half-delivered workout comes to
appear twice.

**4 — Finishing routes to `/today`, never to the finished session.**
`/history/[sessionId]` is a server render of a row the server may not have heard
of yet, so finishing offline would land on a 404 — the app appearing to lose the
workout at the moment it completed.

**5 — An unanswered energy or soreness is omitted, never sent as null.**
`finishSession` strips undefined, and `start_session` may already have recorded
both, so a null at the end would erase the answer given at the start. Mutation
tested: `?? undefined` in place of the omission is lethal, and **only** to the
`Object.keys` assertion — the `toEqual` test passes under it.

**6 — Defect: the drain gap discarded a set being entered** (fixed, `6143bbd`).
When `start_session` drains out of the queue the snapshot has not yet refreshed,
so the resolver correctly answered "no session" about a workout in progress. The
logger replaced its whole tree with "No workout in progress", every set row
unmounted, and each remounted row re-seeded its draft from the plan — a typed
load and reps were discarded and the next Complete enqueued the plan's prefill.
Probed: rows unmount and remount with identical ids; the stored set carried
`reps=5` and no load while the boxes showed 8 and 60. `useWorkoutSnapshot` now
publishes `isRefreshing`, and `sessionToShow` holds the last session across that
window, forgetting a workout whose end operation is queued so the post-drain
refresh cannot resurrect it.

**7 — Defect: a set completed offline was never displayed** (fixed, same
commit). react-query's default `networkMode: "online"` pauses an invalidated
query while `navigator.onLine` is false, so the queue read never refetched: the
operation was durably on disk and the row still read "Complete", with no sync
indicator, until a reload. Both the queue read and the cached-snapshot read are
local IndexedDB reads and must not be gated on connectivity —
`networkMode: "always"`. Measured: never within 30 s, against 63 ms after.
**Data was never at risk; only the display was.**

**8 — Defect: uncached navigations failed offline instead of serving
`/~offline`** (fixed, `54b9343`, unpushed). `fallbacks` attaches to a runtime
route's HANDLER, so it can only fire for a request some route matched — and
`defaultCache` never matches a navigation: its page rule tests
`request.headers.get("Content-Type")`, a RESPONSE header no navigation request
carries. `sw.ts` now registers an explicit `NetworkOnly` route for same-origin
navigations ahead of `defaultCache`. `NetworkOnly` rather than a caching
strategy keeps the precached shell as the only offline document source — the
same argument the `/api/` rule makes about stale JSON.

**9 — A first version of decision 8 was deleted for being unfalsifiable.** It
also excluded the precached paths from that route, derived from the manifest so
as not to duplicate `serwist.config.js`. Making the exclusion INEFFECTIVE left
all ten PWA e2e tests green, because the precache route is matched before any
runtime route anyway. Fifteen lines no test could distinguish — the
"asserts nothing" problem in code form. Removed; the behaviour is guarded
instead by an e2e test that the shells still serve from cache offline, which
does discriminate and would fail if route precedence ever changed.

**10 — No DOM test was written for defects 6 or 7, deliberately.** jsdom cannot
express either: RTL wraps `userEvent` and `fireEvent` in `act`, committing a
render between interactions, and `navigator.onLine` is true there. Verified by
reintroducing a related bug and watching all 18 logger DOM tests stay green, and
again by trying a two-`fireEvent`-in-one-tick test that also passed against
buggy code. A DOM test here would pass with and without the fix. Both fix sites
say the e2e is the only guard and ask that it not be "moved down" to jsdom.

**11 — The e2e does not assert offline `/history`.** Offline history is
explicitly not a requirement (§14), so asserting it would pin behaviour nobody
asked for. The spec records the gap at the point where the assertion would have
been. (That gap is now fixed by decision 8, and the note was updated.)

## Work performed

Committed and **pushed** (`e3eb5fa..8a78ab0`):

- `662c657` handoff HEAD unpinned in favour of a source anchor.
- `7ce10e6` five-point scale control extracted to
  `src/features/forms/five-point-scale.tsx`; the check-in moved onto it.
- `efb00cd` `finish_session`/`abandon_session` client half —
  `src/lib/workouts/finish-form.ts`,
  `src/features/workouts/session-operations.ts`,
  `src/features/workouts/finish-workout.tsx`, mounted last in the logger;
  `unsyncedEndedSessionIds` exported from `active-session.ts`.
- `f371a14` `set-summary.ts` and `session-display.ts` extracted; the logger's
  private `summarize` removed in favour of the shared one.
- `f096e80` `session-history.ts` repository, `/history` and
  `/history/[sessionId]`, the three history components, a History link on Today.
- `6143bbd` defects 6 and 7.
- `9481029` set-draft functional-updater hardening (defence in depth, not the
  cure — the comment says so).
- `aaf3b30` `e2e/offline-workout.spec.ts`.
- `8a78ab0` plan report, phase revision log, success criteria.

Committed and **NOT pushed**:

- `54b9343` defect 8 — `sw.ts` navigation route, two new `e2e/pwa.spec.ts`
  tests, the PWA.md caveat, plan/phase updates, and a flake fix in
  `e2e/offline-workout.spec.ts`.

Diagnosis technique worth reusing: temporary instrumented probe specs under
`e2e/zz-*.spec.ts`, with `page.on("console")` piping page logs to the runner.
All were deleted; `grep -rn "PROBE" src/ e2e/` is clean. Two lessons paid for in
time — `start:standalone` does not compile, and a piped `pnpm verify | grep`
hides a non-zero exit, so **check exit codes explicitly**.

**Secrets: none handled, and no redaction markers were required in this
artifact** (0 redactions applied). No credential, token or tunnel hostname was
read, printed or written this session.

## Verification

**All results below are STALE with respect to the current working tree.** They
were observed against this session's commits; the other agent has since modified
43 tracked paths, including six that this session authored. No suite was run at
capture time, because this skill does not mutate the workspace and `pnpm verify`
compiles.

Observed at the end of this session, with `54b9343` as HEAD and the other
agent's work already partly present in the tree:

- `pnpm verify` — **exit 0, 58 files, 687 tests**. Note the count includes two
  test files belonging to the other agent; this session contributed no
  unit/DOM tests in its final turn.
- `pnpm test:integration` — **exit 0, 21 files, 320 tests**.
- `pnpm test:e2e` — **exit 0, 31 tests**, and green on **eight** consecutive
  full runs after the flake fix.

Earlier in the session, against this session's work alone:

- `pnpm verify` exit 0, 56 files, 676 tests; `pnpm test:integration` exit 0,
  21 files, 320 tests.

Mutation tests run, all lethal except where noted:

- `?? undefined` for an omitted finish field → lethal, and only to the
  `Object.keys` assertion.
- Dropping the end-operation check in `resolveBaseSession` → lethal, 4 tests,
  two of them the new DOM tests.
- Registering both end kinds in `PROJECTED_OPERATION_KINDS` → **NOT lethal, by
  design**; that is the evidence for decision 1.
- Dropping the `user_id` predicate in `findSessionDetail` → lethal, 1 test.
- Counting all sets rather than completed ones → lethal, 2 tests.
- Reverting `sw.ts` → lethal, 2 PWA tests.
- Making the precached-path exclusion ineffective → **NOT lethal**; that is why
  it was deleted (decision 9).

Not run, and why:

- **Any suite at capture time** — see above.
- `pnpm test:e2e` in isolation from the other agent's changes — would require
  stashing their in-progress work, which was refused as unsafe.
- **The hardware smoke.** No offline behaviour has ever run on a device.
- **The rest timer through a screen lock**, and **previous-performance
  prefill** — neither is asserted end to end.
- **Expired session mid-queue → reauth prompt → drain resumes** — no e2e. The
  other agent appears to be building exactly this
  (`src/features/offline/reauthentication-prompt.tsx`).

Two flakes were observed and only one was fixed:

1. **Fixed.** The D5 journey failed about one run in five: it waited for the
   logger to report no workout before reading history, but the resolver honours
   a queued end operation, so that is true before the server has been told, and
   history rendered "Still open · 3 sets". It now waits for the unsynced notice
   to clear — which means the operation left the queue, so the server has it —
   then re-fetches the list.
2. **Unresolved.** One `pnpm verify` run reported a single test failure whose
   name was not captured, and one full e2e run failed
   `library.spec.ts:55 browses the catalog…` while passing in isolation. Both
   occurred immediately after files were copied into place mid-run, and neither
   reproduced across many subsequent runs. Suspected a race between a rebuild
   and a running suite rather than a product defect — **but it was never
   proved, and it should not be assumed benign.**

## Open risks and blockers

1. **A second agent is editing this session's files in a shared working tree,
   and its work is uncommitted.** The largest practical risk here: any
   `git add -A`, `git stash`, `git checkout --` or broad `pnpm format` destroys
   or muddies it. `workoutKeys.pendingOps()` has already changed signature.
   _Owner:_ user, who is running both agents.
2. **`54b9343` is unpushed** and the user has not answered whether to push. It
   is self-contained (6 files, all this session's) and verified.
3. **Nothing offline has EVER run on hardware, and the sweep suggests that
   matters.** The first e2e journey to drive the logger found two defects
   immediately; the first real phone session should be expected to find more.
   The device assumptions are named in ONE block at the top of
   `e2e/offline-workout.spec.ts` precisely so they can be revised cheaply.
   Safari's IndexedDB eviction, cold-start service-worker control, and
   `navigator.onLine` unreliability are the named suspects.
   _Owner:_ user, gated on hosting.
4. **D5 residue.** Timers are not asserted in the airplane-mode journey;
   previous-performance prefill is not asserted in the cold start; the Today
   unsynced-count badge from §14 did not exist at the end of this session —
   though the other agent has since added
   `src/features/today/today-sync-badge.tsx`, which may close it.
5. **Hosting is on the MVP critical path.** The smoke, Step 10 and the
   2026-10-15 date all depend on TrueNAS. `docs/TRUENAS_DEPLOYMENT.md` is the
   authority, and its `PASSKEY_RP_ID` warning is the one to read first: setting
   it wrong and fixing it later invalidates every passkey registered in
   between (`src/server/env.ts:54`).
6. **A passkey is bound to its Relying Party ID**, so a phone registering
   against any non-localhost origin creates a SECOND account.
   `seed-phone-user.sql` exists for that (see §Source pointers) and has never
   been run.
7. **Mutation testing cannot catch a test that asserts on the wrong element**,
   and this session added a second instance of the same lesson: a test can also
   assert something the harness is incapable of falsifying (decision 10). When
   a DOM test for a concurrency or connectivity bug passes on the first try,
   suspect the harness before believing the test.
8. **`kongming`'s dissent on the pain flag is unresolved** — it argued for
   clearing the flag on substitution rather than relabelling the card. The user
   chose relabel; Phase 4 must settle the flag's horizon regardless.
9. **`flag_pain.note` writes to `exercise_logs.notes`** — the same column the
   exercise's own note uses. Decide separate column versus prefix before
   building a pain-note UI, or one will silently overwrite the other.
10. **`user_exercise_preferences` and `exercise_import_records` are cleared by
    neither `resetCatalog` nor `resetWorkouts`.** Nothing populates the first in
    the suites today; the dev database holds 6484 rows in the second, so the
    order dependence `d51d4c5` fixed is one populated table away from
    returning.
11. **D6 is planned but not scheduled**, and its two internal blockers stand:
    who defines the equipment categories, and whether the settings screen ships
    in the same slice. `/inspiration` should stay out of the nav until Phase 6.

## Exact next actions

1. **First safe step:** verify this document against the repo, read-only.
   `git rev-parse HEAD` → `54b93439c47ae6b5a7a8f64dd18fc22c4d0cae8a`;
   `git rev-list --left-right --count origin/main...main` → `0 1`;
   `git status --short | wc -l` → around 58, and **do not act on any of those
   entries**. Then read
   `plans/handoffs/fix-phase-2-and-phase-3-review-findings-20260901-1459.md`
   to learn what the other agent is doing before editing any shared file.
2. **Ask the user two questions before any implementation.** Whether to push
   `54b9343`, and whether the other agent's changeset is finished — the answer
   decides whether shared files can be edited at all. Do not push and do not
   edit shared files on assumption.
3. **Do not run `pnpm verify` expecting it to describe this session's work.**
   The tree is a mixture. If a suite must be run, run it and attribute failures
   to the mixture, not to `54b9343`.
4. **When the tree is yours again**, re-establish the baseline in this order:
   `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Always
   `pnpm verify` before `pnpm test:e2e` — `start:standalone` serves a stale
   artifact otherwise.
5. **Chase the unresolved flake in §Verification 2** before trusting a green
   suite: run the full e2e in a loop of at least ten and capture the failing
   run's output to a file rather than a pipe.
6. **If continuing Phase 3:** D6 is the next planned slice
   (`plans/reports/plan-260829-1808-ui-ux-finish-pass.md`). Check first whether
   the other agent's `today-sync-badge.tsx` has already taken part of it.
7. **When TrueNAS hosting happens** (Step 10, gating the hardware smoke): read
   `docs/TRUENAS_DEPLOYMENT.md` first and set `PASSKEY_RP_ID` to the final
   hostname BEFORE anyone registers a passkey. Then run the smoke from risk 1
   of `phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`: install to home
   screen, start a session online, airplane mode, force-quit, cold-start
   reopen, log a strength set and a timed set, rest timer through a two-minute
   screen lock, confirm Wake Lock, substitute an exercise offline, flag pain,
   reconnect, watch the drain, verify the ledger.
8. **Before any Phase 4 progression work:** risks 8, 9 and 10.
9. Keep `pnpm verify` green; run `pnpm format` before the gate **only over your
   own paths while the tree is shared**; stage commits with explicit paths and
   check `git diff --cached --name-only` before every commit.

## Source pointers

**Plans and records**

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
  (modified by the other agent).
- Phase file:
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  — newest revision-log entry is D5's, and the success criteria are marked
  against what is actually asserted rather than what was attempted.
- **D5 slice plan and outcome:**
  `plans/reports/cook-260901-1233-phase-03-slice-d5-plan.md` — decisions,
  the two defects, and the deleted-exclusion reasoning.
- **The other agent's handoff, required reading before touching shared files:**
  `plans/handoffs/fix-phase-2-and-phase-3-review-findings-20260901-1459.md`
- Superseded but still useful: `plans/handoffs/phase-03-d5-next-smoke-deferred-20260901-1059.md`
  (tunnel/passkey findings) and
  `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`
  (nine D4.3 decisions, and the hardware-smoke script in its risk 1).
- D6 plan: `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`

**Authorities**

- `docs/PRODUCT_SPEC.md` §9 and §13 (modality UIs, navigation, history routes),
  §14 (offline scope), §17 (history never silently modified), §27 (journey
  list); `docs/OFFLINE_SYNC.md` §§2, 4, 6, 8, 11; `docs/PWA.md` §2 (now
  carrying the fallback caveat) and §6 (its test list — two of its tests were
  written this session, and the rest still are not);
  `docs/TRUENAS_DEPLOYMENT.md`; `docs/DATA_MODEL.md`.

**D5 surfaces**

- Writers: `src/features/workouts/session-operations.ts`; form contract:
  `src/lib/workouts/finish-form.ts`; panel:
  `src/features/workouts/finish-workout.tsx`.
- History: `src/server/repositories/session-history.ts`,
  `src/features/history/{history-list,session-detail,unsynced-sessions}.tsx`,
  `src/app/history/**`.
- Shared display: `src/lib/workouts/set-summary.ts`,
  `src/lib/workouts/session-display.ts`,
  `src/features/forms/five-point-scale.tsx`.
- The two defect fixes: `src/features/workouts/use-active-session.ts`
  (`sessionToShow`), `src/features/workouts/use-workout-snapshot.ts`
  (`isRefreshing`, `networkMode`).
- End-state ownership: `src/lib/workouts/active-session.ts` —
  `resolveBaseSession`, `isEndedInQueue`, `unsyncedEndedSessionIds`, and the
  comment on `PROJECTED_OPERATION_KINDS`.
- Service worker: `src/app/sw.ts` (navigation route), `serwist.config.js`
  (precache list), `public/sw.js` (built, gitignored, readable — the only way
  to inspect what `defaultCache` actually registers, since `node_modules` is
  blocked).

**Tests**

- `e2e/offline-workout.spec.ts` — journeys 7, 8, 12, 13, 14, 22, and the
  device-assumption block.
- `e2e/pwa.spec.ts` — the two navigation-fallback tests.
- `tests/integration/session-history.test.ts`, `tests/unit/finish-form.test.ts`,
  `tests/unit/session-display.test.ts`, `tests/dom/finish-workout.test.tsx`,
  `tests/dom/history-unsynced.test.tsx`.

**Session scratchpad** (this session's; holds known-good copies used for
mutation testing, and the earlier session's phone-seed SQL is under its own
scratchpad path recorded in the superseded handoff):
`/private/tmp/claude-501/-Users-thiennguyen-Documents-GitHub-CycleFit/1c041e42-23c1-4b6e-a470-2fc6eeb5e293/scratchpad/`
