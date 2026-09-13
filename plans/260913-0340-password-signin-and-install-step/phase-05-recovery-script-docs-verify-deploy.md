---
phase: 5
title: "Recovery script, docs, verify and deploy"
status: in-progress
priority: P1
effort: "6h"
dependencies: [1, 2, 3, 4]
---

# Phase 5: Recovery script, docs, verify and deploy

## Overview

Give the operator a password reset that runs inside the runtime image, make
the image tracing test enforce that it ships, update every owning document
and record the decision as an ADR, run the full gate in a throwaway worktree,
then deploy to the TrueNAS VM and prove registration and sign-in at the
public origin.

## Requirements

- Functional: `node scripts/set-password.ts <username>` reads the new
  password from stdin (never argv), validates it with `passwordSchema`,
  writes through `setPassword`, revokes all sessions for that user, prints
  one confirmation line, exits non-zero with a clear message for an unknown
  username or an invalid password. Runs via
  `docker compose run --rm -T web node scripts/set-password.ts <username>`.
- Non-functional: no secret ever printed or logged; the script and every
  module it imports are inside `outputFileTracingIncludes["/api/health"]`
  and `tests/unit/runtime-image-tracing.test.ts` walks from it; docs use
  placeholders only; `pnpm verify` runs in a throwaway worktree, never in the
  tree where `next dev` runs; the VM database is backed up before the
  migration; no process the user started is stopped.

## Architecture

- `scripts/set-password.ts` — same preamble as `scripts/backfill-records.ts`:
  own `Pool` from `DATABASE_URL`, `drizzle(pool, { schema })`; import
  `passwordSchema` from `src/lib/auth/password.ts`, `setPassword` and a
  `findUserIdByUsername` helper from `src/server/auth/password.ts`. Session
  revocation cannot use `destroyAllSessionsForUser` (it sits in `session.ts`
  behind `server-only`), so the script deletes that user's `sessions` rows
  directly through its executor, three lines that keep it off `server-only`.
  Read stdin fully
  when not a TTY; when a TTY, prompt "New password: " with echo muted via
  `readline` and `output.write` suppression, and prompt twice, refusing a
  mismatch.
- `next.config.ts` — add `./scripts/set-password.ts` plus
  `./src/server/auth/**/*` to the `/api/health` includes if the walk reaches
  files not already covered; run the tracing test to learn the exact gap
  rather than guessing.
- `tests/unit/runtime-image-tracing.test.ts` — add `scripts/set-password.ts`
  to the roots it walks.
- Docs (smallest owning surface each):
  - `docs/ARCHITECTURE.md` "Auth": username + password beside passkeys,
    scrypt parameters, per-username limiter and its trade-off, retired
    passkey registration, last-method guard.
  - `docs/PRODUCT_SPEC.md`: auth section and the first-run journey
    (register → install step → onboarding), Settings security rows.
  - `docs/TRUENAS_DEPLOYMENT.md` break-glass: the compose reset command with
    `<username>` placeholder, note that stdin is used, a `psql` query to
    list usernames for the person who forgot theirs, and keep the SQL path
    only for the passkey-only case.
  - `docs/PWA.md` §4: the install walkthrough after registration replaces
    the "first visit" wording; the Today card remains the reminder; iOS
    separate cookie jar and the re-sign-in note.
  - `docs/DECISIONS/0008-username-password-with-scrypt-beside-passkeys.md`
    plus the README row: context, decision (option A), alternatives B/C from
    the brainstorm, consequences.
  - `README.md` if it states passkey-only auth.
- Parent plan `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`:
  Phase 1 row gains "child plan … shipped <date> (<commits>)" like Phases
  5–7; the deployment paragraph's "passkey registration and login have not
  been exercised" line is replaced by what was verified.

## Related Code Files

- Create: `scripts/set-password.ts`,
  `docs/DECISIONS/0008-username-password-with-scrypt-beside-passkeys.md`
