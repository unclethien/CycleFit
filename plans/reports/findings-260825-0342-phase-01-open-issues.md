# Phase 1 open issues

**Status 2026-08-25: items 1, 2, 7 and 8 are FIXED** (see "Resolved" at the end).
Items 3-6 and the unverified list remain open.

Date: 2026-08-25 · Source: code review run during Phase 2 Slice A
Decision: user chose to log these and decide later, keeping Slice A's scope clean.

All eight were **verified in this session**, not taken on trust —
the same review also produced one "blocker" that turned out to be an artifact of
a sub-agent's own uncommitted edit, so every claim below was re-checked by hand.
None is in Slice A's code. Items 1-6 are in Phase 1 code already committed;
items 7-8 were found by running the suite and a database reset during Slice A.

Threat model context: single-user, self-hosted, single-tenant, not yet exposed on
a public origin and holding no third-party data. That lowers urgency but does not
make the auth items untrue — the app is designed for an internet-reachable
HTTPS origin (`docs/TRUENAS_DEPLOYMENT.md`).

## 1. Revoking a passkey does not end its sessions — HIGH

`src/server/auth/session.ts` defines `destroyAllSessionsForUser`, documented as
"used when a credential is revoked". Verified: the symbol appears exactly once
in `src/`, `tests/`, and `e2e/` — its own definition. No caller.

`removePasskey` deletes the credential row only. A lost phone's session cookie
stays valid for the rest of `SESSION_TTL_DAYS` (75), so the settings UI presents
a revocation that does not actually revoke access.

Fix: call it from `removePasskey`, inside the same transaction. Decide whether it
should drop every session or every session except the caller's.

## 2. Last-passkey guard has no lock — HIGH

`src/server/auth/passkeys.ts:66-74`. Inside the transaction, a plain
`select count(*)` decides whether this is the last passkey. Under READ
COMMITTED, two concurrent deletes of two *different* passkeys both read 2, both
pass `<= 1`, both delete, and the account is left with zero credentials — the
lockout the guard's own comment says it exists to make unreachable.

The codebase already knows the answer: `src/server/auth/webauthn.ts:187` takes
`pg_advisory_xact_lock(REGISTRATION_LOCK_KEY)` for the equivalent count check,
noting the count must be verified inside the lock rather than trusted. This is
the same class of bug that was caught and fixed in `isFirstUser` during Phase 1.

Fix: take an advisory lock keyed on the user id before counting, or
`select ... for update` the credential rows.

## 3. Rate limit keyed on a spoofable header — MEDIUM

`src/server/http/rate-limit.ts:90-97`. `clientKey` takes the leftmost
`X-Forwarded-For` hop with no trusted-proxy allowlist, hop count, or IP
validation. Behind an appending proxy (nginx `proxy_add_x_forwarded_for`, the
default in Nginx Proxy Manager / Traefik / Caddy) the header becomes
`<client-supplied>, <real-ip>`, so the attacker's value is selected and every
request gets a fresh bucket — defeating the 20-per-60s limit on
`/api/auth/webauthn/options` and `/verify`.

`docs/TRUENAS_DEPLOYMENT.md` deliberately ships no proxy config, so the
deployment cannot currently promise overwrite mode either.

Fix: take the rightmost hop, or a configured hop count, and validate it parses
as an IP. Document the required proxy behavior alongside it. Secondary: the
no-header fallback collapses all direct callers into one shared `auth:unknown`
bucket.

## 4. Service worker responds twice for /api/* — MEDIUM

`src/app/sw.ts:54-61`. The hand-rolled listener calls
`event.respondWith(fetch(...))` for same-origin `/api/` paths, then
`serwist.addEventListeners()` registers another listener. Both receive every
`FetchEvent` — registration order does not exclude the second one, contrary to
the comment at line 51-52. `defaultCache`'s `apis` NetworkFirst rule matches
same-origin `/api/` GETs and calls `respondWith` on an already-answered event,
throwing `InvalidStateError` per request. The response still arrives from the
custom handler, so the symptom is a stream of uncaught service-worker
exceptions rather than a broken request.

Fix: express the exclusion as a `NetworkOnly` entry at the front of
`runtimeCaching` and drop the custom listener, removing the ordering assumption.

## 5. `refetchOnReconnect` contradicts its own comment — MEDIUM

`src/lib/query/client.ts:30-32`. Verified verbatim:

```
        // The gym has no signal. A refetch on every reconnect blip would
        // stampede; the Phase 3 sync engine drives reconciliation instead.
        refetchOnReconnect: true,
```

`refetchOnWindowFocus` is a separate line above, so the comment cannot be read
as applying to anything else. On the target device profile — a phone flapping
between signal and no signal in a gym — this produces exactly the stampede the
comment forbids.

Fix: set it to `false` to match the stated intent, or correct the comment if
`true` was deliberate. One of the two is wrong.

## 6. Expired sessions are never deleted — LOW

`src/server/auth/session.ts` defines `sweepExpiredSessions`, documented as
"cheap enough to run opportunistically from auth routes". Verified: one
occurrence, its definition, no callers — unlike its sibling
`sweepExpiredChallenges`, which is genuinely called from
`src/app/api/auth/webauthn/options/route.ts`.

