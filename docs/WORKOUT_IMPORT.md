# Workout history import

How a training history logged in another app becomes this one's. Product rules:
`PRODUCT_SPEC.md` §26 and §27 journey 36. Tables: `DATA_MODEL.md` "Domain:
imports". This document is about the file, the matching and the arithmetic.

Not to be confused with `EXERCISE_IMPORT.md`, which is the operator-run
workbook that seeds the exercise catalog. That one writes `exercises`; this one
writes `workout_sessions`, and the two only meet at `import_runs`.

## The promise

**No row disappears.** Every data row of the uploaded file ends up as exactly
one of four things, and the run's counts are read back out of stored
`workout_import_records` rather than tallied in code:

```
rows_seen = imported + pending_mapping + skipped_duplicate + failed
```

`startWorkoutImport` and `resolveMapping` both assert that identity inside their
transaction (`assertBalanced`), so a lost row aborts the import rather than
producing a summary that looks plausible. `countsBalance` in
`src/lib/imports/contract.ts` is the same check on the wire shape, which the
screen and the tests use.

## Detection

`WorkoutImporter { id, detect, parse }` in
`src/server/imports/workouts/contract.ts`; the registry in `registry.ts` asks
each importer's `detect` in turn and the first to claim the file wins. There is
one importer today (`strong.ts`); Hevy, FitNotes and a CycleFit export are the
same shape behind the same contract.

Nothing about the file's NAME is trusted. `detect` parses the header and answers
yes only if the four columns without which there is no workout are present:
`Date`, `Workout Name`, `Exercise Name`, `Set Order`. Header comparison collapses
case, padding and punctuation, so `set-order` and `Set Order` are one column. A
file nothing claims is refused as `unknown_format`.

### The CSV layer

`src/server/imports/csv.ts` is a hand-written RFC 4180 reader — no dependency,
for the reason the matching ladder's Dice coefficient has none: the whole grammar
is quotes, doubled quotes, a delimiter and a record separator.

- The delimiter is **sniffed**, not configured, and only from the header line and
  only outside quotes. A quoted workout note three records down can contain any
  number of commas, and a whole-file tally would let the notes outvote the
  columns. A header with neither reads as comma-separated.
- A quoted field may contain the delimiter, a newline, and `""` standing for one
  quote. A quote appearing after a field has already started is a literal
  character: `5"3` occurs in real notes, and refusing the file over punctuation
  would lose a whole history to it.
- CRLF, LF and a lone CR all end a record. A blank record in the MIDDLE of the
  file is kept — it becomes a reported row — because dropping it would renumber
  every row after it, and a person told "row 9 could not be read" would be
  looking at row 8. A trailing newline does not create a blank record.
- An unterminated quote closes at end of file rather than throwing. The bytes
  before it are still the user's workout.

`row_number` is the record's index plus one, which is the number a person
counting lines would give it — exact for any file with no quoted newline in it,
and the record's own position when there is one.

## The two Strong shapes

Both are real and both are still in circulation.

|           | Current export | Older export                           |
| --------- | -------------- | -------------------------------------- |
| Delimiter | `,`            | `;`                                    |
| Decimals  | `62.5`         | `62,5`                                 |
| Units     | not stated     | `Weight Unit`, `Distance Unit` columns |

Columns read, in either shape: `Date`, `Workout Name`, `Duration`,
`Exercise Name`, `Set Order`, `Weight`, `Weight Unit`, `Reps`, `Distance`,
`Distance Unit`, `Seconds`, `Notes`, `Workout Notes`, `RPE`. A column the
importer does not read is reported once against the header and is otherwise
harmless — the row is still a set, and the unread cell is kept in `raw_data` so
a later version can read more of it. A duplicated column name is read from its
first occurrence, because the later one is a stray copy and preferring it would
silently take the emptier of the two.

