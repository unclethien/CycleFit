# Exercise Excel Import

Owner doc for turning the source workbook into `exercises` + related Knowledge
Base tables (docs/DATA_MODEL.md, "Domain: exercise knowledge base" and
"Domain: imports"). Command and pipeline shape are mandated by
docs/PRODUCT_SPEC.md §11/§24. Provenance/licensing rules live in
docs/DATA_SOURCES.md, not here.

This doc describes `scripts/import-exercises.ts`, which ships as of Phase 2.
It remains the contract: the script follows it, and neither may change without
the other. Column/table mappings below are verified against the actual workbook
(`Functional+Fitness+Exercise+Database+(version+2.9).xlsx`, sheet `Exercises`)
and against docs/DATA_MODEL.md's exact table/column/enum names. Do not deviate
from either without updating this doc.

## CLI

```
pnpm import:exercises <file.xlsx> [--dry-run] [--force]
```

- `scripts/import-exercises.ts`, run as `node scripts/import-exercises.ts` on
  Node 24's native type stripping per docs/DECISIONS/0004 — **not** `tsx`,
  which is absent from the runtime image. It calls the pipeline in
  `src/server/imports/exercise-database/` (see docs/ARCHITECTURE.md repo
  layout — imports are server-only, no DB access from `src/domain`).
- Consequences of running under type stripping, all three verified by running
  the command inside the built image rather than by inspection:
  - The script and the pipeline stay type-annotation-only, and their relative
    imports carry explicit `.ts` extensions (Node's ESM resolver does not guess
    them). `allowImportingTsExtensions` in tsconfig.json permits this.
  - The pipeline takes an injected database handle instead of importing
    `src/server/db/client.ts`: that module imports `server-only`, which throws
    under plain `node`, and `src/server/env.ts`, which would demand a full app
    environment to run a data load. Same reasoning as scripts/db-migrate.ts.
  - `next.config.ts` `outputFileTracingIncludes` must list `xlsx`, `uuidv7`,
    `src/server/imports/**`, and `src/server/db/schema/**`. Nothing in the
    request path imports the pipeline, so tracing cannot see it, and the
    command would fail only at deploy time. `uuidv7` is needed because the
    schema modules ship as raw source rather than through a compiled route
    bundle.
- `<file.xlsx>` required, no default path (the workbook is not a compile input
  — it is a provenance artifact, see DATA_SOURCES.md).
- `--dry-run`: full parse/normalize/dedupe/validate, zero writes to
  `exercises`/`exercise_*` tables. See "Dry-run mode" below.
- `--force`: re-run a file whose hash already completed once. See
  "Idempotency" below.

## Media

```
pnpm media:fetch [--dry-run] [--concurrency N]
```

A second, independent command. The workbook import above builds the catalog;
this one gives the catalog's exercises pictures, and the two never run as one
step because the pictures are not ours to ship. `scripts/fetch-exercise-media.ts`
downloads onto the operator's own machine and writes nothing into the repository
or an image — the licence position, and why it is a command rather than a build
step, is docs/DATA_SOURCES.md "hasaneyldrm/exercises-dataset".

Same conventions as the workbook import: Node 24 type stripping, injected
database handle, explicit `.ts` imports. Two variables, both required:
`DATABASE_URL` and `MEDIA_STORAGE_PATH`.

Inside the compose stack:

```
docker compose exec web node scripts/fetch-exercise-media.ts
```

What it does, in order:

1. Reads the active catalog with its aliases and equipment.
2. Reads the dataset's `data/exercises.json` at the pinned commit and matches
   it against the catalog — exact normalized name, then aliases, then the same
   words in any order, tie-broken by equipment. Ambiguous rows are reported and
   skipped; nothing is guessed. `src/server/imports/exercise-media/match.ts`.
3. Downloads the still and the animation for every match, eight at a time,
   into `MEDIA_STORAGE_PATH/exercises/<exercise-id>/`.
