# Workout history export

How a person takes their training history out of CycleFit: one CSV file, one
row per set they performed. The reverse direction, reading another app's file
in, is `WORKOUT_IMPORT.md`.

## Where it is

Settings, the **Your data** section: **Download workout history**. It needs a
connection, because the history is on the server and the service worker never
caches the API. Offline, the row is disabled and says "Downloading your history
needs a connection."

The row fetches `GET /api/settings/export/workouts` and hands the browser the
finished file through a `download` link. It does not open the route as a page:
in a Home Screen app there is no Back button, so an error answered to a plain
link would leave the person stranded on a page of JSON. Fetched, a refusal is a
sentence under the row and the screen stays where it was.

On an iPhone the file goes where Safari's download setting puts it, normally
the Downloads folder in Files, after Safari's own download prompt or preview.
Safari gained downloads in iOS 13; an older iPhone cannot save the file.

## What the file contains

UTF-8 with a byte-order mark (so Excel reads accented names correctly),
comma-separated, CRLF line endings, a header row first. The file is named
`cyclefit-workouts-YYYY-MM-DD.csv`, dated in the account's time zone.

One row per set performed in a **finished or abandoned** workout, oldest
workout first, then by exercise order, set number, and side (left before
right). Columns, in order:

| Column               | What it holds                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| `Date`               | The workout's start date, `YYYY-MM-DD`, in the zone it happened in                                    |
| `Start time`         | The workout's start, 24-hour `HH:MM`, in the same zone                                                |
| `Time zone`          | The zone those two were read in: the workout's own, or the account's for a workout that recorded none |
| `Workout`            | The planned day's name, or `Unplanned workout`                                                        |
| `Status`             | `Finished` or `Abandoned`                                                                             |
| `Exercise`           | The exercise's name as it was when the workout was logged                                             |
| `Set number`         | The set's number within the exercise                                                                  |
| `Side`               | `Both`, or `Left` / `Right` for one side of a unilateral set                                          |
| `Warm-up`            | `Yes` or `No`                                                                                         |
| `Load (kg)`          | The load, in kilograms, as stored                                                                     |
| `Entry unit`         | `kg` or `lb`, the unit the set was entered in; blank when the set did not record one                  |
| `Load (entry unit)`  | The load in that unit, as the logger shows it; blank when there is no entry unit                      |
| `Added load (kg)`    | Weight added to a bodyweight movement                                                                 |
| `Assistance (kg)`    | Assistance on an assisted movement                                                                    |
| `Bodyweight (kg)`    | The bodyweight the set was scored against                                                             |
| `Reps`               |                                                                                                       |
| `Duration (seconds)` | A timed or cardio set's duration                                                                      |
| `Distance (m)`       |                                                                                                       |
| `Speed (km/h)`       |                                                                                                       |
| `Incline (%)`        |                                                                                                       |
| `Effort`             | `Hard`, `Right` or `Easy`: the effort tap, or the same word read from an older RIR or RPE rating      |
| `RIR`                | The stored reps-in-reserve number, when the set has one                                               |
| `RPE`                | The stored RPE number, when the set has one                                                           |
| `Exercise note`      | The note on that exercise in that workout, repeated on each of its sets                               |
| `Workout note`       | The note on the workout, repeated on each of its sets                                                 |

An empty cell means the set did not record that measurement. There is no
per-set note: notes belong to an exercise in a workout and to the workout.

The column names are not Strong's, on purpose: the importer does not claim the
file if it is uploaded back, rather than reading half of it.

## What it leaves out

- Workouts still under way. They are not finished and their sets may change.
- Sets that were planned but never performed (`completed = false`).
- Plans and cycles, check-ins, bodyweight entries, records, Kai conversations,
  inspirations, and media.
- Account deletion. Downloading the history deletes nothing, and the export is
  not a step towards deleting the account.

## Formula guard

Exercise names and notes come from people, imported files and analysed clips,
so any of them could start like a spreadsheet formula. A text cell that starts
with `=`, `+`, `-`, `@`, a tab or a carriage return is written with a leading
apostrophe, which a spreadsheet shows as text and does not evaluate. Number
columns are written as plain numbers and never prefixed. The writer is
`formatCsvRow` in `src/server/imports/csv.ts`, beside the reader, and its tests
read every row back through `parseCsv`.

## Complete or refused

The route reads the whole history in one query (`listExportedSets` in
`src/server/repositories/session-history.ts`), builds the whole file in memory,
and only then answers. A failed read is a 500 with the usual JSON error, never
a file that stops part way, and the Settings row saves nothing unless the whole
CSV body arrived. The response is `Cache-Control: no-store`.

Only the signed-in user's sessions are read; nothing in the request names
whose history it is. Downloads are limited to three a minute per user.

## Where the code lives

| Concern               | File                                               |
| --------------------- | -------------------------------------------------- |
| CSV writer and reader | `src/server/imports/csv.ts`                        |
| The set-level read    | `src/server/repositories/session-history.ts`       |
| Columns and file      | `src/server/services/workout-export.ts`            |
| Endpoint              | `src/app/api/settings/export/workouts/route.ts`    |
| Settings row          | `src/features/settings/export-history-section.tsx` |
