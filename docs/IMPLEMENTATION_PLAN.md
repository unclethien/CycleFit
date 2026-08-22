# CycleFit — Implementation Plan

Status: **accepted contract, not yet implemented**
Date: 2026-08-21
Repo state at planning time: bare (`.gitattributes` + exercise workbook, one commit)

> **North star:** log a real workout from a phone, at the gym, by the end of Slice 2.
> Every decision below is subordinate to that. The twelve required documents are created as
> stubs and grown per slice — they are never a prerequisite for running code.

---

## 1. Contract

**Outcome.** A self-hosted CycleFit in this repository that a TrueNAS SCALE admin brings up with
`git clone → cp .env.example .env → docker compose build → docker compose up -d`, delivering the full
loop: exercise import → library → 14-day cycle → mobile logging → deterministic cycle review →
progression actions → AI-drafted next cycle → user approval, plus the Inspiration Inbox. Fully
functional with AI disabled.

**Constraints.**
- Mandated stack verbatim; forbidden list (microservices, k8s, GraphQL, Redis, separate backend/AI
  service, Convex, second datastore) respected.
- OmniRouter is external and untouched. CycleFit knows only `AI_GATEWAY_BASE_URL`,
  `AI_GATEWAY_API_KEY`, and four logical model roles. Confirmed OpenAI-compatible:
  `POST /v1/chat/completions`, `POST /v1/embeddings`.
- AI never writes to the database and never computes a metric.
- Logged history is immutable under plan generation.
- Pain flags block automatic progression; no medical claims, no "train through it" guidance.
- PostgreSQL is the only datastore. Secrets are server-only.

**Non-goals.** Phase 7 (PWA install, notifications, wger importer, model-evaluation dashboard,
TanStack Virtual) — designed for, not built. **Exception:** offline mutation persistence is promoted
out of Phase 7 into Slice 2 (see D11). No OmniRouter deployment or per-provider credentials. No CI
service configuration beyond a local `pnpm verify`.

**Acceptance criteria.** §79 of the brief, each proven by an executed command:
`pnpm verify` green; `pnpm db:migrate` green against pgvector; `pnpm import:exercises` loading all
3,242 rows idempotently with a reconciled summary; `pnpm test:e2e` covering the 15 named flows
against `FakeGateway`; `docker compose build && up -d` healthy with data surviving `down`/`up`;
no secrets committed.

---

## 2. Source data — verified findings

Profiled from `Functional+Fitness+Exercise+Database+(version+2.9).xlsx` (566 KB).

| Property | Value |
|---|---|
| Sheets | `Exercises` (data), `Resources`, `Contact Information` (both non-data) |
| Header row | **16** (rows 1–15 are marketing preamble) |
| Data rows | 17–3258 → **3,242 exercises** |
| Columns | B–AF (31) |
| Demo video URLs | **2,013** exercises, in cell *hyperlink targets*, not values |
| Explanation video URLs | ~950, same mechanism |

Every attribute column is an already-closed vocabulary. Unions across repeated slots:

| Taxonomy dimension | Distinct | Source columns |
|---|---|---|
| `muscle` | **42** | Prime Mover / Secondary / Tertiary (24 / 29 / 33) |
| `muscle_group` | 16 | Target Muscle Group |
| `movement_pattern` | **41** | Movement Pattern #1/#2/#3 (38 / 17 / 8) |
| `equipment` | **39** | Primary (32) + Secondary (23, incl. `None`) |
| `posture` | 36 | Posture |
| `grip` | 18 | Grip |
| `load_position` | 15 | Load Position (Ending) |
| `classification` | 12 | Primary Exercise Classification |
| `foot_elevation` | 9 | Foot Elevation |
| `difficulty` | 8 | Beginner→Legendary (**ordinal — needs `sort_order`**) |
| `force_type` | 5 | Push / Pull / Push & Pull / Other / `Unsorted*` |
| `body_region` | 4 | Upper / Lower / Full / Core |
| `laterality` | 4 | Uni / Bi / Contra / Ipsilateral |
| `plane_of_motion` | 3 | Plane Of Motion #1/#2/#3 |
| `mechanics` | 3 | Compound / Isolation / stray `Pull` |

### 2.1 Data-quality landmines the importer must handle by name