4. Writes one `exercise_sources` row for the dataset and two `exercise_media`
   rows per match (`image` and `gif`), each carrying the licence and the
   attribution.

`--dry-run` stops after step 2 and prints the counts.

**The match count is small, and that is the honest answer, not a bug.** The
dataset is a 1,324-row gym-machine catalog; the Knowledge Base is a 3,240-row
functional-fitness catalog thick with clubbell, macebell and sandbag work the
dataset has never heard of. 45 exercises match. The rest render the placeholder
glyph, as they always have. The full report is in
`plans/260903-0934-opengym-look-on-cyclefit/reports/media-match-260905.md`.

Resumable and idempotent, one run at a time. A file already on disk is not
downloaded again and a row already written is updated rather than duplicated, so
an interrupted run is finished by running it again and a finished run costs
nothing to repeat. Idempotent means sequentially: the row check is a read
followed by a write, and `exercise_media` has no unique key over
(exercise, kind) to fall back on, so two copies of this command against the same
database at the same time would each read "no row" and each insert one. It is an
operator command; run it alone.

A failed download leaves that exercise with no rows at all rather than a still
with no animation behind it; the command exits non-zero and the next run
retries it.

File names carry the dataset's short commit (`7455efa-0001-abc.gif`), which is
what lets `/media/` answer `Cache-Control: immutable`: re-fetching at a newer
commit writes new names rather than new bytes at old ones.

## Dependency: SheetJS from cdn.sheetjs.com

`xlsx` on the public npm registry is frozen at `0.18.5` (2022); current
SheetJS releases are published only via `cdn.sheetjs.com`, not npm. Install
per SheetJS's own docs:

```
pnpm add https://cdn.sheetjs.com/xlsx-<ver>/xlsx-<ver>.tgz
```

Vendor the tarball rather than depending on the CDN's uptime whenever
dependencies are installed — this is SheetJS's own recommendation, not a
CycleFit-specific workaround. CycleFit vendors it at
`third-party/xlsx-0.20.3.tgz`, installed with
`pnpm add file:third-party/xlsx-0.20.3.tgz`. 0.20.3 is the current CDN release
(verified 2026-08-24; 0.20.4 and 0.21.0 do not exist).

Because the lockfile then points at a path inside the Docker context, the
Dockerfile's `deps` stage must `COPY third-party ./third-party` before
`pnpm install --frozen-lockfile`, or the image cannot resolve it.

The registry's frozen `xlsx@0.18.5` is not an acceptable fallback: it predates
the prototype-pollution and ReDoS fixes released in 0.19.3.

Hyperlinks are read via `worksheet[cellAddr].l.Target` (not cell text —
YouTube URLs live in the hyperlink relationship, cell text is a static label
like `"Video Demonstration"`). Some rows have no `.l` on the explanation
column (video not authored for that exercise) — treat as absent, not an
error.

## Parsing config

- Sheet: `Exercises` (workbook also has `Resources` and `Contact Information`
  — never parsed for exercise data, see DATA_SOURCES.md).
- Header row: **16**. Rows 1-15 are preamble (marketing text, tutorial links)
  — skip unconditionally, never scanned for data.
- Data rows: **17 onward**, until first row where column B (Exercise name) and
  column J (Primary Equipment) are both empty (re-verified 2026-08-24: **3,242**
  contiguous data rows in v2.9 — rows 17-3258, correcting an earlier count of
  3,241 — no blank names or blank Primary Equipment inside that range). Two
  rows are duplicate names, so a clean import creates **3,240** exercises.
- Columns: **B through AF** (31 columns). Data starts at column B, not A —
  column A is unused in the source sheet.

### Why column-index mapping, not header-name lookup

Header row 16 cannot be trusted as a lookup key:

- Trailing whitespace is inconsistent: `"Target Muscle Group "`, `"Primary
Equipment "` have a trailing space; most others don't.
- Two headers are near-duplicates: column P is `"Continuous or Alternating
Arms "` and column S is `"Continuous or Alternating Legs "` — same prefix,
  different (and inconsistently-spaced) suffix. Naive substring/trim matching
  would collide them.
