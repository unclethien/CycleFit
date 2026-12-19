# CycleFit design system: engineering rules

CycleFit's visual world is **Contribution log**, its own design (PRODUCT_SPEC §4).
[`DESIGN.md`](../DESIGN.md) owns the tokens, components and do's and don'ts, with
its machine-readable sidecar in `.impeccable/design.json`; the per-surface
direction contracts live in `.impeccable/surfaces/`. This document owns only the
engineering rules that keep the code on that world, and says which files still
derive from openGym and why.

## 1. Stylesheet and appearance

### 1.1 One stylesheet

- `src/app/globals.css` is the Tailwind entry and nothing else: it imports
  `tailwindcss` and `./world.css`. Nothing else goes in it.
- `src/app/world.css` is the world's entry. It imports the parts under
  `src/app/world/` (the map is §1.4), which hold the whole world in cascade
  order: the raw `--nx-*` properties (unlayered, on `:root`), the
  `@theme inline` Tailwind aliases (`bg-nx-bg`, `text-nx-muted`, `rounded-nx`,
  `font-nx`…), the page base in `@layer base`, every class in
  `@layer components.nx`, then the unlayered keyframes, reduced motion, forced
  colours and late overrides. The layers are what let a utility on an element
  still beat a world class on it. Tailwind inlines the imports, so the app
  still ships one stylesheet (`e2e/world-stylesheet.spec.ts`).
- Every class and custom property the world adds is prefixed `nx-`. A handful
  of names stay unprefixed because markup outside the world uses them: `.icn`
  (every icon), `.app-shell` (the `(app)` layout), `body.resting` (the rest
  dock), `--sab`/`--sat` (the safe-area insets), `--icon-stroke` and
  `--bottom-nav-height`.
- Colour comes from `--nx-*` tokens only, never from a literal in a component.
  Tailwind is for layout and one-off spacing. A utility never restates a token
  value.
- Reduced motion switches off every animation and transition; nothing may
  depend on a transition finishing.

### 1.2 Theme and accent

Switched by `<html data-theme="dark|light">` and `<html data-accent="…">`; the
world re-points its `--nx-*` properties for each, so no component knows which is
active. The eight accents each re-tune the four-level work-done ramp and never
the grounds. Defaults: `dark`, `lime`.

Both live on `user_profiles.theme` / `.accent` (a check constraint, not an enum:
the accent list is a design decision that can change with the CSS; `docs/DATA_MODEL.md`),
are mirrored to `localStorage` (`cyclefit.theme`, `cyclefit.accent`, tagged with
the saving account in `cyclefit.appearance-owner`) by
`src/features/ui/theme.ts`, and are applied before first paint by the inline
script in `src/features/ui/prepaint-script.ts` (inlined in `src/app/layout.tsx`),
so the static `/today` and `/workout` shells never flash (`docs/PWA.md`). After
hydration `src/features/ui/appearance-sync.tsx` re-applies what the profile
says. The Settings appearance section previews a pick without touching the
mirror; only a save writes it. The pre-paint script paints the mirror only when
the `cyclefit_user` cookie names its owner, and an account change repaints from
the next account's mirror or the defaults, so one account's appearance never
shows for another on a shared device. The `theme-color` meta follows the theme
with the values in `THEME_COLORS` (`src/lib/settings/appearance.ts`).

### 1.3 Corner, layer and spacing tokens

A value the world repeats is a token on `:root` (`src/app/world/01-tokens.css`),
and a rule reads the token instead of restating the number. A token names a
value used at least twice, or a step of an ordered scale; a one-off stays a
literal.

Corners, as DESIGN.md describes them:

| Token            | Value | For                                                                                                             |
| ---------------- | ----- | --------------------------------------------------------------------------------------------------------------- |
| `--nx-r`         | 6px   | boxes, buttons, inputs, checks, the stepper, focus rings                                                        |
| `--nx-r-overlay` | 12px  | the dialog, a sheet's top corners, the coach panel's floating card                                              |
| `--nx-r-pill`    | 99px  | fully round ends: labels, chips, counts, the tab pill, the switch and slider tracks, the timer tracks, the grab |
| `--nx-r-circle`  | 50%   | knobs, dots and round marks                                                                                     |
| `--nx-r-cell`    | 2px   | the graph's squares and every cell drawn like them                                                              |
| `--nx-r-value`   | 3px   | the diff's inline old and new values                                                                            |

