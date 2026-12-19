# CycleFit Data Model

Complete all-phase schema, designed upfront (user decision 2026-08-24) so later
phases (AI planner, Inspiration Inbox) never force breaking migrations on early
tables. Features ship in phases; tables that belong to later phases are created
in the migration of the phase that first writes them — but their SHAPE is fixed
here. Post-M0 schema changes must be additive (new tables/columns), never
breaking (renames/drops/type changes) without a decision record.

## Conventions

- PK: `id uuid` — **UUIDv7** (time-sortable). Client-generated for entities born
  offline (`workout_sessions`, `exercise_logs`, `set_logs`, operations); server-
  generated otherwise.
- `created_at timestamptz not null default now()`; `updated_at` on mutable rows.
- Enums: Postgres enums via Drizzle for closed sets; text + check for sets AI
  normalization may extend (never let AI extend enums directly).
- Units: canonical metric in DB — `*_kg numeric(6,2)`, `*_m numeric(8,2)`,
  `*_seconds int`. User entry unit preserved where display fidelity matters
  (`entry_unit text` on set_logs). Conversion in domain layer only.
- Immutability: rows of completed sessions/cycles are never UPDATEd by app code
  (except explicit user edit of own log with audit trail via operations ledger).
- All FKs indexed. Time-series queries get composite indexes noted below.

## Domain: identity & auth (M0)

**users** — id, username text unique, display_name, is_admin bool, created_at.
`username` is the sign-in name: lower-case (enforced by a `username =
lower(username)` check), 3–32 characters of `[a-z0-9._-]`, and never rewritten
after creation — login and the per-name rate-limit key need an identifier that
cannot move, while `display_name` stays free-form and editable in Settings.
Accounts created before the column existed were backfilled with
`user-<first 8 hex of id>` and can be renamed only by an operator.

**user_passwords** — user_id PK/FK users cascade, hash bytea, salt bytea,
params jsonb, created_at, updated_at. One row per password-holding user; a
passkey-only account has none. scrypt (`node:crypto`, no native dependency in
the runtime image); the cost parameters that produced the hash are stored
beside it, so raising the cost later is a constant change plus a rehash on the
next successful sign-in rather than a migration that cannot recompute
anything. Owned by [`src/server/auth/password.ts`](../src/server/auth/password.ts)
and [`src/server/auth/password-hash.ts`](../src/server/auth/password-hash.ts).

**user_credentials** (passkeys) — id, user_id FK, credential_id text unique
(base64url), public_key bytea, counter bigint, transports text[], label text,
device_type text, backed_up bool, created_at, last_used_at.

**auth_challenges** — id, user_id FK nullable (registration of first user),
challenge text, kind enum(`registration`,`authentication`), expires_at.
Short-lived; swept periodically.

**sessions** — id, user_id FK, token_hash text unique, expires_at, created_at,
last_seen_at. Cookie holds opaque token; hash stored.

**user_invites** — id, token_hash text unique, created_by FK users,
expires_at, used_by FK users nullable, used_at nullable, created_at.
Registration is invite-only after the first user (validation decision
2026-08-24): first user bootstraps freely; later registrations require a
valid unexpired invite token (admin-generated link).

## Domain: profile & preferences (M0/M2)

**user_profiles** — user_id PK/FK, timezone text default 'America/Chicago',
unit_system enum(`imperial`,`metric`), height_cm int nullable (check: null or
120-260), primary_goal text, training_experience
enum(`beginner`,`intermediate`,`advanced`), preferred_days int[] (0-6),
available_days int[], workouts_per_week int nullable, max_workout_minutes int,
include_cardio bool default false, rest_preference text default 'standard'
(check `short`|`standard`|`long`), recovery_preference text,
novelty_preference enum(`consistent`,`balanced`,`fresh`,`experimental`),
effort_scale enum(`rir`,`rpe`) (no screen sets it any more: the logger asks for
Hard, Right or Easy whatever it holds, and a save that omits it keeps the stored
value), wake_lock_enabled bool default true,
rest_timer_default_seconds int default 120, theme text default 'dark' (check
`dark`|`light`), accent text default 'lime' (check on the eight accent
names, DESIGN_SYSTEM.md §1.2), notes text, onboarded_at timestamptz
nullable, updated_at. (`onboarded_at` is stamped when onboarding is submitted —
an explicit marker rather than a derivation from whether the answers happen to be
populated, so clearing a goal in settings later does not read as "never
onboarded".)

`include_cardio` is the onboarding answer to "add thirty minutes of cardio after
lifting" (migration `0025`). The stored value is the preference as given;
whether a plan actually carries cardio also depends on the session length, and
[`wantsCardio`](../src/domain/planning/day-kind.ts) is the one place that
decides.

`rest_preference` is the onboarding answer to "how long do you rest between
sets" (migration `0035`, additive: `NOT NULL` default `standard`, check
`user_profiles_rest_preference_check`). It is the rest new plans write, not the
rest timer's default. [`rest-preference.ts`](../src/domain/planning/rest-preference.ts)
owns the three presets, in seconds as main lift, accessory and superset or
circuit round: `short` 30, 30, 30; `standard` 90 (advanced 120), 60, 60; `long`
150 (advanced 180), 90, 90. A save that omits the field keeps the stored value,
so an older client never resets it.

Availability is a set of possible weekdays; desired frequency is a separate
choice. The existing product range remains 2–7 workouts, bounded by distinct
available days; it is not a physiological recommendation. Null preserves the
legacy “every available day” preference. Omitted fields from older clients must
preserve saved preferences; explicit null clears the desired count. These are
future-draft preferences, never authority to rewrite active cycles or history.
The executable owners are the [shared schedule contract](../src/lib/onboarding/training-schedule.ts),
[profile schema](../src/server/db/schema/profile.ts) and
[profile repository](../src/server/repositories/profile.ts); compatibility
coverage lives in the [preferences route tests](../tests/integration/preferences-route.test.ts).

Coach preferences default to Kai/supportive/concise. Older settings and onboarding
clients that omit coach fields preserve the saved choices under the profile lock;
an omitted field must never mean reset. Names are bounded, trimmed display text,
never instructions. The [coach preference contract](../src/lib/coach/preferences.ts)
owns the allowed choices and validation. Settings can save these preferences for
upcoming AI chat; conversation and plan-change application remain unavailable.

**user_equipment** — user_id FK, equipment_id FK, PK(user_id, equipment_id).

**movement_restrictions** — id, user_id FK, description text,
movement_pattern_id FK nullable, exercise_id FK nullable, active bool,
created_at. (Blocks planner/validation; pain-flag driven rows reference source.)

**user_exercise_preferences** — user_id FK, exercise_id FK,
PK(user_id, exercise_id), favorite bool, disliked bool, interest_score real,
novelty_score real, times_performed int default 0, last_performed_at,
last_suggested_at, notes, updated_at.

Four writers, each owning different columns, all through
`server/repositories/user-exercise-preferences.ts` as `insert … on conflict do
update` so any order of arrival composes: finishing a session increments
`times_performed` and advances `last_performed_at` (never backwards — a
recovered session drains after a newer one); deciding an inspiration candidate
replaces `interest_score`; computing a review stamps `last_suggested_at` for the
candidates it actually offered; `PUT /api/exercises/[exerciseId]/preference`
writes `favorite` and `disliked` together, since they are one answer with three
states. A dislike is a veto (the review stops offering the exercise and brings a
rotation of it forward) and a favourite is a brake (it holds a rotation back);
neither can put an exercise into a plan that the planning pool refused.

## Domain: exercise knowledge base (M1)

**muscles** — id, name unique, slug unique, region text, parent_id FK nullable
(taxonomy tree: e.g. Rectus Abdominis → Abdominals).

