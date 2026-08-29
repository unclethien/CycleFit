---
handoff-version: 1
generated: 2026-08-29T23:22:00Z
generator: ak:handoff
focus: "Phase 3 slice D4.2 shipped and pushed; two review-gate fixes and a proposed UI finish pass (D6) are unpushed; D4.3 (substitute_exercise, flag_pain) is next"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 13cab7f
---

# HANDOFF: CycleFit — the logger works; it does not yet feel finished

Captured 2026-08-29 18:22 America/Chicago.

Supersedes
`plans/handoffs/phase-03-slice-d4-3-substitution-and-pain-flag-20260829-1745.md`,
written 37 minutes earlier in the same session. **That document is still worth
reading in full** — everything in its §"Decisions and rationale" (nine D4.2
decisions) and §"Known follow-ups" holds unchanged, and this file does not repeat
them. What this file adds: two defect fixes that landed after it, a first real
browser session, and a newly planned UI/UX slice with two decisions already made.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor: D4.3 (`substitute_exercise`, `flag_pain`) — unless the
user chooses to reorder in favour of D6, which is an open question (§7).**

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A (backend), B (offline client), C1 (onboarding, manual cycle
  builder, daily check-in) — complete.
- Slices D0-D1.5, D2 (strength flow), D3 (rest timer + Wake Lock), D4.1 (all
  seven modality row variants, unilateral splitting, `laterality`).
- **D4.2 — the superset UI, the work timer, one sticky timer-bar owner. Four
  source commits `cfcc6ce`..`b24f4a1`, PUSHED.**
- **Two review-gate defect fixes, `4d0d84a` and `4682319`. NOT PUSHED.**
- **A UI/UX finish-pass plan (proposed slice D6), `13cab7f`. NOT PUSHED.**

**Remaining in Phase 3.**

- **D4.3** — `substitute_exercise` and `flag_pain`.
- **D5** — `finish_session`/`abandon_session`, `/history` +
  `/history/[sessionId]`, cold-start e2e, full sweep, and the deferred hardware
  smoke test.
- **D6 (NEW, proposed not scheduled)** — the UI finish pass. See §4 and
  `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`.
- **Step 4b** — the AI first cycle. Deferred by user decision; unchanged,
  including its 1.5-week timebox and the standing instruction not to relitigate
  the template-cut response on overrun.
- **Step 10** — dogfood deploy and the first real gym session.

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, 47
days out.

## Scope and guardrails

Unchanged from the superseded handoff, and still binding:

- `src/lib/offline/` was NOT modified and should stay that way.
- The server side of Phase 3 is done; **D4.3 needs no migration** —
  `substitute_exercise` and `flag_pain` are already applied server-side.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- Adding a FIELD to an existing snapshot key is free only with a Zod
  `.default()`; adding a KEY invalidates every cached snapshot.
- `pnpm verify` green throughout; run `pnpm format` before the gate.
- **A shell hook refuses any command whose text contains the word "b u i l d"
  (unspaced).** `pnpm verify` compiles internally and is fine; the bare script
  name is refused. It also blocks writing documents through a heredoc — use the
  file-write tool.
- **Subagents: ASK FIRST.** Two ran this session (`code-reviewer`, `kongming`),
  both only after the user chose them explicitly at a review gate.

New this session:

- **The openGym boundary is now load-bearing for D6.** `PRODUCT_SPEC.md` §4:
  study `github.com/arvids-unavailable/openGym` for product/UX ideas ONLY; never
  copy source, progression functions, UI components, tests, or assets; never
  fork. openGym is **AGPL v3**. Its hand-drawn icon set is an ASSET — the idea
  "use one consistent icon set rather than emoji" is takeable, the icons are not.

## Current state

Observed by probe at capture time:

- Repo root `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`,
  HEAD `13cab7f`.
- **Working tree clean** (`git status --short` empty).
- **Four commits ahead of `origin/main`, unpushed**
  (`git rev-list --left-right --count origin/main...main` → `0 4`): the two
  defect fixes and two docs commits. D4.2's source is already pushed at
  `0d7f32f`. Confirm with the user before anything that rewrites them.

Commits since the superseded handoff, newest first:

| Commit    | Subject                                                        | Gate                |
| --------- | -------------------------------------------------------------- | ------------------- |
| `13cab7f` | `docs(plan): propose an openGym-informed UI finish pass …`     | docs only           |
| `cbe1eaa` | `docs(plan): hand off D4.3 with the substitution risk …`       | docs only           |
| `4682319` | `fix(workouts): letter a superset whose label was cleared …`   | 48 files, 574 tests |
| `4d0d84a` | `fix(workouts): stop offering to time a set that is already …` | 48 files, 572 tests |

