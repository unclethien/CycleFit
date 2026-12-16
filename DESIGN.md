---
name: CycleFit
description: A gym logbook for 14-day training cycles, drawn as a contribution graph.
colors:
  bg: "#0d1117"
  surface: "#151b23"
  raised: "#1b222c"
  border: "#30363d"
  fg: "#f0f6fc"
  muted: "#9198a1"
  faint: "#6e7681"
  backdrop: "rgb(1 4 9 / 0.6)"
  now: "#4493f8"
  now-tint: "#121d2f"
  attn: "#d29922"
  del-bg: "#25171c"
  del-fg: "#f85149"
  danger: "var(--nx-del-fg)"
  c0: "var(--nx-surface)"
  c1: "#033a16"
  c2: "#196c2e"
  c3: "#2ea043"
  c4: "#56d364"
  ok: "#238636"
  ok-fg: "#3fb950"
  on-ok: "#ffffff"
  ok-press: "var(--nx-c2)"
  ok-hover: "color-mix(in srgb, var(--nx-ok) 85%, var(--nx-bg))"
  on-acc: "#0d1117"
  add-bg: "#12261e"
  add-fg: "var(--nx-ok-fg)"
  s1: "#3fb950"
  s2: "#4493f8"
  s3: "#db6d28"
  s4: "#ab7df8"
  s5: "#db61a2"
  s6: "#39c5cf"
  s7: "#d29922"
  s8: "#8b949e"
  s9: "#a5d6ff"
  body-0: "#262c36"
  body-inert: "#1b222c"
  media-ground: "#ffffff"
  bg-light: "#fcfcfd"
  surface-light: "#f6f8fa"
  raised-light: "#eff2f5"
  border-light: "#d1d9e0"
  fg-light: "#1f2328"
  muted-light: "#59636e"
  faint-light: "#818b98"
  backdrop-light: "rgb(31 35 40 / 0.5)"
  now-light: "#0969da"
  now-tint-light: "#eef5fe"
  attn-light: "#9a6700"
  del-bg-light: "#ffebe9"
  del-fg-light: "#b3202b"
  c0-light: "#eff2f5"
  c1-light: "#aceebb"
  c2-light: "#4ac26b"
  c3-light: "#2da44e"
  c4-light: "#116329"
  ok-light: "#1f883d"
  ok-fg-light: "#1a7f37"
  on-ok-light: "#ffffff"
  ok-press-light: "color-mix(in srgb, var(--nx-ok) 70%, var(--nx-fg))"
  ok-hover-light: "color-mix(in srgb, var(--nx-ok) 85%, var(--nx-fg))"
  on-acc-light: "#ffffff"
  add-bg-light: "#dafbe1"
  s1-light: "#1a7f37"
  s2-light: "#0969da"
  s3-light: "#bc4c00"
  s4-light: "#8250df"
  s5-light: "#bf3989"
  s6-light: "#1b7c83"
  s7-light: "#9a6700"
  s8-light: "#6e7781"
  s9-light: "#0a3069"
  body-0-light: "#dde3e9"
  body-inert-light: "#eaeef2"
typography:
  body:
    fontFamily: 'var(--font-mona-sans, "Mona Sans"), -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'
    fontSize: "17px"
    lineHeight: 1.29
    letterSpacing: "-0.01em"
  display:
    fontSize: "56px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.02em"
  briefing-title:
    fontSize: "32px"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.015em"
  entry-title:
    fontSize: "28px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  today-title:
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  headline:
    fontSize: "24px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  live-figure:
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.1
  readout:
    fontSize: "28px"
    fontWeight: 700
  readout-large:
    fontSize: "40px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.02em"
  numeral:
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.1
  title:
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.3
  row-title:
    fontSize: "17px"
    fontWeight: 500
    lineHeight: 1.3
  box-head:
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
  button:
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.2
  button-sm:
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.2
  button-xs:
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.2
  input:
    fontSize: "17px"
  secondary:
    fontSize: "15px"
    lineHeight: 1.3
  label:
    fontSize: "13px"
    fontWeight: 600
  caption:
    fontSize: "13px"
    lineHeight: 1.35
  tab:
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
rounded:
  nx-r: "6px"
  nx-r-overlay: "12px"
  nx-r-pill: "99px"
  nx-r-circle: "50%"
  nx-r-cell: "2px"
  nx-r-value: "3px"