**equipment** — id, name unique, slug unique, category text — curated by hand
(migration `0010`): `commercial-gym`, `home-basic`, `specialty`,
`bodyweight`; null for a row imported since the last curation pass. Migration
`0038` adds the rows the openGym catalog needs: `machine` (every pin- or
plate-loaded station), `smith-machine`, `stepmill` and `ski-erg` under
`commercial-gym`, and `jump-rope` under `home-basic`. It also gives `machine`
and `smith-machine` to every user whose saved equipment has a cable or a
barbell, because the planner offers only saved equipment. A set on a machine or
Smith machine exercise takes a load, unless the exercise is assisted.

**movement_patterns** — id, name unique, slug unique.

**exercises** — id, name, slug unique, description text, modality
enum(`strength`,`bodyweight`,`timed`,`distance`,`cardio`,`isometric`) — see
note, laterality enum(`bilateral`,`unilateral`,`contralateral`,`ipsilateral`,
`none`), category text, difficulty enum(`beginner`,`intermediate`,`advanced`,
`expert`), body_region text, posture text, load_type text, force_type text,
mechanics enum(`compound`,`isolation`) nullable, active bool default true,
created_by FK users nullable (null = imported/canonical and shared; set =
private to that user, `ON DELETE CASCADE`), source_id FK
exercise_sources nullable, external_source_id text, source_version text,
attribution text, license text, assisted bool not null default false,
instructions text nullable, created_at, updated_at.
`instructions` (migration `0038`) is how to do the movement: the source's
numbered steps as plain text, one step per line. The openGym import fills it;
older rows keep null. The exercise page, the Today preview and the offline
details sheet show it as plain text, never as markup.
Note: unilateral is `laterality`, not a modality. `assisted` is a flag on the
exercise (see **set_logs**); the set's assistance is still stored in
set-level assisted_load. Modality enum extension = additive migration.

`isometric` is a held position, logged in seconds. The openGym import files an
entry upstream marks as a hold as isometric, unless a reviewed override says
otherwise (docs/EXERCISE_IMPORT.md "Logging type"). Migration `0037` moved 46
holds the earlier workbook import had filed as `bodyweight` or `strength`,
matched by slug: only rows with no owner, not assisted, and still
`bodyweight` or `strength` changed, and `load_type` (display-only) was not
touched. A planned row for an isometric exercise takes
targetDurationSeconds only: a rep range, a load and an effort target are
refused by `plannedTargetProblem`, and there is no added-weight target.

`assisted` (migration `0034`) says a set of the exercise records the help of a
band or machine and never a load. It only applies to a `strength` or
`bodyweight` exercise: the openGym import sets it from upstream's own flag,
for an assisted pull-up or dip machine, and for a band- or machine-assisted
name on band, machine or body-weight work (hand-, wall-, box- and
plate-assisted moves stay false, their help cannot be measured). A custom
exercise carries a toggle the form offers for those two modalities and the
create route enforces. The import refuses to change the flag on a row a plan,
preference, restriction or remembered import name still points at. A substitution must
share the flag, as it shares modality and laterality.

Built-in cardio (migration `0025`): the migration adds the Locomotion movement pattern, the Treadmill, Stationary Bike,
Rowing Machine and Bodyweight equipment, and four `cardio` exercises (treadmill
walk or run, stationary bike, rowing machine, brisk walk or easy jog) under
their own `CycleFit built-in` source. Every insert is idempotent. The cardio
block prefers them over imported cardio on the same machine (PRODUCT_SPEC §7). Migration `0026`
adds the low-impact rows a leg day's block prefers under the same source: the
12-3-30 incline treadmill walk, the elliptical, a brisk flat walk and the arm
ergometer, with Elliptical and Arm Ergometer equipment. Each description holds
the prescription and how to do it. The openGym import never writes these rows
and skips the bundle entries that repeat them (docs/EXERCISE_IMPORT.md
"Built-in cardio").

**exercise_muscles** — exercise_id FK, muscle_id FK, role
enum(`target`,`primary`,`secondary`,`tertiary`), PK(exercise_id, muscle_id, role).

**exercise_equipment** — exercise_id FK, equipment_id FK, role
enum(`primary`,`secondary`), quantity int default 1,
PK(exercise_id, equipment_id, role).

**exercise_movement_patterns** — exercise_id FK, movement_pattern_id FK,
rank int (1-3; the openGym import writes rank 1 and, for a name that combines
two movements, rank 2), PK(exercise_id, movement_pattern_id).

**exercise_planes** — exercise_id FK, plane enum(`sagittal`,`frontal`,
`transverse`), rank int, PK(exercise_id, plane).

**exercise_aliases** — id, exercise_id FK, alias text, normalized_alias text
(lowercased, index), source text, owner_id FK users (nullable, cascade).
Unique(exercise_id, normalized_alias, owner_id) with nulls not distinct. A null
owner is a catalog alias every user reads; an inspiration link writes the alias
with the linking user as owner, and only that user's search, matching and
exercise page read it (migration 0031).

**exercise_variants** — id, base_exercise_id FK, variant_exercise_id FK,
relationship enum(`variation`,`progression`,`regression`,`equipment_swap`),
unique(base_exercise_id, variant_exercise_id).

**exercise_sources** — id, name, url, version, license, attribution, kind
enum(`dataset`,`inspiration`,`user`,`importer`), owner_id FK users nullable
(`ON DELETE CASCADE`), created_at. A partial unique index permits at most one
global `kind='user'` provenance row; individual authors remain on
`exercises.created_by`. An `inspiration` source is owned by the user whose clip
produced it, so its title and link are theirs alone.

**Exercise visibility.** The built-in catalog (`created_by IS NULL`) is shared;
a row with `created_by` set is visible only to that user, in every read that
lists, searches, validates, plans with, starts or matches against exercises. One
predicate expresses it (`visibleExercisesFor` / `visibleExerciseSql` in
`src/server/repositories/exercises.ts`), and another user's private exercise
answers exactly like one that does not exist. Reads over a user's own plan or
log rows join the exercise by id and need no filter. History foreign keys to
`exercises` are `NO ACTION DEFERRABLE INITIALLY DEFERRED`, so deleting a user
removes their exercises together with their own history in one statement.

**exercise_media** — id, exercise_id FK, kind enum(`thumbnail`,`image`,`gif`,
`video`,`external_demo_url`), storage_path text nullable (local media),
external_url text nullable, mime text, license text, attribution text,
source_id FK nullable, position int, created_at. Files live on disk
(MEDIA_STORAGE_PATH), never in Postgres.

**exercise_embeddings** — id, exercise_id FK, embedding_model text,
embedding_dimensions int, embedding vector(N), content_hash text (regenerate
when source text changes), created_at. Unique(exercise_id, embedding_model).
`vector(N)` is FIXED per column — pgvector rejects other dimensions — so N is
set from a live probe of the actual embedding endpoint BEFORE the M1
migration (Phase 2 step 1); a new model with a different dimension = new
additive table/column, never a rewrite. HNSW (`vector_cosine_ops`) only if
N ≤ 2000 (HNSW hard cap); at ~3,240 rows exact cosine scan is milliseconds,
so HNSW is optional — skip it rather than fight the cap (halfvec if ever
needed). Never compare across models.
**Resolved 2026-08-25: N = 4096**, probed from the configured endpoint
(`qwen3-embedding:8b`, deterministic and L2-normalized). No index, and none is
possible: HNSW and IVFFlat both refuse above 2000 dimensions. Measured on the
real 3,240 rows — exact cosine scan 12-16 ms, table 54 MB. Truncating to 1024
via the model's Matryoshka support was measured too (88% top-5 neighbour
agreement, sub-ms with HNSW) and rejected: it buys ~19% disk because the index
eats the saving, and the scan is already fast enough.