- The sheet is externally authored (see DATA_SOURCES.md) — a future version
  bump could reorder or relabel columns without notice.

Mapping is therefore **positional (column letter → field)**, guarded by a
**pre-flight header assertion**: on startup, read row 16 across B:AF, trim
each cell, and compare against the exact expected list below. Any mismatch
(text, count, or column count != 31) is a **hard fail before any row is
read or any DB write happens** — print a unified diff of expected vs actual
headers and exit non-zero. No `exercise_import_records` are written on a
header hard-fail; one `import_runs` row is still written with
`status = 'failed'` and the diff in `report` jsonb, for audit history.
The worksheet used range must span exactly B:AF. Data in A, AG, or any later
column fails preflight even when intervening cells are blank, so an upstream
column addition cannot bypass a one-cell lookahead.

## Column → table mapping

`exercises` columns referenced below are exactly the ones in docs/DATA_MODEL.md
("Domain: exercise knowledge base" → `exercises`). No column is invented here;
where the source has no matching `exercises` column, it is called out as a
**gap** (raw-data-only, see "Unmapped columns" below) rather than added.

| Col    | Header (verbatim)               | Target                                                                                        | Notes                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B      | Exercise                        | `exercises.name`, derived `exercises.slug`                                                    | slug = kebab-case(name), unique. Also seeds `exercise_aliases` if a later row's name normalizes to an existing exercise's alias.                                                                                                                                                                                                                                |
| C      | Short YouTube Demonstration     | `exercise_media` (`kind='external_demo_url'`, `external_url` = `cell.l.Target`, `position=1`) | Cell text is a static label, ignored. Skip row creation if no `.l` hyperlink present.                                                                                                                                                                                                                                                                           |
| D      | In-Depth YouTube Explanation    | `exercise_media` (`kind='external_demo_url'`, `external_url` = `cell.l.Target`, `position=2`) | Same `kind` as C — DATA_MODEL's `exercise_media.kind` enum has one external-video kind, not separate demo/explanation kinds; `position` is the only disambiguator. `source_id` on both rows = the workbook's `exercise_sources` row (see DATA_SOURCES.md), `license`/`attribution` = "third-party YouTube content, reference only" (never downloaded/rehosted). |
| E      | Difficulty Level                | `exercises.difficulty` enum                                                                   | See "Difficulty mapping" below — source has 8 distinct values, enum has 4.                                                                                                                                                                                                                                                                                      |
| F      | Target Muscle Group             | `exercise_muscles` (`role='target'`)                                                          | Upsert into `muscles` by name. These are broad-region values (Abdominals, Chest, Glutes, ...) — become `muscles` rows in their own right, not just a `region` string on the specific muscle.                                                                                                                                                                    |
| G      | Prime Mover Muscle              | `exercise_muscles` (`role='primary'`)                                                         | Upsert into `muscles` by name; set `muscles.region` = this row's column-F value when the muscle is first created (taxonomy per DATA_MODEL: e.g. Rectus Abdominis → region Abdominals).                                                                                                                                                                          |
| H      | Secondary Muscle                | `exercise_muscles` (`role='secondary'`)                                                       | Same upsert rule as G. Nullable — many rows have no secondary muscle.                                                                                                                                                                                                                                                                                           |
| I      | Tertiary Muscle                 | `exercise_muscles` (`role='tertiary'`)                                                        | Same upsert rule as G. Nullable.                                                                                                                                                                                                                                                                                                                                |
| J      | Primary Equipment               | `exercise_equipment` (`role='primary'`)                                                       | Upsert into `equipment` by name. `equipment.category` has no source column — left null at import (manual curation later).                                                                                                                                                                                                                                       |
| K      | # Primary Items                 | `exercise_equipment.quantity` (row from J)                                                    | Cast to int; default 1 if blank.                                                                                                                                                                                                                                                                                                                                |
| L      | Secondary Equipment             | `exercise_equipment` (`role='secondary'`)                                                     | Literal value `"None"` → **skip row entirely** (no secondary equipment), do not create an `equipment` row named "None".                                                                                                                                                                                                                                         |
| M      | # Secondary Items               | `exercise_equipment.quantity` (row from L)                                                    | Cast to int; irrelevant when L = "None" (row not created).                                                                                                                                                                                                                                                                                                      |
| N      | Posture                         | `exercises.posture`                                                                           | Trim; free text, no enum.                                                                                                                                                                                                                                                                                                                                       |
| O      | Single or Double Arm            | **unmapped — raw_data only**                                                                  | No matching `exercises` column in DATA_MODEL. See "Unmapped columns".                                                                                                                                                                                                                                                                                           |
| P      | Continuous or Alternating Arms  | **unmapped — raw_data only**                                                                  | Same.                                                                                                                                                                                                                                                                                                                                                           |
| Q      | Grip                            | **unmapped — raw_data only**                                                                  | Same — DATA_MODEL has no `exercises.grip` column.                                                                                                                                                                                                                                                                                                               |
| R      | Load Position (Ending)          | `exercises.load_type`                                                                         | Best-fit existing free-text column (values: Back Rack, Front Rack, Overhead, Zercher, Suitcase, No Load, Other, ...).                                                                                                                                                                                                                                           |
| S      | Continuous or Alternating Legs  | **unmapped — raw_data only**                                                                  | Same as O/P.                                                                                                                                                                                                                                                                                                                                                    |
| T      | Foot Elevation                  | **unmapped — raw_data only**                                                                  | Same.                                                                                                                                                                                                                                                                                                                                                           |
| U      | Combination Exercises           | **unmapped — raw_data only**                                                                  | `"Combo Exercise"` / `"Single Exercise"` flag; no DATA_MODEL column. Not used for `exercise_variants` — that table models explicit relationships between two exercise rows, not a boolean flag; do not infer `exercise_variants` rows from this column.                                                                                                         |
| V/W/X  | Movement Pattern #1/#2/#3       | `exercise_movement_patterns` (`rank=1/2/3`)                                                   | Upsert into `movement_patterns` by name. Blank #2/#3 → no row (rank is 1-3 exactly per DATA_MODEL, matching the 3 source columns).                                                                                                                                                                                                                              |
| Y/Z/AA | Plane Of Motion #1/#2/#3        | `exercise_planes` (`rank=1/2/3`)                                                              | Normalize `"Sagittal Plane"` → `sagittal`, `"Frontal Plane"` → `frontal`, `"Transverse Plane"` → `transverse` (strip `" Plane"` suffix, lowercase) to match the `exercise_planes.plane` enum exactly.                                                                                                                                                           |
| AB     | Body Region                     | `exercises.body_region`                                                                       | Free text (Core / Lower Body / Upper Body / Full Body observed).                                                                                                                                                                                                                                                                                                |
| AC     | Force Type                      | `exercises.force_type`                                                                        | Free text. `"Unsorted*"` → null (sentinel, see Normalization).                                                                                                                                                                                                                                                                                                  |
| AD     | Mechanics                       | `exercises.mechanics` enum (`compound`/`isolation`)                                           | **Enum violation exists in source**: some rows contain `"Pull"` (not a valid mechanics value — force-type value leaked into this column upstream). Values outside `{Compound, Isolation}` → column left null, row-level warning recorded, raw value preserved in `raw_data`. Do not hard-fail the row.                                                          |
| AE     | Laterality                      | `exercises.laterality` enum                                                                   | `Bilateral→bilateral`, `Unilateral→unilateral`, `Contralateral→contralateral`, `Ipsilateral→ipsilateral` (lowercase, 1:1 match with source values observed). Enum also allows `none`; not observed in v2.9 but valid.                                                                                                                                           |
| AF     | Primary Exercise Classification | `exercises.category`                                                                          | Free text. `"Unsorted*"` → null (~18% of rows in v2.9 — expected, not an error).                                                                                                                                                                                                                                                                                |

