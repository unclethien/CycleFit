# Plan: making CycleFit feel finished — an openGym-informed UI/UX pass

Written 2026-08-29 18:08 America/Chicago, on `cbe1eaa`.
Equipment (§4) and the check-in control (§5) are DECIDED. Sequencing and the
equipment category list remain open — see §7.

## Why this exists

Three observations from the first real browser session, all verified against the
code:

1. **Equipment onboarding asks 39 separate yes/no questions** with no bulk
   option, and promises a settings screen that does not exist.
2. **"How much variety do you want?" is a bare dropdown of raw enum values** —
   `consistent`, `balanced`, `fresh`, `experimental`, lowercase, unexplained.
3. **"The UI seems like it has not finished."** It has not. See §3.

## 1. The openGym boundary — what we may and may not take

openGym is **AGPL v3**. `docs/PRODUCT_SPEC.md` §4 is explicit and this plan does
not touch it:

> Study `github.com/arvids-unavailable/openGym` for product/UX ideas ONLY
> (logging flow, prefilling, timers, PR detection, Wake Lock, PWA behavior,
> passkeys). Never copy source, progression functions, UI components, tests, or
> assets; never fork it.

So: **ideas about what a screen should DO and roughly how it should be laid out
are fair. Its code, components, CSS, icon set, and illustrations are not.** In
particular openGym's hand-drawn icon set is an ASSET — the idea "use one
consistent icon set instead of emoji" is takeable, the icons themselves are not.
Everything below is described as behaviour we would design ourselves.

## 2. What openGym does, and what is worth borrowing

From its README and feature list.

**Its shape:** Home (today's session + bodyweight) → Guided workout → Stats,
with Settings separate. React 19 + Vite, WebAuthn passkeys, PWA. Notably the
same auth model and offline posture CycleFit already chose independently.

### Tier A — worth taking, and relevant before dogfooding

| openGym idea                                                    | Why it matters here                                                                    |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A persistent bottom nav across the core screens                 | The single biggest "unfinished" signal. See §3.                                        |
| **Filter the exercise library to equipment you actually own**   | Directly answers the equipment question — the profile choice does real work, visibly.  |
| A real Settings screen (theme, preferences, wake-lock toggle)   | CycleFit has `/settings/security` only; several settings are already promised in copy. |
| Explanatory microcopy on every choice that shapes the programme | Variety, effort scale, experience level are all currently unexplained.                 |
| Light/dark themes                                               | Cheap, and a gym is a lighting-hostile place.                                          |

### Tier B — good ideas that ALREADY belong to later phases; do not duplicate

- **Activity heatmap (GitHub-style year view)**, **muscle map shaded by work**,
  **e1RM per exercise**, **PR timeline** → Phase 4 already owns PR + e1RM
  detection; Phase 7 §3 already lists "analytics views (volume/muscle trends,
  e1RM charts, PR timeline)". Fold the heatmap and muscle map into Phase 7's
  list rather than inventing a new home for them.
- **Rest-timer alerts with the app closed (push)**, **importers (FitNotes,
  Strong, Hevy)**, **JSON export/import** → already Phase 7.
- **Animated exercise demos** → `exercise_media` exists; not scheduled. Leave it.

### Tier C — deliberately NOT taking

- **12 languages.** CycleFit is a single-user app for its author. Localisation is
  cost with no user.
- **8 accent colours per profile.** One good theme beats eight configurable ones
  at this stage.
- **Guest mode, admin dashboard, multi-profile.** CycleFit is invite-gated and
  single-user; `user_invites` already covers the one case that matters.

## 3. The gap, stated precisely

**The bottom navigation is not an oversight — it is a recorded deferral whose
reason has now mostly expired.**

`phase-03-workout-logger-with-offline-sync.md:133` already scopes
`Create: bottom navigation layout (src/app/(app)/layout.tsx)`, and line 547
records why it was dropped:

> | The bottom navigation is deferred to the logger slice | Three of its four destinations do not exist yet. Flagged rather than silently dropped. |

That was true then. It is not true now:

| Destination | State                                  |
| ----------- | -------------------------------------- |
| Today       | `/today` — exists                      |
| Plan        | `/plan` — exists                       |
| Library     | `/library` — exists                    |
| History     | `/history` — **D5**, already scheduled |
| Inspiration | Phase 6 — genuinely later              |

So after D5, four of five destinations exist. **The nav is deferred Phase 3
scope, not new scope** — which matters for how it gets scheduled (§6).

Other confirmed gaps: no general settings screen; raw enum values on screen; 1–5
scales with no anchors; no way to bulk-select equipment.

## 4. Equipment — the preset design you asked for

Your shape: _"choose common gym equipment in a commercial gym, then an option to
choose additional equipment they can find or want to try later."_ That is the
right model, and it maps onto something already half-built.

**Finding that makes this cheap: `equipment.category` already exists as a column
and is NULL on all 39 rows.** No migration — this is a data backfill plus UI.

**Decided design (user, 2026-08-29): a preset is a STARTING POINT you then trim,
not a one-tap answer.**

1. **Backfill `category`** across the 39 rows. Candidate buckets:
   `commercial-gym` (barbell, dumbbell, cable, benches, plates, EZ-bar, trap-bar,
   pull-up bar, kettlebell…), `home-basic` (bands, bodyweight, suspension
   trainer, ab wheel…), `specialty` (macebell, indian club, clubbell, bulgarian
   bag, gravity boots, climbing rope, tire, sledgehammer…).
2. **Three preset buttons**: "Commercial gym", "Home / minimal", "Everything".
3. **Choosing a preset selects its bucket AND reveals that bucket as a list of
   checked equipment buttons**, so the user can immediately **uncheck anything
   their particular gym does not have**. This is the part that makes the preset
   honest: no two commercial gyms carry the same kit, and a preset that closed
   itself would be guessing on the user's behalf about equipment that constrains
   every plan generated from here on.
