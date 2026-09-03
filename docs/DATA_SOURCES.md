# Data Sources

Provenance registry: WHY each external dataset is trusted, what it's licensed
for, and WHERE its rows land. Table/column shapes are owned by
docs/DATA_MODEL.md (`exercise_sources`, `import_runs`,
`exercise_import_records`, `external_references`); column-by-column import
mechanics are owned by docs/EXERCISE_IMPORT.md. This doc does not repeat
either — it records the decision-relevant facts a mapping table can't
express: who made the data, what they allow, what's still unresolved.

**Rule:** every exercise row created from an external source carries
`exercises.source_id` (FK → `exercise_sources`) + `exercises.external_source_id`

- an `import_runs` row for the run that created it (see
  docs/EXERCISE_IMPORT.md "Idempotency"/"Dedupe strategy"). No exercise data
  enters the Knowledge Base without a traceable source.

## Source: Functional Fitness Exercise Database (v2.9)

- **File**: `Functional+Fitness+Exercise+Database+(version+2.9).xlsx`, repo
  root. Import source only — never the production datastore
  (docs/PRODUCT_SPEC.md §3).
- **`exercise_sources` row**: `name = "Functional Fitness Exercise Database"`,
  `version = "2.9"` (from filename), `kind = 'dataset'`.
- **Author**: "Strength to Overcome" — Jensen Van Diepen, Certified Personal
  Trainer (strengthtoovercome.com). Identified from the workbook's own
  "Contact Information" sheet, not a third party.
- **`file_hash`**: not recorded here (would go stale the moment the file
  changes). Authoritative value is `import_runs.file_hash`, computed and
  stored at each actual import run. To spot-check the current repo copy:
  `shasum -a 256 "Functional+Fitness+Exercise+Database+(version+2.9).xlsx"`.

### License — flagged, not resolved

The workbook's "Contact Information" sheet states, verbatim:

> "_this data is intended for personal use, please contact for commercial
> inquiries regarding a potential collaboration._"
>
> "©️ Strength to Overcome, 2025. All rights reserved."

This is **not** a redistribution or open-data license. Treat as:

- Personal/self-hosted use only (matches CycleFit's own self-hosted, single-
  user-per-instance model — no conflict for the app's actual use).
- **Do not** redistribute the raw workbook, a full derived export of its
  exercise metadata, or a bulk dump of the normalized `exercises` rows
  outside a personal CycleFit instance.
- Commercial use, publishing, or redistribution requires contacting the
  author (jensen@strengthtoovercome.com) first — CycleFit has not done this;
  no such permission is currently held.
- `exercises.license` / `exercises.attribution` per row should reflect this
  (e.g. `license = "personal use only — see docs/DATA_SOURCES.md"`,
  `attribution = "Strength to Overcome (strengthtoovercome.com)"`), not a
  fabricated open license string.

### The workbook is tracked in this repository

Stated plainly because the rest of this document reads as though it is not, and
because `.gitignore` contains a `*.xlsx` entry that suggests the same.

The workbook was committed to this **private** repository (`b91b45c`).
`.gitignore` does not apply to files already tracked, so that entry does not and
will not remove it. The file is also in git history permanently — deleting it in
a later commit would not change that.

This is accepted rather than accidental:

- The repository is private, so no redistribution has occurred. "Do not
  redistribute" above still governs, and making this repository public would
  breach it — treat that as a licensing decision, not a visibility toggle.
- `.dockerignore` still excludes the workbook, so it is not baked into images.
- Removing it from history means a rewrite and a force-push. Not worth it while
  the repository is private; revisit before any change in visibility, before
  adding a collaborator, and before publishing a mirror.

The `*.xlsx` gitignore entry stays: it keeps _further_ workbooks — a v3.0, a
licensed export — from being added by reflex. It is a guard for what has not
happened yet, not a claim about what already has.

**Unresolved**: whether CycleFit's use (self-hosted, single-tenant, non-
commercial) definitively satisfies "personal use" has not been confirmed with
the author. Flagged for the project owner to decide before any scenario
beyond "one person's self-hosted instance" (e.g. sharing the DB dump, multi-
tenant hosting, publishing derived content).

### Media license (separate from exercise metadata license)

`exercise_media` rows created from this source (`kind='external_demo_url'`,
per docs/EXERCISE_IMPORT.md) are **links to third-party YouTube videos**, not
content the workbook's author owns or that CycleFit owns. These are a
distinct license domain from the workbook's own metadata:

- Never download, re-encode, or rehost the video files. `exercise_media`
  stores `external_url` only — no `storage_path` for these rows.
  `MEDIA_STORAGE_PATH` (docs/ARCHITECTURE.md "Media") is for CycleFit-owned
  media (e.g. future user uploads, Inspiration Inbox captures), not this
  source's videos.
- Linking/embedding a public YouTube URL is within normal platform use;
  CycleFit makes no ownership claim over the linked video and attributes it
  to whatever channel the URL resolves to at render time, not to "Strength
  to Overcome."

## Future source: wger

Referenced in docs/PRODUCT_SPEC.md §4 and §26 as a possible future exercise
Knowledge Base import source and lower-priority workout-history importer
(`WorkoutImporter`, `import_runs.kind = 'wger'` for the history path). AGPL,
so its code could in principle be copied with an origin header the way
openGym's is (PRODUCT_SPEC §4), but nothing from wger is copied today; the
_data_ license question (exercise names/descriptions
under wger's own data license) is separate and unresolved — do not import
wger's exercise data until that's checked. No `exercise_sources` row exists
for wger yet; this entry exists so the boundary is written down before anyone
starts an importer.

## Registering a new source

When adding any future exercise data source (wger, a second dataset, etc.),
record here — not just in code — before the first import:

| Field                           | Fill in                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source name                     | Human-readable name for `exercise_sources.name`                                                                                                                                                                                                                                                        |
| `exercise_sources.kind`         | `dataset` (bulk external dataset, e.g. wger, this workbook) / `inspiration` (Inspiration Inbox approvals, M5) / `user` (user-created exercises, no external origin) / `importer` (created incidentally by a non-KB importer, e.g. an unrecognized exercise met during a `WorkoutImporter` run per §26) |
| License                         | Exact terms, quoted if available; mark `UNKNOWN` explicitly if unverified — never assume permissive                                                                                                                                                                                                    |
| Attribution requirement         | What must be shown/stored per row                                                                                                                                                                                                                                                                      |
| `external_source_id` convention | How a source row's stable ID is derived (native ID if the source has one; otherwise document the fallback, e.g. this workbook's normalized-name fallback in docs/EXERCISE_IMPORT.md)                                                                                                                   |
| Redistribution constraint       | Personal-use-only / open / unknown — state the practical limit on what CycleFit can do with the data                                                                                                                                                                                                   |

User-created exercises (`kind='user'`) and Inspiration-approved exercises
(`kind='inspiration'`, post-MVP per docs/PRODUCT_SPEC.md §19) don't need a
license entry here — they're first-party, licensed under whatever terms the
CycleFit instance owner already has over their own data. All hand-created
exercises share one global `kind='user'` source row; the creating account is
recorded separately by `exercises.created_by`.
