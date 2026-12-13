# CycleFit Architecture

## Shape

Next.js App Router **modular monolith**, one deployable, one primary database.

```
Browser (installed PWA, offline-capable)
  │  Server Components (reads) · Route Handlers (mutations/API) · TanStack Query (interactive state)
  ▼
src/app            thin routes — no domain logic
src/features/*     feature UI + hooks (client)
src/domain/*       PURE functions: progression, metrics, planning validation — no IO, no React
src/server/*       services, repositories, auth, ai gateway, media, imports — server-only
  ▼
Drizzle ORM → PostgreSQL + pgvector
External: OmniRouter (existing service; AI calls only, via AiGateway)
```

Forbidden without a documented decision: microservices, K8s, GraphQL, Redis,
Convex, separate backend/AI service, second primary DB.

## Repository structure

```
src/
  app/          # routes, layouts, route handlers (thin)
  components/   # shared UI primitives
  features/     # feature UI and client hooks, one folder per screen area
  domain/       # pure, unit-tested, framework-free
  server/       # server-only (import "server-only"): auth, db, repositories,
                # services, ai, media, imports, http, workouts, ...
  lib/          # client-safe helpers: query client + key factories, offline
                # queue and sync engine, per-feature view logic
drizzle/        # generated SQL migrations
docs/  scripts/  tests/  e2e/
```

The sub-folders are deliberately not listed: a copy of the directory tree goes
stale with the first rename. The folders themselves are the authority (`ls src/server`),
and README.md "Repository layout" gives the same one-level map.

Rules: domain rules never in React components; route handlers stay thin
(parse → authz → service → response); DB code server-only; `unknown` + Zod at
every untrusted boundary (AI output, imports, request bodies, media metadata).

## Data-flow patterns

**Reads (default — Server Components):** page → application service →
repository → Drizzle. Used for Today initial load, cycle summaries, profile,
settings, exercise detail, history pages. `/stats` is one of these: the shell
already holds a connection, so the first page of the History segment's rows
comes back with the page; "Load more" asks `GET /api/stats/history?cursor=` for
the pages after it (keyset on `(started_at, id)`), so every workout is
reachable. `/plan` is the same: the page lists plans in flight and the latest 26
cycles, and "Show older plans" asks `GET /api/cycles/older?cursor=` for the
finished cycles before them (keyset on `(starts_on, id)`), so a cycle is never
reachable only by its address. The Progress picker lists the 300 most recently
trained lifts and says so when more exist (`truncated`); it has no age window.

**Interactive state (TanStack Query):** active workout, workout mutations,
exercise search, filtering, inspiration processing status, plan-draft
interaction, AI status, background refetch, and the Stats aggregates
(`/api/stats/heatmap`, `/api/stats/muscles`, `/api/stats/exercises` and
`/api/stats/exercise/:id/e1rm`), each of which reads a window the user changes
on the spot. The aggregation is SQL in `server/stats/repository.ts`, never rows
summed in the browser. React → TanStack Query → Route
Handler → service → repository. DB is authoritative; cache never source of
truth; query keys include ALL state affecting results (key factories in
`lib/query/keys.ts`); optimistic updates only where rollback is safe; errors
visible + retryable; workout data never silently lost.

**Mutations (Route Handlers, not Server Actions):** every workout mutation is a
POST Route Handler accepting a client-generated UUIDv7 `operationId`.
Idempotency via `client_operations` ledger (insert-on-conflict-return-stored).
Route Handlers chosen because Server Action IDs are per-build — queued offline
operations must replay safely across redeploys.

The claim, the apply and the result write happen in ONE transaction. Read
literally, insert-then-read-the-stored-result leaves a window where a replay
arriving mid-apply finds a row whose `result` is still null and answers null as
though that were the answer; one transaction makes the replay block on the key
until the first commit instead. A rejected operation therefore leaves no ledger
row at all, so a manual retry of a permanently-failed operation re-attempts it
rather than reading back an empty result.

