# Notices

CycleFit — Copyright (C) 2026 CycleFit contributors. Licensed under the
**GNU Affero General Public License v3.0 or later** (see [LICENSE](LICENSE)).

## Derived from openGym

CycleFit's progression module, and a few other files (the Stats heatmap grid
and muscle-region model, the icon paths, the body map, the sheet store, applying
the appearance, and four screens' markup), are derived from **openGym**,
Copyright (C) 2026 Duarte Santos, licensed under the GNU AGPL v3.0. CycleFit's
visual design is its own and copies nothing from openGym's.

- Source: `github.com/DuarteSantos8/openGym`
- Pinned commit for the derived code: `c42ba6b98e3776af5981f20c05ba392238799670`
  (2026-08-03). It was taken from `arvids-unavailable/openGym`, a mirror that
  has since gone, which is why the file headers name the mirror. GitHub still
  serves the commit by its hash from `DuarteSantos8/openGym`, though no branch
  there contains it (checked 2026-12-18).

Every file that contains copied or translated openGym code starts with a header
naming the openGym path and this commit, for example:

```ts
/**
 * Derived from openGym (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670)
 * frontend/src/components/Icon.jsx — GNU AGPL-3.0-or-later.
 * Copyright (C) 2026 Duarte Santos; modifications Copyright (C) 2026 CycleFit.
 */
```

The unit test `tests/unit/derived-file-headers.test.ts` enforces that
convention and pins the list of derived files; why each one is still derived is
in [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) §7. CycleFit is not a fork of
openGym: it keeps its own server, data model, offline sync and AI layers.

## Body diagram geometry (MuscleMap)

The muscle outlines used by the body map are derived, via openGym's
`frontend/src/lib/body-paths.js`, from
[**MuscleMap**](https://github.com/melihcolpan/MuscleMap) by Melih Colpan,
used under the **MIT License**, reproduced below. MuscleMap ships its path data
as Swift source; openGym converted the paths to a JSON module and dropped the
sub-group shapes. Nothing else about the artwork was changed.

```
MIT License

Copyright (c) 2026 Melih Colpan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Typeface (Mona Sans)

The interface is set in [**Mona Sans**](https://github.com/github/mona-sans),
Copyright 2023 The Mona Sans Project Authors, licensed under the
**SIL Open Font License, Version 1.1**
([full text](https://openfontlicense.org/open-font-license-official-text/)).
It is fetched from Google Fonts at build time by `next/font` and served from
the app's own origin; the font files keep their embedded copyright and licence
metadata. The font is not modified and is not sold on its own.

## Exercise media (© Gym visual)

The exercise animations and stills CycleFit displays come from
[**hasaneyldrm/exercises-dataset**](https://github.com/hasaneyldrm/exercises-dataset),
pinned at commit `7455efae41b330c265e7cd4b78dfa848e7ce5ebd`, the same source
openGym uses.

That repository carries two licences. Its code, tooling, dataset structure and
instruction text are **MIT**, Copyright (c) 2026 Hasan Emir Yıldırım. Its
media — everything under `images/` and `videos/` — is **not**: it is the
property of **Gym visual**, redistributed there with the rights holder's
written permission at 180×180, and governed by
[Gym visual's Terms & Conditions](https://gymvisual.com/content/3-terms-and-conditions-of-use).
Its own `LICENSE` says so directly: cloning the repository grants no licence to
the media.

**No media file is in this repository, in any container image, or in any
registry push.** The operator downloads the matched files onto their own
machine with `pnpm media:fetch`, into the media volume, for personal use. The
app displays every one of them with the required attribution:

> © Gym visual — https://gymvisual.com/

stored per row in `exercise_media.attribution`. If you redistribute a CycleFit
instance with the media inside it, license the media from Gym visual first —
this project's AGPL licence does not and cannot cover it. The full provenance
position is in [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## Exercise Knowledge Base

The exercise catalog is imported from the openGym catalogue bundle described in
the next section. An instance that ran the earlier workbook import still holds
some of its rows: rows rewritten from an openGym entry, which keep only their id,
slug and old name as an alias; legacy rows a live plan still uses; and inactive
rows that past workouts point at. That workbook is personal-use licensed and is
not in this repository or its history. See
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## Catalog data (openGym catalogue)

The exercise catalog bundle in
`src/server/imports/opengym/data/exercises.json` is a filtered copy of the
**openGym** exercise catalogue (`catalogue/exercises/`), Copyright (C) 2026
Duarte Santos and the openGym contributors.

- Source: `github.com/DuarteSantos8/openGym`
- Pinned commit: `1160bc003c7f568482331a089dcba18e6a472036` (2026-12-13)
- Licence: **GNU AGPL v3.0**, like the rest of openGym's own work. Only the
  entries whose equipment and category CycleFit uses are kept, and only their
  text fields: names, body part, equipment, muscles, category, flags,
  descriptions and instructions. `pnpm catalog:bundle` rebuilds the file from
  the pinned commit.

Entries marked `"textSource": "exercisedb"` keep names, muscles and
instructions that originate from [**ExerciseDB v1**](https://exercisedb.dev/) by
AscendAPI and reached openGym through
[**hasaneyldrm/exercises-dataset**](https://github.com/hasaneyldrm/exercises-dataset),
under the MIT licence below, quoted from openGym's own `NOTICE.md`. Their
descriptions were written for openGym and are covered by its AGPL.

```
MIT License

Copyright (c) 2026 Hasan Emir Yıldırım

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation and data files (the "Software"),
to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

**No openGym media is included.** openGym's stills and animations
(`catalogue/media/`) are licensed to openGym alone by Gym visual. The bundle
script never fetches or reads them, and nothing in this repository or its
images references them.