`exercises.description` has no source column — stays null on import.

### Unmapped columns (schema gap, not invented)

Columns O, P, Q, S, T, U have no corresponding `exercises` column in
docs/DATA_MODEL.md. Per this project's rule that docs never invent columns,
these values are **not** written to any normalized column. They are preserved
verbatim in `exercise_import_records.raw_data` (the whole source row is
stored there regardless) and are otherwise dropped from the normalized model.

If a later product need surfaces (e.g. filtering by grip), that requires a
DATA_MODEL decision (new column + migration) — this doc does not authorize
that; it only documents that the source data exists and is not lost (raw JSON
is retained).

## Difficulty mapping

Source column E has 8 distinct values observed; `exercises.difficulty` enum
has 4 (`beginner`, `intermediate`, `advanced`, `expert`). Collapse:

| Source value | `difficulty` |
| ------------ | ------------ |
| Novice       | beginner     |
| Beginner     | beginner     |
| Intermediate | intermediate |
| Advanced     | advanced     |
| Expert       | expert       |
| Master       | expert       |
| Grand Master | expert       |
| Legendary    | expert       |

Rationale: the DB enum is a closed set (Postgres enum, per DATA_MODEL
conventions) and app UI only distinguishes 4 tiers; source's fitness-gamified
tiers above "Expert" collapse into it. Original string is preserved in
`raw_data` for anyone auditing the mapping later.