4. **"Add more equipment" expands the remaining categories**, for things they can
   find elsewhere or want to try later.
5. **Wording tells the truth about where it can be changed** — see the open
   question in §7 about whether settings ships in the same slice.

Interaction notes for whoever builds it:

- Switching preset must not silently discard manual unchecks without saying so.
  Simplest honest behaviour: a preset REPLACES the selection, and the button
  reads as a reset ("Start from commercial gym") rather than an additive filter.
- "Everything" selects all 39 and still reveals them for trimming, so it stays
  the same interaction as the other two rather than a special case.
- The existing `ChipField` already does toggling; this is a grouping and preset
  layer above it, not a replacement.

Deliberately **not** defaulting everything to on: the equipment list constrains
every generated plan, so silently claiming a sled and a climbing rope produces
programmes the user cannot perform. A one-tap "Commercial gym" preset gets the
speed benefit without the lie.

## 5. The check-in control — DECIDED: buttons, not a slider

**Decided (user, 2026-08-29, after reading the advice below): a 1–5 row of
buttons per scale, carrying the colour idea. Not a slider.**

Your colour instinct is good and I want to keep it. The problem is the _control_,
for four reasons, one of which is decisive:

1. **The decisive one — a slider cannot say "I didn't answer."** `checkin-form.tsx`
   deliberately distinguishes an unanswered question from a value:
   `setValueAs: nullableNumber`, with the comment _"An unanswered question must
   reach the payload as absent, not as zero: a check-in replaces the whole row,
   so a zero would record 'not sore at all' for someone who did not answer."_ A
   slider always has a thumb somewhere. Give all three a default position and you
   silently manufacture three data points a day that **feed progression
   decisions**. Working around it needs a separate "skip" affordance per scale —
   at which point the slider has cost you more than it saved.
2. **Sliders are for continuous ranges.** For five discrete values a segmented
   row is one tap; a slider is touch, drag, release, and check you landed right.
3. **Gym ergonomics.** Sweaty hands, one thumb, phone half-held. Large fixed tap
   targets beat a drag every time.
4. **The polarity trap, which applies to either control.** Energy 5 is good;
   **Soreness 5 is bad**. A single green→red gradient applied to all three scales
   would colour soreness backwards and actively mislead. Each scale needs its own
   direction.

On _"most gym apps don't have this"_ — worth being honest: for a discrete 1–5
rating, that is usually evidence the pattern was tried and abandoned rather than
an opening. The reasons above are most likely why. But the underlying instinct —
_these numbers are meaningless without visual meaning_ — is correct, and the fix
is colour plus labels, not a different input mechanic.

**Concretely:** five buttons per scale, coloured along that scale's own polarity
(green→red for soreness, red→green for energy and sleep), end labels ("None" …
"Very sore"), and **no default selection**, so "unanswered" stays representable.
One tap, unambiguous, accessible, and the data contract is unchanged.

**Build contract for D6:**

- Five buttons per scale, not a select and not a drag.
- Colour runs along each scale's OWN polarity: red→green for Energy and Sleep,
  green→red for Soreness. Never one shared gradient.
- End labels, so the meaning is readable without decoding the colour — the
  colour is reinforcement, not the only channel. Someone red/green colour-blind
  must still be able to answer correctly.
- **No default selection.** `null` must stay reachable, and the existing
  `setValueAs: nullableNumber` contract stays exactly as it is.
- The three scales keep their current names, columns and 1–5 range. This is a
  control and copy change only — no migration, no payload change.

## 6. Where this goes in the plan

Two pieces with different urgency, so I would not put them in one phase.

**A — Slice D6 of Phase 3 (pre-dogfood).** The things that block pleasant daily
use, and the nav that Phase 3 already scoped:

- bottom navigation (`src/app/(app)/layout.tsx`) — after D5, so History is real
- general settings screen (unit system, effort scale, rest default, Wake Lock,
  equipment) — closes the promise onboarding already makes
- equipment presets + `category` backfill
- variety options given real labels and one-line explanations
- check-in scale anchors + colour
- a sweep for any other raw enum value rendered to screen

**B — New Phase 8, post-MVP.** The richer visual work: themes, a consistent icon
set of our own, animated demos. Heatmap / muscle map / e1RM charts do **not** go
here — Phase 4 and Phase 7 already own them; they should be added to Phase 7's
existing list instead.

I would not create a new phase for A. The nav is already Phase 3 scope, and the
rest is small copy-and-control work on screens Phase 3 built — calling it a phase
would overstate it.

## 7. Open questions

1. **Sequencing.** Recommend: D4.3 → D5 → D6 (this) → dogfood deploy. The
   alternative — doing D6 now — is defensible if the rough edges are what is
   stopping you using the app, but it delays closing the logger against a
   2026-10-15 date that is 47 days out.
2. **Does the settings screen ship inside D6?** If not, onboarding's wording must
   stop promising it. Building it is the better answer; the wording fix is the
   cheap one.
3. **Who defines the equipment categories?** Still open, and the one thing that
   blocks starting §4. I can draft a `commercial-gym` bucket from the 39 slugs,
   but which kit a commercial gym "has" is a judgement about YOUR gym. Fastest
   path: I draft it, you correct it. Note the decided design softens this — the
   preset is revealed for trimming, so a wrong guess costs a few taps rather than
   a wrong programme.
4. ~~Slider or buttons for the check-in~~ — **DECIDED: buttons** (§5).
5. **Is `/inspiration` in the nav before Phase 6?** A tab that opens an empty
   screen is worse than four tabs. Recommend omitting it until Phase 6.
