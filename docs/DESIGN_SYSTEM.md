# CycleFit design system

CycleFit's look is openGym's, copied under the AGPL (PRODUCT_SPEC §4, `NOTICE.md`).
This document is the inventory: what is copied from where, how openGym's tokens
map onto CycleFit's Tailwind theme, which primitives exist and what they accept,
and the screen grammar every rebuilt screen follows. It is a living document;
later phases add the classes and controls they discover.

A second visual world is being layered over this one, screen by screen, as the
redesign proceeds: its tokens and classes live in `src/app/world.css`
(`@layer components.nx`, every class prefixed `nx-`), with kit components in
`src/components/nx/`. §6 marks which screens have moved onto it; the rest still
follow the openGym layer this document describes until they do.

**Source pin:** `arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670`
(pushed 2026-08-03). Read files through the GitHub API at that commit; nothing
from openGym is vendored outside `src/`. openGym paths below are relative to
`frontend/src/`.

**Header convention.** Every file with copied or translated openGym code starts
with this comment, and `tests/unit/derived-file-headers.test.ts` checks it:

```ts
/**
 * Derived from openGym (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670)
 * frontend/src/components/Icon.jsx — GNU AGPL-3.0-or-later.
 * Copyright (C) 2026 Duarte Santos; modifications Copyright (C) 2026 CycleFit.
 */
```

## 1. Two-layer CSS

openGym's custom properties are copied verbatim into `src/app/globals.css`, then
Tailwind's `@theme` tokens are re-pointed at them so every existing utility class
recolours at once. openGym's component classes are copied as a plain
`@layer components` block and used by the ported primitives; Tailwind utilities
stay for layout only.

Two consequences:

- `@theme` values that are `var()` references cannot take opacity modifiers
  (`bg-accent/20` breaks). Use `--acc-soft` (16 % accent) and `--acc-line` (38 %)
  instead.
- `color-scheme` follows `data-theme` on `<html>`, not a fixed `dark`.

### 1.1 Tokens (`index.css` lines 20-113)

| openGym token | Dark                    | Light                | CycleFit `@theme` alias  |
| ------------- | ----------------------- | -------------------- | ------------------------ |
| `--bg`        | `#000000`               | `#f2f2f7`            | `--color-surface`        |
| `--bg-el`     | `#0e0e10`               | `#f7f7fa`            | —                        |
| `--surface`   | `#1c1c1e`               | `#ffffff`            | `--color-surface-raised` |
| `--surface-2` | `#2c2c2e`               | `#ececef`            | —                        |
| `--surface-3` | `#3a3a3c`               | `#e3e3e8`            | —                        |
| `--label`     | `#ffffff`               | `#000000`            | `--color-ink`            |
| `--label-2`   | `rgba(235,235,245,.72)` | `rgba(60,60,67,.88)` | `--color-ink-muted`      |
| `--label-3`   | `rgba(235,235,245,.55)` | `rgba(60,60,67,.75)` | —                        |
| `--label-4`   | `rgba(235,235,245,.18)` | `rgba(60,60,67,.16)` | —                        |
| `--sep`       | `rgba(84,84,88,.6)`     | `rgba(60,60,67,.29)` | `--color-border-subtle`  |
| `--sep-op`    | `rgba(84,84,88,.34)`    | `rgba(60,60,67,.2)`  | —                        |
| `--hair`      | `.5px`                  | same                 | —                        |
| `--acc`       | per accent              | per accent           | `--color-accent`         |
| `--acc-2`     | per accent (pressed)    | per accent           | —                        |
| `--on-acc`    | per accent              | per accent           | `--color-accent-ink`     |
| `--acc-soft`  | 16 % of `--acc`         | same                 | —                        |
| `--acc-line`  | 38 % of `--acc`         | same                 | —                        |
| `--red`       | `#ff453a`               | `#ff3b30`            | `--color-danger`         |

The two muted label tiers are the one place the palette departs from openGym,
which sets them at `.6`/`.32` dark and `.6`/`.3` light. A translucent label is
seen as its colour composited over the surface behind it, and at those alphas
`--label-3` measures 2.65:1 on `--surface` in dark and less in light, against a
4.5:1 floor for body text; light `--label-2` measures 3.44:1. Both tiers are
raised until the darkest surface each one actually lands on clears 4.5:1 —
`--surface-2` for both — with the gap between them kept wide enough to still
read as two levels. Light needs more than dark because fixing only the quieter
tier would have put it above the louder one. `--label-4` is unchanged: it draws
a hairline and a track, never text. Measured, both themes, 375px:
`plans/260913-1043-opengym-flow-conformance/captures/label-contrast-recheck-375.txt`.

System palette (iOS values, dark / light): `--blue #0a84ff/#007aff`,
`--green #30d158/#34c759`, `--orange #ff9f0a/#ff9500`, `--yellow #ffd60a/#ffcc00`,
`--teal #40c8e0/#30b0c7`, `--indigo #5e5ce6/#5856d6`, `--pink #ff375f/#ff2d55`,
`--purple #bf5af2/#af52de`, `--mint #63e6e2/#00c7be`, `--brown #ac8e68/#a2845e`,
`--grey #8e8e93`. The five `--color-scale-*` tokens CycleFit already has stay as
they are.

Geometry: `--r-sm 8px`, `--r 12px`, `--r-lg 16px`, `--r-xl 22px`,
`--r-card 14px`, `--pad 16px`, `--icon-stroke 1.7`. Motion:
`--ease cubic-bezier(.32,.72,0,1)`, `--fast 140ms`, `--med 220ms`. Safe areas:
`--sab`, `--sat` from `env(safe-area-inset-*)`. Reduced motion: openGym's rule
(`@media (prefers-reduced-motion: reduce) { * { animation: none; transition: none } }`)
is copied.

### 1.2 Accents

Switched by `<html data-accent="…">`. `--on-acc` is picked per accent by measured
contrast (button text is 17px/600, so the bar is 3:1), not by taste.