**Offline (see OFFLINE_SYNC.md):** Dexie (IndexedDB) pending-op queue; write
local first, then network; sync engine drains queue on reconnect/reopen/
visibilitychange. Service worker (Serwist) provides app shell + offline route.

**AI (see AI_ARCHITECTURE.md):** DB → deterministic metrics → allowed actions →
AiGateway → structured output → Zod → domain validation → user review →
transactional write. AI never touches Drizzle.

## Table views

TanStack Table for data-heavy admin surfaces only: import preview/errors,
candidate matching, AI run history, desktop history. Server-side
pagination/sort/filter/search (manual modes) — never load thousands of rows to
filter client-side. The exercise library is a list, not a table, and follows
the same server-side rule (FRONTEND_DATA_ARCHITECTURE.md §5). NEVER generic
tables for: logger, Today, plan review, calendar, onboarding (custom-designed
gym UX).

## Forms

React Hook Form + Zod: onboarding, settings, exercise editing, profile, manual
planning, inspiration metadata. No second form library.

## Auth

Two sign-in methods, one session. An account is created with an immutable
lower-case `username`, a display name and a password; passkeys (WebAuthn, via
@simplewebauthn server+browser) are added afterwards from `/settings/security`
and sign in from the same login screen. The WebAuthn registration ceremony
creates no accounts. Passwords are hashed with `node:crypto` scrypt (N=2^17,
r=8, p=1, 64-byte key) into `user_passwords`, one row per user with its own
salt and the parameters that produced it, so raising the cost later rehashes on
the next successful login. An unknown username is verified against a decoy hash
so it costs the same work as a wrong password, and every sign-in failure
returns one generic message. Removing a passkey is refused only when it is the
account's last way in — its last passkey and no password. See
docs/DECISIONS/0008-username-password-with-scrypt-beside-passkeys.md.

Sessions are unchanged by the method that created them: an opaque token in an
httpOnly secure cookie, hash in the `sessions` table. Session lifetime 60-90 days
(single user, own hardware) — long enough that an offline queue rarely meets an
expired session (OFFLINE_SYNC reauth-required handling covers when it does).
A second cookie, `cyclefit_user`, carries the signed-in user's id and is NOT
httpOnly. The offline queue is one IndexedDB database per user, so an offline
cold start needs the id to know which database to open — and it cannot ask,
because the session token is httpOnly and the service worker never caches
`/api/*`. It is set and cleared beside the session so the two cannot drift, and
it is not a credential: it is an opaque uuid, everything reaching the server
still requires the session cookie, and whoever can read it can already read the
IndexedDB it names. The accepted consequence (decision 2026-08-29) is that
offline, "signed in" degrades to "this device was last used by this person";
see docs/OFFLINE_SYNC.md.