| Issue | Scale | Handling |
|---|---|---|
| Video URLs only in hyperlink targets | 2,963 cells | read `cell.hyperlink.target`; a value-only read silently loses all of them |
| `Unsorted*` sentinel | 1,028 cells | → NULL + report warning. **Never minted as a term** — it would pollute filters and AI matching |
| `Vastus Mediais` (typo) | vocab entry | seed alias → `Vastus Medialis` |
| `Lateral Deltoids` / `Medial Deltoids` | vocab entries | alias-merge to one term |
| `Trapezius` / `Upper Trapezius` | 3 terms | **keep distinct** — see D12; aliasing would fabricate data |
| Stray `Pull` in Mechanics + 13 nulls | 15 rows | → NULL + warning |
| Trailing whitespace in names | 44 rows | trim before slugging |
| Exact duplicate names | 2 pairs | upsert on `lower(trim(name))` collapses them; logged either way |

Zero case-insensitive name collisions otherwise → `lower(trim(name))` is a safe natural key.

---

## 3. Decisions

Each becomes an ADR under `docs/DECISIONS/` as it is implemented.

### D1 — Route Handlers are the only HTTP transport. No Server Actions.
Everything TanStack Query touches is a Route Handler under `src/app/api/**`: thin, Zod-validated,
delegating to an application service. One `withAuth(handler)` wrapper does session + ownership
resolution; one response envelope `{data} | {error:{code,message}}` so rollback logic is uniform.

*Why, in order of weight:*
1. **Server Actions are queued serially per client.** The logger's workload is a burst of small
   optimistic set-log mutations on gym wifi; one slow or retrying action head-of-line-blocks every
   later set. Route Handlers are ordinary parallel HTTP.
2. **Server Action IDs are build-specific.** A phone tab left open across a `docker compose build`
   deploy gets "Failed to find Server Action" on every write. For an app that lives in a
   backgrounded phone tab, that is a routine event, not an edge case.
3. **Retry, rollback, and idempotency are HTTP concerns** — status codes, an `Idempotency-Key`
   header slot, and (if Q2 is accepted) `persistQueryClient` offline replay all assume a plain fetch.
4. **Testability.** Integration tests call the handler with a `Request`; Playwright seeds through
   `request` context.

*Failure mode avoided:* a retried "complete set" double-writes. Every mutating logger endpoint takes
a client-generated `Idempotency-Key`; writes are
`INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`.

### D2 — One generic taxonomy pair. No PG enums anywhere.
```
taxonomy_terms(id, dimension, name, slug, sort_order, created_by)   -- unique (dimension, lower(trim(name)))
taxonomy_aliases(term_id, alias)                                     -- unique (dimension, lower(alias))
```
- **Multi-valued / slotted → join tables:** `exercise_muscles(exercise_id, term_id, role)` with role
  in `prime|secondary|tertiary|target`; `exercise_equipment(exercise_id, term_id, role, item_count)`
  with role in `primary|secondary`; `exercise_movement_patterns(exercise_id, term_id, slot)` and
  `exercise_planes(exercise_id, term_id, slot)` with slot 1–3.
- **Single-valued → FK columns on `exercises`:** difficulty, body_region, force_type, mechanics,
  laterality, posture, grip, load_position, foot_elevation, classification, arm_mode, combination.
- **Closed app-internal sets are `text` + `CHECK`**, not PG enums: cycle status, generation source,
  novelty preference, unit system, inspiration status, role/slot columns above.
- **`exercises.source_raw jsonb`** keeps all 31 original cell values per row.

*Why one pair and not 14 lookup tables.* AI-output normalization needs exactly one function —
`resolveTerm(dimension, rawString) → term | null`, laddering exact → alias → trigram → vector. With
per-dimension tables that is 14 near-identical tables, 14 repositories, and 14 copies of that ladder.
The `dimension` discriminator gives identical query ergonomics with one repository.

*Why not PG enums.* The Inspiration Inbox must add vocabulary at runtime. `ALTER TYPE … ADD VALUE`
is a migration that cannot run inside the app's transaction, values can never be removed, and an
enum has nowhere to hang aliases. Failure mode: every novel AI-emitted equipment name becomes either
a schema migration or a silent drop.

*Why not plain text columns.* Nothing to join aliases against, typo drift, and filter facets built
from `SELECT DISTINCT` scans.

*Performance note.* At 3,242 rows, `EXISTS` subqueries per facet with indexes on
`(term_id, exercise_id)` is sufficient. No search-optimization layer.

