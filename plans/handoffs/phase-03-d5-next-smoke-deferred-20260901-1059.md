---
handoff-version: 1
generated: 2026-09-01T15:59:00Z
updated: 2026-09-01T17:31:00Z
generator: ak:handoff
focus: "Phase 3: D4.3 shipped and pushed; D5 is next; the hardware smoke is deferred until the app is hosted on TrueNAS"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
last-source-commit: a3a2229
head: "not pinned — see Current state"
---

# HANDOFF: D4.3 is pushed; D5 is next; the smoke waits for a real deployment

Captured 2026-09-01 10:59 America/Chicago.

**Supersedes `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`**,
written ~40 minutes earlier in the same session. That file's timestamp is
approximate and sorts after this one; this document is the newer of the two. Its
§"Decisions and rationale" (nine D4.3 decisions) holds unchanged and is **not
repeated here** — read it. What this file adds: the push, the passkey constraint that governs any
non-localhost origin, and the user's decision to run the hardware smoke against
the TrueNAS deployment rather than a tunnel.

**A tunnel was built and then torn down.** It worked, and everything learned
building it is recorded below because it applies unchanged to the TrueNAS
deployment. Nothing from it is still running.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor:** _Phase 3: D4.3 shipped and pushed; D5 is next; the
hardware smoke is deferred until the app is hosted on TrueNAS._

**D5 is the work.** The hardware smoke was recommended first and the user decided
otherwise — see decision 6 and risk 1. That decision is settled; do not reopen
it, but do read risk 1 before writing D5's cold-start e2e, because it changes
what those assertions are worth.

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A, B, C1 — complete.
- Slices D0-D1.5, D2, D3, D4.1, D4.2 — complete.
- **D4.3 (`flag_pain`, `substitute_exercise`) — complete, reviewed, and PUSHED.**
  `main` is in sync with `origin/main`.

**Remaining in Phase 3.** D5 (`finish_session`/`abandon_session`, `/history`,
cold-start e2e, full sweep); D6 (UI finish pass, planned not scheduled); Step 4b
(AI first cycle, deferred by user decision); Step 10 (dogfood deploy).

**Urgency.** Contingency date: first dogfoodable workout by **2026-10-15**, 44
days out. Nothing has ever been logged in this app by a human.

## Scope and guardrails

Unchanged from the superseded handoff and still binding:

- `src/lib/offline/` was NOT modified and should stay that way.
- The snapshot is never written by the UI (`OFFLINE_SYNC.md` §2).
- Adding a FIELD to an existing snapshot key is free only with a Zod
  `.default()`; adding a KEY invalidates every cached snapshot.
- `pnpm verify` green throughout; `pnpm format` before the gate.
- **A shell hook refuses any command whose text contains the word "b u i l d"
  (unspaced).** `pnpm verify` compiles internally and is fine; `pnpm build` and
  `pnpm build:next` are refused. The hook also blocks heredoc document writes —
  use a file-write tool.
- **A second hook blocks reading `node_modules/` and `.next/`.** `AGENTS.md` asks
  you to read `node_modules/next/dist/docs/` before writing Next code; that path
  is blocked, so Next behaviour has to be established empirically or from the
  repo's own comments instead.
- **Subagents: ASK FIRST.** Two ran this session (`code-reviewer`, `kongming`),
  both only after the user chose them at a review gate.
- `.env` keeps the compose value for `DATABASE_URL` and **must not be changed**;
  `.env.local` holds the host override. `AGENTS.md`, `CLAUDE.md` and `.claude/`
  are gitignored.
- **Back up the database before any schema or data change.** Done this session
  before seeding (175 MB dump, session scratchpad).

New this session:

- **Credentials and the ephemeral tunnel hostname are deliberately NOT written
  into this artifact.** The repo is public (`github.com/unclethien/CycleFit`), and
  the tunnel exposes a local server holding a live unused invite. Both values live
  in the session scratchpad — see §"Source pointers".

## Current state

Observed by probe at capture time.

