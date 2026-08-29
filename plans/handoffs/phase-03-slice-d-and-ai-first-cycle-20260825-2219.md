---
handoff-version: 1
generated: 2026-08-26T03:19:26Z
generator: ak:handoff
focus: null
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
head: 850220c
---

# HANDOFF: CycleFit — onboarding and manual planning done, the logger and the AI first cycle remain

Captured 2026-08-25 22:19 America/Chicago. Supersedes
`plans/handoffs/phase-03-slice-c-20260825-1652.md`, which is now consumed: the
onboarding and manual-planning slice it pointed at is built, committed and green,
and the live gateway probe it asked for has been done.

## Mission and current status

**Desired outcome.** Build CycleFit per `docs/PRODUCT_SPEC.md` (authority),
executing `plans/260824-1805-cyclefit-whole-app-implementation/plan.md` phase by
phase. MVP = Phases 1-5.

**Focus for the successor: the rest of Phase 3.** Two units remain, and **which
one goes first is a real decision, not a formality** — see risk 1.

**Done.**

- Phase 1 (M0 Foundation) — complete.
- Phase 2 (M1 Excel import + exercise knowledge base) — complete 2026-08-25.
- **Phase 3 Slice A (backend)** — complete 2026-08-25. Fourteen tables, the
  idempotent operation ledger, all ten appliers, previous performance, the
  offline snapshot endpoint, the ninety-day sweep.
- **Phase 3 Slice B (offline client)** — complete 2026-08-25. `src/lib/offline/`
  and the snapshot wire contract. No UI.
- **Phase 3 Slice C1 (this session)** — onboarding, the manual fourteen-day cycle
  builder/editor, and the daily check-in with optional bodyweight. The check-in
  is the first surface in the app that writes through the Dexie queue.

**Remaining in Phase 3.**

- **Step 4b — the AI first cycle.** `ai_runs`/`plan_drafts` writes, the
  OmniRouterGateway, the PlanDraft Zod schema, the `validate-plan` domain gate,
  the first-cycle prompt, the deterministic template (`ENABLE_AI=false`), the
  review screen with inline target edits, and the transactional approval service.
  Carries an explicit **1.5-week timebox**; on overrun the documented response is
  to ship the template path plus an approve-only review screen and defer the AI
  call and inline edits to Phase 5. That decision is already made — do not
  relitigate it, just apply it if the timebox blows.
- **Slice D — the logger.** Phase-file steps 5 through 9: `/today`'s workout
  card, the logger itself, timers, Wake Lock, history, finish/abandon, and the
  offline cold start. This is where `src/lib/offline/` gets its real consumer.
- **Step 10 — dogfood deploy to TrueNAS and the first real gym session.**

**Urgency.** Plan contingency date: first dogfoodable workout by **2026-10-15**.
Nothing about that has moved.

## Scope and guardrails