A few corners stay literal because they only share a number with a token: the
2px ends of the 2px state lines (the pending tab line, the pressed underline),
the drafting bar's 3px ends, the 12px of a status label that can wrap, and the
4px of the plan-wait day and of two set-up headings' focus outline.

Layers (`z-index`), lowest first. Something new that is fixed or sticky takes
the step of what it is, or a new token between two steps, never a bare number.

| Token                  | Value | Holds                                                                     |
| ---------------------- | ----- | ------------------------------------------------------------------------- |
| `--nx-z-base`          | 1     | over its neighbours inside its own box: the Finish sheet's sticky actions |
| `--nx-z-sticky-bar`    | 4     | the plan's "Jump to day" bar, under the page header                       |
| `--nx-z-sticky-header` | 5     | the workout header                                                        |
| `--nx-z-tabbar`        | 50    | the tab bar                                                               |
| `--nx-z-savedock`      | 54    | Settings' save bar, under Kai                                             |
| `--nx-z-coach`         | 55    | Kai's bubble and panel                                                    |
| `--nx-z-dock`          | 60    | the rest dock and the briefing's start dock                               |
| `--nx-z-modal`         | 100   | the root every sheet and dialog opens in                                  |
| `--nx-z-toast`         | 200   | the toast                                                                 |
| `--nx-z-statusbar`     | 300   | the light theme's status-bar ground                                       |

Spacing: the documented scale is DESIGN.md's `spacing` group,
`--bottom-nav-height` (56px) and the safe-area insets `--sab` and `--sat`; a
rule that means one of them reads the token. Padding, margins and gaps are
otherwise px literals with no named steps, and the fixed-furniture clearances
are in §5.

### 1.4 File map

`src/app/world.css` imports these parts in this order, and the order is the
cascade: never reorder the parts or move a rule to another part, and add a rule
beside the block it belongs to. Parts 05 to 15 each reopen
`@layer components.nx`; no other part does. A test that matches rules as text
reads the whole stylesheet through `readWorldCss()`
(`tests/support/world-css.ts`).

| Part (`src/app/world/`)      | Sections                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `01-tokens.css`              | grounds: the raw `--nx-*` properties, the iPhone and iPad text-size base, the light theme                                   |
| `02-accents.css`             | the eight accents                                                                                                           |
| `03-tailwind-theme.css`      | the `@theme inline` aliases and Tailwind's 4px spacing step                                                                 |
| `04-base.css`                | selection and scroll, the page base (`@layer base`)                                                                         |
| `05-shell.css`               | tab bar, sheets and dialog, toast                                                                                           |
| `06-controls.css`            | button, YouTube, check, fields, stepper, segmented, switch, slider                                                          |
| `07-boxes-and-pages.css`     | box and rows, media, page and head                                                                                          |
| `08-workout.css`             | workout header, focus bar, workout list sheet, exercise boxes, set lines, rest dock, work timer, finish and weigh-in, queue |
| `09-today.css`               | Today, start briefing                                                                                                       |
| `10-plan.css`                | plan, cycle editor, plan sheets, plan changes and diff, reset and swap boxes, review                                        |
| `11-coach.css`               | coach                                                                                                                       |
| `12-library-and-history.css` | library, inspiration, history, import                                                                                       |
| `13-stats.css`               | stats                                                                                                                       |
| `14-settings-and-entry.css`  | settings and set-up, entry (sign-in, register, install)                                                                     |
| `15-hover-and-focus.css`     | hover, focus and motion                                                                                                     |
| `16-motion.css`              | keyframes and the reduced-motion rule, unlayered                                                                            |
| `17-forced-colours.css`      | forced colours, unlayered                                                                                                   |
| `18-late-overrides.css`      | unlayered overrides for the logger without a tab bar, the resting shell and the logger's toast                              |

## 2. Icons

`src/components/icon.tsx`: stroke icons in a 24-unit box, sized `1em` by `.icn`
unless given pixels, stroke from `--icon-stroke`. A box that wants heavier or
lighter lines sets `--icon-stroke` rather than a stroke on the path. The name
union `IconName` is the list; add a path there, never an inline SVG in a screen.
The app mark, "the fortnight", is drawn in `assets/*.svg` and rendered to the
PWA icons and the iOS launch image by `scripts/generate-icons.sh` (the PNGs are
committed). Inside the app, the same mark is `src/components/nx/fortnight-mark.tsx`.