spacing:
  bottom-nav-height: "56px"
  safe-bottom: "env(safe-area-inset-bottom, 0px)"
  safe-top: "env(safe-area-inset-top, 0px)"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    typography: "{typography.button}"
    rounded: "{rounded.nx-r}"
    padding: "0 14px"
    height: "44px"
  button-press:
    backgroundColor: "{colors.raised}"
  button-primary:
    backgroundColor: "{colors.ok}"
    textColor: "{colors.on-ok}"
    rounded: "{rounded.nx-r}"
    padding: "0 14px"
    height: "44px"
  button-primary-press:
    backgroundColor: "{colors.ok-press}"
  button-primary-hover:
    backgroundColor: "{colors.ok-hover}"
  button-tinted:
    backgroundColor: "{colors.add-bg}"
    textColor: "{colors.fg}"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.fg}"
  button-sm:
    padding: "0 10px"
    height: "44px"
  button-xs:
    padding: "0 8px"
    height: "44px"
  icon-button:
    textColor: "{colors.fg}"
    rounded: "{rounded.nx-r}"
    width: "44px"
    height: "44px"
  link:
    textColor: "{colors.now}"
    height: "44px"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    typography: "{typography.input}"
    rounded: "{rounded.nx-r}"
    padding: "0 12px"
    height: "44px"
  box:
    rounded: "{rounded.nx-r}"
  box-head:
    backgroundColor: "{colors.surface}"
    typography: "{typography.box-head}"
    padding: "10px 12px"
  row:
    textColor: "{colors.fg}"
    padding: "8px 12px"
    height: "56px"
  row-press:
    backgroundColor: "{colors.raised}"
  row-danger:
    textColor: "{colors.danger}"
  label:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.nx-r-pill}"
    padding: "0 8px"
    height: "22px"
  chip:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.nx-r-pill}"
    padding: "0 7px"
    height: "20px"
  chip-up:
    backgroundColor: "{colors.add-bg}"
    textColor: "{colors.ok-fg}"
  count:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
    rounded: "{rounded.nx-r-pill}"
    padding: "0 8px"
  check:
    rounded: "{rounded.nx-r}"
    size: "24px"
  check-done:
    backgroundColor: "{colors.ok}"
    textColor: "{colors.on-ok}"
  switch-track:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.nx-r-pill}"
    width: "40px"
    height: "22px"
  switch-track-on:
    backgroundColor: "{colors.ok}"
  segmented:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.nx-r}"
    padding: "2px"
  segmented-selected:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
  stepper:
    backgroundColor: "{colors.surface}"
    typography: "{typography.live-figure}"
    rounded: "{rounded.nx-r}"
    height: "48px"
  tab:
    textColor: "{colors.muted}"
    typography: "{typography.tab}"
    height: "44px"
  tab-active:
    textColor: "{colors.fg}"
  tab-pill:
    backgroundColor: "{colors.ok}"
    textColor: "{colors.on-ok}"
    rounded: "{rounded.nx-r-pill}"
    width: "52px"
    height: "30px"
  sheet:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    rounded: "{rounded.nx-r-overlay}"
    padding: "0 16px"
  dialog:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    rounded: "{rounded.nx-r-overlay}"
    padding: "16px"
    width: "min(88vw, 320px)"
  toast:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.nx-r}"
    padding: "10px 14px"
  graph-square:
    backgroundColor: "{colors.c0}"
    rounded: "{rounded.nx-r-cell}"
  diff-was:
    backgroundColor: "{colors.del-bg}"
    textColor: "{colors.del-fg}"
    rounded: "{rounded.nx-r-value}"
    padding: "0 4px"
  diff-now:
    backgroundColor: "{colors.add-bg}"
    textColor: "{colors.add-fg}"
    rounded: "{rounded.nx-r-value}"
    padding: "0 4px"
  page:
    width: "560px"
    padding: "calc(var(--sat) + 8px) 16px 24px"
---

# Design System: CycleFit

## Overview

**Creative North Star: "Contribution log"**

Training is drawn as a contribution graph. Every trained day is a square and every finished set deepens it one level, so the history is the interface. The screens sit on neutral grounds and are built from one structural piece: a box with a 1px border, 6px corners and a grey header over its rows. Colour carries three meanings and nothing else. One four-level ramp means work done. Blue (`now`) means where you are now: today's square, the current set, the text caret and keyboard focus. Red appears as the old value in a diff and for errors and danger; the one exception is the chip that marks a deload week (Chips).

The world is dense and quiet. It is read at arm's length between sets, one-handed, with a few seconds of attention, so every control is at least 44px tall and every value sits in a row a thumb can hit. Planning, review, stats and settings use the same boxes and rows at the same density. Dark and light themes both ship. Eight accents are kept, each a four-shade ramp that re-tunes only the ramp, never the grounds; lime is the default.

The app mark is "The fortnight": two weeks of seven days, each a square shaded on the ramp, drawn from the same tokens as the graph so it follows the accent and the theme. It depends on no letter of the product name.

**Key Characteristics:**