- Modify: `next.config.ts`, `tests/unit/runtime-image-tracing.test.ts`,
  `docs/ARCHITECTURE.md`, `docs/PRODUCT_SPEC.md`, `docs/TRUENAS_DEPLOYMENT.md`,
  `docs/PWA.md`, `docs/DECISIONS/README.md`, `README.md` (if needed),
  `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`, this
  plan's `plan.md` (validation log, criteria ticks).
- Delete: none.

## Implementation Steps

1. Write the script; run it locally against the dev database
   (`printf '%s' "<a test password>" | node --env-file-if-exists=.env --env-file-if-exists=.env.local scripts/set-password.ts <username>`)
   and sign in with the new password on the dev server.
2. Extend the tracing test; fix `next.config.ts` until it passes.
3. Write the docs and ADR; verify every command in the runbook against the
   compose file and script names.
4. Full gate in a throwaway worktree: `git worktree add ../cyclefit-verify HEAD`
   (or the EnterWorktree tool), `pnpm install --frozen-lockfile`,
   `pnpm verify`, then `pnpm test:integration` (single process) and
   `pnpm test:e2e` against the standalone build from that worktree; remove
   the worktree afterwards. Never run the build in the tree serving :3000.
5. Commit in focused conventional commits per phase (no plan or phase labels,
   subject-only, no trailers), push.
6. Deploy on the VM over the `cyclefit-vm` ssh alias, one command per ssh
   call, `ssh -n` for anything nested:
   `cd ~/cyclefit && git pull --ff-only` → `./scripts/build-image.sh` (watch
   the log in the background; the VM has dropped off the network mid-build
   before) → `./scripts/backup.sh` and confirm the dump → `docker compose stop web`
   → `docker compose run --rm web node scripts/db-migrate.ts` → `docker compose up -d`
   → `docker compose ps` healthy → `curl -fsS http://<vm-ip>:3000/api/health`.
7. Verify at the public origin: the instance has no users, so `/` redirects
   to `/register`; create the admin account with a real username and a
   password the user chooses (never typed into this chat), land on
   `/install`, continue, sign out, sign in with the password, confirm a wrong
   password shows the generic error. Then run the reset script in the image
   against a throwaway second account created with an invite, or against the
   admin only if the user asks.
8. Record the outcome in this plan's validation log and the parent plan; run
   `ak plan validate` and mark phases complete through the CLI.

## Success Criteria

- [ ] `docker compose run --rm -T web node scripts/set-password.ts <username>` succeeds inside the runtime image on the VM; the new password signs in; all other sessions for that user are gone.
- [ ] `tests/unit/runtime-image-tracing.test.ts` walks the script and passes.
- [ ] `pnpm verify`, `pnpm test:integration` and `pnpm test:e2e` green in the throwaway worktree.
- [ ] ARCHITECTURE, PRODUCT_SPEC, TRUENAS_DEPLOYMENT, PWA, DATA_MODEL, ADR 0008 and its README row updated; no real hostname, address or secret in any doc.
- [ ] VM: image rebuilt, backup taken, migration applied, containers healthy, registration and password sign-in verified at the public HTTPS origin, `/install` shown after registration.
- [ ] Parent plan Phase 1 row links this child with the shipping commits; this plan's criteria ticked from evidence only.

## Risk Assessment

- The image build on the VM has taken long and the VM has dropped off the
  network mid-build once; run the build in the background with a log and
  poll with a background `until ssh` loop rather than a long foreground
  command.
- `docker compose run` with `-T` disables the TTY, which the script must
  handle by reading stdin to EOF; the TTY prompt path is for a person at the
  console. Both are exercised: `-T` with a pipe on the VM, TTY locally.
- Session revocation in the script removes the operator's own session too if
  they reset their own account; documented in the runbook as expected.
- Deploying a migration that constrains `users.username` on a database with
  users would matter on a re-used instance; the VM has none, and the backup
  taken in step 6 is the rollback (`scripts/restore.sh`).