## 3. Controls

`src/components/nx/` behind the `index.ts` barrel. The rules every control keeps:

- `(value, onChange)` driven, with the state held by the screen.
- A 44px minimum hit target (the page base sets it on every button and
  `[role="button"]`). A control that paints smaller extends its hit area with a
  transparent pseudo-element instead of growing the painted shape.
- Type sizes are role tokens. A control reads `var(--nx-fs-button)`,
  `--nx-fs-input` and the rest from the `:root` block of `src/app/world/01-tokens.css`
  and never writes a literal size; a component's inline size is
  `text-[length:var(--nx-fs-secondary)]`, not `text-[14px]`. Nothing is below
  13px at the default text size: the floor holds for every button size, tab
  label and chip, and `tests/unit/type-scale.test.ts` enforces it. An icon's
  size is an `--nx-icon-*` token for the same reason.
- Text follows the system text size (DESIGN.md, the System Text Size Rule).
  Each `--nx-fs-*` token is written
  `min(calc(1rem * <px> / var(--nx-type-base)), calc(<px>px * var(--nx-type-cap)))`:
  `--nx-type-base` is the root's default size as a unitless number (16; 17 in
  the iPhone and iPad block, where the root is `font: -apple-system-body`) and
  `--nx-type-cap` is 1.35. The three sizes a text field uses (`input`,
  `numeral`, `figure`) are wrapped in `max(16px, …)`. Nothing sets a font size
  on the root, and nothing but text is in `rem`: spacing (Tailwind's
  `--spacing` is `4px`), icons, the bars and breakpoints are px. A row that
  pairs a title with a segmented control wraps the control under the title
  when both no longer fit, rather than widening the page.
  `tests/unit/type-scale.test.ts` and `e2e/text-size.spec.ts` hold both.
- The native role and state: `role="switch"` with `aria-checked`, segmented
  cells with `aria-pressed` and arrow-key movement, `role="slider"`, a real
  `<button>` or link for anything tappable.
- A field's error is a `FieldError` (`role="alert"`), tied to its input with
  `aria-describedby`.
- A control whose drag must not dismiss a sheet carries `data-nodrag`.
- The stepper names its own buttons from the field: "Increase <field>" and
  "Decrease <field>", the field being its `ariaLabel`, else its `label`, with a
  leading capital lowered ("Reps" gives "Increase reps") unless it starts an
  acronym, which keeps its capitals. With neither, they are plain "Increase"
  and "Decrease". A caller passes the field's name, never the buttons'.
- An option control keeps emitting its `pick-<field>-<value>` test id.

### 3.1 Shared parts

Two parts that every screen reuses live in `src/components/ui/`, next to the
control set rather than inside it, because each one composes the sheet store
and the controls:

- `item-menu.tsx`, `<ItemMenu item actions />`: the one "more" menu an item
  carries. A 44px `nx-iconbtn` named "More actions for <item>", or by the
  optional `label` where that reads wrong, that opens a sheet headed with the
  item's name and one `Row` per action (`item-menu-<key>` unless the action
  brings a test id). The sheet closes first, then `onSelect` runs, so an action
  may open a sheet of its own: the plan page's "Change plan" menu
  (`src/features/cycles/plan-change-menu.tsx`) opens each of its flows that way.
- `status-row.tsx`, `<StatusRow message tone action />`: the one line a screen
  uses for what is wrong. Its one `role="status"` region (`aria-live="polite"`)
  is always mounted and empty while nothing is wrong, with no box of its own; a
  message is rendered inside it, as a label pill and at most one ghost button, so
  a new message is announced. The screen does not toast what the row says.
  Today's row (`src/features/today/today-status-row.tsx`) is one instance that
  picks the most urgent of its four sources, so the screen never stacks them.