Infrastructure, observed:

- OrbStack running; `cyclefit-dev-postgres` **Up 4 hours (healthy)** on 5433;
  `exercises` = 3240.
- **A dev server is RUNNING: `pnpm dev`, pid 26221, listening on
  http://localhost:3000.** Started this session for the user's first browser
  test. **It is not owned by the successor — ask before killing it**, and do not
  start a second one on the same port.
- `.env.local` holds the host `DATABASE_URL`; `.env` keeps the compose value and
  must not be changed.
- `AGENTS.md`, `CLAUDE.md` and `.claude/` are gitignored.

**Database is nearly empty and this matters.** 1 user (`display_name` "Thien"),
1 profile, and **0 training cycles, 0 workout days, 0 sessions**. Nothing in the
logger is reachable in a browser until a cycle is built at `/plan/new`.

## Decisions and rationale

The nine D4.2 decisions live in the superseded handoff's §"Decisions and
rationale" and are unchanged. New decisions this session:

**1 — `.claude/` is gitignored** (user, 2026-08-29). Closes a question three
handoffs had been re-asking.

**2 — The check-in scales become BUTTON ROWS, not sliders** (user, after
advice). The decisive reason is a data contract, not taste: `checkin-form.tsx`
deliberately distinguishes unanswered from answered via
`setValueAs: nullableNumber` — _"An unanswered question must reach the payload
as absent, not as zero."_ A slider always has a thumb somewhere, so it cannot
express `null`; defaulting three scales would manufacture three data points a day
that **feed progression decisions**. Supporting reasons: sliders suit continuous
ranges, not five discrete values; a tap beats a drag with sweaty hands. **The
polarity trap applies either way and must be honoured — Energy 5 is good,
Soreness 5 is bad, so colour runs along each scale's OWN direction, never one
shared gradient.** End labels too, so a red/green colour-blind user can still
answer: colour is reinforcement, not the only channel.

**3 — Equipment presets REVEAL their bucket for trimming rather than closing on
a guess** (user). Three buttons — "Commercial gym" / "Home-minimal" /
"Everything" — and choosing one selects that bucket AND shows it as checked
equipment the user can immediately uncheck. Rationale: no two commercial gyms
carry the same kit, and the equipment list constrains every plan generated from
it, so a preset that closed itself would guess on the user's behalf.
**Rejected: defaulting all 39 to on** — that silently claims a sled and a
climbing rope and produces programmes the user cannot perform.

**4 — The bottom navigation is deferred Phase 3 scope, not new scope.**
`phase-03…md:133` already lists `Create: bottom navigation layout
(src/app/(app)/layout.tsx)`, and line 547 records the deferral reason: _"Three of
its four destinations do not exist yet."_ That reason has expired — `/today`,
`/plan` and `/library` exist, `/history` arrives in D5. Consequence: D6 is a
slice of Phase 3, not a new phase.

**5 — openGym's heatmap, muscle map, e1RM charts and PR timeline do NOT go in
D6.** Phase 4 already owns PR + e1RM detection; Phase 7 §3 already lists
analytics views. They belong on Phase 7's list. Same for push rest-timer alerts
and the importers. **Rejected outright for a single-user app:** 12 languages, 8
accent colours, guest mode, admin dashboard.

## Work performed

Two defects fixed, both found by the review gate, both in D4.2's own new code and
neither a regression.

- **`4d0d84a` — the Start button was dead on a completed set.** The row offered
  it, the tap set a running timer, and the screen derived that straight back to
  null because the set was done — label stayed "Start", no bar appeared. Fixed by
  not offering the control on a recorded set (`set-row.tsx:412`).
- **`4682319` — `groupLabelFor` fell back only on null.** The absent label has
  two spellings: `plan-input.ts:120` validates it as
  `z.string().trim().max(8).nullable()` with no minimum and no empty-to-null
  transform, and `day-card.tsx`'s input does not normalise on submit — so a label
  typed and then CLEARED round-trips as `""`, and every partner of that group
  rendered as a bare "1" and "2". Fixed in the reader with `||`.

Both were confirmed RED before the change and green after.

**One review finding was checked and REJECTED.** The parallel pass flagged
`startWork` discarding a prior running timer's elapsed time. That is deliberate
and documented at `workout-screen.tsx:117-119` — one timer at a time, because a
person performs one set at a time. It is a product trade-off, not a defect. Do
not "fix" it without deciding the product question first.

**A first browser session happened**, which is what produced the D6 work. The dev
server was started and the user looked at onboarding and Today.

**openGym was reviewed** from its public README only (fetched twice), within the
§4 boundary. No source, component, asset or test was read, copied or adapted.