| Accent   | `--acc`    | `--acc-2` | `--on-acc` dark | `--on-acc` light |
| -------- | ---------- | --------- | --------------- | ---------------- |
| `lime`   | `--green`  | `#248a3d` | `#000`          | `#000`           |
| `sky`    | `--blue`   | `#0060df` | `#fff`          | `#fff`           |
| `orange` | `--orange` | `#c76b00` | `#000`          | `#000`           |
| `violet` | `--purple` | `#8944ab` | `#fff`          | `#fff`           |
| `pink`   | `--pink`   | `#d70036` | `#fff`          | `#fff`           |
| `red`    | `--red`    | `#d70015` | `#fff`          | `#fff`           |
| `teal`   | `--teal`   | `#0071a4` | `#000`          | `#000`           |
| `gold`   | `--yellow` | `#b25000` | `#000`          | `#000`           |

Defaults: `data-theme="dark"`, `data-accent="lime"`. Both live on
`user_profiles.theme` / `.accent`, are mirrored to `localStorage`
(`cyclefit.theme`, `cyclefit.accent`, tagged with the saving account in
`cyclefit.appearance-owner`) by `src/features/ui/theme.ts` and applied
by an inline pre-paint script (`src/features/ui/prepaint-script.ts`, inlined in
`src/app/layout.tsx`) so the static `/today` and `/workout` shells never flash
(`docs/PWA.md`). After hydration `src/features/ui/appearance-sync.tsx`, mounted
in the `(app)` layout, re-applies whatever the profile says. The Settings
"Appearance" section (`src/features/settings/appearance-section.tsx`) previews a
pick without touching the mirror; only a save writes it. The pre-paint script
paints the mirror only when the `cyclefit_user` cookie names its owner, and an
account change repaints from the next account's own mirror or the defaults, so
one account's appearance never shows for another on a shared device.

### 1.3 Type scale

Body is 17px/1.29, system font stack, `-.01em` tracking, tabular numerals.
Weight carries meaning: 600 for a title, 400 for content.

| Class        | Size / line / weight | Use                              |
| ------------ | -------------------- | -------------------------------- |
| `.t-large`   | 34 / 1.06 / 700      | screen title (`.hdr h1`)         |
| `.t-title`   | 28 / 1.12 / 700      |                                  |
| `.t-title2`  | 22 / 1.18 / 700      | card heading, welcome            |
| `.t-head`    | 17 / 1.29 / 600      | row title emphasised             |
| `.t-body`    | 17 / 1.29 / 400      | default                          |
| `.t-callout` | 16 / 1.31 / 400      |                                  |
| `.t-sub`     | 15 / 1.33 / 400      | `.hdr .sub`, empty states        |
| `.t-foot`    | 13 / 1.38 / 400      | section titles/footers, `.small` |
| `.t-cap`     | 12 / 1.33 / 400      | superset labels, stepper units   |

Modifiers: `.muted` (`--label-2`), `.dim` (`--label-3`), `.small` (13px),
`.accent`, `.capitalize`, `.nocap`.

### 1.4 Component classes copied into `@layer components`

Copied by section of `index.css`, with the header comment on the block. Phase 2
copies the sections the primitives need; Phases 3-6 add the rest.

| Section (line)         | Classes                                                                                                                                                   | Phase |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| reset (108)            | `*`, `html`, `body`, `button`, `input`, reduced-motion                                                                                                    | 2     |
| type scale (141)       | `.t-*`, `.muted`, `.dim`, `.small`, `.accent`, `.capitalize`, `.nocap`                                                                                    | 2     |
| layout (163)           | `#app` (→ `.app-shell > main`), `body.resting`, `.vfade`, `.hdr`, `.iconbtn`, `h4.sec`, `.divider`, `.grid2`, `.row`, `.row.between`                      | 2     |
| card (201)             | `.card`, `.card .big`, `.card h2`                                                                                                                         | 2     |
| inset group list (208) | `.sect`, `.sect-t`, `.sect-b`, `.sect-f`, `.lrow`, `.lrow-i/-m/-t/-s/-v/-c/-k`, `.lrow.tap`, `.lrow.danger`, `.helpbtn`                                   | 2     |
| buttons (254)          | `.btn`, `.primary`, `.tinted`, `.danger`, `.ghost`, `.plain`, `.sm`, `.xs`, `:disabled`                                                                   | 2     |
| tab bar (274)          | `#tabbar`, `button.on`, `button.start`, `.cir`, `.rec` + `ping`                                                                                           | 2     |
| week strip (320)       | `.week`, `.wday`                                                                                                                                          | 3     |
| list (339)             | `.list`, `.item`, `.tt`, `.ss`, `.grow`, `.chev`, `.ico`                                                                                                  | 3     |
| chips (363)            | `.chips`, `.chip`, `.tag`, `.mchips`, `.mchip`                                                                                                            | 3     |
| controls (379-530)     | `.field`, `.area`, `.field[type=file]`, `.exnote`, `.searchf`, `.sw`, `.seg`, `.seg-sel`, `.seg-inline`, `.seg-range`, `.timef`, `.stp*`, `.sld*`, `.chk` | 2     |
| workout (530)          | `.wprog`, `.exmedia`, `.sethead`, `.setrow`, `.eff3`, `.done`, `.progline`, `.setgo`, `.cfgrow`                                                           | 3     |
| rest timer (608)       | `#timer`, `.rest`, `.working`, `.head`, `.acts`, `.skip`, `.bar`                                                                                          | 2     |
| modal (642)            | `#modal-root`, `.mback`, `.sheet`, `.grab`, `.sheet h3`, `.center`                                                                                        | 2     |
| effort table (671)     | `.efftbl`                                                                                                                                                 | 3     |
| glyph picker (697)     | `.glyph-grid`, `.glyph-cell`                                                                                                                              | 3     |
| weight readout (707)   | `.bw-read`, `.bw-pm`, `.bwin`, `.bwstep`                                                                                                                  | 3     |
| charts (727-817)       | `.chart`, `.chart-i`, `.ctip`, `.hm-*`, `.bodymap`, `.bm-*`, `.tiles`, `.tile`, `.stat-v`, `.mrow`, `.cols`                                               | 6     |
| toast (817)            | `#toast`, `.show`                                                                                                                                         | 2     |
| misc (830)             | `.empty`, `.steps-list`                                                                                                                                   | 2     |
| calendar (839)         | `.cal-*`                                                                                                                                                  | 3     |
| swatches (857)         | `.swatches`, `.swatch`, `.swatch.on`                                                                                                                      | 2     |
| supersets (863)        | `.ss-label`, `.item.in-ss`, `.ss-card`, `.ss-hd`, `.ss-ex`, `.ss-amp`                                                                                     | 3     |
| home today row (881)   | `.today-row`, `.lbl2`, `.ttl`                                                                                                                             | 3     |
| desktop (894)          | `@media (min-width: 1000px)` widening                                                                                                                     | 5     |