## Domain: imports (M1)

**import_runs** — id, user_id FK nullable (cascade), source_name,
source_version, file_hash text (sha256; repeat detection),
kind enum(`exercise_excel`,`workout_history`,`wger`), dry_run bool,
status enum(`running`,`completed`,`failed`), started_at, completed_at,
rows_seen int, rows_created int, rows_updated int, rows_skipped int,
rows_failed int, report jsonb. Index (user_id). `user_id` null means the run
belongs to the installation — the reference catalog an operator imports — and
a set `user_id` means a file a person uploaded for themselves. The catalog
import records its runs as `exercise_excel`, a name kept from the workbook
importer it replaced; `source_name` (`openGym`) tells the runs apart, and
`file_hash` is the bundle's hash. It writes no `exercise_import_records`.

**exercise_import_records** — id, import_run_id FK, exercise_id FK nullable
(null = skipped/failed), source_row_number int, raw_data jsonb (verbatim row),
status enum(`created`,`updated`,`skipped_duplicate`,`failed`), warnings jsonb.
Raw JSON is debugging/reprocessing only — app reads normalized tables.

**workout_import_records** — id, import_run_id FK (cascade), row_number int,
raw_data jsonb (verbatim row), status enum(`imported`,`pending_mapping`,
`skipped_duplicate`,`failed`), exercise_name_raw text, exercise_id FK nullable
(set null), session_id FK workout_sessions nullable (set null), set_log_id FK
nullable (set null), error text, created_at. Indexes (import_run_id),
(import_run_id, status), (session_id), (set_log_id) — the last serves the
`set null` of every deleted set, which otherwise scans every owner's records
(migration 0024). The counterpart of
`exercise_import_records` for a person's own training: a source row becomes a
logged set here rather than a catalog exercise. `pending_mapping` is what keeps
a row naming an unrecognised exercise waiting for an answer instead of being
counted as failed.

Behaviour (`docs/WORKOUT_IMPORT.md`, PRODUCT_SPEC §26). One row per data row of
the file, written in the same transaction as the sessions, and the run's counts
are read back out of these rows rather than tallied in code:
`rows_seen = rows_created + rows_skipped + rows_failed + pending_mapping`. The
service asserts that identity inside the transaction, so a lost row aborts the
import instead of producing a plausible summary.

`raw_data` here is more than a debugging copy — unlike
`exercise_import_records`, it is REPLAYED. It holds the verbatim cells plus the
parsed session, exercise and set that row stood for, which is what lets a name
answered days later write the workout that was waiting with no access to the
original file. A `pending_mapping` row whose `exercise_id` is already set is
waiting on a DIFFERENT name in the same workout: a workout is written whole, so
one unanswered exercise holds back every set of it, and the screen only asks
about the rows whose own name is still unknown.

An imported session is an ordinary `workout_sessions` row — `cycle_id` and
`workout_day_id` null, `import_run_id` set, `status = 'completed'`, its
`day_name_snapshot` the file's workout name. Because `workout_day_id` is null,
the migration-0008 insert trigger would null that snapshot, so migration 0033
changed `capture_workout_day_name_snapshot()` to keep a name an INSERT supplies
for a session with no plan day, and the importer writes it in the insert. Deleting a run
deletes those sessions explicitly: `import_run_id` is `set null`, so dropping
the run alone would leave unattributed workouts in the history. The personal
records their sets held cascade away with them and are rebuilt, in the same
transaction, from the remaining completed history (WORKOUT_IMPORT.md
"Discarding a run").

**exercise_name_mappings** — user_id FK (cascade), source_name text (stored
normalized by `normalizeAlias`), exercise_id FK (cascade), created_at, PK
(user_id, source_name). Index (exercise_id). Per user, not global: one lifter's
"Row" is not another's. Written only when a person answers a name, and it
outlives the run that asked: discarding an import leaves the mapping, so a later
export never asks the same question twice.

**external_references** — id, entity_type text, entity_id uuid, source_id FK,
external_id text, unique(source_id, entity_type, external_id).

## Domain: training cycles & planning (M2 manual, M4 AI)

**training_cycles** — id, user_id FK, status enum(`draft`,`active`,`completed`,
`archived`), starts_on date, ends_on date (the last date the cycle's days
cover: starts_on + 13 for a fortnight, a Sunday 12 to 18 days on for a first
cycle — PRODUCT_SPEC §12; cycles stored under the earlier nearest-Sunday rule
can end as soon as 10 or 11 days on; written from the days, never recomputed,
and moved only by an approved `extend`, which adds whole weeks up to 28 days in
all), goal text,
previous_cycle_id FK nullable, source enum(`manual`,`deterministic`,`ai`),
plan_draft_id FK plan_drafts nullable (plan_drafts ships in the same phase —
the AI first cycle moved ai_runs/plan_drafts into M2), approved_at
timestamptz nullable, created_at.
Partial unique index: one `active` cycle per user
(`unique(user_id) where status = 'active'`).

`revision` is a monotonic plan version with baseline 0. Draft replacement and
activation advance it; it does not by itself prove an active schedule changed.
**cycle_revisions** retains immutable before/after plan trees keyed by cycle and
revision so a later offline start can be traced to the original IDs, dates and
prescriptions. Legacy cycles are captured before their first mutation. See the
[snapshot schema](../src/server/db/schema/cycle-revisions.ts),
[capture/advance owner](../src/server/repositories/cycle-revisions.ts) and
[database immutability guard](../drizzle/0016_immutable-cycle-revisions.sql).
Cycle/account deletion may cascade; ordinary plan changes must preserve this history.
New snapshots also preserve canonical exercise metadata: historical identity must
not acquire today's labels or movement semantics during recovery. Older snapshots
without that evidence remain immutable and cannot authorize historical recovery;
see the [recovery validator](../src/server/repositories/session-start.ts).

