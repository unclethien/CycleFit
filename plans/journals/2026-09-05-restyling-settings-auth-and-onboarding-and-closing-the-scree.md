---
title: "Restyling settings, auth and onboarding and closing the screens phase of the openGym look"
date: 2026-09-05
summary: "Settings, Security, Login, Register and onboarding moved to openGym's section-and-row grammar; fields.tsx removed; the remaining-screens phase is done and Stats is next."
---

# Restyling settings, auth and onboarding and closing the screens phase of the openGym look

## What happened

Finished the remaining-screens phase of the openGym look plan: Settings,
Security, Login, Register and onboarding now use the section-and-row grammar the
Library got earlier today, and the old form helper is gone.

- Settings became six Sections. Units and effort live inside Rows as inline
  Segmented controls, the rest timer is a Stepper, keep-awake is a Switch, and
  an About section shows the version and opens the licence text in a sheet.
- Security lost its `window.prompt` rename: passkey rows open a sheet with a
  TextField, a rename button and a remove button that asks once more before the
  DELETE. Revoking an invite only disables the row being revoked.
- Login and Register follow openGym's Login view: centred mark, name, one lead
  line, one primary passkey button, small-print link. The ceremony code did not
  move.
- Onboarding is sections and rows too: experience and variety as checked option
  rows, units and effort as Segmented, days as chips, session length as a
  Stepper, restrictions as a TextField plus a SelectRow sheet.
- `src/features/forms/fields.tsx` is deleted. `FieldError` moved into the
  controls barrel; `five-point-scale.tsx` stays.

## What went wrong and how it was found

- The onboarding route sits outside the `(app)` layout, so the new SelectRow
  sheet had no host and silently did nothing. The reviewer caught it; the fix is
  a one-line `src/app/onboarding/layout.tsx` that mounts `<Sheets />`, plus an
  e2e step that opens the sheet.
- A Stepper inside a Row pushed the row title off the 390 px viewport. Seen in
  the screenshots, fixed with a compaction rule for `.lrow > .stp`.
- The Stepper's visible caption doubled the row title. It gained an `ariaLabel`
  prop so the row keeps one caption and screen readers still get a name.
- The derived-file header guard flagged the licence sheet's docblock for naming
  openGym and AGPL without the marker. Reworded rather than adding a false
  provenance header.
- NOTICE.md read failures were silent. The route now warns and hides the sheet,
  and the auth e2e opens the sheet to prove the standalone output ships the file.

## Decisions

- The licence text is read from disk at request time and traced into the
  standalone output, not bundled as a raw import: one copy, no loader.
- The equipment picker keeps the preset-first chip design from the D6 slice
  instead of the plan's check-list sheet; the presets and their tests are newer
  than the plan text.
- Passkey button labels stay "Sign in with passkey" / "Create passkey".
- Onboarding ids for units, effort, minutes and restriction pattern changed;
  the two e2e specs were updated in the same commit.
- Two Low review findings were accepted as-is: chip markup duplicated between
  the day and equipment pickers, and the "How you log" footer rendering both a
  hint and an error slot.

## Verification

`pnpm verify` green on the final tree (97 files / 1164 tests, lint, typecheck,
format, standalone output). DOM 43 files / 402 tests, unit 54 / 762, Playwright
30 / 30 across six specs. 22 phone-width screenshots in both themes under the
plan's `reports/screens-phase-05/`.

Commits: `2e4d22d` settings, `25140a8` auth and onboarding, `c8c9cc8` design
system doc, `bc81dc5` reports and plan sync. Nothing pushed.

## Next steps

- Phase 6 (Stats): heatmap, muscle map and 1RM curve over `set_logs`
  aggregates; the Stats tab still routes to `/history`.
- Decide whether Phase 5 needs a side-by-side comparison note against
  openGym's demo like Phase 3 has.
- Push when the user asks; the branch carries the whole openGym look series
  unpushed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