Break-glass recovery runs `scripts/set-password.ts <username>` inside the
runtime image, reading the new password from stdin and revoking that user's
sessions. An account made before passwords existed carries a generated
`user-<hex>` username and takes the same command.
The admin-reset UI remains post-MVP. Registration is
invite-only after the first user (admin-generated invite links,
`user_invites`). **Deployment is public-domain** (validation decision
2026-08-24, e.g. behind Cloudflare Tunnel): rate limiting and request-size
limits are IN MVP (Phase 1) — auth + mutation endpoints rate-limited
(in-process limiter, no Redis), body-size caps on Route Handlers. JSON bodies
go through `parseJsonBody`
([bounded reader](../src/server/http/bounded-body.ts)): `Content-Length` only
refuses early and is never trusted, the stream is counted chunk by chunk, and
the first chunk that would cross the cap cancels it and the handler answers 413
before anything is decoded or parsed. Routes that word their own 400 for a bad
body still pass that 413 through. The bound is on what the app retains, copies
and asks for; the crossing chunk was already allocated by the runtime, so only
a cap in front of the app bounds that. How the 413 travels depends on where it
was found. A declared oversize is answered before reading and arrives intact,
but Node then reads and discards the declared body to keep the connection
alive (bandwidth, not memory). A mid-stream overflow leaves the rest unread, so
its 413 carries `Connection: close`; a client still uploading may see a reset
instead of the 413. `/api/workouts/ops` reads to the start allowance for every
kind, since the kind is inside the JSON, and applies the 64 KiB ordinary limit
to the same bytes after parsing. The two multipart upload routes
(`/api/imports/workouts`, `/api/inspirations/upload`) are bounded the same way
by `src/server/http/multipart-upload.ts`, on busboy. A declared oversize is
refused before reading. The wire bytes are counted per chunk against the
largest file cap plus a 64 KiB envelope, tightened to the file's own cap plus
64 KiB once its declared type is known. Each part is admitted by name from its
headers, before its body: a fixed list, each name once, at most 4 parts for an
inspiration and 2 for an import. The file's type-specific cap (12 MiB image,
60 MiB video, 5 MiB CSV) and each text field's byte cap are counted before a
chunk is kept, and the character limits are still checked after. Part headers
are capped at 4 KiB; busboy truncates past that silently, so an oversized
header surfaces as an unknown or missing part rather than as its own error.
Busboy up to 3.2.2 could go silent on malformed framing (no finish, no error);
3.2.6 answers it, and every wait on it stays bounded to the next event-loop
turn, with silence refused as a 400.
The Content-Type must follow RFC 2045's parameter grammar with one RFC 2046
boundary, quoted if it holds a space or a tspecial, so the boundary read is the
one busboy splits on. A refusal mid-body cancels the stream and answers with
`Connection: close`, and a client still uploading may see a reset. Password
sign-in is limited on four axes, in the order a request meets them: the
per-address auth window (an IPv6 client is keyed by its /64, since a subscriber
holds at least that many addresses, and an IPv4-mapped address is the IPv4 one
it wraps); a ceiling across every address on FAILED sign-ins (300 a minute),
because each attempt costs a memory-hard hash and a flood can spread over
addresses (a correct sign-in never counts, so a flood cannot use the ceiling to
keep the owner out); a progressive
delay on FAILURES keyed by username AND client bucket (five free, then 5 s
doubling to 15 minutes, forgotten after 15 quiet minutes, cleared by a
success), read before any hashing so a delayed name costs no CPU; and a global
gate on hashing itself (two at once, six waiting, then a fast 429). Keying the
delay on the client as well as the name means someone guessing from their own
network slows only themselves; the owner, signing in from another network or
with a passkey, is never shut out. Re-checking the current password
(`/api/settings/password`) and confirming identity use the same policy.
Every other route that can be reached without a session, or that writes, is
limited as well, on a loose per-address rule (`MUTATION_RATE_LIMIT` for writes,
`PUBLIC_READ_RATE_LIMIT` for the unauthenticated reads and the session probe,
`SNAPSHOT_RATE_LIMIT` for the offline snapshot, `OPERATIONS_RATE_LIMIT` for the
sync drain). All are far above what one person produces. `POST
/api/workouts/ops` is limited at 1200 a minute: a queue drain legitimately
bursts a whole offline session at once, and the sync engine treats 429 as a
retry rather than a failure (OFFLINE_SYNC §6), so the limit costs a logged
workout nothing.

Every state-changing request (POST, PUT, PATCH, DELETE) is also checked at the
same first line (`enforceRateLimit` calls `rejectUnsafeMutation`): a
`Sec-Fetch-Site` of anything but same-origin or none is refused, an `Origin`
must be the app's own (`APP_URL`) or one of `ALLOWED_ORIGINS`, and a declared
`Content-Type` must be JSON or multipart (a positive `Content-Length` with no
type is refused too), so the simplest forged cross-site write (an HTML form) is
refused with 415 even before its origin is looked at. Framing alone is never a
reason to refuse: a proxy may forward a bodiless POST or DELETE as chunked, so
the app's own bodiless writes still name a JSON type. `tests/unit/api-route-guards.test.ts`
walks the route files and fails when a write handler lacks the limiter or a
dynamic segment is handed to the database unchecked (a non-uuid id is a 404,
the same answer as an id nobody owns).