Documentation written: the UI finish-pass plan (`13cab7f`) and the prior D4.3
handoff (`cbe1eaa`).

No secrets were printed or written. No redactions were required in this artifact.

## Verification

Run on `4682319` (the last commit carrying source):

- `pnpm verify` — **exit 0, 48 files, 574 tests** (44 files / 518 tests at
  session start).
- `pnpm test:integration` — **exit 0, 20 files, 292 tests**, unchanged.
- Compile confirms `/workout` is still `○ (Static)` and the route list is
  unchanged.
- **Precache is 36 URLs, not the 35 earlier handoffs recorded.** The extra entry
  is a JS chunk from the new modules; the precached ROUTES are unchanged
  (`/today`, `/workout`, `/~offline`). Count routes, not URLs, if this is wanted
  as an invariant.
- Each commit verified in isolation with
  `git stash --keep-index --include-untracked`.
- Both defect fixes confirmed to FAIL against the unfixed code before the fix.

Not run, and why:

- `pnpm test:e2e` — no e2e journey covers the logger until D5.
- **Manual device testing on a real iPhone.** See risk 1.
- **The UI was seen in a browser but nothing about it was formally verified.**
  The D6 gaps in §4 come from reading the code, not from a screenshot audit.

## Open risks and blockers

Risks 4-16 of the superseded handoff carry forward unchanged and are not
repeated. The live ones:

1. **Nothing offline has EVER been tested on hardware; deferred TWICE.** The user
   folded it into a D5 pass. `kongming` pushed back and its framing is worth
   re-putting, because both deferrals were made without it: the risk was never
   about the newest slice — slices A through D4.2 have never run on the device
   the product is designed for. Its counter-proposal is NOT the D5 pass but a
   **half-day smoke of what already exists**: HTTPS via `tailscale serve` or
   `cloudflared` (a service worker needs a secure context, and that friction is
   what caused both deferrals), install to home screen, start a session online,
   airplane mode, force-quit, cold-start reopen, log a strength set and a timed
   set, rest timer through a two-minute screen lock, confirm Wake Lock,
   reconnect, watch the drain, verify the ledger. Contingencies (Capacitor, the
   openGym stopgap) need weeks of lead time. _Owner:_ user.
2. **`substitute_exercise` — VERIFIED: the server is already safe.**
   `substituteExercise` (`src/server/repositories/sessions.ts:385`) updates only
   `exerciseId`, `substituted`, `substitutionReason`; **`plannedExerciseId` is
   never touched**. The whole exposure is the CLIENT projection that does not
   exist yet — `projectSetOps` (`src/lib/workouts/active-session.ts:140-149`)
   handles only the four set ops. `applySubstitute` must mirror the server:
   mutate those three fields on the existing log object, never re-mint the log,
   never touch `plannedExerciseId`/`id`/`position`/`setLogs`. If that link is
   lost, rest drops to the profile default, `targetAssistedLoadKg` goes so an
   assisted row becomes bodyweight, and `blocksFor` cannot resolve the group so
   the superset visibly ungroups. **Three tests before the projection:**
   (a) a queued substitution keeps the log in the same block with the same
   `partnerLabel`, and `restSecondsFor`/`plannedExerciseFor` still resolve the
   original plan row;
   (b) **the fallback-ordering guard** — substitute log 1 to an exercise whose id
   equals plan row 2's `exerciseId`, assert log 1 still binds row 1, because
   `plannedExerciseFor` falls back to `exerciseId` and only a test keeps that
   silent group-jump dead;
   (c) a DOM test that a superset stays grouped, labelled and
   zero-rest-between-partners through a queued substitution.
3. **UNRESOLVED before any D4.3 UI: where does the offline substitution candidate
   list come from?** The payload is `{exerciseId, reason?}` with no display
   fields, and `exerciseNames` covers only the exercises today's plan and session
   reference. An exercise substituted offline therefore renders as "Unnamed
   exercise" with the strength fallback and null laterality — **the wrong
   controls on the set being performed.** Options: (a) the snapshot carries
   per-planned-exercise candidates (a KEY addition, invalidating cached
   snapshots; precedent accepted in D2); (b) denormalise
   `name`/`modality`/`laterality` into the payload as optional fields.
   Recommendation (a) restricted to **same modality + same laterality**, which
   also neutralises the stale-materialization risk. Narrows PRODUCT_SPEC §13's
   unqualified "substitution", so it is the user's scope call.
4. **D6 is planned but NOT scheduled**, and the user deferred the sequencing
   decision. Two blockers inside it: **who defines the equipment categories** (a
   judgement about the user's actual gym — recommendation: agent drafts, user
   corrects), and **whether the settings screen ships in the same slice** — if
   not, onboarding's copy must stop promising a settings screen that does not
   exist.