The fixtures are `tests/fixtures/strong-comma.csv` and
`tests/fixtures/strong-semicolon.csv`: the same three workouts in both shapes,
thirteen data rows producing ten sets and three reported rows. The unit,
integration and browser suites all read those two files, so the three layers
cannot disagree about what a Strong export says.

### Units

A unit stated by the FILE always wins over the unit the uploader chose. The file
knows what it recorded; the uploader is remembering. With no unit column the
upload's own choice applies — defaulted from the profile's unit system, and
changeable on the screen before submitting.

Weight is converted to kilograms with `toKilograms` from
`src/lib/workouts/load-units.ts`, the same crossing the logger uses, and stored
in `set_logs.load_kg`; `entry_unit` records which unit the row was read in.
Distance follows its own stated unit (`m`, `km`, `mi`, `ft`, `yd`), and with no
column it follows the upload's unit — a metric export writes kilometres, an
imperial one miles, which is how the app that wrote it works.

A weight of `0` is stored as NO load rather than as zero: `0` is the export's
placeholder for a set carrying no external load, and a 0 kg barbell is a claim
the history should not make.

### Times

The export's timestamps are local wall-clock with no offset, so they are resolved
in the uploader's own profile zone — never in UTC and never in a zone the client
sends. Read as UTC, a Chicago evening workout moves onto the next day, and the
day is what the review window, the heatmap and the streak all count by. The
session's `completed_at` is its start plus the `Duration` column; `timezone`
records the zone it was read in.

### Set markers

`Set Order` is normally a number. Three values are not:

| Marker       | Meaning                    | Outcome                      |
| ------------ | -------------------------- | ---------------------------- |
| `W`          | warm-up set                | a set, `is_warmup = true`    |
| `D`          | drop set                   | a set, flagged in `raw_data` |
| `Rest Timer` | a timer setting, not a set | a reported row               |

A warm-up and a drop set both COUNT as sets — they were performed. A rest-timer
row is reported rather than dropped, which is what keeps the arithmetic above
true. Any other non-numeric set order is reported as an unreadable number.

## Matching a name

The ladder is the one the inspiration inbox uses
(`src/domain/exercises/matching.ts`, `INSPIRATION_PIPELINE.md`). Per exercise
name, in order:

1. **A remembered answer.** `exercise_name_mappings` for this user, keyed on the
   name normalized by `normalizeAlias`. Checked first, so a name a person has
   already answered is never asked about again — not even by a different file.
2. **The ladder's exact and alias rungs.** Both are equality tests on a
   normalized name and both score 1, so both clear the auto-map floor of
   **0.95**.
3. **Everything else is a suggestion.** The fuzzy and structured rungs are shown
   to the person, ranked, with the rung that found them and the score — and
   never applied. A wrong auto-map writes somebody's bench press into their
   history as a leg press, silently, and there is no screen that would ever show
   them.

The vector rung is skipped: the importer passes no cosine scores. Semantic
search sits behind `ENABLE_EMBEDDINGS`, which defaults to false, and an export
names a movement rather than describes it — the name is what there is to match
on.

Five suggestions are offered per name; more is a list nobody reads. Answering a
name writes the mapping first, so the answer survives even the run being
discarded afterwards.

### A workout is written whole

If any exercise in a workout is unanswered, the whole workout waits. Writing
half of it would put a session in the history claiming three sets where five were
performed, and the history is never silently modified afterwards (§17).

That is why a `pending_mapping` row can already carry an `exercise_id`: its own
name is known and it is waiting on a different name in the same workout. The
screen only asks about the rows whose own name is still unknown, so a person is
never asked to answer the same question twice — which is also why the number of
rows waiting is larger than the sets carrying the name being asked about.

### Answering with a new exercise

"Create new" is the library's own custom-exercise form
(`/library/new`), unchanged: one path by which an exercise a person authored
comes into being. The API also accepts the decision directly with a
`createNew: { name, modality, muscleSlugs, equipmentSlugs }`, validated against
the real taxonomy before anything is written — a mistyped muscle is refused
rather than producing an exercise that belongs to no region and never appears in
the body map or the volume split.