`#app` is openGym's page container (`max-width: 560px`, `padding: calc(--sat +
8px) --pad calc(128px + --sab)`); CycleFit applies the same rules to the `(app)`
layout's `main`.

## 2. Icons

`components/Icon.jsx` → `src/components/icon.tsx`. Stroke icons drawn in a 24-box
at `1em`, `stroke-width: var(--icon-stroke)`, class `icn`; `ICON_NAMES` becomes a
string-literal union `IconName`. 77 names:

`house calendar chart magnifier gear dumbbell barbell figureRun figureStrength
scale flame timer clock trophy medal target star starFill crown bolt shield
heart rocket sparkles lightbulb arm abs legs pullup kettlebell plate machine
bike swim boxing stretch plus minus check checkCircle xmark pencil trash link
play pause reset bell bellSlash chevronRight chevronLeft chevronDown chevronUp
arrowUp arrowDown expand minimize person personCircle clipboard list folder
globe moon sun key lock download upload wrench flag chartLine dot history
signOut shuffle info`

Routine glyphs (`lib/glyphs.js`, default `figureStrength`) are grouped for the
picker: Strength `figureStrength arm abs legs pullup`; Equipment
`dumbbell barbell kettlebell plate machine`; Cardio
`figureRun bike swim boxing timer`; Recovery `stretch moon heart flame bolt`.
CycleFit's cycle editor uses the same groups for a day's glyph.

## 3. Primitives (`components/ui.jsx` → `src/components/controls/`)

All controls are `(value, onChange)` driven, ≥ 44px hit targets, `:active`
scale/tint, focus ring on `:focus-visible` only. One file per control
(`number-field.tsx`, `text-field.tsx` for the three text fields, `switch.tsx`,
`segmented.tsx`, `stepper.tsx`, `slider.tsx`, `check.tsx`, `list.tsx` for
`Section` and `Row`, `select-row.tsx`, `button.tsx`) behind the
`src/components/controls/index.ts` barrel. Controls that paint smaller than 44px
(`sw`, `chk`, `swatch`, the search clear button, `seg` cells) extend their hit
area with a transparent `::before` rather than growing the painted shape. The
expansion is per painted height, not one shared inset: `.seg-inline` cells paint
28px against the track's 30px, so they carry their own `-8px` where the full-
width cells carry `-7px`.

`.field[type="file"]` is not an openGym control — openGym has no file input. A
file input is a button plus a filename, and left alone that button is drawn by
the OS, which makes it the one piece of platform chrome on a screen built from
these tokens. The box stays `.field`; `::file-selector-button` restates the
button as the tinted small button used for a secondary action elsewhere. It is
used by `/history/import` and both file pickers in the Inspiration inbox.

| openGym export | Props (ported)                                                                                                                  | Notes                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NumberField`  | `value, onChange, decimal=true, nullable=false, className, ...input`                                                            | `type=text inputMode=decimal/numeric`; accepts `,`; keeps a string draft while focused; `nullable` clears to `null` not `0`                                                                                                             |
| `TextField`    | `...input` (`ref` is a plain prop in React 19)                                                                                  | class `field`                                                                                                                                                                                                                           |
| `TextArea`     | `...textarea`                                                                                                                   | class `field area`                                                                                                                                                                                                                      |
| `SearchField`  | `value, onChange, onClear, ...input`                                                                                            | leading `magnifier`, clear button `xmark` when non-empty                                                                                                                                                                                |
| `Switch`       | `checked, onChange, disabled`                                                                                                   | `role=switch aria-checked`, class `sw` + `on`                                                                                                                                                                                           |
| `Segmented`    | `options: {value,label,icon?}[], value, onChange, className`                                                                    | sliding `.seg-sel` via `--n`/`--i`; `aria-pressed`; CycleFit adds arrow-key movement                                                                                                                                                    |
| `Stepper`      | `value, step=1, onChange, decimal=true, nullable=false, className, label, ariaLabel, unit, testId`                              | `minus`/`plus` buttons round to 2 dp, floor 0; wraps a `NumberField` and forwards `nullable` so an emptied optional target stays `null`                                                                                                 |
| `Slider`       | `value, min=0, max=100, step=1, onChange, className`                                                                            | pointer-driven, `role=slider`, arrow keys, `data-nodrag` so a sheet does not swipe-dismiss                                                                                                                                              |
| `Check`        | `checked, onChange, className, size`                                                                                            | `role=checkbox`, class `chk` + `on`                                                                                                                                                                                                     |
| `Section`      | `title, footer, children, className`                                                                                            | `section.sect > h2.sect-t + div.sect-b + p.sect-f`                                                                                                                                                                                      |
| `Row`          | `icon, iconTint, title, subtitle, value, accessory='none' \| 'chevron' \| 'check', onClick, href, danger, children`             | renders `button` when `onClick`, a `next/link` when `href`, else `div`; class `lrow` (+`tap`, +`danger`)                                                                                                                                |
| `SelectRow`    | `icon, iconTint, title, value, options: {value,label,subtitle?}[], onChange, sheetTitle, onOpenSheet?`                          | a `Row` with `chevron` that opens a check-list sheet; CycleFit calls the sheet store directly (no `bindUI`); `onOpenSheet` reports that sheet's handle so an owner that opened the sheet this row sits in can dismiss the pair together |
| `Button`       | `variant='plain' \| 'primary' \| 'tinted' \| 'danger' \| 'ghost', size?: 'sm' \| 'xs', icon, trailingIcon, children, ...button` | class `btn <variant> <size>`; full width unless `sm`/`xs`                                                                                                                                                                               |

