# Notices

CycleFit — Copyright (C) 2026 CycleFit contributors. Licensed under the
**GNU Affero General Public License v3.0 or later** (see [LICENSE](LICENSE)).

## Derived from openGym

CycleFit's frontend design system (design tokens, component CSS, icon paths,
form controls, sheet and toast behaviour, tab bar and rest-timer bar) and its
progression module are derived from **openGym**, Copyright (C) 2026 Duarte
Santos, licensed under the GNU AGPL v3.0.

- Source: `github.com/arvids-unavailable/openGym` (a mirror; the original
  `DuarteSantos8/openGym` no longer resolves)
- Pinned commit: `c42ba6b98e3776af5981f20c05ba392238799670` (2026-08-03)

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
convention. The inventory of what is copied lives in
[`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md). CycleFit is not a fork of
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

## Exercise media (planned)

CycleFit plans to fetch exercise animations and stills for matched exercises
from [**hasaneyldrm/exercises-dataset**](https://github.com/hasaneyldrm/exercises-dataset),
the same source openGym uses. The dataset's data files are MIT-licensed; the
images and animations are © Gym visual under their own terms and are **not**
covered by this repository's AGPL licence. They are never committed to this
repository or baked into a container image: the operator downloads them into
the media volume for personal use, and the app attributes them on screen. This
entry becomes a full notice when that pipeline ships; provenance is tracked in
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).

## Exercise Knowledge Base

The exercise catalogue is imported from a personal-use-licensed Excel workbook.
See the licensing note in [`README.md`](README.md) and
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md).