*`source_raw` is also a licence to defer* — columns can be promoted later without re-parsing Excel,
so Slice 1 does not need 31-column perfection.

### D3 — AI writes the plan; every changed value must cite an allowed action.
The deterministic pipeline is unchanged and ships first:

1. `computeCycleMetrics(loggedHistory) → CycleMetrics`
2. `deriveAllowedActions(metrics, prefs, equipment) → AllowedActionSet` — each action is a
   **discriminated union, fully parameterized and directly executable**, never advisory prose:
   ```ts
   { id: "…", type: "increase_load", slotId, from: 100, to: 102.5, reasonCode, blocked, blockingReasons }
   { id: "…", type: "swap_exercise", slotId, candidateExerciseIds: [...], … }
   ```
   `id` is a stable content hash. Actions are grouped by decision point (slot), with exactly one
   `isDefault: true` per group.
3. `selectDefaultActions(allowedSet) → Selection` — a real policy (smallest safe progression;
   rotation driven by the consistent→experimental dial). **This is the deterministic planner.**
   Because it is only "take the defaults", the judgement is forced into `deriveAllowedActions`,
   where it is unit-testable.
4. `composePlan(previousCycle, selection) → DraftCycle` — deterministic materialization.

**The AI path emits §41's `PlanDraft` in full** — sets, rep ranges, target RIR, rest, day structure,
day names — having received the metrics and the `AllowedActionSet`. Validation then enforces the §24
guarantee:

- any exercise whose prescription **differs** from the previous cycle **must** carry a
  `progressionActionId` (§41 already defines the field; §42 already requires validating it);
- the emitted values must **equal that action's proposed value** — otherwise rejected;
- the cited action must be a member of the current `AllowedActionSet` and not `blocked`;
- unchanged exercises carry values snapshotted from the previous cycle;
- plus the full §42 set: exactly 14 days, unique day offsets, valid exercise ids, equipment
  compatibility, movement and pain restrictions, rep/RIR/rest bounds, session-duration limits,
  progression caps, volume limits, novelty rules, no historical modification.

On validation failure: one bounded repair attempt with the errors fed back, then fall back to
`selectDefaultActions` + `composePlan`. A draft that fails validation can never reach `active`.

*Why this shape.* It keeps the model free where freedom is valuable — restructuring the fortnight,
moving and renaming days, deciding which exercises land where, which is what makes the
`experimental` novelty setting meaningful — while making "the AI does not invent progression values"
a checked invariant rather than a hope. A pure selection schema would cap plan richness at whatever
`deriveAllowedActions` thought to enumerate.

*Residual risk, accepted knowingly.* Validation is load-bearing for the numbers, rather than bad
numbers being structurally unrepresentable. Mitigations: the validator gets property tests (no valid
draft is rejected; no draft with an uncited change is accepted); the deterministic planner ships in
Slice 3 **before any AI code exists**, so it cannot decay into a stub; and prompt-injected content
can at most propose values that still have to match an enumerated, unblocked action.

### D4 — Calendar: `start_date DATE` + `day_offset`, derived, never materialized.
`training_cycles.start_date DATE`, `length_days = 14`; `workout_days.day_offset smallint CHECK
(0..13)`. The scheduled date is `start_date + day_offset` — computed, not stored. "Today" resolves
the user's *local* date from their timezone (default `America/Chicago`) in application code and
compares against it. Logged sessions carry a real `performed_at timestamptz`: the log records
reality, the plan records the calendar.

*Why derived.* `DATE` arithmetic has no clock, so DST cannot shift a workout; and a stored copy is a
second source of truth that drifts the moment `start_date` is edited. At 14 rows per cycle there is
nothing to optimize.

**One active cycle, and one draft, per user:**
```sql
CREATE UNIQUE INDEX one_active_cycle ON training_cycles (user_id) WHERE status = 'active';
CREATE UNIQUE INDEX one_draft_cycle  ON training_cycles (user_id) WHERE status = 'draft';
```
Partial unique indexes are **not deferrable**, so the approval transaction must order its statements:
complete/archive the outgoing cycle *first*, then activate the draft, in one transaction.

**Provenance on `training_cycles`:** `previous_cycle_id`, `generation_source text CHECK
('manual'|'deterministic'|'ai')`, and `generation_meta jsonb` holding the `AllowedActionSet`
snapshot, the selected action ids, resolved model, and prompt version — so any plan is replayable
and "why did it pick this" is answerable six months later.