Where a ported control replaced a `src/features/forms/fields.tsx` option control
it keeps emitting the `pick-<field>-<value>` test id. `fields.tsx` is gone; its
`FieldError` lives at `src/components/controls/field-error.tsx` (class
`small err`, `role=alert`) and `src/features/forms/five-point-scale.tsx` stays
as the check-in and finish-workout scale.

## 4. Sheets and toast (`store/useUI.js`, `components/Modals.jsx`, `Toast.jsx`)

Ported to `src/features/ui/sheet-store.ts` (a `useSyncExternalStore` store, no
Zustand), `sheets.tsx` and `toast.tsx`, mounted in `(app)/layout.tsx` and, for
the sheet host alone, in `onboarding/layout.tsx`.

```ts
openSheet(render: (close: () => void) => ReactNode, opts?: { kind?: "sheet" | "center"; locked?: boolean; title?: string })
  → { id: number; close(): void; lock(v: boolean): void; update(render): void }
closeSheet(id: number); closeAll(); toast(msg: string)   // toast hides after 2200 ms
```

Behaviour copied from openGym: the stack renders in `#modal-root.open`; each entry
is a `.mback` backdrop plus `.sheet` (slides up, grab handle, `max-height: 90vh`,
swipe-down past 90px dismisses unless `locked`) or `.center` (modal card,
`min(84vw, 300px)`); a backdrop tap closes an unlocked sheet; body scroll is
locked while any sheet is open (`position: fixed` with the scroll offset restored
on close). Touches that start on `[data-nodrag]` belong to the control.

Written by CycleFit (openGym has none): the top sheet is `role="dialog"
aria-modal="true"`, focus moves into it on open and returns on close, Tab is
trapped inside it, Escape closes an unlocked sheet.

- **Name.** The dialog is `aria-labelledby` its first heading (`h1`–`h6`),
  which is given an id if it has none, and follows it if the body swaps it. A
  body with no heading passes `title`, which becomes `aria-label`; the work
  timer is the one that does.
- **Initial focus.** Focus goes to the element marked `data-autofocus`, else
  the first focusable one, else the dialog. A child that focused itself with
  `autoFocus` keeps focus.

Every destructive confirmation uses one order: the destructive button first,
the safe one under it in `.actions` or after an 8 px spacer, and
`data-autofocus` on the safe one. The browser activates a focused button on a
repeating Enter keydown, so a key still held from the press that opened the
confirmation would otherwise land on the delete.

| Confirmation       | Where (`src/features/`)                         | Destructive    | Focused    |
| ------------------ | ----------------------------------------------- | -------------- | ---------- |
| Discard a draft    | `cycles/cycle-editor.tsx` `DiscardConfirm`      | Discard        | Keep it    |
| Abandon a workout  | `workouts/finish-workout.tsx` `AbandonConfirm`  | Abandon        | Keep going |
| Remove a passkey   | `settings/security-screen.tsx` `PasskeySheet`   | Remove         | Cancel     |
| Discard an import  | `history/import-screen.tsx` `DiscardConfirm`    | Discard import | Cancel     |
| Delete inspiration | `inspiration/review-screen.tsx` `DeleteConfirm` | Delete         | Keep it    |

Rule (validation V3): input flows are sheets (exercise picker, substitute picker,
finish workout, check-in, bodyweight, exercise config, confirmations); detail
pages (`/history/[sessionId]`, `/library/[id]`) stay routes.

The one exception to the modal grammar above is the coach panel
(`src/features/coach/coach-dock.tsx`): a non-modal floating layer, `role="dialog"`
with `aria-modal="false"`, no focus trap, no body scroll lock, and Escape
minimizes rather than closes — the screen under it stays readable and usable,
which is the whole point of it. It sits at `z-index: 55`, between the tab bar
(50) and the rest-timer bar (60), so sheets (`#modal-root`, 100) and toast (200)
still stack above it and a confirmation opened from the panel behaves like any
other sheet.

`/coach` is not a second conversation. `src/features/coach/coach-host.tsx` is
mounted once by the `(app)` layout and owns the only `CoachConversation` the tab
has; the same `<section id="coach-panel">` is the panel on every other screen
and, on `/coach`, swaps `data-presentation="panel"` for `data-presentation="full"`
and `role="dialog"` for `role="main"`.
Nothing is unmounted or re-keyed between the two, so an unsent message, a reply
being generated and a proposal awaiting approval survive expanding, minimizing
and navigating. The bubble is hidden on `/workout`, where the timer bar owns
that corner.

Rest and work timers stay in CycleFit's `use-active-session` / `rest-timer`
(timestamp-based); openGym's `startRest`/`startWork` are not copied.

## 5. Tab bar (`components/TabBar.jsx` → `src/features/navigation/bottom-nav.tsx`)

`nav#tabbar`, fixed, blurred `--bg-el` at 72 %, hairline top, five slots:

| Slot   | Icon                | Label          | Route      | Test id        |
| ------ | ------------------- | -------------- | ---------- | -------------- |
| 1      | `house`             | Today          | `/today`   | `nav-today`    |
| 2      | `calendar`          | Plan           | `/plan`    | `nav-plan`     |
| centre | `dumbbell` / `play` | Start / Resume | `/workout` | `nav-start`    |
| 4      | `chart`             | Stats          | `/stats`   | `nav-stats`    |
| 5      | `list`              | Library        | `/library` | `library-link` |

The tabs are `next/link` anchors, so openGym's `#tabbar button` rules are
copied as `#tabbar > a, #tabbar > button`. The centre button (`a.start`, `.cir`
52px disc in `--acc`) answers "is a workout under way?" the way the logger
does — cached snapshot plus queue through `resolveActiveSession`, read with the
logger's own query keys — without mounting a second `SyncEngineProvider`: with
an active session it shows `play` "Resume" and the `rec` class (orange disc,
`ping` ring). Active-tab rule: prefix match, and a tab may claim extra prefixes of its own
(`owns`): Stats claims `/history`, so a workout opened from the History segment
keeps the tab lit even though its route says nothing about Stats. `/workout`
marks the centre button current. `history-link` leaves the bar; History is
reached from Stats. The `(app)` layout reads no request data
(`docs/PWA.md`).

