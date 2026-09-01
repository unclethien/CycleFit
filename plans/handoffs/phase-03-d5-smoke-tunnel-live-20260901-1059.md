---
handoff-version: 1
generated: 2026-09-01T15:59:00Z
generator: ak:handoff
focus: "Phase 3: D4.3 shipped and pushed; hardware smoke tunnel is live and configured; D5 is next"
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: cd5eca2b6705d85e2850a0b248f44e1aad62a00f
---

# HANDOFF: D4.3 is pushed, the phone can finally reach the app, nobody has trained on it yet

Captured 2026-09-01 10:59 America/Chicago.

**Supersedes `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`**,
written ~40 minutes earlier in the same session. That file's timestamp is
approximate and sorts after this one; this document is the newer of the two. Its
§"Decisions and rationale" (nine D4.3 decisions) holds unchanged and is **not
repeated here** — read it. What this file adds: the push, a live HTTPS tunnel, and
the passkey constraint that makes the hardware smoke a two-account exercise.

## Mission and current status

**Desired outcome.** Deliver CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor:** _Phase 3: D4.3 shipped and pushed; hardware smoke
tunnel is live and configured; D5 is next._

The recommended order is **the hardware smoke first, then D5** — see risk 1. The
tunnel exists specifically so that is possible today.

**Done.**

- Phases 1 and 2 — complete.
- Phase 3 slices A, B, C1 — complete.
- Slices D0-D1.5, D2, D3, D4.1, D4.2 — complete.
- **D4.3 (`flag_pain`, `substitute_exercise`) — complete, reviewed, and PUSHED.**
  `origin/main` and `main` are in sync at `cd5eca2`.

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

- Repo root `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`,
  HEAD `cd5eca2b6705d85e2850a0b248f44e1aad62a00f`.
- **Working tree clean** (`git status --short` empty).
- **In sync with the remote** (`git rev-list --left-right --count
origin/main...main` → `0 0`). This session's work was pushed as
  `015453c..cd5eca2`.
- `pnpm verify` **exit 0 — 52 files, 616 tests**. `pnpm test:integration`
  **exit 0 — 20 files, 303 tests**, green on three consecutive runs.
- `/workout` is still `○ (Static)`; route list unchanged; **three** precached
  routes (`/today`, `/workout`, `/~offline`).

**Three processes are running and are NOT owned by the successor. Ask before
killing any of them.**

1. **The production standalone server on port 3000** — started via
   `pnpm start:standalone` with `DATABASE_URL` sourced from `.env.local` and
   `APP_URL` / `PASSKEY_ORIGIN` / `PASSKEY_RP_ID` overridden to the tunnel host.
   **This is a deliberately non-default configuration; it exists only for the
   smoke test.** Restarting it without those overrides breaks passkeys on the
   tunnel.
2. **A `cloudflared` quick tunnel** giving the server a public HTTPS URL.
3. OrbStack with `cyclefit-dev-postgres` healthy on 5433; `exercises` = 3240.

**Why production mode and not `pnpm dev`.** The service worker is never
registered in development —
`src/features/pwa/service-worker-registrar.tsx:20` returns early unless
`NODE_ENV === "production"`. A tunnel over `next dev` would test nothing about
offline behaviour, which is the entire point of the smoke. `next start` also
refuses to serve `output: "standalone"` correctly (it warns and misbehaves), so
`pnpm start:standalone` is the right artifact — it is what the container and the
e2e suite both use.

**Database contents.** 1 desktop user (1 credential, 1 profile, 13 equipment
rows, 1 check-in), a 14-day active cycle starting 2026-09-01 with 16 planned
exercises across training days 0/2/4/7/9/11, and **0 workout sessions** — nothing
has been logged. One unused, unexpired invite exists, minted this session for the
phone.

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