Adding a way to sign in needs a recent authentication on top of the session,
because a session lasts 75 days (an accepted decision) and holding one proves
little about who is at the keyboard. `requireRecentAuth` guards setting a first
password and adding a passkey: it accepts a stateless cookie (an HMAC of the
session token hash and an expiry, ten minutes) set by a sign-in or by
`/api/auth/reauthenticate`, and the client answers the `reauth_required` 403 by
asking for a password or passkey. A password is retried by the client; a
passkey is not started on its own afterwards (browsers want a fresh tap for the
authenticator prompt), so the screen says it is confirmed and the person taps
Add again. Settings lists the signed-in
devices (start and last use; a session records no device name) and can sign
every other device out; a passkey added in the last week is called out so an
unfamiliar one is noticed. Signing out can also remove what the device keeps
offline, after saying how many unsynced changes that would lose.

Model calls are bounded per USER as well as per address: planner, coach and
inspiration analysis each have an hourly and a daily ceiling
(`AI_USER_HOURLY_LIMIT`, `AI_USER_DAILY_LIMIT`, generous by default) counted
separately, and a coach message holds one slot per user so a second concurrent
message is refused rather than queued. The ceilings are in memory, like the
limiter, so a restart resets them.

A push subscription is owned by the account that registered it: the endpoint
URL alone proves nothing, so an endpoint another account holds is only taken
over by a request that also presents that subscription's own keys (a browser
signing in as someone else on the same device does), and is otherwise refused.

Browser-facing headers are static, set in `next.config.ts`, because the offline
shells (`/today`, `/workout`) are prerendered and cached by the service worker
and so cannot carry a per-request nonce. The content policy therefore allows
inline scripts and styles (`'unsafe-inline'`, which Next's own bootstrap needs)
and holds the rest of the line: everything is same-origin (the app loads no
third-party script, font, image or frame; YouTube is a link, not an embed),
`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`,
`frame-ancestors 'none'`, plus `X-Frame-Options`, `nosniff`, a same-origin
referrer policy, a permissions policy that turns off camera, microphone and
geolocation, and HSTS without `includeSubDomains` or `preload` (preload is a
decision about the whole domain; set it at the proxy). `e2e/security-headers.spec.ts`
walks the signed-in app and fails on any policy violation the browser reports.
PASSKEY_RP_ID = the public domain. Multiple credentials per user,
naming, removal, recovery + admin reset path. RP ID/origin from env — must work
behind HTTPS reverse proxy (APP_URL/PASSKEY_ORIGIN). First-user bootstrap flow.

## Media

Files under MEDIA_STORAGE_PATH volume; DB stores paths/metadata only. FFmpeg and
ffprobe are installed in the web image's runner stage, invoked through
`execFile` by `src/server/media/processing/` to read a clip's duration and
sample frames for the inspiration pipeline (docs/INSPIRATION_PIPELINE.md). In
the image rather than a sidecar: a second service needs a documented requirement
(PRODUCT_SPEC §6), and one image the app can shell into is the smaller answer.
Without the binaries, video entries record `ffmpeg_unavailable` and only images
can be analysed.

Served by `src/app/media/[...path]/route.ts` — signed-in only, path-confined to
the volume by `src/server/media/serve.ts` (which refuses dot segments,
separators inside a segment, absolute paths and any extension not on its list),
streamed, and answered `immutable` because media file names carry the hash of
whatever produced them. Outside `/api/` so docs/PWA.md's "API responses are
never cached" stays true with no exceptions; the service worker caches `/media/`
cache-first instead.

Everything under `inspirations/` is one person's own upload, so the route
narrows twice there: the entry's owner has to be the person asking (a session
alone is not enough, and anyone else gets a 404), and the answer is
`private, no-store` rather than public and immutable (docs/PWA.md "Exercise media"). The service worker
excludes that prefix entirely — a cache hit answers without a request, which
would stop the ownership check from running for any file this browser had
already seen, including after a sign-out.