**Rest timer bar** (`components/RestTimer.jsx` → `src/features/workouts/timer-bar.tsx`
with `rest-timer.tsx` / `work-timer.tsx` as its two bodies): `section#timer.rest`
or `.working`, fixed at `bottom: calc(var(--bottom-nav-height) + 12px + --sab)`,
clock 26px/600 + progress `.bar`; the rest variant's second row is `−15s`,
`+15s`, `Restart`, `Skip` (`btn sm`, Skip pushed right), the work variant is one
row with a primary `Stop`. `body.resting` adds bottom padding so the page
scrolls clear. The clock stays timestamp-based (PWA.md §3).

## 6. Screen grammar

Every screen: `.hdr` large title (+ `.sub`, optional `.iconbtn` at the right), then
cards and inset-grouped lists, 12px apart, inside the 560px container. Buttons are
full width; `primary` is the one thing to do next. Empty states use `.empty` with
a 34px icon. CycleFit-only screens use the same grammar without pixel parity.

Today, Plan, Coach, Workout and Cycle review have since moved onto the second
world introduced above: their rows below describe `nx-` classes from
`src/app/world.css` and kit components from `src/components/nx/`, not the
openGym-layer classes this section otherwise documents. Stats, Library,
Settings, Login and Onboarding still follow the grammar as written.

