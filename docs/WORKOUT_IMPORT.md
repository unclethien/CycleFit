# Workout history import

How a training history logged in another app becomes this one's. Product rules:
`PRODUCT_SPEC.md` §26 and §27 journey 36. Tables: `DATA_MODEL.md` "Domain:
imports". This document is about the file, the matching and the arithmetic.

Not to be confused with `EXERCISE_IMPORT.md`, the operator-run import that
seeds the exercise catalog from the openGym bundle. That one writes `exercises`;
this one writes `workout_sessions`, and the two only meet at `import_runs`.

The other direction, downloading the history as a CSV file, is
`WORKOUT_EXPORT.md`.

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
in `set_logs.load_kg`; `entry_unit` records which unit the row was read in: the
unit that row states, or the upload's choice when the row states none or one the
importer does not recognise. A file can mix units row by row, and each set keeps
its own.
Distance follows its own stated unit (`m`, `km`, `mi`, `ft`, `yd`), and with no
column it follows the upload's unit — a metric export writes kilometres, an
imperial one miles, which is how the app that wrote it works.

A weight of `0` is stored as NO load rather than as zero: `0` is the export's
placeholder for a set carrying no external load, and a 0 kg barbell is a claim
the history should not make.

On an assisted exercise the weight is not a load at all; see "Reading the weight
of an assisted exercise" below.

On a hold (an `isometric` exercise, such as a plank matched from Strong's
"Plank") the weight is the plate or bell held, so it is stored as
`set_logs.added_load_kg`, never `load_kg`, converted and zero-handled the same
way: `0` or a negative weight stays empty. A hold has no reps, so a `Reps` cell on it is dropped, and
its `Seconds` are capped at 86,400, the logger's own limit. When only reps were
supplied, the set still counts as completed. Its duration stays blank, and it
cannot set a duration record. The original reps remain in the import record. This applies to a
first import and to a resumed one alike, the whole Strong row stays in
`raw_data`, and every other kind of exercise imports exactly as before. A hold's
added weight adds no volume and sets no weight record; its record is the longest
hold.

### Times

The export's timestamps are local wall-clock with no offset, so they are resolved
in the uploader's own profile zone — never in UTC and never in a zone the client
sends. Read as UTC, a Chicago evening workout moves onto the next day, and the
day is what the review window, the heatmap and the streak all count by. The
session's `completed_at` is its start plus the `Duration` column; `timezone`
records the zone it was read in.

A `Date` cell must be the whole of `YYYY-MM-DD`, optionally followed by
`HH:MM[:SS]` (a `T` may replace the space), and must name a real moment: a
February 31, an hour 25 or a trailing `PM` or zone is reported as an unreadable
date on that row instead of being rolled over to a different one.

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

### Reading the weight of an assisted exercise

An assisted exercise (`exercises.assisted` in a strength or bodyweight modality,
the rule `setVariantFor` applies in the logger) records the assistance a band
or machine gave in `set_logs.assisted_load_kg` and never a weight lifted in
`load_kg`. Strong's sign for such a number is not known: it may be the assistance
as a positive figure, or a negative figure meaning "weight taken off". Writing it
to `load_kg` anyway would put the assistance into volume, heaviest-set and e1RM
figures, which is the data migration `0034` repaired, so the importer asks.

The question is asked when a name has resolved to an assisted exercise **and**
at least one of its waiting sets has a non-zero weight. It does not matter how
the name got there: a remembered mapping, the ladder's exact and alias rungs
and a person's own answer all reach it. A name whose sets have no weight, or
the export's placeholder zero, is never asked about, and its reps import as
usual. A name that resolved to any other exercise imports exactly as before.

One answer per name per run:

| Answer                         | Written                                                      |
| ------------------------------ | ------------------------------------------------------------ |
| "The number is the assistance" | `assisted_load_kg` = the number's size, `load_kg` left empty |
| "Leave the weight out"         | neither column; the set keeps its reps                       |

The assistance takes the absolute value, so `-15` and `15` both mean 15 of assistance, and the
number is converted from the unit it was read in (`entry_unit` is unchanged).
Neither answer ever writes `load_kg`, and zero or absent weights stay empty
under both. That is keyed on the exercise, not on the weight, so a weight that
rounds to zero kilograms is empty too.

