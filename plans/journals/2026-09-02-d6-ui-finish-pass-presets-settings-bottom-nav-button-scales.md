---
title: "D6 UI finish pass: presets, settings, bottom nav, button scales"
date: 2026-09-02
summary: Cooked the four-phase D6 slice on main in six commits; review moved the new option controls from radio to pressed-button semantics.
---

# D6 UI finish pass: presets, settings, bottom nav, button scales

## What happened

The Phase 3 slice D6 plan (`plans/260902-1433-phase-03-slice-d6-ui-finish-pass/`) ran end to end with a code-reviewer and tester pass after each phase, one commit per phase, no push.

- `40fad47` equipment categories and the preset-first picker (data-only backfill of `equipment.category`).
- `e593264` `/settings` preferences screen; onboarding and settings share one equipment writer, equipment stays validated before movement patterns.
- `ac04bce` pure `git mv` of the signed-in routes into `src/app/(app)/`.
- `09356d1` four-tab bottom bar from the `(app)` layout; `/today` and `/workout` stay `force-static` and precached.
- `8e8c50e` five-button scales and label maps for every user-visible enum.
- `19a1df9` parent-plan revision log, whole-app plan row, review reports.

Final gates: `pnpm verify` 73 files / 802 tests, integration 22 / 401, e2e 30 passed.

## Friction worth remembering

- A shell hook refuses any command that names the Next output directory, so stale route types after the `(app)` move could not be deleted. `pnpm exec next typegen` plus a ten-second `pnpm dev -p 3000` run regenerated them; the dev process was tracked and stopped.
- Running the integration project from two processes at once against the shared `cyclefit_test` database produced 42 spurious failures. Subagents now get an explicit "never run integration, verify or e2e concurrently" instruction.
- `pnpm verify` runs `prettier --check` over `plans/`, so subagent reports must be formatted before the gate.
- `ak plan validate` needs the plan directory as an argument; `ak plan update` did not work, front matter was edited directly.

## Decision

The five-point scale and the choice cards were first built as ARIA radios. The reviewer pointed out the controls claim arrow-key navigation they do not implement, and that a radio must not clear when re-activated while the scale is required to clear on re-tap so "unanswered" stays reachable. Both controls now render `role="group"` fieldsets of `aria-pressed` toggle buttons, matching the day and equipment pickers already in the repo. Behaviour unchanged; semantics now honest.

Deferred: the cycle list's status chip and the editor's status sentence remain two label maps for one enum; colour contrast of the five scale steps wants a browser check.

## Next steps

- First phone session: check nothing on `/workout` hides behind the bottom bar with the finish panel open, and whether the bar attracts taps mid-set.
- Manual check of changing units in `/settings` and reopening `/workout`.
- Phase 3 remaining: AI first cycle (4b), rescheduling, physical-device checks, dogfooding.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