**3 — The phone registers a SECOND account, and that is unavoidable.** A passkey
is bound to its WebAuthn Relying Party ID. The desktop credential is bound to
`localhost`, so it cannot authenticate on any other origin —
`src/server/env.ts:54` says outright that changing `PASSKEY_RP_ID` after passkeys
exist breaks them. Registration on the tunnel host therefore creates a new user
(`src/app/api/auth/webauthn/verify/route.ts:92-116`: an invite mints a user; only
an already-signed-in session can add a credential). **Rejected: deleting the
desktop user** to re-enter the first-user bootstrap window — destructive, and it
would take the working desktop login with it.

**4 — The invite was minted directly rather than through the UI.** Creating one
through `/settings/invites` requires being signed in, which requires the
localhost passkey, which requires the server still be configured for localhost —
a circular dependency with the reconfiguration in decision 3. `hashToken` is
HMAC-SHA256 keyed with `AUTH_SECRET` (`src/server/auth/invites.ts:19`), so the
row was inserted with a locally computed hash and the plaintext token handed to
the user once. No secret was printed to the transcript.

**5 — The tunnel hostname and invite token are kept out of committed
documentation.** They are a live entry point into a running local server. They
are recorded in the session scratchpad instead.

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

1. **Nothing offline has EVER run on hardware, across slices A through D4.3.
   Deferred three times.** `kongming`'s framing, and the reason for the ordering
   recommendation: **D5's cold-start e2e will encode assumptions about Safari
   IndexedDB persistence, PWA cookie behaviour and cold-start rendering that have
   never once been observed on a device.** Write it first and you are writing
   assertions against a simulation, then re-planning when the phone disagrees.
   _Owner:_ user. The tunnel and a seeded cycle now remove every excuse except
   time.
2. **The tunnel hostname is ephemeral, and the passkey is bound to it.** A
   `cloudflared` quick tunnel gets a new hostname on every restart. When it
   changes, `PASSKEY_RP_ID` no longer matches and the phone's credential stops
   working. **Do the whole smoke in one tunnel session.** If it must survive
   restarts, use a named Cloudflare tunnel or Tailscale with a stable hostname
   and set the three env vars to that instead.
3. **The running server is deliberately misconfigured relative to normal local
   development.** `APP_URL`, `PASSKEY_ORIGIN` and `PASSKEY_RP_ID` point at the
   tunnel. Restart it without those and the tunnel's passkeys break; restart it
   _with_ them and localhost sign-in breaks. Neither is wrong — they are two
   different setups, and only one can be live at a time.
4. **An unused invite is live for seven days.** It grants account creation on the
   instance. Revoke it after the smoke (`delete from user_invites where used_at
is null`) if it goes unused.
5. **The phone's account starts empty** — no profile, no equipment, no cycle. The
   logger would open to "no workout in progress" and the substitution picker would
   correctly offer nothing, which is easy to mistake for a bug. Run the prepared
   seed immediately after registration.
6. **Mutation testing cannot catch a test that asserts on the wrong element.**
   Two DOM assertions in D4.3 were satisfied by the picker's own markup rather
   than the card's name; a reviewer found it by reading. Where a child component
   renders inside a parent's testid, assert on a testid the child cannot satisfy.
7. **`user_exercise_preferences` and `exercise_import_records` reference
   `exercises` and are cleared by neither `resetCatalog` nor `resetWorkouts`.**
   Nothing populates them in the integration suites today, so the order
   dependence `d51d4c5` fixed is one populated table away from returning.
8. **`kongming`'s dissent on the pain flag is unresolved.** It argued for
   clearing the flag on substitution rather than relabeling the card, on the
   grounds that relabeling launders an observation. The user chose relabel; Phase
   4 must settle the flag's horizon regardless.
9. **`flag_pain.note` writes to `exercise_logs.notes`** — the same column the
   exercise's own note uses. Decide separate column versus prefix before building
   a pain-note UI, or one will silently overwrite the other.