## Modality derivation (no source column)

`exercises.modality` has no source column at all — it must be derived. The
workbook contains **only strength/bodyweight equipment** (Barbell, Dumbbell,
Kettlebell, Cable, bands, sandbags, rings, etc.) — no treadmill/bike/rower/
cardio-machine entries and no duration column, so `cardio`, `distance`, and
`timed` modalities are **not derivable from this source** and are never
assigned by this importer.

Derivation rules, in order:

0. Exercise name (col B), trimmed, is on the hold list
   (`HOLD_EXERCISE_NAMES` in
   `src/server/imports/exercise-database/hold-exercises.ts`, an exact,
   case-sensitive match) → `modality = 'isometric'`, whatever the equipment
   or patterns say.
1. Primary Equipment (col J) = `"Bodyweight"` **and** Secondary Equipment
   (col L) = `"None"` → `modality = 'bodyweight'`.
2. Any of Movement Pattern #1-3 (cols V/W/X) = `"Isometric Hold"` →
   `modality = 'isometric'`.
3. Otherwise → `modality = 'strength'` (default).

### Why the hold list comes first

An isometric exercise is planned and logged in seconds. The `"Isometric Hold"`
tag alone cannot say which exercises those are:

- Rule 1 wins over it, so Bodyweight Forearm Plank, Side Plank, L Sit and the
  other bodyweight holds were filed as bodyweight and logged in reps.
- Secondary equipment defeats rule 1 and the tag is often missing, so the
  Copenhagen planks (on a bench) and the ring, parallette, stability-ball and
  suspension planks fell to strength.
- The tag also marks moving exercises, such as the planche push-ups, Hollow
  Body Rock, Dragon Flag and the Knee Hover Quadruped Fire Hydrant. Those stay
  in reps.

So a reviewed list of 46 true holds is checked first: 20 that v2.9 would file
as bodyweight and 26 as strength. It includes the 7 loaded planks (the
kettlebell and dumbbell Copenhagen planks and the dumbbell side plank). The
bell is logged as added weight. Against the v2.9 workbook, the list changes
exactly those 46 rows. Each name appears once, and no slug collides.

`drizzle/0037_hold-exercises.sql` moved the catalog rows that earlier imports
had already written. It matches by slug, because names are not unique. It
changes only rows with `created_by IS NULL`, not assisted and still
`bodyweight` or `strength`, so custom exercises with a listed name are left
alone. Its header comment lists the slugs by their old type and holds the undo.