Two rules sit on top of them (DESIGN.md, Named Rules): **one menu per item** (an
item's row shows its main job; every other action is an entry in its menu) and
**one progress counter per screen** (done over total is shown once, and a strip
that marks position does not also fill with progress). Words for engine terms
come from DESIGN.md's Vocabulary table, so a message is not re-worded per screen.

## 4. Sheets, toast and the coach panel

`src/features/ui/sheet-store.ts` (a `useSyncExternalStore` store), `sheets.tsx`
and `toast.tsx`, mounted by the `(app)` layout and, for the sheet host alone, by
the onboarding layout. The API is the store's exports.

The modal grammar: the top sheet is `role="dialog" aria-modal="true"`; focus
moves in on open (to `data-autofocus`, else the first focusable element, else
the dialog; a child that focused itself keeps it) and returns on close; Tab is
trapped; Escape, a backdrop tap or a downward swipe closes an unlocked sheet,
and a `locked` sheet closes only from its own buttons; the body does not scroll
underneath. The dialog is named by its first heading, or by `title` when the
body has none.

Every destructive confirmation uses one order: the destructive button first,
the safe one under it, with `data-autofocus` on the safe one. The browser
activates a focused button on a repeating Enter keydown, so a key still held
from the press that opened the confirmation would otherwise land on the delete.

The toast is one line in a polite, atomic live region (the button, when there
is one, is inside it, so a line and its button are read once together; each
line is its own keyed fragment, so a repeat of the same words is read again
once the earlier one has gone). Only the button of a toast takes taps; the
rest of it never gets in the way of what is under it. Priority and time:

- A toast that offers to take a change back (Undo, Tick again) is never
  replaced by a plain line. A plain line (a PR, "Saved") waits behind it, one at
  a time (the newest), and shows when the action toast ends. A plain line on
  screen is replaced by the next plain line.
- An action toast goes up at once, over whatever is showing. A plain line it
  pushed aside comes back after all the stacked actions with the time it had
  left, but only if that was 1.5 s or more; otherwise it is dropped. Two action
  toasts for different changes both stay (newer first, older after it, at most
  four waiting; past that the plain line goes first, then the oldest action);
  one that names the same change (`ToastAction.key`) replaces the older, even
  one that is on screen and held. `dismissToastKey` and `dismissToastKeyPrefix`
  take actions away once the change is made some other way (a set ticked or
  typed into by hand after "Tick again" was offered, a set removed, a set added
  where a removed one would be put back), and `dismissActionToast` takes all of
  them away when a screen closes the door on the change (finish, leaving the
  plan editor).
- A toast that someone is holding (finger, pointer or keyboard focus) does not
  expire, and a newcomer with a different key never takes its button out from
  under a tap. The clock restarts when the last hold lets go, with at least two
  seconds left.
- Time on screen is a floor plus reading time: 1.8 s for a plain line, 5 s for
  one with a button, plus 250 ms per word (the button's label counts), at most
  12 s. An action pushed aside is topped up to two seconds. The fade is covered
  by the global reduced-motion rule.

Input flows are sheets (pickers, finish workout, check-in, weigh-in, exercise
and group settings, confirmations); detail pages (`/history/[sessionId]`,
`/library/[slug]`) stay routes.

The one exception to the modal grammar is the coach panel
(`src/features/coach/coach-dock.tsx`) at 768px and wider: a non-modal floating
layer, `role="dialog"` with `aria-modal="false"`, no focus trap and no scroll
lock. The screen under it staying readable is what it is for. Below 768px the
panel already covers most of the screen, so there it follows the modal
grammar: `aria-modal="true"`, Tab wraps inside it, and `.app-shell` and the tab
bar are `inert` and held still with the sheets' page hold (the sheet host, the
toast and the coach host stay live). At any width Escape minimizes it from
wherever focus is, unless a sheet is open, which takes the key first; focus
returns to the bubble. Expanding to `/coach` closes the panel, so leaving the
page shows the bubble. The stacking order is the tab bar (50), the coach panel and
bubble (55), the timer bar (60), sheets (100), then the toast (200), so a
confirmation opened from the panel behaves like any other sheet.

`/coach` is not a second conversation: `src/features/coach/coach-host.tsx` is
mounted once by the `(app)` layout and owns the tab's only `CoachConversation`.
The same `<section id="coach-panel">` is the panel everywhere and, on `/coach`,
switches to `data-presentation="full"` and `role="main"`. Nothing unmounts
between the two, so an unsent message, a reply in progress and a proposal
waiting for approval survive expanding, minimizing and navigating. The bubble is
hidden on `/workout`, where the timer bar owns that corner.

## 5. Tab bar and timer bar

`src/features/navigation/bottom-nav.tsx`. The tabs are links. The active tab is
matched by path prefix, and a tab may own extra prefixes (Stats owns `/history`),
so a workout opened from History keeps Stats lit. The centre button answers
"is a workout under way?" the way the logger does (`resolveActiveSession` over
the cached snapshot and the outbox, with the logger's query keys) without
mounting a second sync engine. While that workout is open on `/workout` the
bar renders `hidden` (the Start briefing, with nothing open, keeps it) and a
stylesheet rule sets `--bottom-nav-height` to zero, so everything docked "on the
bar" sits on the screen's edge; the logger offers a home icon and one labelled Finish
button in its sticky header (Discard and Abandon are inside the Finish sheet it
opens) and a "Back to Today" link at its foot instead. The `(app)` layout reads no request data (`docs/PWA.md`).

The rest and work timers (`src/features/workouts/timer-bar.tsx`) are
timestamp-based, so a clock survives the app being backgrounded
(`docs/PWA.md`). While the rest dock is up, `body.resting` pads the page so the
last line scrolls clear of it.

What is fixed on the screen says how much room it takes through custom
properties on `html` (DESIGN.md, the Fixed Furniture Rule):

- `--nx-tabbar-clearance`: the tab bar's height and the bottom safe area, or
  the safe area alone where there is no bar or it is hidden.
- `--nx-dock-clearance`: a dock on the bar. The stylesheet sets it on the
  logger (more while the rest dock is up) and the Start briefing; the Settings
  save bar measures itself and sets it inline.
- `--nx-bubble-clearance`: 84px where the coach bubble shows, else 0.

The one `scroll-padding-bottom` rule on `html` adds the three (with an 8px
floor for the dock term), and a page that pads its own foot adds the same
terms. Two more are measured and published inline on `html` only while their
owner is up, and removed when it goes:

- `--nx-restbar-height`: the rest dock's live height above the bottom safe
  area, from `timer-bar.tsx`. Only the logger's toast rule reads it, to sit
  the toast on the dock's top edge.
- `--nx-workhdr-height`: the workout header's height below the top safe
  area, from `workout-header.tsx`, read by the page's top scroll padding. The header is
  sticky except under `max-height: 480px` (a phone held sideways), where it
  scrolls away; it publishes the height only while it is sticky.

## 6. Screen grammar

- One `nx-page` column, 560px at most, with the top safe-area inset owned by
  the box that draws the first line.
- Sentence case everywhere: titles, buttons, labels, box heads.
- The iOS scale at the default text size: body 17, a secondary line 15,
  labels, chips, tabs and captions 13. A set's weight and reps are the 22px
  tabular numeral in a row at least 56px tall, with a 48px check. A text field is 16px or more so iOS does
  not zoom on focus.
- `primary` is the one thing to do next, and there is at most one per view. Where a
  screen ends in a decision (a draft plan, a coach proposal, the next cycle), it
  is the merge box: what the action does, then the action. A draft plan's
  merge box puts "Start this plan" over "Save draft": starting is what a draft
  is for and saving is how it waits, and starting saves first, so the secondary
  action is never a prerequisite. On the plans list, a cycle whose days are
  behind it sits in a "Cycle finished" merge box with a "Finished" label and one
  primary button, because reviewing it is what builds the next cycle.
- A thing that is true but is not the next step goes behind a closed fold, not
  in a row of its own: the review's "Why not other changes?".
- Every seated screen has a way to fail and a way to wait. One
  `src/app/(app)/error.tsx` hands `src/features/ui/route-error.tsx` to every
  segment under the layout, `/today` and `/workout` included, with the tab bar
  and sheets left standing. An error's heading is announced as an alert and
  takes focus, the error goes to the console, and the screen offers Retry and a
  way back to Today. A link to nothing is the same arrangement: `(app)/not-found.tsx`
  keeps the bar and sheets standing, `app/not-found.tsx` covers an address that
  matches no screen (no bar, so the page carries its own links to Today and
  Plan), and both draw `src/features/ui/not-found-view.tsx`. Nothing is
  precached for it; offline, an uncached document is answered with `/~offline`,
  which also leads back to Today. The groups carry no `loading.tsx`: a streamed
  fallback leaves the page content in the document twice for a moment on a hard
  load. A slow move says the tap registered with a thin mark on the tapped tab
  instead. A load that failed inside a screen says so in an alert with its own
  Retry, and never reads as an empty state.
- A destructive tap asks or can be taken back. A change that is cheap to undo
  (removing an exercise or a group from a draft day) shows a toast with Undo;
  one that is not (signing out, revoking an invite, leaving the plan editor with
  unsaved edits) opens a confirmation sheet with the safe answer focused.
  Signing out names how many changes are still waiting on the device and how
  many the server refused, and says it could not check when the queue could not
  be read. The guard (`src/features/cycles/use-unsaved-guard.ts`) covers in-app
  links, the browser's Back button and closing the document, asks one question
  at a time, and tags the history entry it adds so a page opened on a leftover of
  it steps over it. The plan editor and Settings use it, each with its own
  sentence; Settings counts the form's own fields (the rest cue switch saves the
  moment it is flipped and is not one) and is clean again once a save lands.
- A page's sections are `h2` under its `h1`, whatever size the class gives them:
  a box head is a class, not a level.
- The sign-in-to-sync prompt is the full form everywhere but the logger. On
  `/workout` it is a one-line banner that opens the same form in a sheet, so the
  sets being logged are not pushed down the screen.
- Tests find elements by test id, role and accessible name. When a screen is
  rewritten, a test that probed a class switches to a test id with the same
  assertion. Test ids, roles and names survive a restyle unchanged.

### 6.1 The body map's vocabulary

The figure is MuscleMap's artwork (MIT, via openGym; `NOTICE.md`). It draws 18
shadeable regions plus 7 inert parts (head, hair, neck, hands, feet, knees,
ankles) that are always silhouette. CycleFit's knowledge base has 57 muscle
slugs, so a mapping is unavoidable. `src/domain/muscles/body-regions.ts` states
it as an explicit table, and three decisions are worth knowing about.

**The mapping is written out, not derived.** The `muscles` table's `parent_id`
and `region` come from whichever catalog import first wrote the muscle
(`docs/EXERCISE_IMPORT.md`). Rows the earlier workbook import created keep its
grouping column, which is not anatomically usable. It files the
erector spinae under glutes, the gluteus maximus and the soleus under quadriceps,
the teres major under forearms and the triceps brachii under shoulders. So the
table is stated by hand, and a test holds it to the vocabulary in the database.

**Roles fold to two weights.** A supporting muscle weighs 0.4 against a prime
mover's 1. CycleFit's `target` role duplicates the `primary` row beneath it, so
both weigh 1, and the duplication is removed by taking the strongest claim per
region rather than summing. `tertiary` is dropped. It is a long tail of
incidental stabilisers (the quadriceps are tertiary on forty-five exercises), and
counting it at any weight smears every map towards "you trained everything".
That is the one reading the screen exists to disprove.

**Shading is relative to the window.** `levelsOf` buckets each region against
the hardest-worked region in the same range, and a region with any work at all
lands in bucket 1 rather than 0: "trained a little" must never render as
untrained.

Only one figure ships. openGym picks between two bodies from a profile field
CycleFit does not have, so carrying both would double the chunk for a choice
nothing can make.

## 7. Provenance

**Clean room.** A file rewritten into the world is written from an empty buffer,
never edited out of an openGym-derived one, and loses its openGym header in the
same commit. A file that copies or translates openGym code starts with a header
naming the openGym path, the pinned commit
(`arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670`) and the
licence. `tests/unit/derived-file-headers.test.ts` checks every header and pins
the inventory, so a derivation can neither disappear nor appear unannounced.
The list in that test is the inventory; `grep -rln 'Derived from openGym' src`
reproduces it.

Why each remaining file is still derived:

- **Progression and stats logic**: the progression engine under
  `src/domain/progression/`, the heatmap grid in `src/lib/stats/` and the
  muscle-region model in `src/domain/muscles/`. These are the algorithms CycleFit
  adopted, with their tests. There is no visual reason to rewrite them.
- **Body geometry**: `src/components/body-paths.ts` (MuscleMap's coordinates)
  and `src/components/body-map.tsx`, which draws them and was restyled in place.
- **Icon paths**: `src/components/icon.tsx`. The paths are copied unchanged,
  except `more`, which CycleFit drew.
- **Behaviour kept verbatim**: `src/features/ui/sheet-store.ts` (the sheet stack
  and toast) and `src/features/ui/theme.ts` (applying the appearance).
- **Markup-only restyles**: `src/features/cycles/exercise-picker.tsx`,
  `src/features/cycles/group-settings-sheet.tsx`,
  `src/features/exercises/exercise-list.tsx` and `src/components/nx/media.tsx`.
  They moved into the world by swapping classes around openGym-derived
  structure, so the derivation still holds.

Not used from openGym: its server, store, router, bundler, native shell, service
worker, i18n, importers, admin dashboard, push, plan sharing and exercise
dataset.
