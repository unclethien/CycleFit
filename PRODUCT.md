# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The owner of the instance, plus the few people they invite, training alone
with the app installed to an iPhone home screen. The design is judged in one
moment above all others: mid-session, between sets, in a gym with no signal,
with sweaty hands, a timer running and a few seconds of attention to spare.
Planning, review, stats and settings are read later, seated and online, and
come second. (Confirmed 2026-09-25.)

## Product Purpose

A self-hosted, offline-first workout tracker built around 14-day training
cycles. The primary loop is open, today's workout, start, log sets,
rest or continue, finish. Success is that the lifter never feels they are
operating an AI dashboard, a spreadsheet or an analytics app: it feels like a
precise gym logbook, and the intelligence stays behind the scenes.

## Positioning

Training in 14-day cycles, judged from the lifter's own numbers. A
deterministic engine decides progression, stalls, deloads and records; the AI
only chooses among moves the engine already approved, and the app stays fully
useful when AI is off. Previous cycles and logs are immutable. (Confirmed
2026-09-25 as the claim the identity carries; offline and self-hosting are
true but secondary.)

## Operating Context

- Installed PWA on iPhone; the gym has no internet. Every set is written to
  the device before the network, and sync states (Saved, Saving, Offline,
  Pending Sync, Sync Failed) must never claim server persistence for
  local-only data.
- One-handed use between sets, often with the phone on a bench or rack.
- Units: kilograms or pounds per profile; how a set felt as an optional Hard,
  Right or Easy tap, which steers the next weight; unilateral exercises log
  left and right.
- A cycle ends with a review: the engine emits allowed changes, the AI
  proposes the next cycle from them, and the user reviews, edits, rejects,
  regenerates or approves.

## Capabilities and Constraints

- Stack is fixed by the existing codebase (Next.js App Router, React,
  Tailwind v4, Serwist). `/today` and `/workout` are static, precached
  shells; theme and accent are applied before paint from the profile.
- Behaviour, routes, data model, API and AI are out of scope for visual work.
  Test ids, roles and accessible names are contracts.
- Terminology: cycle (14 days), plan week, workout day, block, set, check-in,
  rest day, swap two days, short on time, cycle review, Knowledge Base,
  Inspiration Inbox.
- **Undecided: the product name.** The user is considering renaming
  (2026-09-25). Until decided, "CycleFit" is the working name and no visual
  world may depend on the wordmark's letters.

### Design constraints (lifted from ak:frontend-design)

Dials for this product UI: variance 3, motion 2, density 6.

- Motion is state-conveying only, 150 to 250 ms; never page-load
  choreography. Every animation has a `prefers-reduced-motion` alternative.
- Body text may use a system stack; a system face as display type needs a
  stated exception.
- Absolute bans, each with the exception path "the user explicitly asked, or
  the existing brand genuinely uses it", stated out loud:
  - Fonts: Inter, Roboto, Arial or system-ui as display type; Fraunces, Space
    Grotesk, Playfair Display, Instrument Serif; display fonts in labels,
    buttons or data.
  - Colour: purple gradient on white; raw `#000` or `#FFF`; oversaturated
    evenly distributed palettes; cream or beige by default; mixed warm and
    cool greys; full-saturation accents on inactive elements.
  - Surfaces: coloured side-stripe borders over 1px; gradient text;
    glassmorphism as default; ghost cards (1px border plus wide soft shadow);
    24px+ card radius; stripe backgrounds; decorative grid-line backgrounds;
    neon outer glows; custom cursors.
  - Layout: identical icon-heading-text card grids; eyebrow kicker on every
    section; numbered markers as scaffolding; `h-screen`; big rounded icon
    above every heading.
  - Components: default unstyled shadcn; mixed icon families; monospace as
    costume; custom scrollbars and reinvented form controls; a modal as the
    first thought.
  - Content: placeholder names, lorem ipsum, round fake numbers, AI copy
    clichés ("Elevate", "Seamless", "Unleash", "Empower", "Supercharge"),
    meta-labels, em-dashes in UI copy.

### Pre-finish checklist

Applies to copy and UI the redesign writes; existing copy stays unless the
user approves, because tests assert on it.

1. Em-dash count in new visible copy is 0; banned-word grep is 0.
2. Every spacing value sits on the 4pt scale; every colour and size traces to
   a token.
3. No raw `#000` or `#FFF`; neutrals are tinted from one family; the accent
   covers at most 10% of a surface unless the world declares otherwise.
4. One depth strategy, one radius system, one theme per screen.
5. Every interactive element has hover, `:focus-visible` and active states;
   the focus ring is visible; touch targets are at least 44px; inputs are at
   least 16px.
6. No `transition: all`; easings come from tokens; a reduced-motion
   alternative exists; content is visible without JS or animation.
7. Content is realistic and domain-specific.
8. Verified at 375px: no horizontal scroll, and the layout composes rather
   than shrinks.
9. Body text contrast is at least 4.5:1, including muted text and
   placeholders, against their real backgrounds.
10. Squint test, delete test, and concept veto (with the name covered, it
    still reads as this product's cycle-and-engine logbook, not a generic
    tracker).

## Brand Commitments

- Standing preference (chosen 2026-09-25, after the direction round): the
  product sits alongside GitHub and openGym, and their craft level is the bar.
  The training log is the signature, drawn like GitHub's contribution graph:
  every trained day is a square, the fortnight is a strip of fourteen, and more
  work reads as a deeper shade. Played straight, at full fidelity.
- Nothing is copied from the openGym look being replaced: no logo, stylesheet,
  component or asset carries over, only the feel the user asked for. The name
  itself may still change.
- Licence and credit are not brand but must stay: AGPL-3.0-or-later,
  `NOTICE.md`, and the MuscleMap MIT notice.

## Evidence on Hand

- Real exercise catalogue from a filtered, pinned copy of openGym's exercise
  catalogue (about 4,400 entries, AGPL-3.0) and matched exercise media from
  `hasaneyldrm/exercises-dataset` under that dataset's terms.
- Real long exercise names (for example "Single-Arm Dumbbell Romanian
  Deadlift") and real set data shapes (load, reps, how it felt, left and
  right).
- Absent: users beyond the owner, testimonials, usage numbers, reviews,
  press. Never fabricate them.

## Product Principles

1. The set row is the product. Anything that slows logging a set between
   efforts is wrong, however good it looks.
2. The engine speaks in numbers the lifter can check; the AI never sounds
   like it decided something the engine did not allow.
3. Truth about the device: local-only data is never shown as saved to the
   server.
4. Calm under fatigue: legible at arm's length, one clear next action.
5. The past is immutable: finished cycles and logs read as record, not
   draft.

## Accessibility & Inclusion

WCAG AA: body text at least 4.5:1, touch targets at least 44px, full
keyboard and screen-reader support through existing roles and names, and
reduced motion honoured.