- Repo root `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.
- **HEAD is deliberately not pinned here.** This document is itself committed, so
  any hash written in it is stale the moment it is written — that has now
  happened three times in one session, twice with a commit count and once with a
  HEAD. Verify the invariants instead: clean tree, in sync with `origin/main`,
  and `git log --oneline -1 -- src/ tests/` → **`a3a2229`**. That last one is the
  stable anchor: every commit after it touches `plans/` only, so it does not move
  when documentation lands. If it HAS moved, someone has changed source since this
  was written and the rest of this section is suspect.
- **Working tree clean** (`git status --short` empty).
- **In sync with the remote** (`git rev-list --left-right --count
origin/main...main` → `0 0`). This session's work was pushed as
  `015453c..cd5eca2`, followed by documentation-only commits.
- `pnpm verify` **exit 0 — 52 files, 616 tests**. `pnpm test:integration`
  **exit 0 — 20 files, 303 tests**, green on three consecutive runs.
- `/workout` is still `○ (Static)`; route list unchanged; **three** precached
  routes (`/today`, `/workout`, `/~offline`).

**Nothing is running except the database.** The tunnel and the reconfigured
server were torn down when the smoke was deferred: `cloudflared` stopped, the
standalone server stopped, port 3000 free, the invite revoked, and the token and
URL files deleted. `cloudflared` remains installed (Homebrew) and is the tool to
reach for if a tunnel is ever wanted again.

- OrbStack with `cyclefit-dev-postgres` healthy on 5433; `exercises` = 3240.
- No app server is running. `pnpm dev` is enough for anything that is not offline
  behaviour; see the note below for why it is NOT enough for offline.

**Why any offline test needs production mode, not `pnpm dev`.** The service
worker is never registered in development —
`src/features/pwa/service-worker-registrar.tsx:20` returns early unless
`NODE_ENV === "production"`. A tunnel over `next dev` would test nothing about
offline behaviour, which is the entire point of the smoke. `next start` also
refuses to serve `output: "standalone"` correctly (it warns and misbehaves), so
`pnpm start:standalone` is the right artifact — it is what the container and the
e2e suite both use. This applies to the TrueNAS deployment too, which serves the
same standalone bundle.

**Database contents.** 1 desktop user (1 credential, 1 profile, 13 equipment
rows, 1 check-in), a 14-day active cycle starting 2026-09-01 with 16 planned
exercises across training days 0/2/4/7/9/11, and **0 workout sessions** — nothing
has been logged. **0 invites**; the one minted for the tunnel was revoked on
teardown. The seeded cycle was left in place deliberately: it makes the logger
reachable at `localhost:3000` under `pnpm dev` for everything except offline.

## Decisions and rationale

The nine D4.3 decisions live in the superseded handoff's §"Decisions and
rationale" and are unchanged. New decisions this session:

**1 — The smoke test runs in production mode against the standalone artifact,
not `pnpm dev`.** The service worker does not exist in development
(`service-worker-registrar.tsx:20`), so the offline behaviour under test would
simply be absent. Rationale is recorded in `playwright.config.ts:52-56`, which
made the same call for the e2e suite.

**2 — `DATABASE_URL` is passed explicitly to the standalone server.** The
standalone bundle runs from `.next/standalone`, where `.env.local` is not
present, so it resolved `.env`'s compose hostname and failed with
`getaddrinfo ENOTFOUND postgres`. `playwright.config.ts:67` passes the variable
for exactly this reason; this session does the same rather than editing `.env`.

**3 — On any non-localhost origin the phone registers a SECOND account, unless
the origin is permanent.** A passkey
is bound to its WebAuthn Relying Party ID. The desktop credential is bound to
`localhost`, so it cannot authenticate on any other origin —
`src/server/env.ts:54` says outright that changing `PASSKEY_RP_ID` after passkeys
exist breaks them. Registration on the tunnel host therefore creates a new user
(`src/app/api/auth/webauthn/verify/route.ts:92-116`: an invite mints a user; only
an already-signed-in session can add a credential). **Rejected: deleting the
desktop user** to re-enter the first-user bootstrap window — destructive, and it
would take the working desktop login with it.

**This is the strongest argument for decision 6.** On a stable TrueNAS hostname
the second account is registered ONCE and keeps working, so the workaround stops
being a workaround and becomes simply "the phone has its own login" — which is
what it would be in any real deployment.

**4 — The invite was minted directly rather than through the UI.** Creating one
through `/settings/invites` requires being signed in, which requires the
localhost passkey, which requires the server still be configured for localhost —
a circular dependency with the reconfiguration in decision 3. `hashToken` is
HMAC-SHA256 keyed with `AUTH_SECRET` (`src/server/auth/invites.ts:19`), so the
row was inserted with a locally computed hash and the plaintext token handed to
the user once. No secret was printed to the transcript.

**5 — The tunnel hostname and invite token were kept out of committed
documentation**, because they were a live entry point into a running local
server and this repo is public. Both are now revoked or deleted, so the point is
moot — but the rule stands for whatever replaces them.

**6 — The hardware smoke waits for the TrueNAS deployment** (user,
2026-09-01). The smoke had been recommended first, on the grounds that D5's
cold-start e2e would otherwise encode unverified assumptions. The user chose to
defer, and the reasoning holds up: a `cloudflared` quick tunnel hands out a new
hostname on every restart, and because a passkey is bound to its Relying Party
ID (decision 3), the phone's credential dies with the tunnel. Every restart would
mean a fresh invite and a fresh account. A TrueNAS host is stable, serves the
same standalone artifact the tunnel was serving, and is where the app has to run
anyway — so the smoke performed there tests the real thing rather than a
scaffold. **Accepted cost:** D5's cold-start e2e will be written before any
device has been observed; see risk 1 for what that means in practice.

## Work performed

- **Pushed** this session's D4.3 work: `015453c..cd5eca2` to `origin/main`.
- **Installed `cloudflared`** (`brew install cloudflared`, version 2026.8.3).
  Chosen over Tailscale because a quick tunnel needs no account and no
  interactive login, and over ngrok because neither was installed.
- **Stopped the `next dev` server** started earlier in the session (it was mine),
  and started the production standalone server in its place. `next start` was
  tried first and rejected as wrong for `output: "standalone"`.
- **Started the tunnel** and verified every route over HTTPS: `/` 307 (auth
  redirect), `/login` 200, `/register` 200, `/today` 200, `/workout` 200,
  `/~offline` 200, `/sw.js` 200 (`application/javascript`),
  `/manifest.webmanifest` 200.
- **Diagnosed and fixed a 500 on `/`** — the standalone server could not resolve
  the database (decision 2).
- **Minted one invite** and **confirmed the WebAuthn ceremony now targets the
  tunnel host**: `POST /api/auth/webauthn/options` with the invite returns
  `rp.id` equal to the tunnel hostname and a present challenge. The invite is
  still unused (options do not consume it; only `verify` does).
- **Prepared, but did not run, a follow-up seed** for the phone's account.

No secrets were printed or written. No redaction markers were required in this
artifact because the two sensitive values were excluded by reference rather than
included and masked.

## Verification

Run at capture time:

- `pnpm verify` — **exit 0, 52 files, 616 tests**.
- `pnpm test:integration` — **exit 0, 20 files, 303 tests**, three consecutive
  green runs.
- Every route listed in §"Work performed" probed over HTTPS through the tunnel.
- `rp.id` confirmed equal to the tunnel host, so passkey registration on the
  phone will succeed rather than failing mid-ceremony.
- The build artifact was confirmed current before starting the server: no file
  under `src/` is newer than `public/sw.js`.

Not run, and why:

- `pnpm test:e2e` — no e2e journey covers the logger until D5.
- **The hardware smoke itself.** Everything is staged; nobody has opened the URL
  on a phone. This is the point of the handoff.
- **No set has ever been logged in this app, by anyone, on any device.** The
  seeded cycle was verified by SQL and by HTTP status codes, not by performing a
  workout.
- The `seed-phone-user.sql` script has **not** been executed — it cannot run
  until the phone account exists.

## Open risks and blockers

1. **Nothing offline has EVER run on hardware, across slices A through D4.3, and
   it now waits for the TrueNAS deployment** (decision 6). The consequence to
   hold onto while writing D5: **its cold-start e2e will encode assumptions about
   Safari IndexedDB persistence, PWA cookie behaviour and cold-start rendering
   that no device has ever been observed to satisfy.** That does not make the
   test worthless — it makes it a statement of intent that the first real device
   session may contradict. Write it so those assumptions are named and easy to
   revise, rather than scattered through unrelated assertions, and expect a
   re-scope after the first phone session rather than treating one as a failure.
   _Owner:_ user, gated on hosting.
2. **Hosting is now on the MVP critical path, not after it.** The smoke, the
   dogfood deploy (Step 10) and the 2026-10-15 contingency date all now depend on
   TrueNAS being up. `docs/TRUENAS_DEPLOYMENT.md` is the authority; nothing in
   this session touched it, and its `PASSKEY_RP_ID` warning is the one to read
   first, because setting that wrong at deploy time and fixing it later breaks
   every passkey registered in between.
3. **A tunnel is still available if hosting slips.** `cloudflared` is installed,
   and everything needed to redo the setup in about ten minutes is recorded in
   decisions 1-5: production mode via `pnpm start:standalone`, `DATABASE_URL`
   passed explicitly, and `APP_URL` / `PASSKEY_ORIGIN` / `PASSKEY_RP_ID` set to
   the tunnel host. A named Cloudflare tunnel or Tailscale would give a stable
   hostname and avoid the per-restart account churn.
4. **The seeded cycle is dev-only data.** A 14-day cycle inserted by SQL, not by
   a committed script, and never created through the app's own builder. It is
   useful for looking at the logger; do not mistake it for evidence that
   `/plan/new` produces the same shape.
5. **Mutation testing cannot catch a test that asserts on the wrong element.**
   Two DOM assertions in D4.3 were satisfied by the picker's own markup rather
   than the card's name; a reviewer found it by reading. Where a child component
   renders inside a parent's testid, assert on a testid the child cannot satisfy.
6. **`user_exercise_preferences` and `exercise_import_records` reference
   `exercises` and are cleared by neither `resetCatalog` nor `resetWorkouts`.**
   Nothing populates them in the integration suites today, so the order
   dependence `d51d4c5` fixed is one populated table away from returning.
7. **`kongming`'s dissent on the pain flag is unresolved.** It argued for
   clearing the flag on substitution rather than relabeling the card, on the
   grounds that relabeling launders an observation. The user chose relabel; Phase
   4 must settle the flag's horizon regardless.
8. **`flag_pain.note` writes to `exercise_logs.notes`** — the same column the
   exercise's own note uses. Decide separate column versus prefix before building
   a pain-note UI, or one will silently overwrite the other.
9. **D6 is planned but not scheduled**, and its two internal blockers stand: who
   defines the equipment categories, and whether the settings screen ships in the
   same slice. `/inspiration` should stay out of the nav until Phase 6.

## Exact next actions

1. **First safe step:** verify this document against the repo — `git status
--short` empty, `git rev-list --left-right --count origin/main...main` → `0 0`,
   and `git log --oneline -1 -- src/ tests/` → `a3a2229`. Do not check HEAD
   against a hash in this file; none is pinned, for the reason given in Current
   state. Then `pnpm verify` (expect exit 0, 52 files, 616 tests). Nothing should
   be listening on port 3000; if something is, it is not this session's.
2. **Read the superseded handoff's §"Decisions and rationale"** —
   `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`. Its
   nine D4.3 decisions are not repeated here and several are load-bearing for D5,
   notably that Drizzle omits `undefined` from the `SET` clause and the
   modality/laterality invariant that keeps set rows stable across a swap.
3. **Start D5.** `finish_session` and `abandon_session` are already applied
   server-side, as D4.3's were, so this is again the client half plus the history
   screens. Two things to check before writing an applier:
   - Both kinds need adding to `PROJECTED_OPERATION_KINDS`
     (`src/lib/workouts/active-session.ts`), **but** `resolveBaseSession` ALREADY
     reads end operations from the queue via `isEndedInQueue`, so a session
     resolves to null before any projection runs. An applier for those kinds may
     never see its own operation. Establish which layer should own the end state
     before adding code to both.
   - `finish_session`'s payload carries `energy` and `soreness`
     (`operations.ts`), which are the same 1-5 scales the check-in uses and which
     D6 is scheduled to turn into button rows. Do not build a third control for
     them.
4. **Write the cold-start e2e with risk 1 in mind** — name the device
   assumptions in one place so the first real phone session can revise them
   cheaply.
5. **When TrueNAS hosting happens** (Step 10, now gating the smoke): read
   `docs/TRUENAS_DEPLOYMENT.md` first, and set `PASSKEY_RP_ID` to the final
   hostname before anyone registers a passkey against it. Getting that wrong and
   correcting it later invalidates every credential registered in between
   (`src/server/env.ts:54`). Then run the smoke from risk 1 of the superseded
   handoff: install to home screen, start a session online, airplane mode,
   force-quit, cold-start reopen, log a strength set and a timed set, rest timer
   through a two-minute screen lock, confirm Wake Lock, substitute an exercise
   offline, flag pain, reconnect, watch the drain, verify the ledger.
6. **Before any Phase 4 progression work:** the `kongming` dissent in risk 7,
   the pain-flag horizon question, and the `flag_pain.note` column collision in
   risk 8.
7. Keep `pnpm verify` green; run `pnpm format` before the gate; stage commits with
   explicit paths and verify each in isolation.
8. **Mutation-test every behavioural claim, and read the tests too** — risk 5.
9. **Name working backups for what they hold.** An hour was lost this session to
   a `cp` restore that clobbered a finished change and its test, leaving a
   half-present state whose symptoms read like a database problem for several
   runs. `git status` before believing any diagnosis.

## Source pointers

**Session scratchpad** (holds the two values excluded from this artifact):
`/private/tmp/claude-501/-Users-thiennguyen-Documents-GitHub-CycleFit/83df8f57-4500-464d-b171-3a7258843761/scratchpad/`

- `seed-phone-user.sql` — the post-registration seed (action 4).
- `seed-cycle.sql` — the desktop account's cycle, for reference.
- `cyclefit-dev-20260901-095924.sql` — 175 MB pre-seed database backup.
- `seed-phone-user.sql` is kept for whenever the smoke does happen: a phone
  registering against ANY non-localhost origin, TrueNAS included, creates a new
  account with no profile, equipment or cycle, and this gives it all three
  (decision 3). The tunnel URL and invite token that existed alongside it were
  deleted on teardown.

**Plans and records**

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- Phase file:
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  (newest revision-log entry is D4.3's, including the review-gate outcomes)
- **Superseded handoff, still required reading:**
  `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`
- D4.3 plan: `plans/reports/cook-260901-0844-phase-03-slice-d4-3-plan.md`
- D6 plan: `plans/reports/plan-260829-1808-ui-ux-finish-pass.md`
- Journal:
  `plans/journals/2026-09-01-the-shortlist-that-offered-twelve-of-the-same-lift.md`

**Authorities**

- `docs/PRODUCT_SPEC.md` (§4 openGym boundary, §9 and §13 modality UIs and
  navigation, §14 offline, §17 safety); `docs/DATA_MODEL.md` lines 89 and
  207-215; `docs/OFFLINE_SYNC.md` §§2, 4, 6, 8, 11 (§2's `exerciseNames` bullet
  was corrected this session); `docs/PWA.md` §3; `docs/TRUENAS_DEPLOYMENT.md`
  (compose architecture, and the warning about changing `PASSKEY_RP_ID`)

**Code touched by the smoke setup**

- `src/features/pwa/service-worker-registrar.tsx` — the production-only guard
  that makes `pnpm dev` useless for this test
- `scripts/start-standalone.sh` — the real artifact, and what it copies
- `playwright.config.ts:51-75` — the precedent for both the standalone choice and
  the explicit `DATABASE_URL`
- `src/server/env.ts:39-70` — `APP_URL`, `PASSKEY_RP_ID`, `PASSKEY_ORIGIN`
- `src/server/auth/invites.ts` — `hashToken`, `createInvite`, `findUsableInvite`
- `src/app/api/auth/webauthn/verify/route.ts:85-116` — invite mints a user;
  a session adds a credential

**D4.3 surfaces**

- `src/features/workouts/exercise-operations.ts`,
  `src/features/workouts/substitute-picker.tsx`,
  `src/lib/workouts/substitution.ts`,
  `src/server/services/workout-snapshot.ts` (`findSubstitutionCandidates`),
  `src/lib/workouts/active-session.ts` (`projectPendingOps`, `applyFlagPain`,
  `applySubstitute`), `src/lib/workouts/planned-exercise.ts`