### D5 — History immutability in three layers.
1. **Table separation.** Planning writes touch only `training_cycles` / `workout_days` /
   `planned_exercises`. The planning repository interface cannot *express* a write to a log table.
2. **Database trigger, scoped to finished sessions.** `BEFORE UPDATE OR DELETE` on
   `workout_sessions` / `exercise_logs` / `set_logs` raises **when the parent session has
   `finished_at IS NOT NULL`**. Inside an active session, sets remain editable and uncompleted sets
   removable — which brief §22 explicitly requires ("Editing set weight/reps", "Removing an
   uncompleted set"). A blanket trigger would forbid a stated requirement.

   This costs nothing D5 is for: plan generation only ever reads **finished** sessions, and those stay
   rigid. The trigger exists to stop plan generation touching history, not to stop the user fixing a
   fat-fingered 225 thirty seconds after logging it — and an uncorrectable mis-log permanently poisons
   `deriveAllowedActions`, which reads `set_logs` as ground truth.

   If post-hoc correction of finished sessions is ever wanted, the shape is a separate
   `set_log_corrections` table (`reason`, `before`, `after`) with reads resolving it — corrections as
   appended events, so the trigger never loosens. Not built in the MVP.
3. **Target snapshots.** Logs copy `target_sets`, `target_rep_min/max`, `target_rir`,
   `target_rest_seconds` plus a nullable `planned_exercise_id`, so re-planning cannot retroactively
   change what a past session was asked to do.

Verified by an integration test: checksum all `set_logs`, run a full plan approval, assert unchanged.

### D6 — Auth: Better Auth + Drizzle adapter, zero-user bootstrap.
Email + password only, DB-backed sessions in our own Postgres.

`emailAndPassword.disableSignUp` is set **permanently true** — not an env toggle someone forgets.
First-user creation goes through a `/setup` route handler that checks `count(users) == 0`
server-side and **404s otherwise**, creating the user via Better Auth's server-side API. The gate is
derived from database state, so it closes atomically on first success: no `SETUP_TOKEN` to leak or
leave set, and no seeded default credential.

Reverse proxy: `baseURL` from `APP_URL`, `advanced.useSecureCookies` on https,
`advanced.trustedProxyHeaders: true`, `trustedOrigins` derived from `APP_URL`. The proxy must forward
`x-forwarded-proto` and `host` — otherwise secure-cookie sessions fail *only in production*. This
gets an explicit check in `TRUENAS_DEPLOYMENT.md`.

`user_id` FKs and ownership checks in `withAuth` from day one, even though the deployment is
effectively single-user — retrofitting ownership checks is the classic hole.

### D7 — Embeddings: untyped `vector` side table, no ANN index, dimension discovered at runtime.
```
exercise_embeddings(exercise_id, model text, dim int, embedding vector, embedded_at)
                    -- unique (exercise_id, model)
```
The column is **untyped `vector`**, which accepts any dimension per row. pgvector's `vector(n)`
typmod is only required to *build* an hnsw/ivfflat index — and at 3,242 rows exact brute-force
cosine (`WHERE model = $current ORDER BY embedding <=> $q`) is single-digit milliseconds, so there
is no index to build. Dimension is discovered from the first gateway response and recorded per row.
A model change is a re-embed job inserting new rows: no migration, no `ALTER COLUMN`, no env var.

*This replaces an earlier decision to fix the column at `vector(1536)`*, which would have made the
first model swap a table rewrite plus a production incident.

Matching ladder, in order: exact name → `taxonomy_aliases` → **`pg_trgm` trigram** → pgvector.
`pg_trgm` is the baseline rung, so matching and search work with AI entirely off; the vector rung is
skipped when no embeddings exist for the configured model. Structured filtering never depends on
embeddings. `vector` and `pg_trgm` are created in a `drizzle-kit generate --custom` migration.

*Implementation note:* Drizzle's `vector()` helper requires a compile-time dimension, so the untyped
column is declared with `customType` and the raw type in the custom migration.

### D8 — Test layers, with a template-database harness.
- **unit** (Vitest, node, no DB): everything in `src/domain/` — metrics, `deriveAllowedActions`,
  `selectDefaultActions`, `composePlan` (property tests per D3), Zod schemas, import row parsing,
  table filter/sort/pagination codec, query-key factories.
- **integration** (Vitest, real pgvector container from `docker-compose.test.yml` on a deterministic
  per-project port, reused not respawned): migrate once into a `cyclefit_template` database keyed by
  a hash of the migrations directory, then each test file does
  `CREATE DATABASE test_<id> TEMPLATE cyclefit_template` (~100 ms, parallel-safe) and drops it after.
  All admin SQL through `node-postgres`, so no host `psql` is required. Never mock the database here —
  the point is Drizzle queries, transactions, the partial unique indexes, and the D5 trigger.
- **The most honest test in the project:** run the real importer against the real workbook and assert
  3,242 exercises, 2,963 video URLs captured, zero `Unsorted*` terms minted, and that a second run
  changes nothing.
- **component** (Vitest + RTL): optimistic set completion, rollback on failure, visible retry,
  invalidation, session resume.
- **e2e** (Playwright, against `next build && next start`, `FakeGateway`, seeded from the template):
  the 15 mandated flows, organised into ~6 journey specs. The auth session is minted
  **programmatically** via Better Auth's server API and injected as a cookie; the UI login path is
  exercised in exactly one smoke test.

Not tested: shadcn/Radix rendering, Drizzle SQL generation, TanStack internals, markup snapshots,
exhaustive filter permutations (one per facet type), the real OmniRouter (one manually-run smoke
script).

### D9 — Long-running work runs on a Postgres-backed job queue (`pg-boss`).
Video download, ffmpeg frame extraction, transcription, and AI analysis cannot run inside a request.
Redis is forbidden and a second datastore is forbidden, so the compliant answer is Postgres: a `jobs`
table plus a worker started from `instrumentation.ts`, or `pg-boss` (pure Postgres, no new
datastore). **This is a hole in the brief, not a detail** — §29 describes a pipeline with no execution
model. **Decided: `pg-boss`** — retries, backoff, scheduling, visibility timeouts, and stuck-job
recovery are already solved, for one dependency and no new datastore.

### D10 — URL auto-fetch is attempted in v1, best-effort, with upload as the fallback.
Every resolver tries to retrieve media directly from the submitted URL. YouTube uses oEmbed for
metadata. Instagram and TikTok get best-effort resolvers.

**This is deliberately not a critical path.** There is no lawful, reliable API for Reel or TikTok
media, so those resolvers will break on the platforms' schedule rather than ours. Therefore, per
§27's own rule ("if media cannot be retrieved reliably, the UI should request an upload"): a resolver
failure is a *normal, expected outcome*, not an error state — the inspiration is stored with its URL
and metadata, marked `needs_upload`, and the UI asks for a file. No feature is unreachable when every
resolver fails, and a resolver failure never fails the job.

ffmpeg ships in the runtime image — a deliberate ~80 MB cost against "small runtime image", accepted
because frame extraction is required by the documented fallback path.

### D11 — Offline mutation persistence lands in Slice 2, not Phase 7.
The logger's `QueryClient` gets `persistQueryClient` with a localStorage persister and a resumable
mutation cache, so a set completed with no signal survives the tab being killed and replays on next
load. Combined with the `Idempotency-Key` from D1, a replayed set cannot double-write.

*Why promoted.* Flaky gym signal is the product's daily operating condition, not an edge case, and
in-memory retry alone dies with the tab — which is the "do not silently lose completed workout sets"
requirement failing in exactly its most likely scenario.

### D12 — `Trapezius` and `Upper Trapezius` stay distinct terms.
Three terms across two dimensions:

| Dimension | Term | Meaning |
|---|---|---|
| `muscle_group` | `Trapezius` | the group — 19 target-muscle-group rows |
| `muscle` | `Upper Trapezius` | the specific portion — 19 prime-mover + 4 tertiary rows |
| `muscle` | `Trapezius` | trapezius, portion unspecified — 6 tertiary rows |

No collision: `dimension` is part of the unique key. `Traps` is seeded as an alias on the group term
for AI normalization.

*Why, from the workbook itself.* `Trapezius` appears 19× as a target muscle group, and in **all 19**
of those rows the prime mover is `Upper Trapezius` — a clean parent/child. But the **tertiary slot
contains both** (`Trapezius` 6×, `Upper Trapezius` 4×), so within one slot the source distinguishes
them. Aliasing them together would erase a distinction the dataset deliberately encodes and would
fabricate upper-trap involvement for 6 exercises the source labelled only "trapezius". Anatomically
the portions differ in function too, and this dataset carries `Scapular Elevation` as a movement
pattern, so it cares about the distinction.

No `parent_term_id` hierarchy column: group-level filtering already works through
`exercise_muscles role='target'`, so a rollup buys nothing yet.

---

## 4. Slices

Every slice ends with the app **running, migrated, and `pnpm verify` green**. Documentation is stubbed
in Slice 0 and grown per slice.

### Slice 0 — Keel (thin, deliberately)
Proves the riskiest infrastructure seam before any domain code exists. **Explicitly out of scope:
taxonomy, exercises, cycles, any domain logic.** If this slice grows, it is being done wrong.

- pnpm + Next.js App Router + TS strict + ESLint + Prettier + Tailwind + shadcn/ui + Lucide.
- `src/server/db` Drizzle client, `drizzle.config.ts`, custom first migration: `vector` + `pg_trgm`.
- Zod env validation, server-only, fails fast at boot; `.env.example`.
- Better Auth per D6 + `/setup` + route protection.
- `GET /api/health` → `{"status":"ok"}`.
- `lib/query` provider, key factories, retry/stale policy. `lib/table` param codec.
- `src/server/ai/gateway`: `AiGateway` interface, `FakeGateway` **first**, then
  `OmniRouterGateway` (OpenAI-compatible). `ai_runs` table. No callers yet.
- Multi-stage `Dockerfile` (pnpm, Next standalone, non-root, ffmpeg), `.dockerignore`,
  `docker-compose.yml` (web + `pgvector/pgvector:pg17`, healthchecks, `restart: unless-stopped`,
  named volumes with optional bind-mount overrides), `docker-compose.test.yml`.
- All twelve `pnpm` scripts; `pnpm verify` = lint + typecheck + build + unit.
- Doc stubs + `DECISIONS/0001…0012`.

**Exit:** `docker compose up -d` healthy; `/api/health` responds; first-user setup works and a second
sign-up is refused; data survives `down`/`up`; `pnpm verify` green.

### Slice 1 — Exercise knowledge base + the write seam (Phase 1)
- Taxonomy + `exercises` + join tables per D2; `DATA_MODEL.md`.
- `pnpm import:exercises <file> [--dry-run]` handling every item in §2.1; `import_runs`,
  `exercise_import_records` (raw row JSONB), `external_references`, file-hash idempotency,
  transactional load, dry-run report, reconciled summary. `EXERCISE_IMPORT.md` documents the full
  column → table mapping.
- `GET /api/exercises` — server-side search/filter/sort/pagination over all §12 facets.
- `/library` — TanStack Table, `manualPagination/Filtering/Sorting`, §12 default columns, column
  visibility, detail sheet with the YouTube demo.
- **One trivial optimistic mutation: favorite/pin an exercise.** This proves the full
  optimistic-update-with-rollback pattern in ~50 lines, before the logger's domain weight lands.
- User-created exercises (RHF + Zod).
- `exercise_embeddings` per D7; `pnpm db:embed` backfill, a no-op when AI is disabled.

**Exit:** 3,242 rows imported; re-running creates nothing; library filters/sorts/pages against
Postgres; favorite toggle rolls back visibly on a forced failure; one Playwright smoke green.

### Slice 2 — Manual workout system (Phase 2) — *north-star slice*
- `user_profiles`, `user_training_preferences`, `equipment`/`user_equipment`, onboarding, settings.
- `training_cycles` / `workout_days` / `planned_exercises` per D4; the D5 trigger; manual 14-day planner.
- `/today` — today's workout, rest-day state, prior performance, targets, estimated duration.
- Workout logger: purpose-built mobile components, optimistic set completion with rollback and a
  visible retry, `Idempotency-Key` on every write, rest timer, substitution, pain flag, add-set,
  partial-session resume, duplicate-active-session prevention.
- **Offline mutation persistence per D11** — persisted mutation cache, replay on reload.
- `/history`, `/history/[sessionId]` — card/list on mobile.
- Mobile nav: Today / Plan / Library / Inspiration / History.

**Exit:** a real workout logged from a phone; a session resumed mid-way; history correct; a set
completed with the network disabled and the tab killed replays exactly once on reload; e2e flows
1–8 green.

### Slice 3 — Review and deterministic progression (Phase 3)
`domain/metrics` (every §23 value), `domain/progression` (`deriveAllowedActions` with `blocked` +
`blockingReasons`; pain blocking, progression caps, single-variable-increase policy,
insufficient-history damping, missed-workouts-are-not-failure), `selectDefaultActions`,
`composePlan`, the full §42 validation set, cycle-review UI, deterministic next-cycle draft and
approval transaction. **The deterministic planner ships before any AI code exists.**

**Exit:** a next cycle generated and approved with AI entirely off; property tests green;
`AI_SAFETY.md` written.

### Slice 4 — AI planner (Phase 4)
`OmniRouterGateway.generateWorkoutPlan` → §41 `PlanDraft`, Zod-parsed, then the D3 validator
(mandatory `progressionActionId` on every changed value, proposed-value equality, full §42 set), one
bounded repair attempt, then fallback to the deterministic plan. Prompt assembly fencing untrusted
user content as data (§52), minimal PII. `ai_runs` populated. Plan-review screen (previous vs proposed, diffs,
explanations, warnings) with Approve / Edit / Reject / Regenerate / Use deterministic plan; approval
in one transaction.

**Exit:** e2e flows 10–12 green against `FakeGateway`; a draft citing a blocked or unknown action, or
emitting a value that does not match its cited action, provably cannot activate; removing the AI env
vars entirely leaves the app fully usable.

### Slice 5 — Inspiration Inbox (Phase 5)
`pg-boss` queue per D9. `inspirations` / `inspiration_media` / `inspiration_segments` /
`exercise_candidates`. `MediaResolver` registry per D10: YouTube (oEmbed), Instagram, TikTok, generic
URL, uploaded video, uploaded image — all URL resolvers best-effort, degrading to `needs_upload`.
Media storage under `MEDIA_STORAGE_PATH` with size and type limits, ffmpeg frame extraction.
`analyzeExerciseMedia` → `resolveTerm` normalization → the D7 matching ladder → candidate review
(TanStack Table) → Link / New variant / New exercise / Reject.

**Exit:** e2e flows 13–15 green; no canonical exercise is ever created from AI output alone; every
resolver failing still leaves the feature fully usable by upload.

### Slice 6 — Exercise refresh (Phase 6)
`user_exercise_preferences` scoring, novelty/rotation honouring the four preference levels, planner
integration, explanation UI. Novelty never overrides pain, equipment, goal, or recovery.

---

## 5. Stall risk

The single most likely failure is **Slice 0/1 cathedral-building** — perfecting taxonomy, importer,
and twelve documents for weeks with nothing usable on a phone. Prevention is written into the plan:
a deliberately thin Slice 0 with domain work banned from it, `source_raw jsonb` licensing deferred
column perfection, docs as growing stubs, the north-star milestone at the top of this file, and a
hard runnable + verified exit on every slice.

Second risk is the importer — the only component whose input we cannot change. Mitigated by writing
it against the profiled findings in §2.1 with a dry-run mode and raw-row preservation from the first
commit, and by the real-workbook integration test.

---

## 6. Respected but disagreed

**Server-side filtering and pagination for 3,242 rows is over-engineering.** The filtered dataset is
roughly 300 KB and would load faster from one client-side fetch on gym wifi. The brief mandates
server-side (§11) and makes it an acceptance criterion (§79), so it is being built — and it is a
reasonable pattern template for a future large table. Noted once here; not revisited.

---

## 7. Open questions

None. Both prior questions are resolved, with evidence.

*Resolved during planning:*
- OmniRouter is OpenAI-compatible (`/v1/chat/completions`, `/v1/embeddings`).
- Planner contract — §41's shape, with `progressionActionId` mandatory on every changed value (D3).
- Offline mutation persistence promoted to Slice 2 (D11).
- Job queue — `pg-boss` (D9).
- Inspiration v1 — best-effort URL auto-fetch, degrading to upload (D10).
- Embedding width — dissolved; D7 removed the fixed-dimension column.
- `Trapezius` vs `Upper Trapezius` — kept distinct, 3 terms across 2 dimensions (D12), decided from
  the workbook's own slot usage rather than a default.
- Log corrections — the immutability trigger is **scoped to finished sessions** (D5), because a
  blanket trigger contradicted brief §22's required edit/remove mutations and would have let a
  fat-fingered set permanently poison the progression engine.