- Neutral grounds, 1px bordered boxes with 6px corners (12px for overlays), a grey header over each box's rows.
- One four-level ramp for work done; blue for now; red only for the old value, errors and danger.
- Eight accents, each re-tuning only the ramp; lime by default; dark and light themes.
- Mona Sans throughout, sentence case throughout, proportional figures inside pages.
- 44px minimum tap height on everything a finger reaches.
- Motion for state changes only, and none under prefers-reduced-motion.

## Colors

A GitHub-like neutral palette with one working ramp, one "now" blue and red held back for loss and danger.

### Primary

- **Lime work ramp** (`c0` to `c4`): the four levels of work done, plus `c0` for an empty day. Fills the graph's squares, the fortnight mark and a day's square on Today as its sets go in. The workout's cycle strip does not fill: it shows position, and the header counts the sets. A level is a measure of work, never decoration.
- **Filled control green** (`ok`): the one filled control per view: the primary button, a done check, a switch that is on, the centre tab pill. Text on it is `on-ok`. Under a finger it takes `ok-press`; under a pointer, `ok-hover`.
- **Ramp as text** (`ok-fg`): the ramp colour used as text on a ground: links in running text, a "go" icon button, a row's check mark, the slider fill. `on-acc` is text on an `ok-fg` fill.
- **Added value** (`add-bg`, `add-fg`): the new value in a diff, the tinted button and the "up" chip.

### Secondary

- **Now blue** (`now`, `now-tint`): where you are now. Today's square and the current set carry a 2px ring of it; the caret, the keyboard focus ring, a text link, the pressed underline tab and the recording ring on the centre tab pill use it. `now-tint` is its quiet wash behind a note that speaks to the current moment.
- **Waiting amber** (`attn`): something waiting on you, such as a run that needs a file or a review. It is a state marker, not an accent.

### Tertiary