Adding a hold later takes two changes: the name in the list, which reaches rows
the import creates or updates, and a new data migration for the rows already in
a database. Never edit 0037. `tests/unit/hold-exercises.test.ts` checks only
that 0037's slugs are a subset of the list, so the list can grow without it.
`tests/integration/exercise-import.test.ts` checks that a fresh import and the
migration give the 46 the same slugs and type.

The one place `cardio` exists in the catalog is outside this importer: a
migration (`drizzle/0025_cardio-catalog-and-profile-toggle.sql`) inserts four
built-in cardio exercises, the Locomotion pattern and the machine equipment,
and `drizzle/0026_low-impact-cardio-catalog.sql` adds four low-impact ones
under a `CycleFit built-in` source of their own, so a plan can end a session with
cardio. The importer has no step that deactivates or deletes an exercise, and the
workbook carries no cardio rows to match them, so a re-import leaves them as they
are. Add further cardio the same way, by migration under that source, rather than
by teaching the importer to guess a modality.

Rules 0-2 are deterministic (equipment and the tag are reliable, high-count
signals in v2.9 apart from the holds rule 0 covers), so there is no "low
confidence" tier for modality itself —
rows only need review flagging when an _upstream_ field used elsewhere is
already dirty (see "Row-level warnings" below), not for modality choice
itself. Do not add `timed`/`distance`/`cardio` heuristics against this
source; that would be guessing without a supporting column.

## Normalization rules (all text columns)

- Trim leading/trailing whitespace (required — header row itself has
  trailing-space inconsistencies, data cells do too).
- Preserve source casing otherwise (do not title-case or lowercase free-text
  fields like `posture`, `body_region`, `category`, `load_type`,
  `force_type`) — only enum-mapped fields get case-normalized to match their
  enum values.
- Sentinel handling:
  - Literal `"Unsorted*"` in any column that maps to a normalized field →
    `null` (source's own "not yet categorized" marker — not an error).
  - Literal `"None"` in Secondary Equipment (col L) specifically → skip the
    `exercise_equipment` row (equipment-specific "no secondary equipment"
    sentinel; do not generalize `"None"` handling to other columns).
  - Empty/whitespace-only cell → `null`.
  - Do **not** null legitimate categorical bucket values that merely sound
    like fallbacks (`"Other"`, `"No Load"`, `"No Elevation"`, `"No Arms"`,
    `"No Grip"`) — these are real source categories, not sentinels.
- Dedupe muscles/equipment/movement-patterns/planes by exact trimmed name
  (case-sensitive) at upsert time — do not fuzzy-match during import; the
  Knowledge Base's own `exercise_aliases`/`exercise_variants` mechanisms
  handle later reconciliation, not the importer.

## Dedupe strategy (exercise rows)

v2.9 contains real duplicate-name cases (verified) that the strategy must
handle without silent data loss:

- Two rows are **byte-identical** except row position (same name, same every
  other field) — true duplicate entry error in the source. Second occurrence
  → `exercise_import_records.status = 'skipped_duplicate'`, no new `exercises`
  row, `raw_data` still stored for audit.
- Two rows share a name but **differ in a non-identity field** (e.g. same
  exercise name, one row classified `"Bodybuilding"` and the other
  `"Unsorted*"`) — ambiguous duplicate. Policy: **first occurrence by source
  row number wins** and is created; the later occurrence is
  `skipped_duplicate` with a warning listing the specific field(s) that
  differed, so a human can reconcile manually if the divergence matters.

Matching order for "does this exercise already exist" (applies both within
one run and across re-imports):

1. `external_references` hit: `(source_id = <this source>, entity_type =
'exercise', external_id = normalized_name)` — see DATA_SOURCES.md for
   `external_id` convention (this workbook has no native row ID, so
   `external_id` = the same normalized string used for
   `exercise_aliases.normalized_alias`).
2. `exercises.slug` exact match.
3. `exercise_aliases.normalized_alias` exact match against any existing
   exercise's catalog aliases (`owner_id` null; a user's own inspiration
   aliases are not match keys for the dataset).