10. **D6 is planned but not scheduled**, and its two internal blockers stand: who
    defines the equipment categories, and whether the settings screen ships in the
    same slice. `/inspiration` should stay out of the nav until Phase 6.

## Exact next actions

1. **First safe step:** verify this document against the repo — `git status
--short` empty, `git rev-parse HEAD` → `cd5eca2`, and `git rev-list
--left-right --count origin/main...main` → `0 0`. Then confirm the three
   processes from §"Current state" are still alive: `curl -s -o /dev/null -w
'%{http_code}' http://localhost:3000/api/health` → 200, and `pgrep -f
'cloudflared tunnel'` non-empty. **Do not kill either without asking.**
2. **Read the superseded handoff's §"Decisions and rationale"** —
   `plans/handoffs/phase-03-slice-d5-and-hardware-smoke-20260901-1100.md`. Its
   nine D4.3 decisions are not repeated here, and several are load-bearing for
   D5 (notably that Drizzle omits `undefined` from the `SET` clause, and the
   modality/laterality invariant that keeps set rows stable across a swap).
3. **If the smoke is going ahead**, read the tunnel URL and invite token from the
   scratchpad (§"Source pointers"), then hand the user: the URL, the token, and
   the sequence — open the URL on the phone, register at `/register?invite=<token>`
   with a display name, Add to Home Screen, then say when registration is done.
4. **Immediately after registration**, seed the phone's account:
   `docker exec -i cyclefit-dev-postgres psql -U cyclefit -d cyclefit -v
ON_ERROR_STOP=1 < <scratchpad>/seed-phone-user.sql`. It is idempotent and
   targets the newest user without a cycle. Verify `/today` on the phone shows
   "Upper A" before the user leaves for the gym.
5. **The smoke itself** (owner: user; half a day): install to home screen, start a
   session online, airplane mode, force-quit, cold-start reopen, log a strength
   set and a timed set, rest timer through a two-minute screen lock, confirm Wake
   Lock, substitute an exercise offline, flag pain, reconnect, watch the drain,
   verify the ledger. Record what breaks; that list re-scopes D5.
6. **Tear down when finished:** stop `cloudflared`, stop the standalone server,
   and either revoke the invite or note it as used. If the user wants localhost
   development back, restart without the three env overrides — plain
   `pnpm dev` is enough for anything that is not offline behaviour.
7. **If D5 instead:** `finish_session`/`abandon_session` are already applied
   server-side, as D4.3's were. Both kinds will need adding to
   `PROJECTED_OPERATION_KINDS` — but note `resolveBaseSession` **already** reads
   end operations from the queue (`isEndedInQueue`), so a session resolves to null
   before any projection runs. Check that interaction before writing an applier
   that will never see its own operation.
8. Keep `pnpm verify` green; run `pnpm format` before the gate; stage commits with
   explicit paths and verify each in isolation.
9. **Mutation-test every behavioural claim, and read the tests too** — risk 6.
10. **Name working backups for what they hold.** An hour was lost this session to
    a `cp` restore that clobbered a finished change and its test, leaving a
    half-present state whose symptoms read like a database problem for several
    runs. `git status` before believing any diagnosis.

## Source pointers

**Session scratchpad** (holds the two values excluded from this artifact):
`/private/tmp/claude-501/-Users-thiennguyen-Documents-GitHub-CycleFit/83df8f57-4500-464d-b171-3a7258843761/scratchpad/`

- `seed-phone-user.sql` — the post-registration seed (action 4).
- `seed-cycle.sql` — the desktop account's cycle, for reference.
- `cyclefit-dev-20260901-095924.sql` — 175 MB pre-seed database backup.
- The tunnel URL and invite token were written to `/tmp/tunnel-url.txt`,
  `/tmp/tunnel-host.txt` and `/tmp/invite-token.txt`. **These are in the system
  temp directory and may not survive a reboot** — if they are gone, the tunnel
  hostname is recoverable from the `cloudflared` process output and a new invite
  can be minted the same way (decision 4).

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
