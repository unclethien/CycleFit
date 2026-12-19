# Data Sources

Provenance registry: WHY each external dataset is trusted, what it's licensed
for, and WHERE its rows land. Table/column shapes are owned by
docs/DATA_MODEL.md (`exercise_sources`, `import_runs`,
`exercise_import_records`, `external_references`); column-by-column import
mechanics are owned by docs/EXERCISE_IMPORT.md. This doc does not repeat
either — it records the decision-relevant facts a mapping table can't
express: who made the data, what they allow, what's still unresolved.

**Rule:** every exercise row created from an external source carries
`exercises.source_id` (FK → `exercise_sources`) and
`exercises.external_source_id`, and an `import_runs` row records the run that
wrote it (docs/EXERCISE_IMPORT.md "Matching and identity"). No exercise data
enters the Knowledge Base without a traceable source.

## Source: openGym exercise catalogue

- **Repository**: [`DuarteSantos8/openGym`](https://github.com/DuarteSantos8/openGym),
  folder `catalogue/exercises/`, one JSON file per exercise.
- **Pinned commit**: `1160bc003c7f568482331a089dcba18e6a472036` (2026-12-13),
  `OPENGYM_PINNED_COMMIT` in `src/server/imports/opengym/bundle-schema.ts`.
- **Bundle**: `src/server/imports/opengym/data/exercises.json`, committed, so
  an import needs no network and a fresh clone imports the same catalog.
  `pnpm catalog:bundle` rebuilds it from the pinned commit and gives a
  byte-identical file. It keeps 4,389 of upstream's 5,632 entries: those whose
  equipment is common gym kit (machines, Smith, cardio machines, bands,
  kettlebell, the EZ and trap bars, plates, landmine, balls, ab wheel, ropes and
  body weight) and whose category is strength, calisthenics, isometric,
  plyometrics, cardio or olympic (owner decision, 2026-12-18). Only text fields
  are kept.
- **`exercise_sources` row**: `name = "openGym"`, `kind = 'dataset'`,
  `url` = the repository, `version` = the pinned commit, `license =
"AGPL-3.0"`, `attribution = "openGym"`. The importer upserts it.
- **`external_source_id` convention**: upstream's own id (`"0001"`, `"4108"`),
  mirrored in `external_references`. It is the importer's only match key;
  nothing is matched by name or slug across sources.
- **Per-row licence**: an entry upstream marks `"textSource": "exercisedb"`
  carries `license = "MIT (ExerciseDB v1 names, muscles and instructions);
AGPL-3.0 (description)"` and `attribution = "openGym; ExerciseDB (MIT)"`.
  Every other row carries `AGPL-3.0` and `openGym`.

### Licence

openGym's own text is AGPL-3.0, the licence CycleFit already carries because
its progression code derives from openGym. The 1,322-entry core whose names,
muscles and instructions came from ExerciseDB v1 (via
`hasaneyldrm/exercises-dataset`) is MIT; openGym wrote their descriptions,
which are AGPL. Both fit an AGPL repository that is public. `NOTICE.md`
"Catalog data (openGym catalogue)" carries the attribution and the MIT text.

**Redistribution constraint**: none beyond the AGPL and the MIT notice. The
catalog rows, a database dump of them and the bundle may be shared on those
terms.

### Media: none from this source

openGym's stills and animations (`catalogue/media/`) are licensed by Gym visual
to openGym alone. The bundle script never fetches or reads that folder, and no
CycleFit row points at it. Exercise pictures still come only from
`hasaneyldrm/exercises-dataset` through `pnpm media:fetch` (below).

No source supplies a video link any more. An exercise's preview and library page
offer a "Watch on YouTube" search for its name, built at render time and never
stored.

## Former source: Functional Fitness Exercise Database (v2.9)

The catalog came from this workbook until the openGym import replaced it. The
workbook importer, its `xlsx` dependency and the workbook itself have been
removed. What remains is the data an instance imported from it.

- **`exercise_sources` row**: `name = "Functional Fitness Exercise Database"`,
  `version = "2.9"`, `kind = 'dataset'`. The openGym importer reads it to find
  the workbook's rows and never writes it.
- **Author**: "Strength to Overcome", Jensen Van Diepen, Certified Personal
  Trainer (strengthtoovercome.com), from the workbook's own "Contact
  Information" sheet.

### Licence

The workbook's "Contact Information" sheet states, verbatim:

> "_this data is intended for personal use, please contact for commercial
> inquiries regarding a potential collaboration._"
>
> "©️ Strength to Overcome, 2025. All rights reserved."

This is not a redistribution or open-data licence. CycleFit never asked the
author for more, so:

- Do not redistribute the workbook, an export of its exercise metadata, or a
  dump of rows whose text came from it outside a personal CycleFit instance.
- The rows it left behind keep the per-row `license` and `attribution` the
  workbook import wrote.

### Rows it left behind

The openGym import does not delete workbook rows, because plans, logs, records
and preferences point at them by id. On an instance that held them, each ends
up as one of three kinds (docs/EXERCISE_IMPORT.md "Workbook rows"):

- **Adopted**: rewritten from one reviewed openGym entry. It keeps its id, slug
  and `active` flag; every catalog field, join and reference now comes from
  openGym, and its workbook name survives only as an alias. Its text is
  openGym's.
- **Legacy**: kept active and unchanged, because a live plan, a preference, a
  restriction or a remembered import name points at it and no openGym entry is
  a safe replacement. Its text is still the workbook's.
- **Retired**: set `active = false` by `--retire-workbook`. Past workouts still
  open it by id; nothing new can pick it.

`--retire-workbook` also deletes every `external_demo_url` media row of the
workbook source: the YouTube demonstration and explanation links it carried
were links to third-party videos, never downloaded or rehosted, and they are
not kept.

### Removed from the repository and its history

The workbook was committed at the repository root while the repository was
private, in a commit that every later commit carried. When the repository was
made public under AGPL-3.0, the file became publicly reachable, which the
licence above does not allow.

On 2026-12-18 (America/Chicago) the file was purged from every branch and
commit with `git filter-repo`, and the rewritten branches were force-pushed.
`main` moved from `93d45ccd` to `9c629ea3`; a fresh clone holds no commit or
object with the file. **Every commit SHA quoted from before 2026-12-18**, in
these docs, in decision records or in plans, **refers to the old history** and
does not resolve in the current one. GitHub keeps pull-request refs and cached
commit views that a push cannot rewrite; dropping them is a request to GitHub
Support.

The `*.xlsx` entries in `.gitignore` and `.dockerignore` stay, so no workbook
can be committed or baked into an image by reflex.

## Source: hasaneyldrm/exercises-dataset (exercise media)

- **Repository**:
  [`hasaneyldrm/exercises-dataset`](https://github.com/hasaneyldrm/exercises-dataset),
  the same source openGym uses.
- **Pinned commit**: `7455efae41b330c265e7cd4b78dfa848e7ce5ebd` (2026-07-16).
  Every fetched file and every `exercise_sources.version` carries this sha, so
  a file on disk can always be traced back to the bytes it came from.
- **Shape**: one `data/exercises.json` array of 1,324 records. Each record has
  `id`, `name`, `category`, `body_part`, `equipment`, `muscle_group`,
  `secondary_muscles`, `target`, `media_id`, `image` (a repo-relative
  `images/<id>-<media_id>.jpg`), `gif_url` (`videos/<id>-<media_id>.gif`),
  `attribution`, `created_at` and multilingual `instructions`.
- **What CycleFit takes**: the media only. The dataset's names and taxonomy are
  a second vocabulary for exercises the Knowledge Base already has, and
  importing them would give the catalog two disagreeing descriptions of the
  same movement. The names are read to MATCH against the catalog and are then
  discarded.
- **`external_source_id` convention**: not used. Media rows hang off the
  matched `exercises.id`; the dataset's own `id` is recorded nowhere, because a
  media row is not an exercise row and nothing needs to resolve back to it.

### Two licences in one repository

The split is the whole reason this section exists.

| What                                               | Licence                                                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Code, tooling, dataset structure, instruction text | MIT (`LICENSE`), Copyright (c) 2026 Hasan Emir Yıldırım                                                                             |
| Everything under `images/` and `videos/`           | © Gym visual, redistributed there with the rights holder's written permission at 180×180 — **not** MIT, not CycleFit's to relicense |

The dataset's own `LICENSE` says it plainly: "Cloning this repository does not
grant you any license to the media; obtain your own from Gym visual." Reuse is
governed by
[Gym visual's Terms & Conditions](https://gymvisual.com/content/3-terms-and-conditions-of-use).

### What CycleFit does, and does not do

openGym never ships the media: `scripts/fetch-media.sh` downloads it onto the
self-hoster's machine on first run. CycleFit copies that posture exactly and
adds nothing to it.

- The operator runs `pnpm media:fetch` once, which downloads the matched files
  into `MEDIA_STORAGE_PATH/exercises/<exercise-id>/`. Nobody else's machine is
  involved.
- No media file is committed to this repository, baked into a container image,
  or pushed to a registry. `.gitignore` and the Dockerfile both exclude the
  media volume; the volume is a bind mount, not an image layer.
- Every rendered animation and still carries **© Gym visual —
  <https://gymvisual.com/>**, stored per row in `exercise_media.attribution`
  and shown in the exercise detail route's media section. The
  `exercise_media.license` column carries the same terms URL.
- Files stay at the 180×180 the permission covers. Nothing is re-encoded,
  upscaled, or cropped.
- **Redistribution constraint: personal use.** The media, unlike the openGym
  catalog text above, is not open. Anyone redistributing a CycleFit instance with media inside
  it — a public demo, a published image, a shared volume — must license the
  media from Gym visual first. Stripping the media volume is the other way out.

**Signal that this position has broken:** any plan to publish this repository
with media in it, host a public demo, or push an image containing
`MEDIA_STORAGE_PATH` contents. Response: strip the media from that artefact, or
license it from Gym visual before shipping.

## Future source: wger

Referenced in docs/PRODUCT_SPEC.md §4 and §26 as a possible future exercise
Knowledge Base import source and lower-priority workout-history importer
(`WorkoutImporter`, `import_runs.kind = 'wger'` for the history path). AGPL,
so its code could in principle be copied with an origin header the way
openGym's progression code is (PRODUCT_SPEC §4), but nothing from wger is copied today; the
_data_ license question (exercise names/descriptions
under wger's own data license) is separate and unresolved — do not import
wger's exercise data until that's checked. No `exercise_sources` row exists
for wger yet; this entry exists so the boundary is written down before anyone
starts an importer.

## Registering a new source

When adding any future exercise data source (wger, a second dataset, etc.),
record here — not just in code — before the first import:

| Field                           | Fill in                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source name                     | Human-readable name for `exercise_sources.name`                                                                                                                                                                                                                                                                          |
| `exercise_sources.kind`         | `dataset` (bulk external dataset, e.g. openGym, wger) / `inspiration` (Inspiration Inbox approvals, one row per approved entry) / `user` (user-created exercises, no external origin) / `importer` (created incidentally by a non-KB importer, e.g. an unrecognized exercise met during a `WorkoutImporter` run per §26) |
| License                         | Exact terms, quoted if available; mark `UNKNOWN` explicitly if unverified — never assume permissive                                                                                                                                                                                                                      |
| Attribution requirement         | What must be shown/stored per row                                                                                                                                                                                                                                                                                        |
| `external_source_id` convention | How a source row's stable ID is derived (native ID if the source has one; e.g. openGym's upstream id; otherwise document the fallback)                                                                                                                                                                                   |
| Redistribution constraint       | Personal-use-only / open / unknown — state the practical limit on what CycleFit can do with the data                                                                                                                                                                                                                     |

User-created exercises (`kind='user'`) and Inspiration-approved exercises
(`kind='inspiration'`, docs/PRODUCT_SPEC.md §19) don't need a license entry
here — they're first-party, licensed under whatever terms the CycleFit instance
owner already has over their own data. All hand-created exercises share one
global `kind='user'` source row; the creating account is recorded separately by
`exercises.created_by`.

An approved inspiration gets a `kind='inspiration'` row of its own instead: one
per entry, not per exercise, because the clip is the source and two exercises
spotted in the same clip came from the same place. `name` is the title the user
typed, or the link's host, `url` is the link where there was one, and
`attribution` reads "Approved from the inspiration inbox" — which is what the
exercise detail screen shows. The row is matched on the URL, or on the name for
an upload, so a second candidate from the same entry reuses it. Nothing is
downloaded from the platform: only the file the user themselves supplied is
stored (docs/INSPIRATION_PIPELINE.md).
