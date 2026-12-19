# Exercise Import

Owner doc for loading the exercise catalog from the pinned openGym bundle into
`exercises` and the related Knowledge Base tables (docs/DATA_MODEL.md, "Domain:
exercise knowledge base" and "Domain: imports"). Provenance and licensing live
in docs/DATA_SOURCES.md, not here.

The code is `src/server/imports/opengym/`:

| File                           | What it owns                                                                |
| ------------------------------ | --------------------------------------------------------------------------- |
| `bundle-schema.ts`             | The bundle's shape, the pinned commit and the equipment and category filter |
| `taxonomy.ts`                  | `toCatalogRow`: one bundle entry as the row and joins the import writes     |
| `adoption-map.ts`              | The schema of the reviewed map for the old workbook rows                    |
| `importer.ts`                  | `runOpenGymImport`: one transaction that applies the bundle                 |
| `data/exercises.json`          | The bundle                                                                  |
| `data/*-overrides.json`        | The five reviewed override files                                            |
| `data/builtin-duplicates.json` | The bundle entries that repeat a built-in cardio row                        |
| `data/adoption-map.json`       | The reviewed adoption map                                                   |

## Commands

```
pnpm import:exercises [--dry-run] [--retire-workbook] [--adoption <map.json>]
```

- Runs `scripts/import-opengym.ts` with `DATABASE_URL` from the environment.
  It takes no file: the bundle and the reviewed files are committed and ship
  inside the image, so an import needs no network.
- `--dry-run` runs every statement inside the transaction, prints the counts
  and rolls back. Nothing is written, not even the `import_runs` row.
- `--retire-workbook` turns off the workbook rows nothing still needs and
  deletes the workbook's YouTube links ("Workbook rows" below). Without it,
  workbook rows are left as they are.
- `--adoption` names another adoption map. The default is the committed one.
- Back up first when running against real data (docs/BACKUP_RESTORE.md).

Inside the compose stack:

```
docker compose run --rm web pnpm import:exercises --dry-run
docker compose run --rm web pnpm import:exercises
```

A fresh import on an empty catalog inserts 4,377 rows and skips 12 built-in
copies. A second run reports every row unchanged.

Two maintainer commands, neither shipped in the image:

- `pnpm catalog:bundle` rebuilds `data/exercises.json` from the pinned commit
  (`scripts/catalog/build-opengym-bundle.ts`). It makes a sparse clone of
  `catalogue/exercises` only, never reads `catalogue/media`, and gives a
  byte-identical file on a second run.
- `pnpm catalog:propose-adoption [--map <file.json>] [--review <file.md>]`
  proposes the adoption map from a rehearsal restore
  (`scripts/catalog/propose-adoption.ts`). It refuses any database whose name
  does not start with `cyclefit_rehearsal`, reads inside one read-only
  transaction, and writes the map and, with `--review`, a table for the owner.
  Its output is a proposal: the committed map is the owner-reviewed version, so
  re-running it overwrites the review.

### Running under plain node

Both `import:exercises` and `media:fetch` run on Node's native type stripping
per docs/DECISIONS/0004, not `tsx`, which is absent from the runtime image:

- The scripts and every module they reach stay type-annotation-only, and their
  relative imports carry explicit `.ts` extensions. No `@/` alias reaches them.
- The importer takes an injected database handle instead of importing
  `src/server/db/client.ts`, which imports `server-only` and the full
  environment contract. Same reasoning as scripts/db-migrate.ts.
- No route imports the importer, so tracing cannot see it.
  `outputFileTracingIncludes` in `next.config.ts` lists `src/server/imports/**`,
  which carries the bundle and the reviewed files with it.
  `tests/unit/runtime-image-tracing.test.ts` walks each script's closure,
  checks it is covered, and checks that the bundle and the adoption map are
  included.

## The bundle

`data/exercises.json` is a filtered copy of upstream `catalogue/exercises/` at
the pinned commit (docs/DATA_SOURCES.md). Its header names the source, the
commit, the entry count (4,389) and the filter: the upstream equipment values
and categories the owner approved. Each entry keeps upstream's id and its text
fields only: name, body part, equipment and machine kind, target and secondary
muscles, category, the hold, side, assisted and distance flags, the kit it
needs, description, instructions and whether its text came from ExerciseDB.

`bundle-schema.ts` validates it at load. Every enum is upstream's own
vocabulary narrowed to the filter, so an unknown value fails the bundle rather
than reaching the mapping half-understood, and every text field is capped,
because the text is written by strangers and is shown as plain text only.

## Mapping an entry (`toCatalogRow`)

`taxonomy.ts` turns one entry into every column and join the app reads. Nothing
in it touches a database, so every rule is tested over the whole bundle. Rules
come first, and the reviewed override files win over them.

### Equipment

Upstream's equipment value names the primary equipment row: dumbbell, barbell
(and the Olympic bar), EZ bar, trap bar, cable, kettlebell, band, weight plate,
landmine, medicine and stability balls, ab wheel, the cardio machines and body
weight. Leverage and sled machines become one `machine` row, except a push
sled. Upstream's "assisted" becomes `machine` when it names a machine kind and
otherwise a band or body weight. Ropes split into battle ropes, the jump rope
and the climbing rope by name. A bench (flat, incline or decline) and a pull-up
bar are added as secondary equipment from upstream's `needs` or the name.

`machine`, `smith-machine`, `stepmill`, `ski-erg` and `jump-rope` are new rows
that migration `0038` adds (docs/DATA_MODEL.md "equipment"). A machine or Smith
machine exercise takes a load, so the logger asks for weight on it.

### Muscles

The broad group is the `target` muscle, the specific muscle `primary`, and the
rest `secondary`, each muscle once. The planner's coverage gate and the
progression default read the broad group, so it is always the target, as the
workbook import filed it. A target upstream names only as a group has no
primary.

### Movement patterns

Rank 1 always, and rank 2 when the name combines two movements ("squat to
press") or a hold freezes a movement. Cardio is `locomotion`, like the built-in
cardio rows. A hold is `isometric-hold` unless it is a plank, which stays core
work. Otherwise the first name rule wins, then a pattern by upstream's target.

Leg curls are `knee-flexion`. The template maps it to the hinge bucket and a leg
day's hamstring accessory slot takes either a hip extension or a leg curl; the
restriction picker names it "Leg curls".

### Logging type

`exercises.modality`, in order:

1. A modality override.
2. An upstream hold is `isometric`.
3. A distance track is `distance`.
4. A cardio machine, or a cardio-category entry on unloaded kit, is `cardio`.
5. Unloaded body weight is `bodyweight`.
6. The rest is `strength`.

Rep-based plyometrics therefore stay `bodyweight`. Timed drills among them, such
as jacks and butt kicks, are `cardio` by override, and burpees are counted reps.
The import never writes `timed`.

### Side, assisted, difficulty and the rest

- **Laterality** is `unilateral` from upstream's side flag or a name that says
  one arm, one leg, alternating, a lunge, a split squat, a step-up or a pistol.
  Everything else is `bilateral`.
- **Assisted** is set from upstream's flag, for an assisted pull-up or dip
  machine, and for a band- or machine-assisted name on band, machine or body
  weight. Only strength and body-weight work can be assisted.
- **Difficulty** is never null, because the candidate pool admits an unrated
  row at every level. Olympic lifts, loaded plyometrics and the elite skills
  (planche, levers, flags, one-arm pulls) are advanced. Other plyometrics, the
  calisthenics skills, full-body-weight pulls and dips, weighted calisthenics
  and compound barbell lifts are intermediate. Machine, cable, band, dumbbell
  and simple body-weight work is beginner.
- **Mechanics** is isolation for single-joint patterns and names (raises,
  flies, pullovers), otherwise compound.
- **Category** and **body region** are upstream's category and body part,
  labelled for the library facets.
- **Name** is upstream's name, or a name override, in title case with kit names
  and abbreviations in capitals ("EZ", "RDL", "TRX").
- **Description** is upstream's. **Instructions** are its steps, numbered and
  joined one per line into `exercises.instructions`.
- **Provenance** is the openGym source, the pinned commit, upstream's id, and
  the per-row licence and attribution in docs/DATA_SOURCES.md.

### Reviewed overrides

Five files in `data/`, keyed by upstream id. Each value carries a `note` that
says why. They are parsed at load, so a malformed file or an unknown slug stops
the import before any row.

| File                        | Overrides                       |
| --------------------------- | ------------------------------- |
| `equipment-overrides.json`  | Primary and secondary equipment |
| `modality-overrides.json`   | The logging type                |
| `pattern-overrides.json`    | Rank 1 and rank 2 patterns      |
| `difficulty-overrides.json` | Difficulty                      |
| `name-overrides.json`       | The name, before title case     |

Change a mapping by adding an override with its reason, not by editing the
bundle.

## Built-in cardio

Migrations `0025` and `0026` insert eight cardio rows under a `CycleFit
built-in` source. The import never writes them. `data/builtin-duplicates.json`
lists the 12 bundle entries that repeat one of them, reviewed by hand, and the
import skips those entries. Distinct machines and movements (the standing,
recumbent and assault bikes, the stepmill, the SkiErg, runs) are imported as
their own rows.

The cardio block prefers the built-in rows: on a machine that has one, only the
built-in rows are considered, and a leg day's low-impact pick tries every
built-in low-impact row before any imported one (docs/PRODUCT_SPEC.md §7). It
finds them by slug, which is why the import never gives a new row a built-in's
slug.

## Matching and identity

What the import may write is decided by identity, never by name:

- A row is openGym's when an `external_references` row of the openGym source
  names it with upstream's id. Each run compares such a row with what the
  bundle says it should be and rewrites only what differs, so a second run is
  all unchanged.
- An entry with no owned row becomes a new row. Its slug is `slugify(name)`,
  suffixed `-2`, `-3` and so on against every slug already in the table,
  inactive rows and built-ins included.
- Equipment, muscles and patterns are found by slug, then by name, and inserted
  only when both are new.
- Each row's name is also written as a catalog alias with source `openGym`.
- The import never writes `planned_exercises`, a built-in row, a row a person
  created, or a row another source references. Nothing is matched by slug or
  alias across sources.

The `exercise_sources` row named `openGym` is upserted with the pinned commit.

## Workbook rows

The catalog used to come from a workbook import (docs/DATA_SOURCES.md "Former
source"). Plans, logs, records, preferences and remembered import names point
at those rows by id, and a cycle revision is an immutable snapshot a phone's
workout start must match, so the import never deletes or re-points them.

**Protected** rows are the workbook rows that a non-archived plan, a user
preference, an exercise-scoped restriction or a remembered import name points
at. Each workbook row ends up as one of three outcomes:

- **Adopted.** The adoption map names an openGym entry for it. The row keeps
  its id, slug and `active` flag; its catalog fields, description and
  instructions, joins and references are rewritten from the entry; and media
  that came from neither a user nor an inspiration is deleted. Its old name
  stays as a catalog alias with source `legacy`: search and name matching still
  find it, and media matching ignores it.
- **Legacy.** The row stays active and unchanged, because the map says so or
  because it is protected and not adopted.
- **Retired.** With `--retire-workbook`, every other active workbook row is set
  `active = false`. It is never deleted: History opens it by id, and nothing new
  can pick it. A remembered workout-import name whose row is retired is asked
  about again rather than resolved to it.

`--retire-workbook` also deletes every `external_demo_url` media row of the
workbook source. Previews and the library offer a YouTube search instead.

### The adoption map

`data/adoption-map.json` maps a workbook slug to `{ "openGymId": "…" }` or
`{ "keep": "legacy" | "retire" }`, each with an optional note. It is keyed by
slug because ids differ between a restore and production. An adoption may
carry an `expect` block with the row's modality, laterality, assisted flag and
load-taking at review time, so a unit test checks the entry still matches them
without a database. The map is one-to-one: two rows cannot adopt one entry.

An adoption is allowed only when the entry has the same **modality, laterality,
assisted flag and load-taking** as the row, because session start and History
read those from the live row. The same check applies when the bundle changes
an owned row that something protects. A mismatch refuses the whole run.

Other map rules:

- A protected row the map marks `retire` is kept as legacy, and the run notes
  which.
- A slug that names no row is ignored with a note, because a fresh install and
  production hold different workbook rows.
- A slug that names a built-in, a person's row or a row of another source is
  refused.
- A row the map does not name is retired by `--retire-workbook` unless it is
  protected.

The committed map covers the 72 workbook rows production referenced when it
was reviewed (2026-12-19): 25 adopt, 18 legacy and 29 retire. Rebuild it with
`pnpm catalog:propose-adoption` against a fresh rehearsal restore, then review
every adoption and every legacy row by hand before committing it.

## Transaction, dry run and the run record

A run is one Postgres transaction: every row, join, alias, reference, media
deletion and retirement applies together, or none does. Before it writes, the
run checks the bundle, the map and the catalog; every problem is collected and
thrown together as `OpenGymImportError`, and a real run then records a `failed`
`import_runs` row with the problems and writes nothing else.

A completed run writes one `import_runs` row: `kind = 'exercise_excel'` (the
catalog-import kind, kept from the workbook importer so no migration was
needed), `source_name = 'openGym'`, the commit as `source_version`, the
bundle's hash as `file_hash`, and the counts, notes and duration in `report`.
It writes no `exercise_import_records`.

The script prints the counts: inserted, updated, adopted, legacy, unchanged,
retired and built-in copies skipped.

## Media

```
pnpm media:fetch [--dry-run] [--concurrency N]
```

A second, independent command. The import builds the catalog; this one gives the
catalog's exercises pictures, and the two never run as one step because the
pictures are not ours to ship. `scripts/fetch-exercise-media.ts` downloads onto
the operator's own machine and writes nothing into the repository or an image.
The licence position, and why it is a command rather than a build step, is
docs/DATA_SOURCES.md "hasaneyldrm/exercises-dataset". openGym's own media is
never used.

Same conventions as the import: Node type stripping, injected database handle,
explicit `.ts` imports. Two variables, both required: `DATABASE_URL` and
`MEDIA_STORAGE_PATH`.

Inside the compose stack:

```
docker compose exec web node scripts/fetch-exercise-media.ts
```

What it does, in order:

1. Reads the active catalog with its aliases and equipment. Aliases with source
   `legacy` are skipped, so an adopted row is matched only by its openGym name.
2. Reads the dataset's `data/exercises.json` at the pinned commit and matches
   it against the catalog: exact normalized name, then aliases, then the same
   words in any order, tie-broken by equipment. Ambiguous rows are reported and
   skipped; nothing is guessed. `src/server/imports/exercise-media/match.ts`.
3. Downloads the still and the animation for every match, eight at a time,
   into `MEDIA_STORAGE_PATH/exercises/<exercise-id>/`.
4. Writes one `exercise_sources` row for the dataset and two `exercise_media`
   rows per match (`image` and `gif`), each carrying the licence and the
   attribution.

`--dry-run` stops after step 2 and prints the counts. An exercise with no match
renders the placeholder glyph.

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

The media fetch does not run after an import by itself. After an import that
adopted rows or added new ones, run it again; it replaces the pictures of an
adopted row, whose old media rows the import deleted, and adds pictures for new
matches. Embeddings for rewritten rows are refreshed by
`pnpm backfill:embeddings`.

## Tests

- `tests/unit/opengym-bundle.test.ts`: the bundle against its schema and filter.
- `tests/unit/opengym-taxonomy.test.ts`: every entry maps to a complete row;
  the overrides name real entries and slugs; spot checks and the assisted,
  name and step rules.
- `tests/unit/opengym-importer-inputs.test.ts`: the built-in duplicates list
  and the adoption map schema.
- `tests/unit/opengym-adoption-map.test.ts`: the committed map is one-to-one,
  adopts only real, non-duplicate entries, and every adoption passes the
  four-field check.
- `tests/unit/opengym-name-heuristics.test.ts`: the planner's name heuristics
  and cardio picks over the whole bundle.
- `tests/integration/opengym-import.test.ts`: a whole-bundle import run twice,
  built-ins untouched, slug suffixing, adoption keeping plan, log and record,
  each mismatch refusing the run, retirement with protected rows kept, and dry
  run parity.
- `tests/integration/opengym-planner-coverage.test.ts`: the planner over the
  imported catalog on the commercial, home and bodyweight presets.
- `tests/integration/opengym-equipment-migration.test.ts`: migration `0038`.
- `tests/integration/workout-import-retired-mapping.test.ts`: a remembered
  name whose row is retired is asked about again.