Session reads filter expired rows out with a predicate rather than deleting
them, so the table grows for the life of the instance. Harmless at single-user
scale; it is a dead-code / stated-intent mismatch more than a live defect.

Fix: call it where `sweepExpiredChallenges` is already called, or delete it and
drop the claim from the docstring.

## 7. The e2e suite is not self-isolating — MEDIUM

Found by running it (2026-08-25). `pnpm test:e2e` failed on
`e2e/auth.spec.ts:21` — "first visitor registers" — because a user left over
from an earlier run still sat in `cyclefit_e2e`. With any user present,
registration is invite-only, so the app redirects to `/login` and the assertion
on `/register` times out.

Truncating the identity tables made all 15 tests pass, so nothing is broken in
the app. The defect is that the suite depends on ambient database state: it can
fail for reasons unrelated to the change under test, which is the failure mode
that teaches people to ignore red runs.

Note the integration suite already solves this — `tests/integration/*.test.ts`
each reset their own tables in `beforeEach`.

Fix: reset identity tables in a Playwright global setup (or a fixture) the way
the integration suite does, so a run starts from a known state. Use `DELETE`,
not `TRUNCATE ... CASCADE` — see the next item.

## 8. `TRUNCATE users CASCADE` destroys the exercise catalog — MEDIUM (operational)

Noticed via Postgres' own notice while clearing the e2e database:

```
NOTICE:  truncate cascades to table "exercise_embeddings"
```

`TRUNCATE ... CASCADE` does **not** honour `ON DELETE SET NULL`. It truncates
every table with a foreign key into the target, transitively. Because
`exercises.created_by` references `users`, truncating `users` empties
`exercises` — and from there `exercise_embeddings`, `exercise_muscles`, and
every other join table.

So a plausible "reset the accounts on this instance" command silently discards
the whole Knowledge Base: 3,240 rows plus a five-minute embedding backfill.
`DELETE FROM users` is safe by contrast — it honours the FK action and merely
nulls `created_by`.

Nothing in the codebase currently does this; the risk is operational, and it is
sharpest precisely where someone is already improvising against a real database.

Fix: say so in `docs/BACKUP_RESTORE.md` next to the existing restore guidance,
and prefer `DELETE` in any documented reset procedure. A backup first
(`./scripts/backup.sh`) is the actual safety net.

## Also reported, not yet verified

Cut from the review's own output for its finding cap, recorded here so they are
not lost. **These have NOT been checked against source** and may be wrong:

- `findExisting` is unscoped by source, so an import could in principle match
  and overwrite a hand-authored exercise. Latent today — the importer is the
  only writer to `exercises` until Slice B adds the custom-exercise form, which
  is exactly when it would start to matter.
- iPadOS detection gap in `install-guidance.tsx` showing iPad users install copy
  for a Safari menu that differs.
- An unguarded insert in `verifyAdditionalCredential` surfacing a raw 500
  instead of the structured `apiError` shape.
- A narrow shared-browser window where an added passkey binds to the
  verify-time session user rather than the challenge's stored `userId`.
- Milestone labels in migration filenames (`0001_m0_…`, `0002_m1_…`) and in some
  code comments, against the "stable code artifacts" rule.

## Suggested sequencing

Items 1 and 2 are auth-correctness and cheap; they fit naturally before Phase 3
starts writing real workout data. Item 3 matters the moment the instance is
reachable from the internet. Item 7 is worth doing before the Slice B e2e
journeys are written, so they start from a clean state rather than inheriting
this. Item 8 is a one-paragraph doc change. Items 4-6 are cleanups. The `findExisting` scoping
item above should be resolved *within Slice B*, since that is the slice that
introduces a second writer to `exercises`.

## Resolved 2026-08-25

Fixed in the batch after Slice A, each proven by a mutation that turns the
suite red:

- **1 — passkey revocation now ends sessions.** `removePasskey` revokes the
  user's other sessions in the same transaction as the credential delete, so a
  revocation cannot be lost while the delete commits. The current request's
  session is preserved, because sessions carry no reference to the credential
  that created them — revoking all *except* the caller's ends access on every
  other device without signing the owner out of the one they are using. The
  cookie is read in the route and passed in, not read inside `removePasskey`:
  `cookies()` throws outside a request scope, which would make the function
  unusable from a test or a script. `RemovePasskeyResult` gained
  `sessionsRevoked` and the DELETE endpoint now returns it — additive, and the
  existing test was updated to pin the new shape.
- **2 — last-passkey guard is now serialized.** The count runs under
  `pg_advisory_xact_lock(key, hashtext(user_id))`, mirroring the first-user
  check in `webauthn.ts`. Keyed per user so two different accounts never block
  each other. The regression test fans out 8 concurrent removals rather than 2:
  with a pair the interleaving is often serialized by chance and the mutation
  survived, with 8 it is caught on every run.
- **7 — the e2e suite resets itself.** `e2e/support/reset-database.ts` runs as
  Playwright's `globalSetup`. Verified by reproducing the original failure
  first: with leftover users present the suite now passes where it previously
  failed on "first visitor registers".
- **8 — the TRUNCATE hazard is documented.** `docs/BACKUP_RESTORE.md` now has a
  "Never `TRUNCATE ... CASCADE` on this schema" section with the safe `DELETE`
  sequence.