4. No match → create new `exercises` row.

A hit on steps 2 or 3 is only a match if the importer **owns** the exercise it
found. An exercise created in the app carries a non-null `exercises.created_by`;
the importer never sets that column, so a non-null value marks a row a person
wrote. A collision with one of those is a **conflict**, not a match:

- The row is recorded `exercise_import_records.status = 'failed'` with a
  warning naming the collision, and `raw_data` is still stored for audit.
- The existing exercise is left exactly as its author wrote it — no field
  update, no `external_references` row, no provenance rewrite. An external
  reference in particular would make the _next_ run treat it as this source's
  own and reintroduce the overwrite through step 1.
- Nothing is created alongside it either: `exercises.slug` is unique catalog-
  wide, so there is no second row to create without renaming one of them, and
  the importer does not rename a person's work.

Step 1 cannot conflict — an `external_references` row for this source exists
only because a previous run of this source created it.

The practical resolution is to rename either exercise; the next import then
proceeds normally. Reported as `failed` rather than a status of its own because
the row genuinely did not import, the existing enum already says that, and the
warning carries the reason.

On create, write **both**: `exercises.source_id` / `external_source_id` /
`source_version` / `attribution` / `license` (denormalized on the row per
DATA_MODEL) **and** a mirrored `external_references` row — the former is
this source's authoritative claim on the row, the latter lets future
generic source-lookup code (e.g. a wger importer checking "did the Excel
import already create this") query uniformly across source types.

### Not handled: renames, in either direction

Two related limits, both deliberate and both worth knowing before a workbook
version bump:

- **The source renames an exercise.** If a row's `Exercise` text changes between
  versions, its `slug` and `normalized_alias` change with it, so all three
  lookups miss and the importer creates a NEW exercise; the old row is left
  behind rather than updated or deleted. The matching order above has no way to
  recognise this — the workbook carries no stable row id, which is the whole
  reason `external_id` is the normalized name.
- **A local rename is overwritten.** An exercise renamed by hand still matches
  via `external_references`, and an update then restores the workbook's `name`
  and `slug` without warning. This source is treated as authoritative for the
  fields it owns; hold local naming in `exercise_aliases` instead, which the
  importer only adds to.

### Not handled: two taxonomy names that differ only in case

`muscles`/`equipment`/`movement_patterns` are unique on BOTH `name` and `slug`.
Normalization keeps source casing and dedupes by exact trimmed name (above), so
`"Dumbbell"` and `"dumbbell"` are two distinct names that produce one slug. The
upsert targets the `name` conflict specifically, so the second insert hits the
`slug` unique constraint and aborts the run loudly rather than silently
dropping that exercise's link to the equipment. Not present in v2.9; if a later
version introduces one, decide then whether to merge the names (a normalization
change) or disambiguate the slug (a schema-shaped change) — the importer should
not guess.

## Idempotency

`import_runs.file_hash` (sha256 of the input file) is the repeat-detection
key. Before processing, compute the hash and check for a prior
`import_runs` row with the same `source_name` + `file_hash` and
`status = 'completed'`:

- Same hash, non-dry-run invocation → refuse to re-run by default (would
  re-derive an identical dataset); require an explicit `--force` to proceed
  (still goes through the same matching logic above, so it's a safe no-op
  in practice — every row already matches via `external_references`).
- Different hash (new workbook version) → normal run; matching logic above
  decides create vs. update per row.

## Transactional import

A completed (non-dry-run) run is one Postgres transaction: all `exercises`,
`exercise_muscles`, `exercise_equipment`, `exercise_movement_patterns`,
`exercise_planes`, `exercise_media`, `exercise_aliases`,
`external_references`, and `exercise_import_records` writes for the whole
file commit together, plus the final `import_runs` row update
(`status='completed'`, row counts, `report`). Row-level problems (bad enum
value, unmapped column) are **warnings that null a field**, not SQL errors —
they never abort the transaction. Only a pre-flight header mismatch aborts
before the transaction opens (see "Why column-index mapping" above). Rationale: partial imports of a
~3,240-row reference dataset are worse than an all-or-nothing retry — there's
no user data at stake yet (Knowledge Base import, not workout logs).

## Dry-run mode

`--dry-run` runs the full parse → normalize → dedupe → validate pipeline and
persists `import_runs` (`dry_run=true`) and `exercise_import_records` (with
the `status` and `warnings` the row _would_ receive) so the run is
inspectable — but performs **zero** writes to `exercises` or any
`exercise_*` normalized table, and `exercise_import_records.exercise_id`
stays null. **Dry-run parity**: running `--dry-run` then immediately running
for real against the same file must produce identical per-row `status` and
`warnings` (only difference: the real run populates `exercise_id` and the
normalized tables).

## Summary report (`import_runs.report` jsonb)

Suggested shape (not yet implemented — a contract for the script to follow,
not a claim about running code):

```
{
  "countsByStatus": { "created": n, "updated": n, "skipped_duplicate": n, "failed": n },
  "enumViolations": { "mechanics": { "Pull": 3 }, ... },
  "unmappedColumnsCaptured": ["Single or Double Arm", "Continuous or Alternating Arms", "Grip", "Continuous or Alternating Legs", "Foot Elevation", "Combination Exercises"],
  "warningsSample": [ { "row": 942, "field": "...", "message": "..." } ],
  "headerDiff": null,
  "durationMs": n
}
```

`headerDiff` is populated only on a pre-flight hard fail (see "Why
column-index mapping"), in which case the run has no other fields populated
and `rows_seen = 0`.

## Error handling summary

| Condition                                                                        | Handling                                                                                                                 |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Header row (B16:AF16) doesn't match expected 31 headers exactly                  | Hard fail, no writes, `import_runs.status='failed'` with diff in `report`.                                               |
| Enum-mapped column has a value outside the target enum (e.g. Mechanics = "Pull") | Row-level warning, field set null, row still created/updated.                                                            |
| Blank required field (Exercise name)                                             | Not observed in v2.9 (0 blank names); if it occurs, row-level `failed` status, no `exercises` row, `raw_data` preserved. |
| Duplicate exercise name                                                          | See "Dedupe strategy" above.                                                                                             |
| Missing YouTube hyperlink on C or D                                              | Skip that `exercise_media` row silently (not a warning — many rows legitimately lack the in-depth explanation video).    |

## Tests

Test scenarios (place under `src/server/imports/exercise-database/` per
docs/ARCHITECTURE.md testing strategy — integration tests against real
Postgres, not unit-mocked):

- Fixture `.xlsx` with 15 preamble rows + header row 16 + a handful of data
  rows, covering: the two near-duplicate headers (Arms/Legs), at least one
  `"Unsorted*"` sentinel, at least one `"None"` secondary-equipment row, and
  both YouTube-hyperlink columns present on one row and absent on another.
  Built in code by `tests/fixtures/exercise-workbook.ts` rather than committed
  as a binary: `*.xlsx` is gitignored repo-wide so the licensed workbook can
  never be committed by accident, which rules out a checked-in fixture file
  too. Generating it also keeps each row's purpose visible beside the
  assertions that depend on it.
- Header hard-fail: fixture with one header cell altered — assert no DB
  writes occur and `import_runs.status='failed'` with a non-empty diff.
- Idempotent re-run: run the same fixture twice — second run creates zero
  new `exercises` rows (all match via `external_references`), and without
  `--force` the second run refuses to proceed at the file-hash check.
- Dry-run parity: `--dry-run` then real run against the same fixture produce
  identical `status`/`warnings` per `exercise_import_records` row.
- Mechanics enum violation: fixture row with Mechanics = "Pull" → row
  created, `exercises.mechanics` null, warning recorded.
- Ambiguous duplicate names (same name, differing category): assert first
  wins, second is `skipped_duplicate` with a field-diff warning.