Exercise animations arrive through `pnpm media:fetch`
(docs/EXERCISE_IMPORT.md "Media"), an operator command rather than a build
step, for the licence reason in docs/DATA_SOURCES.md.

## Env & config

Zod-validated env module (`src/server/env.ts`), fail-fast at boot. Server-only
secrets; `ENABLE_AI=false` binds no gateway (`getAiGateway()` returns `null`,
`src/server/ai/gateway/index.ts`), which hides the AI UI and leaves the app on
its deterministic engine.
Logical model roles: AI_PLANNER_MODEL / AI_VIDEO_MODEL / AI_FAST_MODEL /
AI_EMBEDDING_MODEL — resolution happens in OmniRouter, not app code.

## Deployment

Docker Compose: `web` (multi-stage, Next standalone output, non-root,
/api/health) + `postgres` (pgvector image, internal-only, healthcheck,
named-volume or TrueNAS bind mount). `restart: unless-stopped`. Migrations run
explicitly (`docker compose run --rm web pnpm db:migrate`), not on boot.
Details: TRUENAS_DEPLOYMENT.md, BACKUP_RESTORE.md.

## Testing strategy

- domain/: Vitest pure-function tests (progression, metrics, validation,
  cycle/timezone/unit math) — bulk of coverage.
- server/: integration tests against real Postgres (docker) — repositories,
  idempotency ledger, import pipeline, transactional approval.
- features/: RTL + TanStack Query behavior (optimistic/rollback/retry/offline).
- e2e/: Playwright, journey list = PRODUCT_SPEC.md §27; offline via
  context.setOffline (incl. cold-start scenario). The suite runs the production
  standalone artifact (`pnpm start:standalone`), never a dev server — a dev
  server has no service worker, so the offline and PWA journeys would prove
  nothing against it.
- Each e2e spec file declares its own forwarded client address
  (`e2e/support/client-address.ts`). The auth limiter allows 20 ceremonies a
  minute per client address and `TRUSTED_PROXY_HOPS` defaults to 1, so a browser
  talking straight to localhost sends no `X-Forwarded-For` and every spec would
  share one "unknown" bucket — a registering journey then fails with "Too many
  requests" in whichever spec happens to run when the suite crosses the ceiling.
  A new spec needs a new address; a duplicate silently re-shares a bucket.
- The server picks its gateway from `ENABLE_AI` and the deterministic fake is
  bindable in-process only, so the journeys that need a model (the coach's
  conversation, §27 23 and 24, the AI next-cycle plan and the inspiration
  analysis) run in the `chromium-ai` Playwright project: a second copy of the
  standalone server with `ENABLE_AI=true`, pointed at a local model stub
  (`e2e/support/model-stub.mjs`). Every other journey runs the first copy with AI
  off, which is also what proves the app works without a model.
- AI: unit and integration tests bind FakeGateway in-process, e2e uses the model
  stub above; CI never calls OmniRouter.
  `pnpm verify` = format:check + lint + typecheck + unit + component + build. The
  unit and component suites are separate Vitest projects only because they need
  different environments (node vs jsdom); both are hermetic, so the gate never
  needs a database. Integration tests need Postgres and run separately
  (`pnpm test:integration`).
  Vitest runs hooks in list order (`sequence.hooks`, a root-config option), so
  the DOM setup's `cleanup()` unmounts before a file's own `afterEach` resets the
  sync engine; under the default stack order it ran last and a still-mounted
  provider could rebuild the engine in the gap.