An exercise created this way carries no movement pattern, because the form does
not ask for one. It is library-complete and plannable, but the structured rung
and the template's pattern buckets will not see it until a pattern is added.

## What an imported workout is

An ordinary `workout_sessions` row. `cycle_id` and `workout_day_id` are null,
`import_run_id` names the run, `status` is `completed`, and
`day_name_snapshot` is the file's workout name. Everything downstream — history,
records, the heatmap, the muscle balance — reads it through the same tables as a
workout logged in the gym, which is why none of them has an import branch. The
only thing that asks "was this imported?" is the chip that says so.

Every set is written `completed = true`: the file records what was done, and a
set that was not done is not in it. That is also what makes the sets visible to
`refreshSessionRecords`, which runs for each written session **inside the import
transaction** and counts completed working sets only — so an imported personal
best is a personal best from the moment the import commits.

One transaction per upload, not per session. A file that fails half way through
leaves no half-imported fortnight to reconcile by hand.

## Repeats

Two different questions, answered separately:

- **The same file twice.** Refused outright as `already_imported`, keyed on the
  sha256 of the file's bytes per user and importer.
- **The same workouts in a different file.** A workout whose (start instant,
  workout name) pair an earlier run of this user already imported becomes
  `skipped_duplicate`, with the reason on the record. Overlapping exports — a
  fortnight exported twice with one extra week — therefore import only the part
  that is new.

## Limits and refusals

| Refusal                                                | When                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------ |
| `unsupported_type`                                     | not a CSV by content type or `.csv` name                                 |
| `too_large`                                            | over 5 MB, decided from the upload's declared size before a byte is read |
| `unknown_format`                                       | no importer claims the header                                            |
| `empty`                                                | a header and no data rows                                                |
| `too_many_rows`                                        | over 100,000 data rows                                                   |
| `already_imported`                                     | this user has uploaded this exact file before                            |
| `not_found`                                            | the run is not this user's (the same answer a missing one gets)          |
| `unknown_exercise` / `slug_taken` / `unknown_taxonomy` | a mapping decision that cannot be applied                                |

## What is not imported

- **Body measurements and bodyweight.** Strong exports them in a separate file
  with a different shape, and CycleFit keeps bodyweight in
  `bodyweight_entries` rather than on a set.
- **Per-exercise notes beyond the set note.** `set_logs` has no note column, so
  the notes Strong writes per set are joined onto `exercise_logs.notes` as
  `Set N: …` lines. The verbatim text also stays in `raw_data`, so nothing is
  lost — but a per-set note is not addressable as one.
- **Everything the exporting app never recorded**: the check-in, the pain flag,
  rest timings, RIR (the export has only RPE), the plan the workout came from.
  An imported workout is labelled precisely so a gap in it reads as a gap in the
  file rather than a workout that went badly.
- **Rest-timer settings.** A `Rest Timer` row is a preference, not a set.

## Where the code lives

| Concern                           | File                                         |
| --------------------------------- | -------------------------------------------- |
| CSV grammar                       | `src/server/imports/csv.ts`                  |
| Importer contract, counts helpers | `src/server/imports/workouts/contract.ts`    |
| The Strong reader                 | `src/server/imports/workouts/strong.ts`      |
| Detection                         | `src/server/imports/workouts/registry.ts`    |
| Staging, matching, transactions   | `src/server/services/workout-import.ts`      |
| SQL                               | `src/server/repositories/workout-imports.ts` |
| Wire shapes, limits               | `src/lib/imports/contract.ts`                |
| Client                            | `src/lib/imports/client.ts`                  |
| Endpoints                         | `src/app/api/imports/**`                     |
| Screen                            | `src/features/history/import-screen.tsx`     |
