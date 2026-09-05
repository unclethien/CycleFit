---
title: Rebuilding the equipment picker around gym types
date: 2026-09-05
summary: "Replaced the reveal-on-preset equipment card with four gym types over the whole counted catalog, and fixed the two spacing complaints behind it."
---

# Rebuilding the equipment picker around gym types

## What happened

Three screenshots and one prompt: the preset buttons were too close together,
the library header was too close together, and the equipment list "is not as I
mean". The ask was a gym-type picker — name the room, get its kit ticked,
adjust from there, with select all, clear all and a visible count.

The old card had three "Start from …" buttons that each replaced the selection
and revealed only the buckets they touched, hiding the rest behind "Add more
equipment". That reveal was the whole problem: the screen exists to show what
the planner will be allowed to use, and it was hiding two thirds of it.

Three phases. `EQUIPMENT_PRESETS` (bucket unions) became `GYM_TYPES` (curated
slug lists) — buckets say what a thing IS, a gym type says what a ROOM has, and
a hotel gym is dumbbells, a flat bench and a band, which no single bucket
describes. The component lost its only piece of derived visibility state and
now draws the active gym button from `matchesGymType` against the current
selection, so unticking one chip stops the button claiming a gym the user no
longer has. The library header moved from a 10px to a 12px stack.

## What the screenshots found that the plan did not

Two things only showed up once there were pixels.

A chip's background is `--surface`. So is a card's. Inside the picker card the
pills vanished and unticked chips read as loose text — on the one screen whose
entire job is showing what is and is not selected. `--surface-2`, the
nested-fill token, was sitting right there.

`Select all` and `Clear all` are `.btn.xs`, which renders about 30px tall. The
plan's own criterion said 44px.

Both got fixed, and then the criterion got measured rather than eyeballed: a
throwaway Playwright pass read the bounding box plus `::before` inset of all 41
tap areas on `/onboarding` and asserted every one was at least 44px tall and
that no two intersected. That failed first — 39 chips wrapping at an 8px row
gap let adjacent rows claim the same 4px band — which is why `.eqchips` now
takes `gap: 12px 8px`.

The same throwaway spec loaded the e2e database with the real 39-row catalog
before shooting, because the seed carries two pieces of kit and a two-chip
screenshot proves nothing about a wall of thirty-nine.

## What went wrong

The `code-reviewer` subagent finished three times without writing a report —
each run delegated onward and returned an empty result. A fourth attempt would
have been the same prompt again, so the review was done by hand instead and the
report says so in its first paragraph. The tester subagent ran normally.

## Where it landed

`pnpm verify` green (1324 tests), Playwright green (31), screenshots in both
themes checked in. Two commits, unpushed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