- **Workspace:** `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.
- **Authority order:** `docs/PRODUCT_SPEC.md` → `docs/ARCHITECTURE.md` +
  `docs/DATA_MODEL.md` → the phase file. Docs win over improvisation. Where the
  code departs from a literal reading of a doc, the doc has been updated to say
  so — see `docs/OFFLINE_SYNC.md` §2, §3, §6, §7 and §12.
- **Read before writing 4b code:** `docs/AI_ARCHITECTURE.md` and
  `docs/AI_SAFETY.md` in full — the fourteen-gate validation list and the safety
  invariants are specified there, not in the phase file. Then the phase file's
  Revision Log entry for this session, which records the **live gateway probe**
  and the four findings 4b is built on.
- **Read before writing Slice D code:** `docs/OFFLINE_SYNC.md` §4/§5/§6/§8/§11,
  `docs/PWA.md` §2/§3, and `docs/FRONTEND_DATA_ARCHITECTURE.md` §1 and §4
  (which inputs are optimistic and which deliberately are not).
- **`pnpm test:e2e` does NOT build.** It serves whatever is in
  `.next/standalone`. Run `pnpm build` first or you are testing an older commit.
  This bit this session: a 26-green e2e run was exercising the pre-change
  artifact, and it was caught only because a failure screenshot showed a sentence
  that had already been deleted. **Never trust an e2e run you did not build for.**
- **`pnpm verify` begins with `pnpm format:check`.** It fails on any unformatted
  file anywhere in the repository, including a markdown plan or report you wrote
  yourself. Run `pnpm format` before the gate. It has now caught this three
  sessions running.
- Schema changes after M0 must be **additive**. Slice C1 added exactly one
  column, recorded below and in `docs/DATA_MODEL.md`.
- **Never** `drizzle-kit push` — `generate` + `migrate` only.
- **Never** `TRUNCATE ... CASCADE` on this schema: `exercises.created_by`
  references `users`, so truncating identity destroys the catalog and its
  embeddings. Use `DELETE`.
- **Never commit** `.env`. The licensed workbook **is** tracked deliberately —
  see `docs/DATA_SOURCES.md`.
- **Never remove** the `name:` keys from either compose file (decision 0006).
- Strict TS, no `any`; `unknown` + Zod at every untrusted boundary; domain logic
  out of React components; DB code server-only. A module that will be bundled
  into the browser must import neither `server-only` nor Drizzle — see
  `src/lib/workouts/{operations,snapshot}.ts` and `src/lib/cycles/plan-input.ts`
  for the pattern, and note that their enum tuples are pinned against the
  Postgres enums by unit test precisely because nothing in the compiler connects
  them.
- **Adding an env variable means four files**: `src/server/env.ts`,
  `.env.example`, `docs/TRUENAS_DEPLOYMENT.md`, **and** `docker-compose.yml`.
  `tests/unit/compose-env-contract.test.ts` enforces the last one both ways.
  **4b most likely needs none** — the whole AI surface already exists in
  `env.ts` and `.env.example`, all optional, with a refinement requiring the
  gateway trio only when `ENABLE_AI=true`. Verify before adding anything.
- **No plan IDs, phase numbers or finding codes** in code comments, test names,
  migration names or commit messages. Two pre-existing violations survive in
  `src/lib/exercises/list-params.ts` and `src/server/db/schema/exercises.ts`;
  left alone rather than widening an unrelated diff.
- Commit messages carry **no AI attribution trailer** — no commit in this
  repository has one.
- Back up before any schema/data change against real data. `./scripts/backup.sh`
  targets the **production** stack, which is down, and fails. For the dev
  database use
  `docker exec cyclefit-dev-postgres pg_dump -U cyclefit -Fc cyclefit > backups/<name>.dump`.
- **Subagents:** the user's standing rule is not to spawn them unless asked. They
  authorized `tester` and `code-reviewer` for this session's review gate.
  Confirm rather than assuming.
- **If you delegate, fingerprint the working tree first** and re-check
  afterwards. Done this session; came back byte-identical.
- **Tell reviewers not to fan out.** Evidence both ways now across two sessions:
  a fanning `code-reviewer` covered one of eight targets; told to work directly
  it covered all of them, twice.

**Prohibited without asking:** deleting Docker volumes, changing the deployment
domain, rewriting git history, **pushing to `origin`**.

## Current state

- **Branch:** `main` · **HEAD:** `850220c5dc4147844f20b49051c4f6de3f27971e`
  ("docs(journal): record the onboarding and planning session").
- **Working tree:** clean apart from one untracked entry.
- **Changed files:** none.
- **Untracked files:** `.claude/` (untracked before this session too;
  intentionally left alone).
- **Intentional local modifications:** no — everything is committed.
- **9 commits ahead of `origin/main`, 0 behind.** `origin/main` is at `04dba59`.
  **The user was asked whether to push and has not answered.** Do not push
  without asking again.
- `.env` exists locally with real values and is gitignored. It **was** read this
  session, to check the AI block before probing the gateway; **no value from it
  is reproduced in this document**. `ENABLE_AI` is `false`; `ENABLE_EMBEDDINGS`
  is `true` locally but pinned false for e2e.

### This session's commits (newest first)

```
850220c docs(journal): record the onboarding and planning session
24bf7c2 docs: record the onboarding and manual planning slice
9fb252f fix(offline): give each user their own queue
da7a488 test: close the gaps a mutation sweep found
591a36a test(e2e): walk onboarding, the builder and activation end to end
2b8c187 feat(today): record a daily check-in through the offline queue
51a5a1a feat(plan): add the screens for building a cycle by hand
ad2955d feat(cycles): build and activate a fourteen-day cycle by hand
90759d4 feat(onboarding): collect the profile, equipment and restrictions
```

Sixty older commits precede these.

### The offline library, and the one signature that changed

`src/lib/offline/` is unchanged from Slice B **except** for the database
factory. If you read the previous handoff's table, correct this row:

| Module                  | What changed                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/offline/db.ts` | **`getOfflineDb(userId)` now takes the signed-in user id** and returns that user's database, named `cyclefit-offline-<userId>`. New: `offlineDatabaseName(userId)`, `forgetOfflineDb()`. `createOfflineDb(name?)` is unchanged. |

Everything else — `queue.ts`, `sync-status.ts`, `sync-engine.ts`, `uuid.ts`,
`src/lib/workouts/snapshot.ts` — exports exactly what it did.

New in this slice, and what Slice D will consume:

| Module                                          | Exports worth knowing                                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `src/features/offline/sync-engine-provider.tsx` | `SyncEngineProvider({userId, children})`, `useSyncEngine()` → `{engine, db, state}`, `getSyncEngine(userId)`, `resetSyncEngine()`         |
| `src/lib/forms/numbers.ts`                      | `nullableNumber` — every optional number input on every form goes through it                                                              |
| `src/features/forms/fields.tsx`                 | `FieldError`, `ChipField` (extracted from the custom-exercise form; three consumers now)                                                  |
| `src/lib/cycles/plan-input.ts`                  | `cyclePlanSchema`, `emptyCyclePlan`, `cycleEndDate`, `CYCLE_DAY_COUNT`, the enum tuples, the input/output types                           |
| `src/lib/onboarding/profile.ts`                 | `onboardingSchema` and its bounds                                                                                                         |
| `src/lib/workouts/checkin-form.ts`              | `checkinFormSchema`, `toCheckinPayload`, `toKilograms`, `isBodyweightInRange`                                                             |
| `src/server/repositories/cycle-editor.ts`       | `listCycles`, `findEditableCycle`, `createCycle`, `replaceCyclePlan`, `deleteDraftCycle`, `UnknownExerciseError`, `CycleNotEditableError` |
| `src/server/services/cycle-activation.ts`       | `activateCycle` → `{ok:true,activatedAt}` \| `{ok:false, reason}`                                                                         |

### Tables that exist and are still unwritten

Verified by grep this session: each appears only in `src/server/db/schema/`, in
no service, repository or route.

- `ai_runs`, `plan_drafts` — **step 4b.** `training_cycles.plan_draft_id` is
  already a real FK to `plan_drafts`.
- `user_exercise_preferences` — Phase 4/5, unowned so far.

`user_equipment`, `movement_restrictions` and `bodyweight_entries` are no longer
on this list; onboarding and the check-in write them.

### Running infrastructure

| Container               | Project        | State                       |
| ----------------------- | -------------- | --------------------------- |
| `cyclefit-dev-postgres` | `cyclefit-dev` | healthy, host port **5433** |

The production compose stack is **down**. Dev Postgres holds three databases,
all at migration `0005` (**6 migration rows each**):

- `cyclefit` — the reference dataset: **3,240 exercises, 3,240 embeddings**.
  Verified intact at the end of this session. **Do not casually wipe this** —
  rebuilding costs an import plus a ~5-minute embedding backfill.
- `cyclefit_test` — integration suite. Holds no catalog between runs; the suites
  seed and reset their own fixtures.
- `cyclefit_e2e` — e2e suite. `globalSetup` resets identity and replaces the
  catalog every run.

Bring up with `docker compose -f docker-compose.dev.yml up -d`. Never `down -v`.

`.env`'s `DATABASE_URL` points at the in-container hostname `postgres`, so
host-side scripts need an override. The dev credentials are the ones in the
tracked `docker-compose.dev.yml`:
`DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/cyclefit`.
**The production password in `.env` is different and is not the one to use here**
— a session this month lost several minutes to exactly that mix-up.

Backups in `backups/`: the newest is
`cyclefit-dev-pre-onboarded-at-20260825T1712.dump`, taken before `0005`.

### Toolchain

Node 24.18 · pnpm 11.9 · Next 16.3.2 · React 19.2.8 · drizzle-orm 0.45.2 / kit
0.31.10 · pgvector 0.8.6-pg17 · Vitest 4.1.11 · Playwright 1.62.1 · ESLint 9.39.5
· TypeScript 5.9.3 · Zod 4.4.3 · @tanstack/react-query 5.102.3 ·
@tanstack/react-table 9.1.2 · react-hook-form 7.86.0 · @hookform/resolvers 5.9.1
· jsdom 30.0.1 · @testing-library/react 16.3.2 · @testing-library/user-event
14.6.6 · SheetJS 0.20.3 (vendored) · dexie 4.4.5 · fake-indexeddb 6.2.5 (dev) ·
uuidv7 1.2.1. **All dependencies are pinned exactly. Nothing new was added this
session, and 4b needs nothing new** — the AI gateway is plain `fetch` per
`docs/AI_ARCHITECTURE.md`.

**There is no React Compiler in this project.** Comments elsewhere in the tree
reason about it; it is not configured in `next.config.ts` or `vitest.config.ts`.
A `useFormState` subscription added on that assumption this session was removed
after a mutation showed it was not load-bearing.

## Decisions and rationale

Full records in `docs/DECISIONS/` (0001-0007), unchanged this session. Slice A's
and B's decision tables are in the phase file's Revision Log; C1's is now there
too. The ones that constrain what comes next:

| Decision                                                                        | Rationale                                                                                                                                                                                                                                                   | Alternative rejected                               |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Slice C was split into C1 and 4b                                                | The planner's input **is** the onboarding answers and the review screen's edit surface **is** the manual builder, so 4b first meant building against two contracts that did not exist. The live probe removed the risk that had justified front-loading it. | One continuous slice                               |
| The offline queue is one Dexie database per user                                | IndexedDB is per origin and `/api/workouts/ops` takes the user from the session cookie, so a shared store delivers one person's queued check-in under the next person's session on a shared browser.                                                        | One store guarded by a per-row user stamp          |
| Sign-out stops the drain but neither closes the connection nor clears the queue | Closing mid-drain is an unhandled rejection rather than a handled storage failure; deleting the queue destroys unsynced work, which is the one thing the offline design exists to prevent.                                                                  | Clearing the queue on sign-out                     |
| `user_profiles.onboarded_at` is an explicit stamp                               | Deriving "has onboarded" from whether the answers happen to be populated pushes a long-standing user back through onboarding the first time they clear a goal in settings.                                                                                  | Deriving it from `primary_goal` + `available_days` |
| Activation decides "only a draft goes live" in the UPDATE statement             | A pre-read cannot enforce it: two activations of one draft both see `draft` under READ COMMITTED and the second re-stamps a live cycle. Same TOCTOU shape already fixed once in the custom-exercise create.                                                 | A pre-read, which is what it was                   |
| A save replaces the whole plan rather than diffing it                           | The editor submits the entire tree, so an incremental update would infer deletions from absence — and getting that wrong drops a day's work silently instead of failing.                                                                                    | A diff against what is stored                      |
| Only a draft is editable                                                        | An active cycle has sessions logged against its `planned_exercises` rows; replacing them orphans real training history, which DATA_MODEL's immutability convention forbids.                                                                                 | Editing a live cycle                               |
| Position and group position come from array order, not the wire                 | They are properties of where a thing sits in the tree; a client-sent position could disagree with the order that same client displayed.                                                                                                                     | Carrying position in the payload                   |
| Bodyweight rides on the `checkin` operation                                     | Measured by the same form at the same moment, and a separate operation could be accepted while the check-in beside it was parked. Absent means "not measured", so it never erases the day's reading.                                                        | Its own operation kind                             |
| The exercise picker searches names, not vectors                                 | Semantic search sits behind `ENABLE_EMBEDDINGS`, false by default and pinned false for e2e, so the vector endpoint answers 503 on the ordinary path.                                                                                                        | `/api/exercises/search`                            |
| Activation and plan approval are NOT optimistic                                 | FRONTEND_DATA_ARCHITECTURE §4: transactional and one-shot. A false "active" that rolled back would have the user believe a cycle is live when it is not. **4b's approve/reject inherits this.**                                                             | Optimistic approval                                |
| `/today` renders a screen with nothing to click while redirecting               | The route is `force-static`, so the onboarding check runs after hydration and the ordinary screen is briefly interactive while about to navigate away — a tap lands on a detached link.                                                                     | Redirecting with the ordinary screen still on show |
| The bottom navigation is deferred to Slice D                                    | Three of its four destinations do not exist yet. Flagged, not silently dropped.                                                                                                                                                                             | Building it now around one real route              |
| A check-in replaces rather than merges                                          | It is a whole form; merging makes clearing a value impossible — no way to say "actually I'm not sore". Unchanged from Slice A.                                                                                                                              | Patch semantics                                    |
| `POST /api/workouts/ops` is NOT rate limited                                    | A drain legitimately bursts a whole offline session, and §6 maps every 4xx to permanent failure, so a 429 would park real workout data.                                                                                                                     | A limit                                            |
| The snapshot is refreshed wholesale after a drain, never merged                 | Every id in a result was minted by the client, so a merge reconstructs what the phone knows while risking a torn cache.                                                                                                                                     | §6's per-kind merge                                |

### The live gateway probe — 4b's foundation

The phase file asked for this before building 4b around it. Done, read-only,
against the user's own self-hosted OmniRouter. **It is live**: HTTP 200, 1,638
models, `x-omniroute-version 3.8.49`.