- Destructive test setup refuses a database that is not disposable
  (`tests/support/disposable-database.ts`). It reads `select current_database()`
  on the connection the tests write through, not the text of the URL: the
  integration global setup and every test file's setup check `DATABASE_URL`
  against `cyclefit_test` / `cyclefit_test_<name>`, and the e2e `resetIdentity`
  checks its pool against `cyclefit_e2e` / `cyclefit_e2e_<name>` before its
  first delete, so every spec that calls it is covered. A development
  `DATABASE_URL` left exported is refused, never used. Refusals name the
  database and the setting, never the connection string.

## Continuous integration

`.github/workflows/ci.yml` runs on every push to `main`, every pull request to
`main`, and on demand (`workflow_dispatch`). It uses a read-only token and no
secrets. Three independent jobs:

- **checks** — `pnpm verify` split into named steps so a failure names its
  stage: `format:check`, `lint`, `typecheck`, `test` (unit + dom), then the
  production compile as `next build` followed by `serwist build`. The compile
  needs no application environment: `src/server/env.ts` substitutes
  placeholders during Next's production build phase, exactly as the Dockerfile
  builder stage relies on.
- **integration** — the Vitest `integration` project against a disposable
  `pgvector/pgvector:0.8.6-pg17` service container (the image the compose files
  use) with throwaway credentials. The job sets `DATABASE_URL` to that container,
  runs `pnpm db:migrate`, then `pnpm test:integration`. It can never reach a
  shared or development database, and the container is gone when the job ends.
- **e2e-smoke** — three Playwright specs in Chromium.
  `e2e/offline-workout.spec.ts` logs a workout, resumes it, finishes it with
  the network off, then replays the queue and reads it back; `e2e/auth.spec.ts`
  covers registration, sign-in by password and passkey, and sign-out; `e2e/pwa.spec.ts` covers the installed-app shell
  and its service worker. It runs against the compiled standalone
  server (the only artifact with a service worker), so the job compiles the app
  the same two-step way as `checks`, migrates its own throwaway `cyclefit_e2e`
  Postgres container, and runs the specs with retries off so a flaky run shows
  red. The Playwright config supplies every server setting and points the AI
  instance at its local model stub, so no secrets are involved. On failure the
  traces and screenshots in `test-results/` are uploaded as an artifact. It
  runs on pushes to `main`, on demand, and on pull requests opened by
  Dependabot (decided by the pull request's author, under the read-only
  `pull_request` event, never `pull_request_target`). It does not run on every
  pull request: the compile plus a browser journey costs minutes, and the code
  changes a person writes are already reviewed and covered by `checks`; the
  updates nobody reads line by line are the ones that need it. It cannot cover
  iOS Safari, where the installed app actually runs: service-worker start-up,
  storage eviction and airplane mode there are checked by hand before a deploy
  (`docs/TRUENAS_DEPLOYMENT.md` "Update workflow").

Dependency updates. `.github/dependabot.yml` opens weekly pull requests (Monday
morning, Chicago time) for npm packages, GitHub Actions and the Dockerfile's
base image, with a small open-pull-request limit per ecosystem. npm minor and
patch updates arrive grouped as one pull request and each major on its own; the
exact pins in `package.json` stay exact. Each ecosystem has an explicit
cooldown of at least three days, longer than pnpm 11's one-day minimum release
age, because a pull request proposing a younger version would fail
`pnpm install` in CI. Auto-merge is off: updates are merged by hand after
`checks`, `integration` and `e2e-smoke` pass.

Advisories. `.github/workflows/audit.yml` runs weekly and on demand:
`pnpm audit --prod --audit-level=high` against the lockfile, failing on a high
or critical advisory in production dependencies so GitHub emails the owner.

Not in CI yet: the rest of the Playwright suite and gating the deploy on a
green run.