The authenticated [plan-preview endpoint](../src/app/api/cycles/[cycleId]/changes/preview/route.ts)
provides a read-only eligibility/schedule preview. Its
[service](../src/server/services/plan-controls.ts) owns the current revision/context
evidence; a preview is neither persisted intent nor permission to mutate a plan.
Applying a change is three further steps, each idempotent by client request id:
[record the intent](../src/app/api/cycles/[cycleId]/changes/route.ts) into
`plan_change_requests`, for a reset [plan the replacement](../src/app/api/cycles/[cycleId]/changes/replacement/route.ts)
as a draft cycle bound to that request (a `GET` on the same route reads that draft back by request id, for a
client whose planning request the tunnel cut), then
[approve](../src/app/api/cycles/[cycleId]/changes/apply/route.ts). A reset approval may name the `replacementCycleId` the user reviewed; when a different draft is bound by then (planning again replaces it), approval refuses with `replacement_changed` before any write and the request stays pending. The recorded
`kind` decides what approval runs; the [shared resolver](../src/server/services/plan-change-approval.ts)
refuses a mismatched fingerprint or revision and replays an applied row. A reset's
payload may carry `startsOn` (an ISO date, today to six days ahead in the user's
zone) and a `wish`; there is no column or kind for it. Preview, drafting and
approval each re-check the day (`workout_in_progress`, `invalid_start_date` and
`trained_today` refusals) before the fingerprint, and a refusal under the lock
marks the request stale. The replacement is sized from `startsOn` as a first
cycle. It may also carry `startWith`, the name of one of the old plan's training
days; the preview echoes it, and drafting reorders the new plan so that day comes
first (see below). A reset snapshots and archives the old cycle, links the replacement through
`previous_cycle_id` and activates it in one transaction (see the
[replacement service](../src/server/services/plan-replacement.ts)); a
[cancel](../src/app/api/cycles/[cycleId]/changes/cancel/route.ts) discards the draft.
Edits to a live plan are a recorded `kind` too. A target change exists only
as an option the [permission layer](../src/domain/planning/edit-permissions.ts)
computed from the progression engine, whose id binds the plan revision, the
profile and the completed working sets it was derived from; a substitution must
name a candidate from the user's own pool. The
[proposal service](../src/server/services/coach-plan-proposal.ts) records the
whole edit as a `plan_drafts` envelope plus a pending request, re-checks every
item under the cycle's lock at approval, and spends each evidence key once, so
the same completed workouts cannot raise the same exercise twice. A person's own
confirmed values travel as a separate item mode and are never attributed to the
coach. The coach's own direct edits (`coach_targets`, `add_exercise`,
`remove_exercise`) are further item modes that exist only in a coach-sourced
envelope: the drafting route and a user-sourced envelope refuse them. They are
judged by [`coach-edit-bounds.ts`](../src/domain/planning/coach-edit-bounds.ts)
at drafting and again under the lock, and approval inserts or deletes
`planned_exercises` rows (renumbering the day's positions) or updates their
targets. Drafting endpoint:
[/api/cycles/[cycleId]/changes/edit](../src/app/api/cycles/[cycleId]/changes/edit/route.ts).
Rewriting the days ahead is the `rewrite` kind (the kind check, widened by
[migration 0027](../drizzle/0027_rewrite-plan-change-kind.sql), admits `reset`,
`skip`, `edit`, `swap` and `rewrite`; [migration 0028](../drizzle/0028_reschedule-plan-change-kind.sql)
adds `reschedule`; [migration 0029](../drizzle/0029_widen-plan-change-kinds-and-load-source.sql)
adds `end`, `delete` and `extend`; `end` and `extend` are applied by approval, while approving `delete` still
refuses with `unsupported_kind` and leaves the request pending: deleting a plan is the plan page's own action and
the coach never records one). It is recorded, drafted and approved like
a reset, may carry the same optional `wish` and a `startWith` (a training-day
name; the redrawn sessions are rotated so the first replaced workout carries it,
and a miss is recorded as the proposal's optional `startWithUnmet`), and the
[service](../src/server/services/plan-rewrite.ts) owns the
rules: the replacement days are a `plan_drafts` envelope (no `cycle_review_id`;
`ai_run_id` only when the model wrote them) bound to the request through
`draft_id`, and approval replaces only the contents of the days the rewrite
named, capturing a cycle revision first and advancing it after. Cancelling or
withdrawing the request rejects the envelope. Drafting endpoint:
[/api/cycles/[cycleId]/changes/rewrite](../src/app/api/cycles/[cycleId]/changes/rewrite/route.ts);
how the days are planned is in [AI_ARCHITECTURE](./AI_ARCHITECTURE.md#rewrite-days-ahead).
An `extend` request's payload carries `weeks` (1 or 2); the
[service](../src/server/services/plan-extension.ts) appends the copied days after
the last offset and moves `ends_on`, leaving every existing day untouched.
A `reschedule` request carries `assignments` (`{date, from}` pairs) in its
payload and moves only `workout_days.day_offset`, capturing a cycle revision
first and advancing it after, exactly as a swap does; it has no UI outside the
coach, though the plan-control API also accepts it and apply re-checks
everything.
**Take rest today** sits on the Today card; every other change to an active plan
(swap two days, rewrite days ahead, reset, end, delete) is an item in the one
menu on the plan's header. All of them are hidden behind the device's queue — see the [client gate](../src/lib/cycles/plan-change-client.ts) — and the recorded kinds re-check it immediately before approving. A successful apply also closes the cycle's other pending requests, since each was reviewed against a plan that no longer exists.
An `end` is also a recorded kind, used by the coach: the request carries only the cycle, revision and context hash (the hash includes the kind), and approval re-loads the plan under its row lock, refuses a stale revision or fingerprint (marking the request stale), and then runs the same in-transaction function the plan page's route runs ([`endActiveCycleWithin`](../src/server/services/plan-ending.ts)). The request being applied is excluded from the sweep that withdraws a cycle's other pending requests, so ending a plan marks its own request `applied`, not `cancelled`. The preview of an `end` carries the number of logged workouts (`loggedWorkouts`) for the consequence line, and is refused while a workout is in progress. Deleting stays out of the recorded flow: the plan page's route acts directly, and the coach never proposes it. The plan page's routes act directly, as follows. [End](../src/app/api/cycles/[cycleId]/end/route.ts) archives an active cycle (409 `details.reason` `not_active` or `workout_in_progress`; ending an archived cycle answers 200 again), capturing a revision on the way out exactly as a reset does so recovery keeps the last live schedule. The cycle's [DELETE](../src/app/api/cycles/[cycleId]/route.ts) removes a draft as before, and an active or archived cycle only when nothing was trained on it (409 `has_workouts`; a completed cycle `finished`), where a session counts as training unless it is a discarded one (see `workout_sessions`); a discarded session's row outlives the delete with `cycle_id` set null. Both lock the cycle row a session start locks and withdraw every pending request on it, deleting a reset's replacement draft and any next-cycle draft built from it; see the [ending service](../src/server/services/plan-ending.ts). The plan page offers them as **End plan** and **Delete plan** behind the same client gate.
The separate [original-workout recovery endpoint](../src/app/api/workouts/recovery/route.ts)
restores logging against approved historical evidence, not authority to change
the current plan. This distinction keeps read access from becoming implicit
training-change authorization.

**workout_days** — id, cycle_id FK, day_offset int (0 to the cycle's last,
unique(cycle_id, day_offset)), name text, is_rest bool, estimated_minutes int,
notes text.

**exercise_groups** — id, workout_day_id FK, kind enum(`normal`,`superset`,
`circuit`), label text (e.g. "A"), rounds int nullable,
rest_seconds_after int, position int.

**planned_exercises** — id, workout_day_id FK, group_id FK nullable,
exercise_id FK, position int, group_position int nullable (A1/A2), sets int,
rep_min int, rep_max int, target_load_kg numeric, target_rir int (2 on a lift
that takes an effort; the plan writers never write `target_rpe`: a generated
plan, a next cycle and a rewrite that start from a row holding only an RPE store
the equivalent RIR, rounded to a whole number, and leave `target_rpe` empty. The
plan editor keeps whatever a row already holds, so `target_rpe` stays readable on
plans made earlier), target_rpe
numeric(3,1), target_duration_seconds int, target_distance_m numeric,
rest_seconds int, progression_strategy enum(`manual`,`linear`,
`double_progression`,`amrap_based`,`time_progression`,
`bodyweight_progression`,`repetition_progression`,`percentage_based`,
`training_max`,`volume_progression`,`wave_531`) default `manual`,
progression_config jsonb (read by the engine: `incrementKg`, `incrementLb`,
`incrementSeconds`; see PROGRESSION_ENGINE.md — never hardcode +5),
target_load_source text nullable (`seeded_same_day`, `seeded_any_day`, `user`
or `coach`: where a target load came from when it was not the engine's own
prescription; null for every row the engine prescribes for. The seeded values
are written by `seedStartingLoads`, `coach` by an approved `coach_targets` or
`add_exercise` weight, `user` by the coach's `user_explicit` edit and
a generated plan's source is derived from the draft's `startingLoads` only while
the row still carries the seeded load), training_max_kg
numeric(6,2) nullable (the reference a percentage-based
strategy prescribes from; null means the engine reads the exercise's stored
best estimate instead),
source_type enum(`established`,`progression`,`inspiration`,`refresh`), note
text.
Nullable targets by modality; domain validation enforces modality-appropriate
fields (DB stays wide-nullable).

`planned_sets` is nullable JSONB for optional individual set instructions. Its
versioned shape and bounds are owned by
[`planned-set-prescription.ts`](../src/domain/workouts/planned-set-prescription.ts):
ordered set numbers, warm-up/working roles, reps **or** seconds, and optional
four-phase tempo. No per-set loads. Count must match `sets`; the 20-logical-set
limit fits unilateral pairs within the existing 40-row operation cap. Scalar
targets remain fallback, not an implicit exact sequence.

Whole-tree draft updates preserve an omitted `plannedSets` field for the same
planned row and canonical exercise, under the cycle lock. Explicit null clears;
an incompatible merged count/strategy returns 409 before deleting anything.
Active cycles are not editable. Migration
[`0013`](../drizzle/0013_planned-set-prescriptions.sql) adds only the nullable
column, with no backfill or historical rewrite. Rollout must retain the
omission-preserving server and tolerant snapshot reader before enabling new
writers. Rollback disables new writers but keeps that compatibility floor and
column; older whole-tree writers are not safe downgrade targets.

Draft saves derive `estimated_minutes` from the current tree and canonical
laterality, including after removing groups or clearing individual targets.
Client-supplied estimates are not authoritative. Calculated values must fit the
same bound as the editor schema; an oversized day returns 400 and rolls back
the entire save. Existing stored cycles are not recalculated outside a draft save.

## Domain: training evidence

Training knowledge uses separate source, card, immutable version and citation
records in [the schema owner](../src/server/db/schema/training-knowledge.ts).
The [additive migration](../drizzle/0014_training-knowledge-storage.sql) owns the
provenance/transition guards. This corpus is public research, not private workout
data or a second exercise catalog. Corrections create new versions so references
to an earlier explanation remain meaningful; retirement and source retraction
exclude future use without deleting that provenance. Source metadata corrections
likewise need a new source identity rather than changing what an old citation names.

Review fields record an attestation, not credential verification. Publication is
not exposed through the application. See the [AI boundary](./AI_ARCHITECTURE.md#training-knowledge-boundary).
Back up before applying migrations using [the existing runbook](./BACKUP_RESTORE.md).
Rollback retains these additive tables; the existing planner does not read them.

## Domain: workout sessions & logs (M2)

**workout_sessions** — id (client UUIDv7), user_id FK, cycle_id FK nullable,
workout_day_id FK nullable (null = ad-hoc workout), status enum(`active`,
`completed`,`abandoned`), started_at, completed_at, timezone text (snapshot),
energy int (1-5) nullable, soreness int (1-5) nullable, notes text,
day_name_snapshot text nullable (null for ad-hoc workouts; completed history
does not follow later plan-label edits), day_name_snapshot_captured bool (so a
captured null is distinct from a legacy row that needs read fallback),
import_run_id FK import_runs nullable (set null; the run that read this session
out of an exported history file). Index (user_id, started_at desc, id desc), the
order every history read sorts by and the History pager's keyset step walks,
and (import_run_id). Partial unique: one `active` session per user.

A workout started by mistake is discarded, not deleted: it is an `abandoned`
session with no completed `set_logs`, the same row and the same
`abandon_session` operation as any abandonment, so no status or column was added
(history labels it "Discarded"). What changes is whether the session counts as
training. [`countsAsTrained`](../src/domain/workouts/trained-session.ts) is the
one rule: an open session counts, a finished one counts even with no sets, and an
abandoned one counts only if a set was completed. The plan controls, the coach's
view of the plan, the delete and reset checks and review adherence all read it
(the server side through
[`completedSetCount`](../src/server/repositories/trained-sessions.ts)), so a
discarded workout no longer pins its day, blocks a reset or delete, or counts as
an abandoned workout in a review. A logged set locks all of that again.

Nullable `original_plan_revision` and `original_planned_for` preserve the cached
plan used to start a workout. Null means unknown legacy provenance, not revision
zero or today's date. They are never rewritten from a refreshed plan. The
[session start repository](../src/server/repositories/session-start.ts) owns admission and
persistence; the [offline contract](./OFFLINE_SYNC.md#original-plan-provenance)
explains compatibility and retained conflicts.
Explicit recovery may resolve unknown provenance from a selected immutable
snapshot; it never rewrites the queued operation or existing completed history.
The [recovery service](../src/server/services/workout-recovery.ts) and
[integration evidence](../tests/integration/workout-recovery.test.ts) own this
exception to ordinary start admission. Current completed cycles and metadata-free
historical snapshots are not recoverable through this path.

**exercise_logs** — id (client UUIDv7), session_id FK, planned_exercise_id FK
nullable, exercise_id FK (performed), position int, substituted bool,
substitution_reason text, substituted_at timestamptz nullable (the moment of
the latest swap, empty for a swap saved before it was kept), pain_flag bool
default false, notes text.
Immutable performed metadata: exercise_name_snapshot text,
exercise_slug_snapshot text, exercise_modality_snapshot exercise_modality,
exercise_laterality_snapshot exercise_laterality. These are populated from the
canonical owner-scoped exercise row at start and substitution; history keeps a
read fallback to current metadata during rollback compatibility.
Database triggers populate these fields for an older start/substitution writer
during the rollback window; catalog edits alone never fire them.
Recovery must preserve the selected historical labels despite those legacy insert
triggers. Its materializer corrects only newly created, uncommitted rows; this is
not permission to rewrite existing workout history.
Index (session_id). Previous-performance index (exercise_id, session_id).

Nullable `workout_sessions.start_context` and `exercise_logs.target_snapshot`
JSONB preserve intention separately from performed measurements. Their bounded,
versioned contracts are owned by [SessionStartContext](../src/domain/workouts/session-start-context.ts)
and [ExerciseTargetSnapshot](../src/domain/workouts/exercise-target-snapshot.ts),
with storage in the [workout schema](../src/server/db/schema/workouts.ts).
`start_context` is versioned: version 1 states the frozen plan a session began
from, and version 2 adds the shorter version a user accepted for it — which whole
blocks were kept, which were deferred, the budget asked for, and the server's own
signed statement of the plan the choice was made against. Version 2 changes the
meaning of nothing in version 1: the frozen slots are still the whole original
day, and the accepted slots are still exactly what the session logs. Deferred
work names no `exercise_logs` row at all, so "the user chose a shorter workout"
and "the user stopped halfway" stay distinguishable for as long as the session
exists.

A captured target is evidence of what the logger showed, not proof of work done
or a server endorsement of the prescription. It retains original exercise/slot
identity, canonical units, per-field provenance and unknowns; editing or removing
actual rows must not rewrite that intention. Substitution retains the original
target identity and labels inherited values.

The start context freezes the day name, groups/rest, source revision/date and
ordered base slots. Base work and accepted slot identities are separate so a
slot's logical working-set requirements remain representable without a performed
log; ordinary starts accept all base slots. Numeric accepted targets remain
log-owned. Optional bounded previous-performance/prescription display evidence
keeps Last time and record comparisons stable on resume; it is not another
numeric target authority. Legacy and imported sessions remain unknown rather
than receiving guessed targets from today's plan. See the [offline rollout
contract](./OFFLINE_SYNC.md#captured-targets-and-start-context).

**set_logs** — id (client UUIDv7), exercise_log_id FK, set_number int,
is_warmup bool, completed bool, side enum(`both`,`left`,`right`) default
`both`, load_kg numeric(6,2), added_load_kg numeric(6,2),
assisted_load_kg numeric(6,2), bodyweight_kg numeric(5,2) (snapshot when
relevant), reps int, duration_seconds int, distance_m numeric(8,2),
speed_kmh numeric(5,2), incline_pct numeric(4,1), rir int nullable (the feel
tap saves Hard 0, Right 2, Easy 4 with `effort_scale` `rir`; the progression rule
reads only workouts started on or after `FEEL_TAPS_SINCE`, because earlier rows
hold effort the old logger prefilled), rpe numeric(3,1) nullable (legacy: read
back into the same three feelings; the logger never writes it, a CSV workout
import can),
effort_scale enum(`rir`,`rpe`) nullable (which scale the row was recorded on —
RIR and RPE never conflated), entry_unit enum(`lb`,`kg`)
nullable, completed_at timestamptz. Wide-nullable by design; modality rules
live in domain validation. Unique index (exercise_log_id, set_number, side):
one row per number and side within an exercise, so the two sides of a
unilateral set share a number but nothing else does. The migration that added it
kept every existing duplicate and moved the later ones above the highest number
in use (`scripts/audit-duplicate-set-numbers.sql` counts them beforehand).
Conventions (domain-enforced): **unilateral logging** = two set_logs rows
(side `left`/`right`) sharing set_number — never reps-doubled in one row.
**Assisted** is not a modality: a set is an assisted set when the exercise is
flagged `exercises.assisted` OR its planning row carries a target
assisted_load, and the modality is `strength` or `bodyweight`
(`setVariantFor`). The set row records assisted_load_kg and never load_kg: a
`loadKg` for a flagged exercise is refused on start, `complete_set`, `edit_set`
and `add_set`, with no leniency for a client that predates the flag (it has to
reload). **A hold** (`isometric`) records duration_seconds and an optional
added_load_kg, in that order, and never reps, load_kg or bodyweight_kg; a
blank added weight is stored as null, not 0. `timed` records duration_seconds
alone. A hold's added weight adds no volume and sets no weight record: its
record is `longest_duration`. No variant is snapshotted per log; anything that reads sets reads the
columns. A planned load target on a flagged exercise is carried but inert: plan
validation ignores it, the workout snapshot and the cycle editor show it as no
load target, and the stored plan row is not rewritten. Migration `0034` repaired
history: on a flagged exercise, a set with a load and no assistance had the
assistance typed as the load, so the load moved to assisted_load_kg, and the
estimated 1RMs of those sets and the person's `highest_load`, `highest_e1rm`
and `most_reps_at_load` records for the exercise were deleted
(`scripts/audit-assisted-sets.sql` lists them beforehand). The same migration
added `least_assistance` to `personal_record_category`; it could not write one,
because the migrator runs in one transaction and an enum value cannot be used in
the transaction that added it, so `scripts/repair-assisted-records.sql` writes
them afterwards (see **personal_records**).

**Volume** is Σ (coalesce(load_kg, 0) + coalesce(added_load_kg, 0)) ×
coalesce(reps, 0) over completed, non-warm-up sets: the external load only,
defined once as `setVolumeKg` in `src/server/stats/repository.ts` and applied by
the Overview tile (`readHeatmap`) and the weekly body-region bars
(`readWeeklyVolume`), and by `volumeKg` in `src/lib/workouts/workout-summary.ts`
for the post-workout summary. Bodyweight is not folded in and assistance is not
subtracted, so a plain bodyweight set and an assisted set add 0, and a weighted
pull-up adds only its plate. A hold or a run has no reps and adds 0. Planner,
coach and review "volume" are set counts and are unrelated.

**daily_checkins** — id, user_id FK, date date, energy int, soreness int,
sleep_quality int nullable, notes text, unique(user_id, date).

**bodyweight_entries** — id, user_id FK, measured_on date, weight_kg
numeric(5,2), unique(user_id, measured_on). (Feeds bodyweight progression,
e1RM for BW movements.) Written by the check-in applier and, for the first
reading, by onboarding: both upsert on (user_id, measured_on), and onboarding
keys the row on the calendar date in the profile's own timezone, in the same
transaction as the profile update.

## Domain: offline sync & idempotency (M2)

**client_operations** — operation_id uuid PK (client UUIDv7), user_id FK,
kind enum(`start_session`,`complete_set`,`edit_set`,`add_set`,`remove_set`,
`substitute_exercise`,`finish_session`,`checkin`,`flag_pain`,`abandon_session`),
entity_id uuid (target row), payload_hash text, applied_at timestamptz,
result jsonb nullable.
Idempotency ledger: mutation Route Handlers INSERT ... ON CONFLICT (operation_id)
DO NOTHING; on conflict return stored result. Replays across redeploys are safe
(Route Handlers, not Server Actions — Server Action IDs are per-build).
Swept after 90 days.

Recovery reuses this ledger rather than introducing a second operation identity.
Its [signed approval](../src/server/workouts/recovery-token.ts) adds exact
owner/operation/payload and selected-snapshot binding; ordinary replay policy is
unchanged. The ledger records accepted writes, not proof of earlier rejection.

## Domain: progression & records (M3)

**progression_decisions** — planned here, deliberately NOT created. The
progression engine is stateless: `docs/PROGRESSION_ENGINE.md` derives every
decision from the log each time one is needed, so a stored decision could only
drift from the history it claims to describe, and nothing would ever read it
back. What a person actually approves is a review's `allowed_actions` row,
which carries the decision, its reason code and its explanation. This section
is amended rather than pending; see the [schema
comment](../src/server/db/schema/reviews.ts) for the same reasoning next to the
tables that did ship.

**personal_records** — id, user_id FK, exercise_id FK, category
enum(`highest_load`,`highest_e1rm`,`most_reps_at_load`,`longest_duration`,
`longest_distance`,`fastest_pace`,`least_assistance`), value numeric(8,2),
secondary_value numeric(8,2) nullable (the load for most-reps-at-load, the reps
for least-assistance), set_log_id FK,
achieved_at, created_at. A row is the current best rather than an append-only
log, and the unique key on (user_id, exercise_id, category) is what makes
"beaten" an in-place update instead of a read-then-insert two finishing
workouts could both win. Index (set_log_id) serves the cascade and "which
record did this set set?". A record attaches to the exercise that was
_performed_, not to the planned slot: a substituted movement's best set is that
movement's record. Every transaction that writes a person's records — a
finish, the backfill, an import upload, an answered name, an import discard —
first takes that person's transaction-scoped advisory lock (key pair `8471025`
and `hashtext(user_id)`), so two of them never lock record rows in opposite
orders (WORKOUT_IMPORT.md "Lock order"). A discarded import's records are
refilled from what remains rather than left empty.

`least_assistance` is the record of an assisted lift and is set-driven, not
flag-driven: its candidate is a completed working set with assisted_load_kg > 0,
no external load (load + added load is zero) and at least one rep, in a
strength or bodyweight modality. value is the assistance in kilograms and
secondary_value the reps done at it. Less assistance wins; at equal assistance
more reps wins; a tie keeps the earlier set (`beats` in
`src/domain/records/prs.ts`, the way `fastest_pace` is lower-is-better). Such a
set has an external load at or below zero, so it sets no `highest_load`,
`highest_e1rm` or `most_reps_at_load` record and has no `estimated_1rms` row.
The screens write it as a minus load times reps, for example "−80 lb × 10".
`scripts/repair-assisted-records.sql` is the one-off that writes it for sets
logged before the category existed, with the rule above and the values the
finish would store; it is idempotent (an existing record is never touched).

**estimated_1rms** — id, user_id FK, exercise_id FK, set_log_id FK, formula
enum(`epley`,`brzycki`), value_kg numeric(6,2), calculated_at. Only for
appropriate modalities (domain-enforced); unique on set_log_id, so a set is
never estimated twice; indexed on (user_id, exercise_id) for the
best-estimate reads, which ask "this user, this exercise". Both tables cascade from `set_logs`: deleting a mistyped
set must not leave a record claiming it.

## Domain: cycle review & allowed actions (M3)

**cycle_reviews** — id, cycle_id FK unique, user_id FK, schema_version int,
computed_at, adherence_pct numeric(5,2), set_completion_pct numeric(5,2),
metrics jsonb (versioned envelope: the window and the zone it was read in,
scheduled/completed/abandoned workouts, planned/completed sets, per-exercise
progression status with trend, average effort, stalls and pain counts, the
record count, and the missing-data list; the long tail of PRODUCT_SPEC §16 is
additive later). Version 2 adds the staleness signals every exercise row
carries: its `role` (`compound` or `accessory`, read from the movement pattern
and the modality), `tenureCycles` (consecutive earlier cycles that planned it),
`skippedSessions` (completed sessions of a day that planned it and ticked none
of its sets), and the user's own `disliked`, `favorite` and `interestScore` from
`user_exercise_preferences`. Core scalar metrics as columns; long tail in jsonb — additive
metric growth without migrations. `schema_version` records
`REVIEW_METRICS_SCHEMA_VERSION` as of the computation, and an envelope from an
older version is recomputed rather than read: a review is cheap to rebuild from
the logs and a half-understood one is worse than none. One review per cycle
(unique on cycle_id) because a late-recovered log makes the existing row stale
and it is replaced in place — a second row would leave the screen choosing
between two answers about the same days. Index (user_id).
Deterministic only; AI never computes these.

**allowed_actions** — id, cycle_review_id FK (cascade), action enum(`keep`,
`increase_repetitions`,`increase_weight`,`decrease_weight`,`increase_sets`,
`decrease_sets`,`change_rep_range`,`substitute_exercise`,`move_workout`,
`shorten_workout`,`add_recovery`,`introduce_inspiration_exercise`,
`refresh_exercise`,`no_change`),
scope enum(`exercise`,`workout_day`,`cycle`), exercise_id FK nullable,
workout_day_id FK nullable, current jsonb, proposed jsonb, reason_code text,
explanation text, blocked bool, blocking_reasons jsonb, position int,
created_at. Index (cycle_review_id). `position` is display order decided by the
engine rather than by the read query, so the same review reads the same way
every time it is opened. `reason_code` is text rather than an enum: a new code
is copy, not a migration, and every code is held to having an explanation
template by an exhaustiveness test. The action enum is generated from
`ALLOWED_ACTION_KINDS` in the planning contract, so the Postgres enum, the
client's parser and the planner cannot disagree about which kinds exist.
These rows ARE the progression decision — see `progression_decisions` above.

## Domain: AI (ai_runs + plan_drafts ship in M2 with the AI first cycle; used through M5)

**ai_runs** — id, user_id FK, task enum(`plan_generation`,`media_analysis`,
`summary`,`embedding`,`coach_conversation`), requested_model text (logical role value),
resolved_model text nullable, provider text nullable (if OmniRouter exposes),
prompt_version text, schema_version int, started_at, completed_at,
latency_ms int, status enum(`running`,`succeeded`,`failed_validation`,
`failed_error`,`timeout`), validation_error_count int default 0,
repair_attempted bool default false, input_hash text, output_hash text,
user_approved bool nullable, cost_metadata jsonb nullable, created_at.
A `running` planner row (`plan_generation`) is the in-flight marker that keeps a
user to one planner call at a time while it is younger than three minutes; a
client's request id for the call rides in `cost_metadata.plannerRequestId` (see
AI_ARCHITECTURE "One planner run at a time").

**plan_drafts** — id, user_id FK, cycle_review_id FK nullable, ai_run_id FK
nullable (null = deterministic fallback draft), payload jsonb (PlanDraft,
schemaVersion inside), status enum(`draft`,`approved`,`rejected`,`superseded`,
`invalid`), validation_errors jsonb, diff jsonb (precomputed vs previous
cycle), created_at, decided_at. The payload of a generated draft also
records `startingLoads`, an array of `{dayOffset, exerciseId, loadKg, source,
sessions}` for every load the server seeded (source `same_day` or `any_day`), so
the review can say where each came from; the model-output schema has no such
field. A reset that asked to open with a named day and could not be given it also
records `startWithUnmet: true`, `startWithRequested` (the name asked for) and, when
the plan trains at all, `startWithActual` (the name the plan opens with); all three
are optional and written only by the app. Approval writes cycle rows in ONE transaction
and stamps training_cycles.plan_draft_id. For a first cycle the rows are
written when the draft is created, so the cycle carries plan_draft_id from the
start and approval is activation: the same transaction re-runs the gates, sets
the draft to `approved` with decided_at, and flips training_cycles.status to
`active`. Discarding the draft cycle marks the draft `rejected`. Activation
refuses a draft whose last day is already behind the user's local date
(`window_passed`); a window that has only begun still starts, its past days being
skipped days. A reset request that goes stale, is cancelled, or finds itself
closed while its replacement is being planned deletes the replacement's draft
cycle and rejects its draft, so a reset nobody can approve cannot block planning
the next cycle. Regenerating replaces the waiting draft only while it is still
`draft`; one decided meanwhile is never superseded or deleted.

`cycle_review_id` is populated for every next-cycle draft: the review whose
allowed actions the plan was built from. With `ai_run_id` null the engine
decided it; with a run id a model was asked. A run id and no review id is a
first cycle, and a draft with a review id and a run id whose stored plan came
from the engine is a fallback — the model was asked and its answer was
unreachable, unreadable or refused, and `diff` plus the draft's own digest
carry the reason the plan screen states. Approving any next-cycle draft
completes the measured cycle and activates the new one in the same transaction,
so a person is never left owning two active cycles or none.

`diff` is written whenever a draft follows a cycle — the engine's and the
model's alike, so the plan screen renders both the same way — and stays null
for a first cycle. It holds a `schemaVersion: 1` envelope
([`plan-diff.ts`](../src/lib/cycles/plan-diff.ts)) of exact counts (`added`,
`removed`, `changed`, `kept`, `moved`) and one entry per day of the new
fortnight, each naming how the day changed and listing its per-exercise
changes: an exercise added, removed, moved between days, kept, or its targets
changed with the fields that differ, the action kind that authorised it and the
plan's own sentence about why. Loads inside it are kilograms, like the plan
columns. It is computed once, at insert, against the previous cycle rotated
onto the new start date; a comparison recomputed later would answer a different
question every time the screen was opened, because the cycle it compares
against keeps changing — it gets completed, and its logs stay editable. A
stored diff whose shape the running build cannot parse hides the panel rather
than rendering half a comparison, and nothing about the plan is ever derived
from it.

## Domain: private coach persistence

The [coach schema](../src/server/db/schema/coach.ts) and
[repository](../src/server/repositories/coach.ts) own private threads, bounded
messages and owner-scoped plan-change request identities. A request records
intent with revision/context evidence; it does not authorize or apply a plan.
The storage layer supports deadlines, cancellation and deletion. The
separate read-only plan preview does not write these request records.

The [conversation service](../src/server/services/coach-conversation.ts) runs one
turn against these rows: the turn is claimed before any model call, the reply is
built from an [allowlisted context](../src/server/services/coach-context.ts), and
a proposal survives only if it names an action the server had already computed.
It is then recorded as a pending `plan_change_requests` row and decided by the
same approval path as a manual control. Cancellation and thread deletion are
authoritative here — completion only writes to a turn that is still pending and
whose thread still exists. Routes live under
[/api/coach/threads](../src/app/api/coach/threads/route.ts). `ENABLE_AI=false`
leaves every plan control working and refuses only the conversation.

Private messages persist until their thread or account is deleted. Thread deletion
removes message content and its optional AI-run/proposal links while preserving
the separate minimal plan-change audit needed to explain retained plans; account
deletion removes the owner's records. Cycle archival preserves conversation and
audit; actual cycle deletion detaches the optional thread link and cascades
cycle-owned audit. Conversation is not shared knowledge and must not be copied
into analytics, training corpora or operational logs. No scheduled private-message
expiry or analytics/training use is introduced by this storage foundation.

## Domain: inspiration

Shipped as
[`schema/inspirations.ts`](../src/server/db/schema/inspirations.ts). The status
and kind enums are generated from the wire contract's tuples
(`src/lib/inspiration/contract.ts`) so the values Postgres enforces and the
values the client parses cannot drift.

**inspirations** — id, user_id FK cascade, status
enum(`pending`,`processing`,`needs_review`,`approved`,`rejected`,`failed`)
default `pending`, source_url text nullable (null for a plain upload), title
text, notes text, failure_reason text, resolver text nullable, needs_upload
boolean default false, created_at, updated_at. Index on (user_id, created_at
desc) for the inbox list. `failure_reason` is text rather than an enum because
the reasons are copy the review screen renders and a new one must not need a
migration. `needs_upload` is a flag, not a status: a platform link the app will
not download stays `pending` and asks for the file.

The status is written in exactly four places: `pending` on submission,
`processing` by the claim, `needs_review`/`failed` by the drain, and
`approved`/`rejected`/`needs_review` recomputed from the entry's candidates
after every review decision — never set directly by a decision, so a
half-decided entry still describes all of them.

**inspiration_media** — id, inspiration_id FK cascade **unique** (re-uploading
replaces the row rather than leaving two paths), kind enum(`video`,`image`),
storage_path text (`inspirations/<id>/<hash>.<ext>`, relative to
`MEDIA_STORAGE_PATH` — bytes never live in Postgres), mime text, size_bytes int,
duration_seconds int nullable, width int nullable, height int nullable, source
enum(`url_resolved`,`upload`), created_at.

**inspiration_segments** — id, inspiration_media_id FK cascade, start_seconds
numeric(7,2), end_seconds numeric(7,2), ai_run_id FK nullable (the call that
proposed the boundaries; null when a person did). Index on the media id.

**exercise_candidates** — id, inspiration_id FK cascade, segment_id FK nullable
(set null: losing the timestamps must not delete a decided candidate),
ai_run_id FK **nullable**, proposed_name text, movement_pattern_raw text,
primary_muscles_raw jsonb, secondary_muscles_raw jsonb, equipment_raw jsonb,
benefits jsonb, suggested_rep_min int, suggested_rep_max int,
confidence numeric(3,2), normalized jsonb (post-taxonomy-normalization, with an
`unresolved` list for raw words that mapped onto nothing),
match_results jsonb (per-rung scores and a merged `ranked` list: exact/alias/
fuzzy/structured/vector), status enum(`pending_review`,`linked`,`created_new`,
`created_variant`,`rejected`) default `pending_review`, resolved_exercise_id FK
nullable set null (removing an exercise leaves the decision on the record),
position int (display order as the analysis listed them), decided_at nullable,
created_at. Indexes on (inspiration_id, position), resolved_exercise_id and
ai_run_id.

`ai_run_id` is nullable because a candidate can be entirely hand-authored: with
`ENABLE_AI=false`, or after an analysis that came back unusable, the person
names the exercise and no model call stands behind the row (confidence 1.00).
Raw strings never create taxonomy rows (§10). AI candidates NEVER auto-insert
into exercises; resolution requires user action, and the approved exercise is an
ordinary custom `exercises` row whose `source_id` points at an
`exercise_sources` row of kind `inspiration`.

A next-cycle draft records the same provenance: `planned_exercises.source_type`
is `inspiration` for a row added from the inbox, and the `plan_drafts.diff`
envelope carries that `sourceType` on an `added` change so the plan screen can
say where the exercise came from.

## Domain: notifications

**push_subscriptions** — id, user_id FK (cascade), endpoint text unique, keys
jsonb (the `p256dh` and `auth` keys a payload is encrypted with), user_agent
text, expiration_time timestamptz nullable (what the browser reported, when it
reported anything), created_at, last_used_at. Index (user_id). A subscription
is a browser endpoint, not a device and not a user: the unique endpoint is what
makes a re-subscribe update the existing row instead of accumulating dead ones.

**notification_preferences** — user_id PK FK (cascade), rest_complete,
workout_reminder, cycle_ending, ai_plan_ready, inspiration_analyzed bool
default false, reminder_local_time time nullable, updated_at. One column per
topic rather than a jsonb bag: the topic set is closed and small, every send
reads exactly one of them, and a mistyped key would otherwise read as "not
subscribed" without anything failing. Every default is false, so a row created
by any other write can never amount to consent nobody gave.

**push_deliveries** — id, user_id FK (cascade), topic text, dedupe_key text
unique, status enum(`sent`,`failed`,`expired`), error text, sent_at. Index
(user_id). Deduplication first, audit second: a trigger fires from whichever
request happens to read the relevant screen, so the unique `dedupe_key` is what
makes "notify once" a database guarantee rather than a race. `topic` is text
rather than an enum so a new topic is code, not a migration.

**How the three are used.** One repository owns all of them
(`src/server/push/subscriptions.ts`), because a send touches them in a fixed
order and a caller with access to two of the three could take two of the three
steps. That order is the behaviour worth stating:

1. Read `notification_preferences`. A missing row reads as every topic off —
   the honest state of a user who never opened the settings screen — and a
   topic that is off ends the send here.
2. Read this user's `push_subscriptions`, deleting any whose endpoint is not
   on a browser push service (PWA.md "Web Push"). No rows left also ends it,
   deliberately before step 3, so the dedupe key is not spent on an event
   nobody could have been told about.
3. Insert into `push_deliveries` as `sent`. The insert is the claim: a conflict
   on `dedupe_key` means somebody already sent this event and this caller
   stops. Only if every endpoint then failed is the row corrected — to
   `expired` when the push service said they were all gone, `failed`
   otherwise, with the first error kept.

Writes come from two places and nowhere else. The settings screen replaces
`notification_preferences` whole on every switch — a partial patch is refused,
so a topic the user believes they turned off cannot survive a concurrent save.
The subscribe route upserts on the endpoint, and only an endpoint on a browser
push service. A 404 or 410 from the push service
deletes the row by endpoint alone, not scoped to the user the send was for,
because the endpoint being gone is a fact about the endpoint.

`reminder_local_time` is a wall clock with no zone: the reminder is due at that
time wherever the person is, and it is compared against the user's profile
timezone when a request happens to look. Nothing schedules it — see PWA.md
"Web Push".

## Cross-cutting queries & indexes

- Previous performance: latest completed set_logs for (user, exercise) —
  `set_logs JOIN exercise_logs JOIN workout_sessions` with index
  workout_sessions(user_id, started_at desc) + exercise_logs(exercise_id).
- History export: every completed set_logs row of the user's completed and
  abandoned sessions, in one read joining workout_sessions, exercise_logs and
  set_logs, ordered by session start, position, set number and side
  (`docs/WORKOUT_EXPORT.md`).
- One active cycle / one active session per user: partial unique indexes above.
- Semantic search: exact cosine scan over exercise_embeddings, WHERE
  embedding_model = $1. The configured 4,096-dimension vectors exceed
  pgvector's ANN index limits; the measured corpus does not need one.
- Library filtering: exercises(modality), exercises(active), join-table FKs.

## Migration policy

- Drizzle Kit generated SQL migrations, committed. `pnpm db:generate` /
  `pnpm db:migrate`. Backup before any migration on real data
  (`scripts/backup.sh`).
- Additive-only after a table carries real user data; breaking changes require
  a decision record in docs/DECISIONS/.
- Target metric (plan success criterion): zero breaking migrations to M1/M2
  tables during M3-M4.