| Finding                                                                                                                                                                                                                                                               | Consequence for 4b                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `response_format: {type:"json_schema", strict:true}` is **genuinely enforced**. Probed adversarially: a schema requiring `weekNumber:integer` and `colour:enum[red,blue]` held against the prompt _"Reply with the plain sentence: Hello there. Do not output JSON"_. | `AI_ARCHITECTURE.md`'s structured-output strategy holds. The one-repair loop should rarely fire but still must exist.             |
| **`stream: false` must be sent explicitly.** Omitting `stream` returns SSE `data:` chunks, not a JSON body.                                                                                                                                                           | A naive `res.json()` gateway breaks on the first call.                                                                            |
| Provider, resolved model, cost and latency arrive as **response headers** (`x-omniroute-model`, `-provider`, `-response-cost`, `-latency-ms`, `-request-id`). Only `usage` is in the body, and `usage.total_tokens` ≠ prompt + completion.                            | `ai_runs.resolved_model`/`provider`/`cost_metadata`/`latency_ms` all populate — from headers. Persist the total, never derive it. |
| `auto/*` aliases route **non-deterministically** — one alias resolved to three different models across four calls.                                                                                                                                                    | Pin `AI_PLANNER_MODEL` to a concrete model or `ai_runs` comparisons mean nothing.                                                 |
| `AI_PLANNER_MODEL`, `AI_FAST_MODEL`, `AI_VIDEO_MODEL` are **unset** in `.env`; only the embedding role is configured.                                                                                                                                                 | 4b must choose and set one. Not a new env var — the key already exists in `env.ts` and `.env.example`.                            |

## Work performed

One slice, nine commits, one additive migration.

**Created (source):** `src/lib/onboarding/profile.ts`;
`src/lib/cycles/plan-input.ts`; `src/lib/workouts/checkin-form.ts`;
`src/lib/forms/numbers.ts`; `src/server/repositories/cycle-editor.ts`;
`src/server/services/cycle-activation.ts`;
`src/app/api/onboarding/{route.ts,status/route.ts}`;
`src/app/api/cycles/{route.ts,[cycleId]/route.ts,[cycleId]/activate/route.ts}`;
`src/app/onboarding/page.tsx`;
`src/app/plan/{page.tsx,new/page.tsx,[cycleId]/page.tsx}`;
`src/features/onboarding/onboarding-form.tsx`;
`src/features/cycles/{cycle-editor,day-card,exercise-picker,cycle-list}.tsx`;
`src/features/today/checkin-form.tsx`;
`src/features/offline/sync-engine-provider.tsx`;
`src/features/forms/fields.tsx`.

**Created (tests):** `tests/unit/{cycle-plan-schema,checkin-form,onboarding-schema}.test.ts`;
`tests/dom/{onboarding-form,cycle-editor,checkin-form,today-screen}.test.tsx`;
`tests/integration/{onboarding-route,cycle-builder-route}.test.ts`;
`e2e/planning.spec.ts`.

**Modified:** `src/server/db/schema/profile.ts` (+`onboardedAt`);
`src/server/repositories/profile.ts` (onboarding read/save);
`src/server/repositories/sessions.ts` (`upsertCheckin` writes
`bodyweight_entries`); `src/lib/workouts/operations.ts` (+optional
`bodyweightKg` on `checkinPayload`); `src/lib/offline/db.ts` (per-user
database); `src/lib/query/keys.ts` (+`onboardingKeys`, `cycleKeys`);
`src/features/today/today-screen.tsx`;
`src/features/exercises/custom-exercise-form.tsx` (field extraction);
`src/features/settings/security-screen.tsx` (sign-out stops the drain);
`e2e/{auth,library}.spec.ts`; `docs/{DATA_MODEL,OFFLINE_SYNC}.md`; the phase
file's Revision Log; the plan index status line.

**Migration:** `drizzle/0005_profile_onboarded_at.sql` — one additive nullable
`timestamptz`. `pg_dump` taken first; applied to all three databases; catalog
verified unchanged afterwards.

**Commands executed, with outcome:** `pnpm verify` (exit 0, repeatedly);
`pnpm test`; `pnpm test:integration`; `pnpm test:e2e`; `pnpm build`;
`npx tsc --noEmit`; `npx eslint .`; `npx prettier --write/--check`;
`npx vitest run` per file for mutation proofs; `pnpm db:generate` +
`pnpm db:migrate` ×3; `docker exec ... pg_dump`; `docker exec ... psql` for
read-only probes; `curl` against the AI gateway (read-only probes: `GET /models`
and five small `POST /chat/completions`); `ak journal create` + `ak journal
validate`; `git add`/`git commit` ×9. **No push.**

**Defects found and fixed.**

1. **Cross-user queue delivery** — the High finding from the review gate. Sign-out
   is a soft navigation, so the module-level sync engine and its Dexie rows
   outlived it; the next user's `/today` mounted the provider, fired a drain, and
   would have filed the previous user's check-in and bodyweight under their own
   session. Created by this slice, since nothing had ever enqueued before. Fixed
   by naming the database after the user.