- **Old value red** (`del-bg`, `del-fg`): the value that goes in the engine's two-line diff. `danger` points at the same red for destructive actions and error text, so the choice is made once.
- **Chart series** (`s1` to `s9`): the data hues for a chart that stacks categories (the volume trend's regions), each 3:1 or better on the chart ground in both themes. The set carries no red.
- **Body map grounds** (`body-0`, `body-inert`): an untrained muscle region, and the parts that carry no training at all.

### Neutral

- **Ground** (`bg`): the page, sheets, dialogs, inputs, the tab bar and the workout header.
- **Box header grey** (`surface`): box headers, a button at rest, the stepper, toasts.
- **Pressed grey** (`raised`): the pressed state, pills, counts, tracks, the segmented control's well.
- **Line** (`border`): every 1px box border, row divider and bar rule.
- **Ink** (`fg`) and **Secondary ink** (`muted`): text and secondary text; `muted` clears 4.5:1 on every ground.
- **Faint outline** (`faint`): outlines of empty controls (an unchecked box, an off switch, a text field) and scrollbars, at 3:1 against every ground. Never text.
- **Backdrop** (`backdrop`): the dim behind a sheet or dialog.
- **Media ground** (`media-ground`): white behind the exercise animations, which are drawn on white.

Every light value is the `-light` key of the same name, switched on `:root[data-theme="light"]`.

### Named Rules

**The Three Meanings Rule.** The ramp means work done, blue means now, red means the old value or danger (the deload and down-a-step chips are the one exception). Outside the waiting amber, the chart series and the body map, no other colour appears on the screen. A third-party brand mark keeps its own colours and is not counted: YouTube's red play logo marks the exercise video buttons, and its red stays inside the mark while the button around it is an ordinary one.

**The Ramp-Only Accent Rule.** Each of the eight accents (lime, sky, orange, violet, pink, red, teal, gold) keeps lime's lightness at every level and swaps only the hue. Only `c1` to `c4`, `ok`, `ok-fg`, `on-ok`, `on-acc` and `add-bg` move; the grounds stay the same under every accent, and so does "now" except under sky, where it falls back to the ink. Under red, the diff's old line goes neutral and `danger` takes the ramp's text colour.

**The One Filled Control Rule.** Only `ok` fills a control. Everything else is a ground, a line or ink.

## Typography

**Display Font:** Mona Sans (with -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif)
**Body Font:** Mona Sans
**Label/Mono Font:** ui-monospace, "SF Mono", Menlo, monospace, only for text that must show every character distinctly: a pasted token, the invite link, the licence text and a failed operation's payload.

**Character:** One grotesque at every size, weight doing the hierarchy. Tight tracking (-0.01em) on the body and the headings keeps it compact at arm's length.

### Hierarchy

Each size below is its size at the default system text size. Every one follows the text size the person sets on their device (see the System Text Size Rule).

- **Display** (700, 56px, 1): the running work timer's clock. Nothing else is this big.
- **Briefing title** (700, 32px, 1.1): the day's name heading the Start tab when there is a workout to start.
- **Entry title** (700, 28px, 1.15): the heading under the mark on sign-in, register and install.
- **Today title** (700, 26px, 1.2): the day's workout on Today ("Push", "Rest day"), under the greeting, which is one Secondary line above it.
- **Headline** (700, 24px, 1.2): a page's `h1` and the workout header's session name.
- **Live figure** (700, 22px): a stepper's value and the rest clock.
- **Numeral** (600, 22px, tabular): a set's weight and reps.
- **Readout** (700, 28px) and **Readout large** (700, 40px, 1, tabular): a body-weight reading, in the weigh-in sheet and on the Stats trend.
- **Title** (700, 17px, 1.3): a sheet's or dialog's heading.
- **Body** (17px, 1.29, -0.01em): the page base.
- **Row title** (500, 17px, 1.3) and **Secondary** (15px, 1.3, muted): a row's two lines.
- **Box head** (600, 15px, 1.3) and **Button** (600, 17px, 1.2; 15px small, 13px extra small).
- **Input** (17px): text fields; 16px or more keeps iOS from zooming on focus.
- **Label** (600, 13px): pill labels, chips, stepper labels, column heads.
- **Caption** (13px, 1.35, muted): timestamps, footnotes, chart ticks.
- **Tab** (500, 13px, 1; 600 when current): the tab bar's names.

### Named Rules

**The iOS Scale Rule.** Text follows the iOS standard: body 17, a secondary line 15, and nothing below 13 at the default text size. Every size is a role token (`--nx-fs-*`, icons `--nx-icon-*`) declared once in the stylesheet's `:root`; a rule or a component reads a token and never writes a literal. A role that has no token yet gets one before it gets a size.

**The System Text Size Rule.** Text follows the text size the person chose for their device, and nothing changes at the default. Each role token is its default px divided by the root's default size (`--nx-type-base`, 16 in a browser and 17 on iPhone and iPad, where the root takes the Dynamic Type size), in `rem`, so at the default it computes to exactly the px listed above. Each size stops growing at 135% of its default (`--nx-type-cap`): far enough that the largest standard settings read larger, while a set row on a 320px phone still keeps weight, reps and its check on one line; pinch zoom still goes past it. A smaller setting shrinks the text with it, except a text field's own sizes (input, numeral, figure), which never compute below 16px so iOS does not zoom on focus. Only text scales: icons, spacing, radii, hit areas, the bars and breakpoints are px, so a larger setting gives larger words in the same layout. Where larger words no longer fit a line, the line wraps and the page never widens: a settings row's segmented control drops under its title.

**The Sentence Case Rule.** The app uses sentence case throughout: buttons, headings, labels, box heads, tabs. No Title Case, and no uppercase labels.

**The Proportional Figures Rule.** Inside pages, sheets and toasts, figures are proportional by default; Mona Sans draws its tabular zero dotted, which reads as code in a sentence. Only numbers that change in place or line up in columns (clocks, set cells, the set count, diff values) opt into tabular figures. Chrome outside a page (the bars, the coach) lines its figures up.

## Layout

A single column, `560px` at most, centred, padded 16px at the sides, 8px below the top safe area and 24px at the bottom. The same column holds the tab bar row, the rest dock and the coach panel, so every screen has one edge. Long text measures 65ch at most.

Boxes stack in the column, typically 12px apart; inside a box, rows are divided by a 1px line and padded 8px to 12px at the sides. Gaps step through 2, 4, 6, 8, 10 and 12px; 8px is the common one.

The tab bar is fixed at the bottom, `bottom-nav-height` tall plus the bottom safe area, five equal columns. While a rest is owed, the rest dock sits on top of it as one strip, and the page pads itself so its last line clears both. The Start tab's briefing docks its Start button there the same way, as the start dock, so the way in is on the first screen however long the day is; its page pads itself and keeps a keyboard's scroll clear of the dock. The workout header is sticky, owns the top safe area itself and publishes its measured height for the page's top scroll padding, so a field reached by keyboard clears a wrapped title or a status line. On a short screen (480px tall or less, a phone held sideways) it scrolls away with the page instead, and keeps no reserve. While a workout is open on the logger the tab bar is hidden and its height is given back, so the rest dock sits at the screen's edge and a mis-tap cannot leave the set being typed; the logger's own ways out are a home icon and one labelled Finish button in its sticky header (the Finish sheet holds Discard and Abandon as its secondary action) and a "Back to Today" link at the foot, and the Start tab's briefing, which has no workout open yet, keeps the bar. The exercise animation holds a square of its own before the file arrives, and is drawn smaller on a short screen so the open set stays above the dock.

**The Fixed Furniture Rule.** What is fixed at the bottom of the screen says how much room it takes, and one rule makes the page give it back. The root carries three clearances: the tab bar's (`--nx-tabbar-clearance`, its height and the bottom safe area, or the safe area alone where the bar is hidden), a dock's (`--nx-dock-clearance`, set where a dock sits on the bar: the logger, more while the rest dock is up, the Start tab's briefing and the Settings save bar, which measures itself) and the coach bubble's (`--nx-bubble-clearance`, where the bubble shows). The page's bottom scroll padding adds the three, so a field reached by keyboard is never left under any of them, and a page that pads its foot adds the same terms. A new piece of fixed furniture sets its clearance rather than padding pages of its own.

Wider screens keep the column. At 600px and up the library's facets and lists spread; at 768px the coach panel changes shape and stops being modal; at 1000px sheets become a 640px centred panel with side borders and the dialog widens to 360px, and a plan's days get an index standing to the left of the column, clear of it, marking the day in view and today. Narrower, the same plan has a "Jump to day" bar that sticks under the status bar and opens the days in a sheet. Hover styles apply only where there is a pointer (`hover: hover`); a finger gets the press state instead.

## Elevation & Depth

The world is flat. Depth is carried by lines and three grey steps (`bg`, `surface`, `raised`), not by shadow. The one shadow, `0 8px 24px` at low alpha (`--nx-shadow`), belongs to things that float over the page: the dialog, the toast, the coach bubble and panel, and the chart tooltip. A sheet rises over a backdrop with a top border and no shadow; the coach panel, which floats without a backdrop, keeps both.

Rings are not elevation: today's square, the current set and the recording tab pill draw a 1px gap in the ground colour and then a ring of `now`.

### Shadow Vocabulary

- **Float** (`box-shadow: var(--nx-shadow)`): the dialog, the toast, the coach bubble and panel, and the chart tooltip only.

### Named Rules

**The Line Before Shadow Rule.** A box is separated from the page by its 1px border. A shadow means the thing floats over the page; a box in the page's flow never takes one.

## Shapes

Corners are 6px (`nx-r`) on boxes, buttons, inputs, checks, the stepper, the segmented control and focus rings; 12px (`nx-r-overlay`) on overlays: the dialog and the top corners of a sheet. The graph's squares and the fortnight mark's cells are 2px (`nx-r-cell`), the diff's inline values 3px (`nx-r-value`). Pills (labels, chips, counts, the tab pill, the switch track, the sheet grab) are fully round (99px, `nx-r-pill`); knobs and dots are circles (`nx-r-circle`).

Borders are 1px `border`. Buttons, labels and chips draw theirs as an inset line so a filled control can drop it. Lines that draw a box are 1px. 2px is kept for state: the focus ring, the current-day ring, the pressed underline tab, a focused field's or stepper's inset ring, the recording tab pill's ring, and a missed or failed mark.

## Components

Precise and plain: a control looks like a box or a line until it is on, and on is the one green fill.

### Buttons

- **Shape:** gently squared (6px), 44px tall at every size.
- **Default:** header grey with an inset 1px line, ink text, 17px semibold, 14px sides. Pressed: pressed grey.
- **Primary:** filled green (`ok`) with `on-ok` text and no line; `ok-press` under a finger, `ok-hover` under a pointer. One per view.
- **Tinted:** the added-value wash with a 40% ramp line, for a secondary positive action.
- **Danger:** default shape with `danger` text.
- **Ghost:** no ground and no line, pressed grey when pressed, for Edit and inline actions.
- **Small / extra small:** 15px or 13px type (13px is the floor), 10px or 8px sides, the same 44px target.
- **Icon button:** 44px square, 20px icon; the "go" variant draws the icon in `ok-fg` at a heavier stroke.
- **Disabled:** half opacity.

### Chips

- **Label:** a 22px pill with an inset line, muted 13px semibold, optionally led by an 8px ring dot that fills with `now` while sending.
- **Chip:** a 20px pill for a set's kind or a change's kind. The "up" chip takes the added-value wash; the partner chip is pressed grey in ink; the warn chip takes the removed-value wash and marks a removed item, a deload or a step down.
- **Count:** a pressed-grey pill with a muted number.

### Cards / Containers

- **Corner Style:** 6px.
- **Background:** the page ground; the header is header grey.
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 1px `border`, content clipped to the corners.
- **Internal Padding:** header 10px 12px, 15px semibold; rows 8px 12px, at least 56px tall. A footer note sits under the box in 13px muted.
- **Rows:** an optional 28px icon tile on pressed grey, a title and a muted subtitle, then a muted value, a chevron or an `ok-fg` check. A row that navigates is a link, a row that acts is a button, and a tappable row takes pressed grey. A danger row is `danger` text.

### Inputs / Fields

- **Style:** the page ground, a 1px `faint` line, 6px corners, 44px tall, 17px text, muted placeholder. Text areas start at 88px. Search puts a 16px muted magnifier inside the left edge and its own 44px clear button on the right.
- **Focus:** the line turns `now` and doubles with an inset 1px ring.
- **Error / Disabled:** the line turns `danger` with a 15px `danger` message under the field; disabled is half opacity.
- **Stepper:** header grey, 56px minus and plus cells divided by lines, a 22px bold value and a 13px muted unit; the value's focus is an inset 2px `now` ring.
- **Segmented:** a pressed-grey well with 2px padding; the chosen segment is the page ground with an inset line, ink and semibold.
- **Check:** a 24px square in a 44px target (48px on a set's row), a 1.5px `faint` outline when empty, filled `ok` with an `on-ok` tick when done.
- **Switch:** a 40 by 22px pill track, `faint` outline when off, `ok` when on, the knob sliding 18px.
- **Slider:** a 6px pressed-grey track with an `ok-fg` fill and a 20px ink knob.

### Navigation

- **Tab bar:** five tabs, 13px medium muted with a 22px icon; the current tab is ink, semibold, with a 2px stroke. The centre tab is a 52 by 30px green pill (start or resume the workout), carrying a `now` ring while a workout is under way.
- **Underline tabs:** a view switch inside a bar (the sections of Stats) marks the pressed view with a 2px `now` underline.
- **Page header:** a 24px bold title with actions on the right (the Start tab's briefing takes the 32px briefing title, with the day's size in 15px muted under it); the workout header is sticky, with the session name, the elapsed clock, labels and the cycle strip.
- **Links:** `now` blue, 15px semibold, underlined at a 2px offset; the underline thickens to 2px under a pointer. Links in running text take `ok-fg` with no underline.

### Sheets, dialogs, toasts

Sheets rise from the bottom (220ms) on the page ground with a 12px top corner, a 32 by 4px grab and a 17px bold heading. Dialogs are a 12px-cornered bordered box with the float shadow, 16px padding. Toasts are a header-grey bordered box above the tab bar, 15px medium, fading and lifting 4px in 150ms.

### Item menu

One "more" icon button (44px square, three dots) at the top right of an item's head, named "More actions for <item>" unless that reads wrong and the menu is given its own name (the plan page's is "Change plan"). It opens a bottom sheet headed with the item's name and listing its actions as rows, a removing action in `danger` text and an unavailable one at half opacity. The sheet closes before the action it names runs, and Escape, the backdrop or a swipe closes it with nothing run. An item keeps at most one action visible beside the menu: the one it is for (an exercise keeps "Add set").

A plan's header carries the one "Change plan" menu for every change to a live plan (swap two days, rewrite days ahead, reset, end, delete). Each entry opens its flow in a sheet of its own, so one change is in progress at a time and the page keeps showing the plan.

### Status row

One line for what is wrong with the screen, drawn as a label pill (`now` while work is in flight, ink while it waits, `danger` once it has failed) with at most one ghost button beside it. It is silent when nothing is wrong: no pill, no reserved space. Its live region is the screen's one polite live region and stays in the page, empty, so a message that arrives is announced once; the screen does not also toast the same thing. Today's sits at the foot of the screen and speaks for the most urgent of five things: a failed sync, a phone that cannot open today's workout offline (which also counts any changes still waiting to sync, so the count is never hidden), the other sync words, the install hint, the notification prompt.

### Fold

A closed disclosure for what is true but is not the next step: its head is the toggle, 44px tall, with a chevron that turns when it opens and a rule under the head only once there is a body. The review keeps the changes the engine will not make behind one "Why not other changes?" fold per table, so the table lists only the moves that change something.

### Merge box

Where a screen ends in a decision it ends in one box, edged in a quiet green: what the action does, then the one primary button. The plans list's "Cycle finished" box holds a cycle whose days are behind it: its row carries a "Finished" label, and under it sits one primary button that reviews the cycle and plans the next one. A cycle that has been reviewed keeps only a plain "Review" row.

### Contribution graph (signature)

A square a day, a column a week, six months across, oldest on the left. Squares are 2px-cornered, filled from `c0` to `c4` by the work they held; this cycle's squares carry a muted inset outline, future days are empty, and today carries the `now` ring. The same squares, 10px, make the fourteen-day cycle strip on the workout header, where today stays at its ring: the strip says where the day sits in the cycle, and the header says how many sets are done. The Start tab's briefing draws that strip across its box, each square sharing the width up to 36px, with the days ahead filled `c0` rather than outlined, which at that size would read as checkboxes.

### The diff (signature)

A changed load reads as the lines of a diff with its reason: the old value on the old-value red wash, the new value on the added-value wash, both 3px-cornered and in tabular figures, the reason in muted text beneath.

### The fortnight mark

Two rows of seven 10px cells with 3px gaps and 2px corners, rest days raised a step off the ground with a 1px line, work days on the ramp. It heads the entry screens at 110px wide and is the app icon.

### Entry and set-up screens

Sign-in and register are a narrow 400px column under the mark: the entry title, a muted lead, and their fields in a box that deliberately has no box head. That is the entry screens' choice, not an omission. The onboarding flow ends in an "answers" box, headed "Your answers", listing each finished step as a row with its summary and a ghost Edit button per step.

### Icons

One stroke-based set on a 24px grid, round caps and joins, stroke width 1.7 by default (2 to 2.4 where a control is on or small), sized 1em and coloured by the text around it. No emoji anywhere in the chrome. The one filled glyph is YouTube's play mark (`nx-yt-mark`, 20px, 24px in a row), drawn in YouTube's colours as a brand mark rather than as part of the set.

### Motion

State changes only: colours and positions ease over 150ms (`--nx-fast`), sheets and the rest dock rise over 220ms (`--nx-med`), all on `cubic-bezier(0.25, 1, 0.5, 1)`. Marking a set done fills its check in one 150ms fill, and on Today it deepens the day's square the same way. No entrance or loading choreography. Under prefers-reduced-motion every animation and transition is off.

### Named Rules

**The One Menu Per Item Rule.** An item (an exercise, a plan, a message) carries one "more" menu for everything beyond its main job, and the item's own row shows only that job. No item lines up its secondary actions as buttons: a second visible button beside the main one is a menu entry that has not been moved yet.

**The One Counter Per Screen Rule.** A screen counts a thing once. Done over total lives in one place (the workout header's "3 / 12", read aloud as "3 of 12 sets done"), and no card, bar, fold or caption repeats it in another form. A strip that shows position, such as the cycle's squares, shows position and not progress.

## Vocabulary

The app talks about training in the words a lifter uses between sets, not the words the engine uses to store and sync it. One word per idea, the same on every screen. A screen that needs a term this table does not hold adds it here first.

| Say                                                                                                                                                                                                                                                                                                                                              | Never on the surface                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **Target**: what the plan asks for on a set.                                                                                                                                                                                                                                                                                                     | Captured target, inherited target, planned working set, prescription, target snapshot                      |
| **Why**: the reason a target moved, behind a "why" control, in a sentence.                                                                                                                                                                                                                                                                       | "Captured at workout start", "progression is not graded", strategy names                                   |
| **Workout**: one trained day.                                                                                                                                                                                                                                                                                                                    | Session (except in a route or a test id)                                                                   |
| **Unplanned workout**: a workout logged outside the plan; the button is Log a workout.                                                                                                                                                                                                                                                           | Ad-hoc, freestyle, off-plan session                                                                        |
| **Change**: one thing recorded that has not reached the server yet.                                                                                                                                                                                                                                                                              | Operation, op, op kind (`start_session`, `complete_set`), queue, outbox, payload                           |
| **Saved, Saving, Offline, Pending sync, Sync failed**: the five sync words, as written in docs/OFFLINE_SYNC.md.                                                                                                                                                                                                                                  | Any other word for the same state (Queued, Syncing, Uploaded)                                              |
| **Standard plan**: the plan the app builds by its own rules, and its label on the plan list.                                                                                                                                                                                                                                                     | Deterministic plan, Starter template                                                                       |
| **Feel**: Hard, Right, Easy — how the last reps of a set felt; Right is the same as no tap.                                                                                                                                                                                                                                                      | RIR, RPE, Reps in reserve, Reps left                                                                       |
| **Down a step**: the weight taken off because two workouts in a row ended Hard.                                                                                                                                                                                                                                                                  | Deload, stall (a deload is the word for a stalled lift only)                                               |
| **Review this cycle**: the tap on Today and the plan list that reads the finished cycle.                                                                                                                                                                                                                                                         | Compute review                                                                                             |
| **Finished**: a cycle whose days are behind it.                                                                                                                                                                                                                                                                                                  | Ended                                                                                                      |
| **Last**: what the lifter did last time on this exercise.                                                                                                                                                                                                                                                                                        | Previous performance, history prefill                                                                      |
| **Miss**: an exercise finished with a set short or unticked.                                                                                                                                                                                                                                                                                     | Failed, failure, graded                                                                                    |
| **3 × 8–12 · 60 kg**: a target written short, by one formatter on every screen: a spaced multiplication sign, an en dash for a range, the unit after a space, "3 × 45 s" for time. In a sentence it is "3 sets of 8–12 at 60 kg"; a screen reader hears "3 sets of 8 to 12 at 60 kilograms".                                                     | 3x8-12, 3 sets × 50s, 4 × 65 kg × 8, 3×12 at 80 kg, 60kg                                                   |
| **Each side**: one-sided work, said after the target ("3 × 8 · 60 kg · each side").                                                                                                                                                                                                                                                              | Unilateral, per side, L/R                                                                                  |
| **Tempo 3010**: a tempo every working set shares (every warm-up's when there are only warm-ups), said once after the target on Plan, Today, the briefing and the logger's header ("3 × 8 · 60 kg · Tempo 3010"); a screen reader hears "at tempo 3 0 1 0". When the sets' tempos differ, Plan lists one per set and the other screens show none. | Tempo under every set, 3-0-1-0                                                                             |
| **Assistance**: the weight a machine takes off ("20 kg assistance"); **+10 kg** is weight added to bodyweight.                                                                                                                                                                                                                                   | Assist, assisted load                                                                                      |
| **No rest**: a rest of zero after an exercise.                                                                                                                                                                                                                                                                                                   | Rest 0:00                                                                                                  |
| **Workout length**: the minutes a workout may run.                                                                                                                                                                                                                                                                                               | Session length, session time                                                                               |
| **Rule names**: Set by you, Add weight, Reps, then weight, Last set all out, Longer holds, Reps, sets, then weight, More reps, Share of your max, Training max, More sets, 5/3/1 waves. Sets with targets of their own are the lifter's: "You set each one yourself; the app will not raise them for you."                                       | Manual, Linear, Double progression, AMRAP-based, Percentage of max, Volume progression, manual progression |
| **This server**: where the app runs, said only when a feature is switched off there ("Kai is switched off on this server").                                                                                                                                                                                                                      | Deployment, a path in the repository                                                                       |
| **Type, Sides**: the Library's names for how an exercise is trained and whether it works one side at a time.                                                                                                                                                                                                                                     | Modality, Laterality                                                                                       |
| **Waiting**: an inspiration entry not yet analysed.                                                                                                                                                                                                                                                                                              | Queued                                                                                                     |

Errors say what failed, then what to do, in the same words: "This browser cannot save workouts on this device. Try another browser." Never a status code, an internal code or an error class as the message ("Request failed (500)", `PASSKEY_RP_ID`), and never a cause the app cannot know: a failed save says nothing was recorded, not that the network dropped.

## Do's and Don'ts

### Do:

- **Do** build every screen from bordered boxes: 1px `border`, 6px corners, a header-grey head over rows divided by 1px lines.
- **Do** keep every tappable control at least 44px tall, whatever its type size.
- **Do** use the ramp only for work done, `now` only for where the user is, and red only for the old value, errors and danger.
- **Do** draw keyboard focus as the 2px `now` outline at a 2px offset. Inside anything that clips (a box, a day, the stepper, a sheet, a scrolling strip) the ring is drawn inside the control instead: the container sets `--nx-ring-offset: -2px` and every ring reads it. Two kinds of control keep the ring outside: one filled green (the primary button, a pressed scale cell), where blue on the fill is too faint, and one that marks its own selection with an inset ring (the accent swatch, the gym type).
- **Do** keep every state visible under forced colours (Windows high contrast), which strips fills and inset rings: a done check, a picked option, a trained square, the current tab, an open set and keyboard focus each keep a real border or a `Highlight` fill, and a filled selected state keeps its own label colour so the system does not paint a plate behind it.
- **Do** write buttons, headings, labels and box heads in sentence case.
- **Do** set figures proportional inside pages and opt into tabular figures only for numbers that change in place or line up in columns.
- **Do** make every theme and accent change through the `--nx-*` properties so both themes and all eight accents follow.
- **Do** keep motion to state changes (150ms or 220ms) and turn it all off under prefers-reduced-motion.
- **Do** put an item's secondary actions in its one "more" menu, and say each status once in the screen's one status row.
- **Do** show a count in one place per screen, and write engine terms in the words of the Vocabulary table.

### Don't:

- **Don't** let an accent touch the grounds, the lines or "now"; an accent re-tunes the ramp and nothing else.
- **Don't** fill any control but the one `ok` control, and don't add a hue beyond the ramp, now, the old-value red, the waiting amber and the chart series (a third-party brand mark such as YouTube's logo keeps its own).
- **Don't** use `faint` for text.
- **Don't** put a shadow on anything at rest; shadow is for what floats: the dialog, the toast, the coach bubble and panel, and the chart tooltip.
- **Don't** use Title Case or uppercase labels.
- **Don't** add a box head to the sign-in or register screens.
- **Don't** use emoji or text glyphs as icons.
- **Don't** give an item a second visible action button beside its menu, or repeat a count a header already shows.
- **Don't** toast what the status row is already saying.