| Screen           | openGym view               | Structure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today            | — (CycleFit's own)         | `<header className="nx-todayhdr">`: `<h1 className="nx-todayhdr-title" data-testid="today-greeting">` the time-of-day greeting phrase plus a `<span data-testid="today-greeting-name">` display name, `<p className="nx-todayhdr-date">` (`formatToday()` + `CycleDay`'s "· day N of 14"), and a settings `.nx-iconbtn` (`settings-link`). The body, `<div className="nx-today">`, stacks in order: an offline note (`today-offline-notice`); `TodayPushTriggers` (renders nothing); `TodaySyncBadge` (a `.nx-todaylabels`/`.nx-label` pill, `today-sync-badge`, becoming a `.nx-labelbtn` that opens the failed-ops sheet once a write has failed); `TodayGraph` (`<section className="nx-graph" data-testid="today-graph">`, an `aria-hidden` `.nx-graph-grid` of day cells — `data-level`, `data-cycle`, `data-today`, `data-future`, `today-graph-day-<date>` — with a `.nx-graph-legend`); `EndedCycleCard` when a cycle has just finished (`.nx-box`, `cycle-ended`, "Cycle finished" over a `cycle-ended-link` "Review this cycle"); the check-in, `CheckinSection` — the recommended prompt `.nx-box.nx-checkin` (`checkin-prompt`: heading, a `.nx-checkin-why` line on what the answers are for, tinted "Check in" (`checkin-prompt-open`) and plain "Not today" (`checkin-prompt-skip`)) falling back to a plain `Row` (`checkin-section`) once answered or skipped, either opening the same sheet (`FivePointScaleField`, a bodyweight `NumberField` + unit `Segmented` `checkin-bodyweight-unit`, notes, `save-checkin`); `WorkoutCard` (shared with Workout idle, described there); `CoachEntry` (a `.nx-box` `Row`, `today-coach-entry`); `CycleProgress` (`.nx-box`, `cycle-progress`, a `<dl className="nx-cycleline">` of Day/Sessions/flame Streak); then `OfflineReadiness` and `InstallGuidance`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Plan             | — (CycleFit's own)         | List: `.nx-pagehdr` "Plan" + house `.nx-iconbtn`; `CoachEntry` (`plan-coach-entry`); each cycle is a `Row` (`cycle-card-<id>`) with a status `.nx-label` pill (`cycle-status-<id>`, `data-tone="now"` when active) and, once `isReviewable()`, a second `.nx-plan-review` row (`cycle-review-<id>`) into Review; the empty state is `.nx-box.nx-plan-empty` (an unfilled `.nx-days` strip plus `GenerateFirstCycleButton`); `new-cycle-link` reads "Plan manually" or "New cycle". Editor (`cycle-editor.tsx`, no openGym header of its own, though the exercise picker and group-settings sheets inside it still carry theirs): `.nx-pagehdr` back/title/`draft-status` label; a `GeneratedDraftBanner`; `PlanDiffPanel` marking each changed slot with a `.nx-chip` (`nx-chip-up` for added or a changed target, `nx-chip-warn` for removed, plain for kept/moved) plus a source/fallback note; `.nx-editor-locked` while a request is in flight; a `.nx-box` "Dates and goal" (`.nx-form`/`.nx-field`); one `<section className="nx-week">` per week holding an `<ol className="nx-rail">` of day cards — `<li className="nx-rail-day" data-state="planned"\|"rest"\|"empty"\|"error">` wrapping `<section className="nx-dayedit" data-testid="day-card-<n>">`: `.nx-dayedit-head` (title + Rest `Switch`, `rest-toggle-<n>`), a name `TextField` (`day-name-<n>`), `.nx-dayedit-list` exercise rows (bracket buttons `edit-group-<day>-<group>` for grouped rows, `Row`s `exercise-row-<day>-<ex>`), and `.nx-dayedit-foot` (`add-exercise-<n>`, `add-group-<n>`, an estimate `day-estimate-<n>`); a draft closes with the merge box `<section className="nx-box nx-merge" data-rail>` — `activate-cycle` "Start this plan" over `save-cycle` "Save draft", because starting is the one thing to do next and starting saves first so the secondary action is never a prerequisite — then `use-deterministic-instead` and `delete-cycle` ("Discard this draft"/"Reject this plan", via a `DiscardConfirm`). An active cycle adds two more `.nx-box.nx-control` sections below the editor: reset (`reset-plan`, stepping from `reset-plan-begin` through a confirm to `reset-plan-approve-button`, with `reset-plan-redraft`/`reset-plan-review` once AI planning is enabled) and swap (`swap-days`, two `SelectRow`s — `swap-first`/`swap-second` — over the cycle's dates, a `swap-days-preview` button, a `.nx-control-review` (`swap-days-review`) "Before you confirm" section built from the shared `SwapPreviewDetails` plus an availability `Check` (`swap-days-acknowledge`), and `swap-days-confirm`/`swap-days-cancel`). Sheets: exercise picker (still openGym-derived, adapted from `sheets.jsx`'s `ExercisePicker` to search CycleFit's own catalog) — a `SearchField` (`exercise-search-input`), results as a `.nx-box` of `Row`s (`pick-exercise-<id>`), `cancel-exercise-picker`; exercise settings (no openGym header) — reps/time and effort `Segmented`s, a progression-strategy `SelectRow`, `Stepper`s, a `PlannedSetsEditor`; group settings (still openGym-derived, from `RoutineEdit.jsx`'s superset link) — a kind `SelectRow` (`group-kind-<id>`), a label `TextField` (`group-label-<id>`), rounds/rest `Stepper`s (`group-rounds-<id>`/`group-rest-<id>`), `group-done-<id>`/`remove-group-<id>`. |
| Coach            | — (CycleFit's own)         | One `CoachConversation` in two presentations (§4), opened by the `#coach-bubble` icon: as a panel its head carries the name with `chevronUp`/`chevronDown` `.nx-iconbtn`s (`coach-panel-expand`, `coach-panel-minimize`); on `/coach` (`data-presentation="full"`) the head becomes the name as `h1` with a house `.nx-iconbtn` (`coach-route-home`). The transcript is `<div className="nx-coach-scroll" data-testid="coach-transcript">`: an AI-disclosure note (`.nx-coach-disclosure`); an offline/unavailable `.nx-box` where relevant; the thread itself, `.nx-thread` (`coach-messages`) — a completed turn renders as `.nx-comment` (`.nx-comment-head`/`.nx-comment-body`), a pending, cancelled, timed-out or empty turn as a `.nx-thread-event`; a reply in progress is a `.nx-thread-event[data-tone="now"]` with a `Stop` button (`coach-stop`); a failed turn is `.nx-box.nx-coach-failure` (`coach-failure`, reusing the merge box's `.nx-merge-status`/`.nx-merge-icon`/`.nx-merge-title`) with a "Try again" retry (`coach-retry`); starters are `.nx-box.nx-coach-starters` (`coach-starters`) of plain sentence buttons, shown only before the first message; a proposal renders as the same merge box CycleFit uses elsewhere, `<section className="nx-box nx-merge" data-testid="coach-proposal">` — reason, the shared `SkipPreviewDetails`/`SwapPreviewDetails`/`ResetPreviewDetails`/`EditPreviewDetails`, an approve button labelled per move (skip "Take the rest day", reset "Approve reset", edit "Apply this change", swap "Swap these two days") and a ghost "No thanks" (`coach-proposal-reject`), settling to "Applied. Your plan is updated." or "Not applied. Your plan is unchanged." with its own offline-stale retry/dismiss; a status line (`role="status"`, `coach-status`). The composer sits outside that scroller in `.nx-coach-foot` (`coach-footer`): a `TextArea` (`coach-input`), a primary "Ask" (`coach-send`, icon `sparkles`) and a ghost "Delete conversation" (`coach-delete`) whose confirm is an inline `.nx-box` (`coach-delete-confirm`) — so it stays on screen at every transcript length — and the frame's `--kb` lifts its bottom edge onto the on-screen keyboard instead of behind it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Workout (idle)   | — (CycleFit's own)         | `<main className="nx-page nx-workout">` with `.nx-pagehdr` "Workout" + house `.nx-iconbtn` ("Back to today"); with no session running it renders `FailedOperations` then, inside `data-testid="workout-none"`, the same `PlannedToday`/`WorkoutCard` component `/today` renders for a planned day — a `DayHead` (`.nx-box-head.nx-day-head`), the exercise list `.nx-daylist` (`today-exercise-list`) folding after three rows behind `.nx-daylist-more`, a primary `.nx-go` "Start workout" (`start-workout`), and `.nx-day-alt` holding the workout-duration and rest-today controls — so the tab bar's Start is an action rather than a dead end. The card's other states (`today-workout-upcoming`, `-completed`, `-rest`, and the active-session `.nx-go` "Resume workout" at `today-workout-active`) are the same component and appear here whenever they would on Today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Workout (active) | — (CycleFit's own)         | `<header className="nx-workhdr" data-testid="workout-header">`: `.nx-workhdr-bar` (xmark `abandon-workout`, title `workout-title` + `.nx-count` done/total, an `Elapsed` clock `.nx-workhdr-clock` `workout-elapsed`, a check `finish-workout` at `data-variant="go"`), a time-budget note (`.nx-workhdr-note`, `workout-time-budget`), and `.nx-workhdr-labels` holding the sync `.nx-label` (`workout-sync-label`) and a `CycleStrip` (`.nx-days`, `workout-cycle-strip`, `data-day="past"\|"now"\|"next"`, `data-level`); then the rest/work `TimerBar` (`#timer`, `timer-bar`), a `WorkoutFocusControls` bar (`.nx-focusbar`, `workout-focus-bar`: `focus-previous`/`focus-next`, a title/progress `.nx-focusbar-mid`, a Focus·Overview `Segmented` `workout-view`) shown only once a session has more than one block, and `<ol className="nx-exlist" data-testid="workout-exercise-list">` of exercises: `<li className="nx-ex" data-testid="exercise-<id>" data-current data-folded>` with a `.nx-box` body (`.nx-box-head.nx-ex-head` name + a progression chip — `nx-chip` for first/hold/off, `nx-chip-up` for up, `nx-chip-warn` for deload — target/set-count sub, a fold toggle once finished, a focus-unit pick button), `.nx-ex-media`, a `.nx-diff` last-time/captured/inherited line with a `why-<id>` reason button, an `.nx-ex-note` (flag/substitution/cue), compact `.nx-set-cols` headers, and `<ol className="nx-set-list">` of set rows (`<li className="nx-set" data-testid="set-row-<id>" data-completed data-variant data-side>`, per-field `.nx-set-cell` inputs, a work-timer toggle (`work-toggle-<id>`) on timed sets, a `.nx-check.nx-set-check` (`complete-set-<id>`), a planned-value note, and an inline `.nx-stepper` drawer for the focused field); grouped exercises nest inside `<li className="nx-group" data-testid="group-<id>">` (`.nx-group-head` naming the kind and rounds, an optional `focus-unit-<id>`) around a `.nx-group-list`; each exercise's foot holds Remove/Add set, Flag/Clear pain (`pain-<id>`) and Substitute (`substitute-<id>`). Below the list, `.nx-workout-end` carries the bottom Finish button (`finish-workout-bottom`, primary once every exercise is done, otherwise plain "Finish workout early · n/m exercises") and the wake-lock toggle (`wake-lock-toggle`); sheets are weigh-in, work timer, substitute picker, finish (`finish-form`: a `.nx-box.nx-tally` of figures, PR rows `finish-pr-<id>`, energy/soreness `FivePointScaleField`s `finish-energy`/`finish-soreness`, `finish-notes`), abandon confirm, and failed-operations recovery (`.nx-failed`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Review           | — (CycleFit's own)         | `<main className="nx-page nx-review" data-testid="review-screen">`, reached from Plan's `cycle-review-<id>` row or Today's `EndedCycleCard`. Before a computed review exists it is one of four state boxes: `review-window-open` ("Still running"), `review-archived` ("No review"), `review-not-computed` (a `compute-review` button "Compute review"), or `review-stale` (a `refresh-review` button "Refresh review"). Once computed: `ReviewSummaryTiles` (`.nx-box`, `review-tiles`, a `<dl className="nx-review-nums">` of Adherence/Sets done/Workouts/Records with `.nx-review-of` qualifiers and a deferred-sets line `review-tile-deferred`); a missing-data note (`review-missing-data`) where relevant; an exercises `.nx-box` headed `.nx-box-head.nx-ledger-cols` (Sets/Effort/Stalls in `.nx-ledger-figs`) over one `ReviewExerciseCard` per exercise (`<section className="nx-ledger-row" data-testid="review-exercise-<id>">`: a `.nx-ledger-line` (name + status `.nx-label`, the Sets/Effort/Stalls figures) and `.nx-ledger-detail` (trend, target, completed, why, a `review-dislike-<id>` "Not for me?" toggle)) or the empty state `review-no-exercises`; `ReviewActions`, one `.nx-box` per scope (`review-actions-<scope>`) headed `.nx-ledger-colrow` (Move/Status) over `<li className="nx-move" data-state="blocked"\|"ready">` rows (`.nx-move-line`, a "Ready"/"Blocked" `.nx-label`, nested `.nx-move-candidates` for refresh offers); and finally the next-cycle merge box, `<section className="nx-box nx-merge" data-testid="review-next-cycle">` with `use-ai-plan` ("Ask AI to plan the next cycle") and `use-deterministic-plan` ("Use deterministic plan"), collapsing to an `open-drafted-plan` link once a draft exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Stats            | `Stats.jsx`, `History.jsx` | `.hdr` "Stats" then a `Segmented` of Overview / Body / Exercises / History (`pick-stats-tab-*`, mirrored into `?tab=` with `replace`). Overview: `.tiles` of four `.tile`s over the `Heatmap` card. Body: a body weight `.card` first (`bodyweight-trend`) — a `.bw-read` readout of the latest weight with its date and the change since the oldest reading, a `LineChart` of the recorded days (`bodyweight-chart`, from two readings up), the recent readings as `.mrow` rows, and a `btn ghost sm` Log weight opening the same `center` weigh-in sheet the logger opens, with its own subtitle and a Cancel skip; one reading replaces the chart with a sentence (`bodyweight-single`) and none replaces the lot (`bodyweight-empty`). Then range `Segmented` (`seg-range`), `BodyMap` front and back, the five hardest-worked regions as `.mrow` bars, untrained regions as `.mchips`, and a region tap opens a sheet of the exercises that hit it. Exercises: a `SelectRow` picker over a `LineChart` of estimated 1RM per workout — best hold or best set for timed and bodyweight work — with records ringed on the curve. History: the unsynced notice above a `.list` of `.item` rows; `/history/[sessionId]` stays a route (`.hdr.back`, one `Section` per exercise, every set including the ones never logged).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Library          | `Library.jsx`              | `.hdr` with count `.sub` and plus `.iconbtn`; Keyword/Meaning `Segmented`; `SearchField`; `.chips` — All, one chip per facet (opens a sheet of check rows, `filter-<facet>-<value>`), More (status `Segmented`, sort `SelectRow` + direction); `.list` of `.item` with `.thumb-x` slot and "Show more"; detail is a route (`.hdr.back` + `Section`/`Row`); `/library/new` is a route (`TextField`, modality `SelectRow`, `.chips.wrap` pickers).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Settings         | `Settings.jsx`             | `Section` with `Row`s: Account (name, Passkeys and invites, Sign out), Profile (goal `TextField`, Height — one whole-number `NumberField` with a `cm` suffix in metric, feet and inches composed into the stored centimetres in imperial (inches of 12 or more carry into feet), blank meaning keep what is stored; the same component onboarding asks with, so the two screens cannot drift apart, distinguished only by a test-id prefix — then experience and time zone `SelectRow`s), Training (`Segmented` `seg-inline` for units and effort), During a workout (`Stepper` rest, `Switch` keep-awake), Appearance (Theme `seg-inline` + `.swatches`), Equipment, About (How to install CycleFit → sheet, Version, Licence → sheet showing NOTICE.md). Training schedule opens with a Row into the training setup, so the planner's own inputs are reachable from Settings and not only from onboarding. Security is the same grammar: passkey rows open a rename/remove sheet; invites are rows with an `xs` danger button.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Login            | `Login.jsx`                | `.page.auth`: centred dumbbell `.auth-mark`, `h1` (app name on Login; "Set up CycleFit" / "Create your account" on Register), `.muted.lead` copy, `.q` fields for the username and password, `primary` sign-in button, a `.dim.small` "or" divider above the secondary passkey button, `.small.err` error, `.dim.small.foot` link to the other form. Register adds `.q` fields for the display name and, when invite-only, the `.code` invite field, and has no passkey button.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Onboarding       | `Settings.jsx`, `ui.jsx`   | Four steps over one form: `.hdr` title + Settings link, a `.wprog` bar, a `Step n of 4 · title` line (`onboarding-step`), and a `.wiznav` footer — `onboarding-back` beside `onboarding-next`, or `save-onboarding` on the last step. **About you**: units `Row` with `seg-inline` `Segmented` (`pick-unit-system-*`), then Height and Weight `Row`s, both required — the height fields Settings uses (`height-cm`, or `height-feet` + `height-inches`) and a `NumberField` labelled kg or lb (`bodyweight-input`), with `height-error` and `bodyweight-error` in the section footer; goal `TextField` on a `.card`; experience as a section of `lrow.tap` option rows with `lrow-k` check (`<testId>-<value>` ids). **Your week**: effort `seg-inline` `Segmented` (`pick-effort-scale-*`); day `.chips.days`, a seven-column grid so the row never wraps or reflows (`pick-day-*`); frequency `SelectRow` (`workouts-per-week`); session `Stepper` in a `Row`. **Equipment**: a `.card` — a `.gymtypes` 2x2 of tinted gym-type buttons (`equipment-gym-*`, each a label over a `.gymtype-hint`), an `.eqbar` of "n of m selected" (`equipment-count`) plus Select all / Clear all (`equipment-select-all`, `equipment-clear-all`), then every bucket as a counted `.sec` heading (`equipment-group-*`) over `.eqchips` (`pick-equipment-*`), nothing hidden; restrictions as field row + `SelectRow` + danger remove row. **Start**: a `.q` date field bounded to today through today + 30 (`onboarding-starts-on`, `onboarding-starts-on-error`) and variety as the same option-row section. **Waiting** (`plan-waiting`, `src/features/onboarding/plan-waiting.tsx`): while the first cycle is being written the step line, the last step and the `.wiznav` give way to a `role="status"` `.planwait` block, seven `.planwait-day` columns of placeholder rows (the week being written) pulsing in turn on opacity, over a `.t-title2` that takes the focus the vanished button held and a `.muted` line; the form carries `aria-busy`, not the live region; its `data-mood` is `writing`, then `slow` after thirty seconds, or `recovering` while the cycle list is read back after a proxy timeout (`src/lib/cycles/await-written-cycle.ts`). Reduced motion leaves the static columns and the words.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### 6.1 The body map's vocabulary

The figure is openGym's artwork (MIT, via MuscleMap) and draws 18 shadeable
regions plus 7 inert parts (head, hair, neck, hands, feet, knees, ankles) that
are always silhouette. CycleFit's knowledge base has 57 muscle slugs, so a
mapping is unavoidable; `src/domain/muscles/body-regions.ts` states it as an
explicit table with three decisions worth knowing about.

**The mapping is written out, not derived.** The `muscles` table has
`parent_id` and `region` columns, and both come from the import workbook's own
grouping column (column F, `docs/EXERCISE_IMPORT.md`), which is not
anatomically usable: it files the erector spinae under glutes, the gluteus
maximus and the soleus under quadriceps, the teres major under forearms and the
triceps brachii under shoulders. Shading a body from those columns puts the
colour in the wrong place, so the table is stated by hand and a test holds it to
the vocabulary in the database rather than to the file.

**Roles fold to two weights.** openGym has prime movers and supporting muscles
and weighs a supporter at 0.4; that ratio is kept. CycleFit's `target` role
names the broad group an exercise is filed under and duplicates the `primary`
row beneath it, so both weigh 1 and the duplication is removed by taking the
strongest claim per region rather than by summing. `tertiary` is dropped
entirely: it is a long tail of incidental stabilisers — the quadriceps are
tertiary on forty-five exercises — and counting it at any weight smears every
map towards "you trained everything", which is the one reading the screen
exists to disprove.

**Shading is relative to the window.** `levelsOf` buckets each region against
the hardest-worked region in the same range, and a region with any work at all
lands in bucket 1 rather than 0 — "trained a little" must never render as
untrained.

Only the male figure ships. openGym picks between two bodies from a profile
field CycleFit does not have, so carrying both would double a 45 KB chunk for a
choice nothing can make.

## 7. What is copied vs rebuilt

| Phase | Copied (with header)                                                                                                                                      | Rebuilt against CycleFit                                                                                               |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 2     | tokens, component CSS sections listed above, `Icon.jsx`, `ui.jsx`, `useUI.js` sheet/toast slice, `Modals.jsx`, `Toast.jsx`, `TabBar.jsx`, `RestTimer.jsx` | theme/accent persistence, pre-paint script, sheet accessibility, tab bar routing                                       |
| 3     | workout/list/chip/calendar/superset CSS; `Home`, `Plan`, `Workout` structure and copy                                                                     | Today, Workout, Plan screens on CycleFit queries; check-in, cycle editor, snapshot logic                               |
| 4     | `lib/progression.js`, session half of `lib/history.js`, `lib/onerm.js`, `lib/effort.js` and their tests                                                   | `set_logs` adapter, strategy map, snapshot `prescription` field, workout prefill                                       |
| 5     | `Library`, `Settings`, `Login` structure; desktop media query                                                                                             | preferences, passkeys, nine onboarding groups                                                                          |
| 6     | `Heatmap.jsx`, `BodyMap.jsx`, `LineChart.jsx`, `lib/body-paths.js` (MIT via MuscleMap), `lib/muscles.js`, chart CSS                                       | Stats aggregates over `set_logs`, the muscle-to-region mapping, the series metric, History as a segment                |
| 7     | `Media.jsx`, `Thumb`, `.exmedia` CSS, the fetch posture of `fetch-media.sh`                                                                               | media matcher, storage under `MEDIA_STORAGE_PATH`, the `/media/` route, attribution, a keyboard-reachable play control |

Not copied: openGym's server, Zustand, React Router, Vite, Capacitor, service
worker, i18n, importers, admin dashboard, push, plan sharing, exercise dataset.