2. **The fix's own first attempt reintroduced an unhandled rejection** — closing
   the old connection on user switch throws `DatabaseClosedError` out of any
   drain still unwinding, exactly the failure mode Slice B had already fixed once
   in this module. The close was never necessary.
3. **An onboarding loop.** `/today` gates its redirect on the status query, and
   invalidating that key left the stale answer in cache until the refetch landed
   — so the screen being pushed to read "not onboarded" and bounced back.
4. **A racy redirect.** `/today` is `force-static`, so the check always runs
   after hydration and the ordinary screen was briefly interactive while about
   to navigate away. Surfaced as a real failure in the existing library journey:
   "element was detached from the DOM, retrying".
5. **Two concurrency/scoping gaps** from the review: activation decided "draft"
   in a pre-read, and the plan-replacing UPDATE relied on a prior read for its
   ownership scope.

**A process failure worth carrying forward.** An e2e run reported 26 green
_against the previous commit's build_, because `pnpm test:e2e` does not build.
It was caught only because a failure screenshot contained a sentence that had
been deleted an hour earlier. The previous session's handoff warned about the
mirror image of this ("an unapplied mutation and a broken verification look
identical to success") and it still happened.

**0 raw credential values reproduced.** `.env` was read this session to check
the AI configuration block before probing the gateway; none of its values appear
in this document or in any committed file.

## Verification

All from the committed tree at `850220c`:

| Check                       | Command                                                             | Outcome                                       | When                                       |
| --------------------------- | ------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------ |
| Full gate                   | `pnpm verify`                                                       | **exit 0**                                    | after final commit                         |
| Unit + component            | `pnpm test`                                                         | **347 passed** (was 269)                      | after final commit                         |
| Integration (real Postgres) | `pnpm test:integration`                                             | **289 passed** (was 243)                      | after final commit                         |
| e2e (standalone build)      | `pnpm test:e2e`                                                     | **27 passed** (was 26)                        | after final commit, **after `pnpm build`** |
| Format                      | `pnpm format:check` (inside `verify`)                               | clean                                         | after final commit                         |
| Lint / typecheck            | `pnpm lint`, `pnpm typecheck`                                       | clean                                         | via `verify`                               |
| Migration applied           | `psql -tAc "select count(*) from drizzle.__drizzle_migrations"`     | 6 rows in each of the three databases         | after migration                            |
| Reference catalog integrity | `psql -tAc "select count(*) ..."`                                   | 3,240 exercises / 3,240 embeddings, unchanged | end of session                             |
| AI gateway reachability     | `curl $AI_GATEWAY_BASE_URL/models`                                  | HTTP 200, 1,638 models                        | before planning 4b                         |
| Journal                     | `ak journal validate <name>`                                        | `ok`                                          | end of session                             |
| Delegate side effects       | `find src tests e2e docs drizzle -type f \| xargs shasum \| shasum` | byte-identical before and after review        | around review gate                         |

**Forty-seven mutation proofs**, each confirmed applied by a **fixed-string**
grep count before its result was believed, then reverted. Forty died on the
first pass. Seven survived:

- **Five were tests that could not tell right from wrong**, and are fixed. The
  most instructive: the group-position test placed the superset first on the
  day, where "number within the group" and "number within the day" produce the
  same answer, so it would have kept passing with the logic replaced.
- **Two were comments, not code.** Both claimed that writing a `numeric` through
  `.toFixed(2)` saves it from a float round-trip. It does not — node-postgres
  serializes the number to an acceptable decimal string either way. The code
  stayed (it normalizes to the column's scale); the claims were corrected.

One further substitution was **refused outright** by the harness because its
anchor was not unique — the guard working, rather than a false "survived".

**Not run:**

- **Face ID / passkey on a physical iPhone against HTTPS**, and **TrueNAS SCALE
  itself** — need real hardware.
- **Any behaviour on real WebKit.** `fake-indexeddb` proves the queue's logic and
  nothing whatsoever about Safari's IndexedDB or its storage eviction.
- **Semantic search against a live embedding endpoint** — the query vector is
  never embedded in tests.
- **Any `generateWorkoutPlan` call.** The gateway was probed for shape and
  behaviour only; no plan has ever been generated.
- **Concurrency against the activation guard under real load.** The condition is
  now in the statement, which is what makes it correct; no test drives two
  simultaneous requests.
- **Any Slice D or 4b work.**

## Open risks and blockers

1. **Which comes next, 4b or Slice D, is undecided and is a real trade-off.**
   _Type:_ question. _Owner:_ user. The phase file orders 4b at step 4b, before
   the logger. But the dogfood gate is "first real gym session logged" by
   2026-10-15, and **Slice D is what makes dogfooding possible** — the manual
   builder now produces a real, activatable cycle without any AI at all, so
   there is already something to log against. 4b is the larger unknown and the
   one carrying a timebox. Ask before assuming the phase file's ordering.
2. **`/workout/[sessionId]` is a dynamic route and cannot be precached by URL**
   the way `/today` was. _Type:_ question. _Owner:_ Slice D. _Impact:_ offline
   cold start of the logger is the phase's headline success criterion. **Now
   raised across four handoffs and still undecided.** It does not block 4b, but
   it blocks the criterion Slice D exists to satisfy — settle it before starting
   that slice, not during it.
3. **9 commits are unpushed and the user was asked but did not answer.**
   _Type:_ risk. _Owner:_ user. Do not push without asking again.
4. **`PlanDraftPayload.dayIndex` is 1-14; everything else is 0-13.** _Type:_
   blocker for 4b. `src/server/ai/gateway/types.ts` was written in Phase 1 with
   `dayIndex: 1-14`, while `AI_SAFETY.md` gate 1 and the `workout_days` table
   both use `day_offset` 0-13, and Slice C1 uses 0-13 throughout. Reconcile
   before writing the PlanDraft Zod schema, not after.
5. **`src/server/ai/gateway/index.ts` throws when `ENABLE_AI=true`.** _Type:_
   note. That is deliberate and correct until 4b lands OmniRouterGateway —
   failing loudly beats serving fake plans to someone who switched AI on.
6. **`pnpm test:e2e` does not build.** _Type:_ risk, newly evidenced. See
   guardrails. This produced a green run against stale code this session.
7. **A subagent finding is a claim, not a fact.** _Type:_ risk. This session the
   `code-reviewer`'s High finding was real and important; one of its Mediums was
   documentation that had not been written yet at the time it looked; the
   `tester`'s High was a defence-in-depth gap rather than a live hole, and one of
   its claims (that `cycleEndDate` had no month/year boundary coverage) was
   refuted — those tests exist, including a leap day. Verify before acting, but
   keep asking.
8. **The table-wide reclaim can double-send across two runtimes.** _Type:_
   accepted risk, documented in `docs/OFFLINE_SYNC.md` §6 and in
   `src/lib/offline/queue.ts`. The per-user database narrows but does not remove
   it: the same user with a browser tab open beside the installed PWA still has
   two runtimes over one database. The ledger absorbs it. Do not "fix" this
   without reading why both alternatives strand work instead.
9. **`pnpm verify` fails on unformatted markdown anywhere in the repo.** _Type:_
   risk. Three sessions running. Run `pnpm format` before the gate.
10. **`scripts/backup.sh` is production-only** and fails against the dev stack.
    _Type:_ question. Unclaimed, unchanged, now raised across seven handoffs.
11. **Route-level rate-limit wiring is untested for every route in the repo.**
    _Type:_ question. The limiter is unit-tested; no test proves any route calls
    it. Unclaimed. Slice C1's four new mutating routes inherit this.
12. **Semantic search 503s by default** (`ENABLE_EMBEDDINGS` pinned false for
    e2e). Anything new consuming that endpoint must handle it — the exercise
    picker already does by not using it.
13. **The licensed workbook is tracked in git.** _Type:_ risk. An accepted,
    documented exception — `docs/DATA_SOURCES.md`. Making the repository public
    would breach the licence.
14. **No test drives the sign-out path end to end.** _Type:_ gap. The per-user
    queue isolation is proven by a component test that renders as two different
    users; nothing exercises the real sign-out button followed by a second
    sign-in. Worth an e2e in Slice D once there is queued work worth stranding.

## Exact next actions

1. **First safe step:** read this document's Current state against the repo —
   `git log --oneline -1` should show `850220c`, tree clean apart from
   `.claude/`, 9 commits ahead of `origin/main`. Then read the phase file's
   Revision Log entry for 2026-08-25 (slice C1), which carries the gateway probe
   findings and the decision table in full.
2. **Ask the user which unit comes next** — 4b or Slice D (risk 1). Do not
   assume the phase file's ordering; the dogfood gate argues the other way and
   the manual builder already produces an activatable cycle.
3. Bring up infrastructure if stopped:
   `docker compose -f docker-compose.dev.yml up -d`. Confirm the reference data
   survived:
   `docker exec cyclefit-dev-postgres psql -U cyclefit -d cyclefit -tAc "select count(*) from exercises"`
   → expect 3240.
4. Baseline before changing anything: `pnpm verify` (expect exit 0, 347),
   `pnpm test:integration` (expect 289), then `pnpm build` **and only then**
   `pnpm test:e2e` (expect 27).
5. **If 4b:** reconcile `dayIndex` vs `day_offset` first (risk 4); choose and set
   `AI_PLANNER_MODEL` to a concrete model, not an `auto/*` alias; build
   `OmniRouterGateway` with `stream: false` and read the `x-omniroute-*` headers
   for the `ai_runs` row. Build the `ENABLE_AI=false` deterministic template path
   regardless — it is a standing product invariant, not a dev convenience. Keep
   approve/reject non-optimistic.
6. **If Slice D:** settle the `/workout/[sessionId]` precache question first
   (risk 2). `src/lib/offline/` is ready and unused; note `getOfflineDb` now
   takes a user id, and `SyncEngineProvider`/`useSyncEngine` already exist and are
   mounted on `/today`. The bottom navigation is deferred to this slice.
7. Verify no new env variable is needed before adding one. If one genuinely is,
   remember all four files and the two-way compose contract test.
8. Keep `pnpm verify` green throughout. Prove new guards by mutation, confirm
   each mutation actually applied with `grep -cF`, and take a `pg_dump` before
   any migration.
9. Ask before spawning subagents. If you do, fingerprint the working tree first,
   tell them not to fan out, and run `pnpm format` before the gate afterwards.

## Source pointers

- Plan index: `plans/260824-1805-cyclefit-whole-app-implementation/plan.md`
- **Phase spec (in progress):**
  `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md`
  — its Revision Log now carries Slice A's, B's and C1's full decision tables,
  evidence, review outcomes and the gateway probe.
- **This session's plan:** `plans/reports/cook-260825-1705-phase-03-slice-c1-plan.md`
- **This session's journal:**
  `plans/journals/2026-08-25-the-stale-build-that-made-every-e2e-run-a-lie.md`
- Previous slice's outcome: `plans/reports/cook-260825-1553-phase-03-slice-b-plan.md`
- Previous handoff: `plans/handoffs/phase-03-slice-c-20260825-1652.md`
- Decisions: `docs/DECISIONS/` (index in `README.md`, records 0001-0007)
- Authority docs: `docs/PRODUCT_SPEC.md`, `docs/ARCHITECTURE.md`,
  `docs/DATA_MODEL.md`, `docs/FRONTEND_DATA_ARCHITECTURE.md`,
  `docs/OFFLINE_SYNC.md`, `docs/PWA.md`, `docs/AI_ARCHITECTURE.md`,
  `docs/AI_SAFETY.md`, `docs/PROGRESSION_ENGINE.md`, `docs/BACKUP_RESTORE.md`,
  `docs/TRUENAS_DEPLOYMENT.md`, `docs/DATA_SOURCES.md`
- Offline research the phase assumes:
  `plans/reports/researcher-260824-1805-pwa-offline.md`
- **Contracts to reuse, never restate:** `src/lib/workouts/operations.ts`,
  `src/lib/workouts/snapshot.ts`, `src/lib/cycles/plan-input.ts`,
  `src/lib/onboarding/profile.ts`
- Server surfaces already built: `src/app/api/workouts/{ops,snapshot}/route.ts`,
  `src/app/api/{onboarding,cycles}/**`,
  `src/server/services/{workout-ops,previous-performance,workout-snapshot,cycle-activation}.ts`,
  `src/server/repositories/{sessions,cycles,cycle-editor,operations,profile}.ts`
- AI scaffolding awaiting 4b: `src/server/ai/gateway/{types,index,fake-gateway}.ts`
- Form patterns to match: `src/features/onboarding/onboarding-form.tsx` (RHF +
  Zod + a shared schema re-validated server-side),
  `src/features/cycles/cycle-editor.tsx` (one `useForm` over a whole tree with
  `FormProvider`), `src/features/forms/fields.tsx`
- Client patterns to match: `src/features/today/today-screen.tsx` (client route,
  precached shell, redirect-safe), `src/features/offline/sync-engine-provider.tsx`,
  `src/lib/query/{keys.ts,fetch-json.ts,client.ts}`
- Test harnesses to reuse: `tests/dom/setup.ts`, `tests/integration/setup.ts`,
  `tests/fixtures/{exercise-catalog,workout-plan,offline-operations}.ts`,
  `tests/integration/{workout-ops-route,onboarding-route,cycle-builder-route}.test.ts`
  (each mocks only the auth guard — the pattern for testing a route against real
  Postgres), `tests/dom/checkin-form.test.tsx` (the pattern for driving the real
  Dexie queue under `fake-indexeddb`),
  `e2e/support/{reset-database.ts,seed-catalog.ts,virtual-authenticator.ts}`,
  `e2e/planning.spec.ts`
- Commands: `README.md` command table