5. **`/inspiration` in the nav before Phase 6 would open an empty screen.**
   Recommend omitting that tab until Phase 6.
6. **The label schema still admits `""`.** `4682319` fixed the reader because the
   column already holds empty strings. Tightening the writer (`.min(1)` or an
   empty-to-null transform at `src/lib/cycles/plan-input.ts:120`) is a separate
   change to the cycle builder's contract.
7. **A running dev server (pid 26221, port 3000) is not owned by the successor.**
   Ask before killing; do not start a second on that port.

## Exact next actions

1. **First safe step:** verify this document against the repo — `git log
--oneline -9` should show `13cab7f` on top, the tree clean, and
   `git rev-list --left-right --count origin/main...main` → `0 4`. Then read
   `plans/handoffs/phase-03-slice-d4-3-substitution-and-pain-flag-20260829-1745.md`
   §"Decisions and rationale" and §"Known follow-ups", which this file does not
   duplicate.
2. **Ask the user whether to push the four commits.**
3. **Ask the user to settle sequencing:** D4.3 → D5 → D6 (recommended, since the
   nav wants `/history` to exist), or D6 first if the rough edges are what is
   blocking real use.
4. Bring up infrastructure if stopped: OrbStack, then
   `docker compose -f docker-compose.dev.yml up -d`. Confirm
   `docker exec cyclefit-dev-postgres psql -U cyclefit -d cyclefit -tAc "select count(*) from exercises"`
   → expect 3240.
5. Baseline before changing anything: `pnpm verify` (expect exit 0, 48 files,
   574 tests).
6. **Raise the hardware smoke test with `kongming`'s framing** (risk 1) before
   more logger work, not after.
7. **If D4.3:** read risk 2, write its three tests BEFORE `applySubstitute`, and
   put risk 3's candidate-list question to the user before any UI. `flag_pain` is
   the simpler half with no such entanglement and may be worth landing first to
   keep commits separable; its one care point is PRODUCT_SPEC §17 — a pain flag
   blocks progression, so the PROJECTED flag must be visible, not merely queued.
8. **If D6:** start from `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`;
   §4 and §5 are decided, §7 lists what is not. The equipment work is a
   `category` backfill plus UI — **no migration**, the column exists and is NULL
   on all 39 rows.
9. Keep `pnpm verify` green throughout; run `pnpm format` before the gate.
10. When splitting commits, stage with explicit paths, check
    `git diff --cached --name-only`, and verify each in isolation with
    `git stash --keep-index --include-untracked`.
11. **Mutation-test every behavioural claim.** Two of this session's own tests
    were worthless until that process caught them, and it found both shipped
    defects' guards too. It has now paid off in four consecutive slices.

## Source pointers

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- Phase file:
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  (newest revision-log entry is D4.2's; line 133 scopes the nav, line 547 records
  its deferral)
- **Superseded handoff, still required reading for its D4.2 decisions:**
  `plans/handoffs/phase-03-slice-d4-3-substitution-and-pain-flag-20260829-1745.md`
- D6 plan: `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`
- D4.2 plan: `plans/reports/cook-260829-1709-phase-03-slice-d4-2-plan.md`
- Authorities: `docs/PRODUCT_SPEC.md` (§4 openGym boundary, §9 and §13 modality
  UIs and navigation, §13 line 164 the bottom bar, §14 offline, §17 pain flag);
  `docs/DATA_MODEL.md` lines 89 and 207-215; `docs/OFFLINE_SYNC.md` §§2, 4, 6, 8,
  11; `docs/PWA.md` §3
- Grouping: `src/lib/workouts/exercise-groups.ts`
- Timers: `src/lib/workouts/{rest-timer,work-timer}.ts`;
  `src/features/workouts/{timer-bar,rest-timer,work-timer}.tsx`
- Row variants: `src/lib/workouts/modality.ts`; prefill
  `src/lib/workouts/set-entry.ts`
- Read path: `src/lib/workouts/active-session.ts`,
  `src/features/workouts/use-active-session.ts`
- Write path: `src/features/workouts/set-operations.ts`
- Plan-row lookup shared by logger, timer and grouping:
  `src/lib/workouts/planned-exercise.ts`
- Operation contract: `src/lib/workouts/operations.ts`; appliers in
  `src/server/repositories/sessions.ts`
- D6 surfaces: `src/features/onboarding/onboarding-form.tsx` (equipment chips,
  variety select), `src/features/today/checkin-form.tsx` (the three scales),
  `src/lib/onboarding/profile.ts` (`NOVELTY_PREFERENCES`),
  `src/lib/cycles/plan-input.ts:120` (the label schema gap)
