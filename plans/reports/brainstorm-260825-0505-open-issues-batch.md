# Brainstorm — pre-Slice-B open-issues batch

Captured 2026-08-25 05:05 America/Chicago. HEAD `5ce6df5`, branch `main`.

## Contract

**Outcome.** Every open item in
`plans/reports/findings-260825-0342-phase-01-open-issues.md` (items 3-6 and the
five previously-unverified entries), plus the `findExisting` scoping risk from
`plans/handoffs/phase-02-slice-b-20260825-0500.md`, is fixed and proven — before
any Slice B implementation resumes.

**Constraints.**

- `pnpm verify` green throughout; every new guard proven red-then-green by
  mutation (several tests in this repo were vacuous until mutated).
- Additive schema only. `generate` + `migrate`, never `drizzle-kit push`.
- Back up (`./scripts/backup.sh`) before anything touching the live dev database.
- Docs authority order unchanged: PRODUCT_SPEC → ARCHITECTURE/DATA_MODEL → phase file.
- No subagents unless the user authorizes them per-task.

**Non-goals.** Slice B itself (repositories, search service, API routes, library
UI, custom-exercise form). Physical-device passkey verification and TrueNAS
validation — both need hardware.

**Acceptance.** Each item has a committed fix with a test that fails when the fix
is reverted, or a one-line deferral recorded in the findings report with its
reason.

## Verification performed at brainstorm time

Each claim below was checked against source this session, not taken from the
report. Four of the five "not yet verified" entries are real.

| Item                       | Status                       | Evidence                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #3 rate limit spoofable    | confirmed                    | `rate-limit.ts:91-97` — `split(",")[0]`, no allowlist, no IP validation                                                                                                                                                                                                                                                             |
| #4 SW double `respondWith` | confirmed                    | `sw.ts:54-61` custom listener + `serwist.addEventListeners()` both receive every `FetchEvent`                                                                                                                                                                                                                                       |
| #5 `refetchOnReconnect`    | confirmed                    | `query/client.ts:30-32`, verbatim, under a comment forbidding it                                                                                                                                                                                                                                                                    |
| #6 `sweepExpiredSessions`  | confirmed                    | `session.ts:173` is the only occurrence; sibling `sweepExpiredChallenges` _is_ called from the options route                                                                                                                                                                                                                        |
| `findExisting` scoping     | confirmed, worse than logged | `byExternalId` **is** source-scoped; `bySlug`/`byNormalizedAlias` (`importer.ts:154-172`) load every exercise. A match yields `status: "updated"` (`importer.ts:781-789`) → overwrite. `exercises.slug` is `.unique()` (`schema/exercises.ts:128`), so merely excluding custom rows trades the overwrite for a constraint violation |
| unguarded insert           | confirmed                    | `webauthn.ts:276` bare `db.insert`, no try/catch, unlike `verifyRegistration` above it. Duplicate `credentialId` escapes as a raw 500 instead of `apiError`                                                                                                                                                                         |
| challenge binding          | confirmed                    | `authChallenges.userId` stored (`webauthn.ts:44-55`) but `consumeChallenge` never reads it; credential binds to `getSessionUser()` at verify time (`verify/route.ts:76-80`). Column exists and is unused                                                                                                                            |
| iPadOS detection           | confirmed                    | `install-guidance.tsx:69-72` UA regex; iPadOS 13+ Safari reports a Mac UA, so iPads get generic browser-menu copy                                                                                                                                                                                                                   |
| migration milestone labels | present                      | `0001_m0_identity_auth_profile.sql`, `0002_m1_exercise_knowledge_base.sql`                                                                                                                                                                                                                                                          |

## Decisions

**Scope — all code items plus the migration renames.** User's call. The rename
risk was raised (renaming applied migrations can desynchronize drizzle's journal
against a database holding 3,240 rows) and reaffirmed. Mitigation, in order:
verify against `node_modules/drizzle-orm` whether the migrator hashes file
_content_ or the filename/tag; back up; rename + update `meta/_journal.json`;
prove `pnpm db:migrate` is a no-op against the live database. **If the hash turns
out to be filename-derived, stop and report rather than improvise.**

**Import collision — skip and warn.** Scope the slug/alias index to
source-owned exercises. An import row colliding with a hand-authored exercise is
reported as a conflict and never written. Chosen over slug disambiguation (adds
near-duplicate catalog entries and new suffixing logic) and partial update (most
code, still mutates user rows). This is the only option where the importer is
structurally incapable of damaging user-authored work.

**Tracked workbook — leave it, note the exception.** The repo is private and
`.dockerignore` keeps the file out of images, so nothing is leaking. Amend
`docs/DATA_SOURCES.md` to record that the workbook is tracked in this private
repo, so the doc stops contradicting the tree. No history rewrite.

**Migration labels rule vs. journal integrity** — see scope decision above; the
"stable code artifacts" rule wins, guarded by the stop condition.

## Work order

Cheapest and most independent first; the two riskiest last, so a failure there
does not strand a pile of unverified small fixes.

1. `refetchOnReconnect: false` — one line, matches its own comment.
2. Call `sweepExpiredSessions` where `sweepExpiredChallenges` is already called.
3. Guard the insert in `verifyAdditionalCredential`; return the structured
   `apiError` shape on a duplicate credential.
4. Bind an added passkey to the challenge's stored `userId`, not the verify-time
   session user. Reject a mismatch.
5. iPadOS detection: `maxTouchPoints` heuristic alongside the UA regex.
6. Rate limit: `TRUSTED_PROXY_HOPS` (default 1) + IP-parse validation + the
   required proxy behavior documented in `docs/TRUENAS_DEPLOYMENT.md`.
   Chosen over rightmost-hop because rightmost collapses to a single bucket
   behind two proxies (e.g. Cloudflare → NPM), and the deployment proxy config
   is still unwritten.
7. Service worker: `NetworkOnly` entry at the front of `runtimeCaching`, drop the
   custom `fetch` listener and its ordering assumption. Needs a real browser
   check, not just a passing suite.
8. `findExisting` scoping + skip-and-warn conflict status, with an integration
   test that imports over a hand-authored exercise and asserts it is untouched.
9. Migration renames, under the stop condition above.
10. Docs: `DATA_SOURCES.md` workbook exception; findings report updated with
    per-item resolutions.

## Unresolved questions — both resolved during implementation

- **Does drizzle 0.45.2 hash migration content or the journal tag?** Content.
  `node_modules` is context-blocked, so this was settled empirically instead:
  all four `__drizzle_migrations.hash` values match `shasum -a 256` of the
  corresponding files byte for byte. The rename was then verified end to end —
  `db:migrate` against the live database left 4 rows with an unchanged
  `max(created_at)` and 3,240 exercises intact.
- **How to observe the service-worker `InvalidStateError`?** It cannot be, from
  Playwright — there is no service-worker exception event to listen for. Two
  behavioral guards were built and discarded as vacuous (a console-error
  listener, and a request-count assertion that reports 2 in both shapes because
  the second request is the worker's own passthrough fetch). Guarded
  structurally instead, confirmed red against the old shape, and the limitation
  is recorded in the test's own docstring rather than left implied.