**The answer is held on the run, not on the person.** It lives in the run's
`report` (`report.assistedWeight`, keyed by the normalized name) beside the
timezone and the file name, so it needs no table or column and goes with the run
when it is discarded. It is deliberately not remembered like a name mapping: a
mapping says what a name IS, which is true of every file, while this says how
one file's numbers are signed, so the same name in another file asks again.

**A workout is written whole, for this too.** A session waits while any name in
it is unresolved _or_ any of its assisted weights is unanswered, and every
waiting row keeps its `pending_mapping` record until then, so the counts
identity is unchanged. Answering writes the sessions that were only waiting on
it, in the same transaction as the answer. The run's `pendingNames` lists the
names to match and its `pendingAssisted` the weights to read, each with the
assisted exercise's name, how many waiting sets list a weight and the first of
them as the file gave it; a name answered by a person that is still held back
by another name is in neither, so it is never asked twice.

`POST /api/imports/[runId]/assisted-weight` takes `{ sourceName, answer }` with
`answer` one of `help` or `omit`, and answers the refreshed run like the
mapping endpoint. It takes the same locks in the same order (the run, then the
owner's records) and serialises against answers to names, repeats and a discard
the same way. A repeat of the answer already given writes nothing more and
returns the run; a different answer to a name already answered is `409
answered_differently`, because its earlier workouts are written and reading half a file one
way and half another would be worse than refusing; a name that is not waiting
on a weight is `400 unknown_name`; a foreign, missing or non-UUID run is `404`,
and a run that did not finish is `409 run_failed`.

Rows imported before this question existed are not repaired by it. Migration
`0034` moved assisted-exercise weights out of `load_kg` for the rows that existed
when it ran, which covered imported rows too, but a Strong import run after
that migration, onto an assisted exercise, wrote the weights as loads again, and
`scripts/repair-assisted-records.sql` only writes the least-assistance records
for sets already holding `assisted_load_kg`: it never moves a load.

### Answering with a new exercise

"Create new" is the library's own custom-exercise form
(`/library/new`): one path by which an exercise a person authored comes into
being. The API also accepts the decision directly with a
`createNew: { name, modality, muscleSlugs, equipmentSlugs }`, validated against
the real taxonomy before anything is written — a mistyped muscle is refused
rather than producing an exercise that belongs to no region and never appears in
the body map or the volume split.

An exercise created this way carries no movement pattern, because the form does
not ask for one. It is library-complete and plannable, but the structured rung
and the template's pattern buckets will not see it until a pattern is added.

**The way back.** The screen's link is
`/library/new?importRun=<run id>&sourceName=<the file's name for it>` — a typed
return context, never a return URL. The page reads each field exactly once,
the run as a UUID and the name as non-blank and at most 200 characters (the
mapping decision's own bound), and hands them to the form only after
`findOwnedRun` confirms the run is the reader's workout import. A foreign,
missing or malformed run leaves the form exactly as plain `/library/new`, and
any other parameter (`returnTo`, `next`, …) is never read.

With a context the name starts as the file spelled it, back and "Cancel" lead
to `/history/import?run=<id>`, and creating the exercise replaces the form
with `/history/import?run=<id>&sourceName=<name>&created=<exercise id>`. Every
one of those addresses is assembled in `src/lib/imports/client.ts` from the
validated fields, so no link can send the form's way out anywhere but this
app's import screen. Creating the exercise answers nothing: the import page
looks the exercise up and the screen offers it, as "Just created", on the row
of the name it was made for. The offer needs the exercise to be active and the
address to still carry that `created=`: the same run opened again from the list
offers nothing. The mapping is written only when the person picks it, exactly
as for a suggestion, and a second press before the screen catches up sends
nothing more.

## What an imported workout is

An ordinary `workout_sessions` row. `cycle_id` and `workout_day_id` are null,
`import_run_id` names the run, `status` is `completed`, and
`day_name_snapshot` is the file's workout name. Everything downstream — history,
records, the heatmap, the muscle balance — reads it through the same tables as a
workout logged in the gym, which is why none of them has an import branch. The
only thing that asks "was this imported?" is the chip that says so.

Every set is written `completed = true`: the file records what was done, and a
set that was not done is not in it. That is also what makes the sets visible to
the records refresh, which runs over each batch's sessions **inside that
batch's transaction** and counts completed working sets only — so an imported
personal best is a personal best from the moment its batch commits.

## How an upload is written

The upload is a run row, then batches, then a close — each its own transaction
(`startWorkoutImport`):

1. **The run.** A short transaction inserts the `import_runs` row with status
   `running`. A file this person already sent is refused first
   (`already_imported`), except when the earlier run is `failed`.
2. **Batches.** Whole workouts are grouped until a group holds about
   `IMPORT_BATCH_SETS` (1,000) sets; a workout is never split, so one very
   large workout is a batch of its own. Each batch locks its run, then the
   owner's records lock, writes its sessions, records and records refresh, and
   adds what it wrote to `rows_created` / `rows_skipped` on the run row, so a
   run that is still being written says how far it has got. The lock is held for
   one batch at a time and not for the length of the file: a workout finish of
   the same person waits for at most one batch.
3. **The close.** One transaction records the rows that produced no set, reads
   the counts back from the records, checks they balance against `rows_seen`,
   and marks the run `completed`.

A failure between batches is rolled back by deleting the run, which takes the
sessions it already committed with it (`abandonRun`), so a failed upload leaves
no half-imported fortnight and the file can be sent again. If that rollback fails
too, the run is marked `failed`: it keeps the sessions it wrote, a second upload
of the file skips those as repeats and writes the rest, and the run can be
discarded like any other. A process killed mid-upload leaves a run that cannot
mark itself. Each committed batch stamps `progressAt` in the run's `report`, and
a run `running` with no batch for `IMPORT_RUN_STALE_MS` (5 minutes, measured from
the last stamp or else the start) is taken to have died and is marked `failed` by
that person's next upload, so a deploy that stops the app mid-import blocks the
file for minutes and not for the length of the whole import.

While a run is `running` and fresh, answering one of its names and discarding it
are refused (`not_found` and `409 changed`), because either would change the
sessions out from under the writer. A `failed` run, or a `running` one that has
gone quiet, holds records only for the batches that committed, so its rows can
never add up: answering one of its names is refused as `409 run_failed`, and the
pending-names list leaves such runs out. Discarding it is what remains.

A file of 2,000 rows or more has its tables analysed (`ANALYZE` of the import
runs, records, sessions, logs, estimates and records tables) once its run closes,
outside the batch transactions. Autovacuum does the same about a minute later,
but the first answer or discard can arrive inside that minute, and a plan chosen
from the rows an earlier file deleted can outlast the statement timeout. A
refused `ANALYZE` is logged and ignored: the upload has already succeeded. The upload request itself is still
synchronous: it returns when the run closes. Within a batch, the writes that grow
with the file — the import records, one exercise's sets in one workout, and that
workout's estimates — go in batches sized from the table's column count to stay
under Postgres' 65,535 bind parameters (`src/server/db/bind-batches.ts`), in
file order.

## Discarding a run

`DELETE /api/imports/[runId]` takes an optional JSON body,
`{ expected: { workouts, sets } }` — the same pair a discard confirmation
showed. Given, it is checked, under the same locks below, against what the
delete would actually remove (`writtenCounts`, reading the run's sessions the
same way `presentRun` does for `GET`): a mismatch means another tab answered a
name or discarded the run between the read and this request, so nothing is
deleted and the answer is `409 changed` instead. Omitted, the delete is
unconditional, exactly as before this check existed, so an older client
carries on working un-migrated. Another user's run is a 404 whatever the body
says — the precondition only ever applies to a run this delete could reach.

A discard deletes the run, its import records and every session it wrote, in
one transaction. An imported set that holds a personal record takes that record
with it (`personal_records.set_log_id` cascades), so the discard gives the title
back rather than leaving the category empty:

1. before the delete, it notes the (exercise, category) slots the run's sets
   hold;
2. it deletes the sessions, which takes their logs, sets, estimates and those
   records with them;
3. it fills each noted slot again from the person's remaining completed
   history of that exercise, with the same `recordCandidates` and `beats` a
   finish uses (`rebuildVacatedRecords` in `src/server/services/records.ts`).

The history is completed sessions only, and in them ticked working sets only:
a warm-up, an unticked set or a set of an abandoned workout is not a
performance. Workouts logged in the app and other imports count alike. Each set
is scored by the modality its log snapshotted, so a later correction to the
exercise does not reinterpret it. A native 100 kg best beaten by an imported
150 kg is therefore the best again after the discard, a later 90 kg is not, and
an exercise with nothing eligible left has no record at all.

A tie goes to the earliest set, in achieved-at order and then by set id, and
the rebuilt row names that set and the instant it was done, not the time of
the discard. Only the slots the run held are written: every other record keeps
its row, and every surviving estimate is untouched. The rebuild reads only the
exercises of those slots, a lookup the `exercise_logs (exercise_id, session_id)`
index serves, never the person's whole history. If anything in it fails, the
whole discard rolls back.

The run's sessions are named by the run, never as a list of their ids, so the
capture and the delete are one statement each whatever the run's size. A cycle
review computed after a discard can count a rebuilt record inside its window,
because the review counts records by `achieved_at`
(`countRecordsInWindow` in `src/server/repositories/reviews.ts`) and a rebuilt
record carries the date its older set was done.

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

| Refusal                                                | When                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `unsupported_type`                                     | not a CSV by content type or `.csv` name, decided from the part headers         |
| `too_large`                                            | over 5 MB, counted as the upload streams; the rest is never read                |
| `unknown_format`                                       | no importer claims the header                                                   |
| `empty`                                                | a header and no data rows                                                       |
| `too_many_rows`                                        | over 100,000 data rows                                                          |
| `already_imported`                                     | this user has uploaded this exact file before                                   |
| `not_found`                                            | the run is not this user's, does not exist, or its id is not a UUID             |
| `unknown_exercise` / `slug_taken` / `unknown_taxonomy` | a mapping decision that cannot be applied                                       |
| `changed`                                              | a discard's `expected` counts no longer match what the delete would remove      |
| `unknown_name` / `answered_differently`                | a weight answer for a name that is not asked, or one already answered otherwise |

The upload form carries only `file` and `unit` (at most 16 bytes), each at most
once; anything else is a 400 before the file is read further. A refusal made
mid-upload closes the connection, so a client still sending may see a reset
rather than the answer (ARCHITECTURE.md "Auth").

## Finding an import again

`GET /api/imports/workouts?filter=pending|recent&cursor=…` lists the signed-in
owner's workout-history runs, newest first, twenty to a page, as
`{ runs, nextCursor }`. It is how a run left waiting on a name is found and
resumed after the screen that started it is gone — import recovery, not a way
of paging through workout history.

- **`pending`** is every run with at least one record still `pending_mapping`,
  whatever the run's `status`. An upload marks its run `completed` as soon as
  it commits, so a run that is still waiting is usually a completed one.
  **`recent`** is every run.
- **A summary** is the run's id, file name, `startedAt`, status, the five
  `counts` fields (`rowsSeen`, `imported`, `pending`, `skipped`, `failed`), and how many workouts and sets it has written. Never the file's rows,
  its notes, or the names it waits on; the run's own endpoint
  (`GET /api/imports/[runId]`) stays the one full answer, and is where resuming
  starts.
- **The order** is `started_at DESC, id DESC`, paged by keyset, so a newer
  upload never shifts an older waiting run off the end and a page boundary
  inside a tie of equal start times neither repeats nor skips one.
- **The cursor** is opaque: `base64url(json).base64url(hmac)`, the JSON holding
  the filter, the last run's `started_at` at microsecond precision and its id,
  the HMAC keyed with `AUTH_SECRET` over the owner's id and the body. A cursor
  that is malformed, edited, minted for another account or carried to the other
  filter is a 400 before anything reaches SQL. Rotating `AUTH_SECRET` retires
  every outstanding cursor, and the list starts again from its first page.
- **Filter and cursor** are each accepted once; a missing or repeated filter, or
  a repeated cursor, is a 400.

The guard is `requireApiUser`, so the expected-owner header refuses a request
built for a different account with a 403, as everywhere else. A run id that is
not a UUID, a run that does not exist and another user's run all get the same
404 from the run's own endpoints, so the answer never confirms that an id
exists.

No index was added for this: the list reads one person's runs through
`import_runs (user_id)`, and the pending test is an `EXISTS` on
`workout_import_records (import_run_id, status)`.

### The screen

`/history/import?run=<id>` is a run's one durable address. The page parses the
awaited `searchParams` on the server and reads the run with the owner in the
query (`readWorkoutImport`), so a reload or a shared link opens on it; a
foreign, missing or non-UUID id is one "That import is not here" state that
shows no file name and no count, with a way back to the list. The client reads
the same parameter from the address bar with the same reader, so the two sides
cannot disagree about which run an address names.

- **The server's copy** is used only for the id it was read for, and is dated
  with when it was read (`loadedAt`, passed as `initialDataUpdatedAt`). Moving
  to another run in place never borrows it, and a copy older than the cache
  would keep is shown while it is read again rather than as fresh.
- **An upper-case id** opens the run, and the address bar is replaced with the
  lower-case form every link and cache key uses.
- **An upload** primes the run's cache entry with the upload's own answer and
  pushes its address, so the run opens without a second read.
- **With no run selected** the screen lists "Waiting for an answer" (`pending`,
  hidden when empty) and "Recent imports" (`recent`), each an infinite query
  under `importKeys.list(filter)` whose "Show more" passes `nextCursor` back.
  A 400 on a cursored page starts that list again from page one.
- **A weight to read** has its own section, "How is the weight read?", under
  the names to match and listed from the run's `pendingAssisted`. Each question
  is a group named by its exercise's title, shows one of its weights as an
  example in the unit that row was read in, and has two buttons: "The number is
  the assistance" and "Leave the weight out". It sends the answer through the same
  mutation key as a name answer, so the discard confirmation waits on it, and a
  saved answer replaces the cached run without a second read. A `409
answered_differently` or a `400 unknown_name` means another tab got there
  first: the row shows the server's sentence ("That weight was already answered
  another way. Reading this import again.") and the run is read again. The
  summary and the lists count rows held on a name or a weight alike as "waiting
  for an answer".
- **Moving between the list and a run** writes a history entry with
  `history.pushState`, which the App Router folds into `useSearchParams`; it is
  a cache read, not a server navigation, so back and forward keep the
  selection. A modified click still opens the address as a link. After a move
  in place, never on the first load, the new view's heading takes focus: the
  link that was pressed has left the page.
- **A run discarded elsewhere** is found out the next time the screen reads or
  answers it: a 404 caches the run as "not here" (`importKeys.run(id)` holds
  `null`) and the screen says so.
- **Discarding asks first.** "Discard this import" opens a centred confirmation
  from the shared sheet store and sends nothing. It names the file and the
  workouts and sets the run has written — `sessions` and their `setCount`, what
  the delete removes, never `rowsSeen` — says the discard cannot be undone,
  that records they set go back to the next best, and that remembered exercise
  mappings remain. Focus lands on Cancel; Cancel, Escape and the backdrop close
  it without a request, and both buttons are described by the counts and the
  warning. The run id is taken when it opens, so a move to another run
  meanwhile cannot change what it deletes. It reads the run's own cache entry,
  so an answer saved while it is open updates the counts, and the confirm
  button is disabled, with a status line saying why, while an answer of that
  run is still saving (the mapping mutations share a key) or the run is being
  read again ("Checking this import…", which lasts through the read's retries
  of a 5xx). A ref guards against a second request from a double press, and
  the confirmation is locked while the `DELETE` is in flight.
- **A discard never waits for a connection.** The `DELETE` mutation uses
  `networkMode: "always"`, so it is sent even when the device reports no
  network and fails at once rather than pausing. A paused request would keep
  the confirmation locked and then delete on reconnect with nobody asking.
  It sends the `expected` workouts-and-sets pair the confirmation is showing at
  the moment it is pressed. A refusal keeps the run, unlocks the confirmation,
  shows the reason in a `role="alert"` line and puts focus back on the confirm
  button to try again; nothing is sent later on its own. A 404 is treated as
  already gone. A `409 changed` — another tab answered a name or discarded the
  run since this sheet read it — reads the run again to show the counts it now
  holds and says, regardless of the server's own wording, "This import changed
  since you opened it. Check the numbers and confirm again."; pressing confirm
  again sends the refreshed pair. Every other reason is the server's own
  message when it sent one. A request that got no answer reads "Discarding an
  import needs a connection. Reconnect and try again." while the device is
  offline and "Could not reach CycleFit. Check your connection and try again."
  otherwise; a 5xx with no message of the server's (a proxy's error page) reads
  "Could not reach CycleFit. Try again in a moment.", and any other status
  without one reads "Could not discard that import. Try again in a moment."
  The browser's "Failed to fetch" and a bare status are never shown, and
  neither is mistaken for `changed`: that copy only replaces the server's when
  the reason code itself says so.
- **After a discard** the run's cache entry becomes `null`, with any read of
  it still in flight cancelled first so an answer from before the delete
  cannot put the run back (a saved name answer cancels such a read the same
  way). The lists, every `statsKeys` answer and the workout snapshots
  (`workoutKeys.snapshots()`, for "last time") are invalidated, and
  `router.refresh()` drops the server-rendered history from the router's
  cache. The offline queue is not touched. The address is replaced with the
  list's only while it still names that run, so back does not return to it.

## Concurrency

Every mutation of an existing run — answering a name, answering how an
assisted weight is read, discarding the run — opens its transaction by locking the owned run row `FOR UPDATE`, with the owner
and kind in the locking read, and reads the waiting records only once it holds
the lock. Two mutations of one run are therefore serialised, and the second
sees what the first committed:

- **The same answer twice**, in sequence or at once, writes each waiting
  workout once. The second finds the records already `imported`.
- **Two different answers at once** for one workout that needs both: the
  second finds the first's remembered name and writes the workout whole. A name
  and a weight answer are two such answers, in either order.
- **Two different readings of one weight** (help against omit, from two tabs):
  the first is stored under the run lock and the second is refused as
  `answered_differently`, since the workouts it released are already written.
- **An answer against a discard.** Whichever reaches the run first wins
  outright. If the answer does, it completes, and the discard then deletes
  every session it wrote along with the rest. If the discard does, the answer
  finds no run and is a 404 with nothing of it applied, the remembered name
  included. A session never outlives its run unattributed, and the counts
  identity holds on every committed state.

The answer a mapping returns is read inside its own transaction, so it is the
state that mapping committed rather than whatever happened next.

**Lock order.** Within a transaction that mutates a run, in the order the code
takes them:

1. the `import_runs` row, first and only once. An upload's run row is its own
   insert, which nothing else can be waiting on;
2. the owner's records lock, a transaction-scoped advisory lock on the key
   pair `8471025` and `hashtext(user_id)`, held until commit or rollback
   (`lockOwnerRecords` in `src/server/services/records.ts`);
3. an answer's remembered name (`exercise_name_mappings`);
4. the sessions it writes or deletes (`workout_sessions`), with their
   `exercise_logs` and `set_logs`;
5. `personal_records` and `estimated_1rms` — read `FOR UPDATE` and upserted by
   the one records refresh over every written session, or, for a discard,
   deleted by cascade with its sets and then rebuilt;
6. last, the run's `workout_import_records`. An answer marks them `imported`
   or `skipped_duplicate` only after every session and its records refresh are
   written; a discard reaches them through the `set null` of its session
   delete and the cascade of the run delete.

Nothing may lock an import run while already holding any of the later rows, and
nothing may take the records lock while holding a record row. A workout finish
takes its own session row, then the records lock (the refresh takes it before
it reads a record), then the records; the backfill takes the records lock
first. Neither ever takes a run lock, and nothing that holds the records lock
waits for a workout still being logged: an import only inserts new sessions and
deletes its own completed ones.

Every transaction that writes a person's records therefore queues on that one
lock before it touches a record row, and the lock is what orders two runs of
one person, and a run against a finish. The cycles the per-run order left open
are closed:

- two import writes on different runs of one person — two answers, an answer
  and an upload, two uploads, or an import write and the discard of another
  run;
- a workout finish against an import discard, where the finish's refresh and
  the discard's cascade used to lock the same person's records in opposite
  orders.

Before the lock, these reproduced as Postgres `40P01` in 50 of 50 pairs of
answers, 8 of 10 answer-and-upload pairs, 9 of 10 pairs of uploads and up to 5
of 50 finish-and-discard pairs (10 of 10 with the finish held between two record
rows); with it, none did. `tests/integration/records-rebuild.test.ts` holds
the lock from another connection and proves each of these writes queues on it.
Without the run lock, an answer and a discard of the same run deadlocked on the
run row and the records, each taken first by one of them; the run lock still
serialises those two.

The cost is that one person's record writes run one at a time: a finish waits
for the whole of an answer or discard of the same person that is already
writing, and for one batch of an upload. `MAX_IMPORT_ROWS` does not keep that wait short; it lasts as
long as the other transaction, up to the pool's `DB_STATEMENT_TIMEOUT_MS`
(30 s by default). A lock wait counts as statement time, so a finish still
queued at that ceiling is cancelled with `57014` and fails; the sync engine
keeps the operation queued and retries it, and the retry is idempotent.
Measured on a development machine:

- a discard of a 6,500-set run, by a person with 98,700 sets in all, takes
  about half a second. It took 44 s before the import records were indexed
  on `set_log_id`, with 91,000 of them in the table: every deleted set
  scanned all of them;
- into a database holding no other history, an upload of 100,000 rows in 8
  workouts takes about 13 s, and one of 100,000 rows in 5,000 workouts of 20
  sets about 42 s (84 s when the whole upload was one transaction). A finish
  started behind the single-transaction upload waited that long; probing the
  owner's records lock every 100 ms during the batched uploads, the longest wait
  was 1.3 s for the 8-workout file (one 12,500-set workout is one batch) and
  1.6 s for the 5,000-workout file;

Each batch writes its workouts first and then refreshes records once over all
of them, in the order they were written (`refreshRecordsForSessions`):
one read of the new sets, one comparison against the stored bests, and one
write per record slot. It leaves the rows a refresh after each workout would,
ties included. An answered name does the same for the workouts it releases,
and marks their import records in one statement per bind-limited batch.
Refreshing after each workout re-read the sets every time and took 3 minutes
for the 5,000-workout upload. What remains grows faster than the number of
workouts only on statistics taken while the tables were nearly empty: each
workout's exercise logs and sets are inserted one workout at a time, and on
those statistics every insert gets slower as the upload grows — the set
inserts took 44 of the 84 s. With a comparable history analysed in, the same
upload takes about 20 s, and 20,000 rows in 1,000 workouts about 4 s (7.9 s
without). Two people only wait on each other through a collision of the 32-bit
hash. The duplicate check of an upload also reads after the lock, so two
overlapping uploads at once import each workout once.

An answer that creates a new exercise creates it through the custom-exercise
writer, which commits on its own before the run is locked. Ownership is checked
first, so a foreign or missing run never creates one; a discard that lands in
the gap between that check and the lock leaves the new exercise in the
person's library, where it belongs to them either way.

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

| Concern                           | File                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------- |
| CSV grammar                       | `src/server/imports/csv.ts`                                                   |
| Importer contract, counts helpers | `src/server/imports/workouts/contract.ts`                                     |
| The Strong reader                 | `src/server/imports/workouts/strong.ts`                                       |
| Detection                         | `src/server/imports/workouts/registry.ts`                                     |
| Staging, matching, transactions   | `src/server/services/workout-import.ts`                                       |
| SQL                               | `src/server/repositories/workout-imports.ts`                                  |
| Wire shapes, limits               | `src/lib/imports/contract.ts`                                                 |
| Client, screen addresses          | `src/lib/imports/client.ts`                                                   |
| Endpoints                         | `src/app/api/imports/**`                                                      |
| Screen                            | `src/features/history/import-screen.tsx`                                      |
| Screen and form pages             | `src/app/(app)/history/import/page.tsx`, `src/app/(app)/library/new/page.tsx` |
