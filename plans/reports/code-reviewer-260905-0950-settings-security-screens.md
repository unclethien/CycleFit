# Code Review: Settings and Security Screens (openGym grammar rebuild)

## Scope

- Reviewed (read-only): preferences-screen.tsx, security-screen.tsx, licence-sheet.tsx,
  sign-out.ts, settings/page.tsx, next.config.ts, globals.css (settings block),
  the three touched test files, e2e/auth.spec.ts, docs/DESIGN_SYSTEM.md, plus
  context files (controls/list, segmented, stepper, switch, button, text-field,
  number-field, sheet-store, sheets, use-passkey-ceremony, equipment-picker,
  preferences.ts) and the pinned openGym `views/Settings.jsx` / `components/ui.jsx`
  for pattern fidelity.
- Also spot-checked (unchanged, for context only): API routes under
  `src/app/api/settings/**` (auth/rate-limit/last-passkey checks look correct;
  out of scope of this diff).
- Ran: `pnpm typecheck` (clean), `pnpm exec eslint` on all changed files (clean),
  `pnpm exec vitest run --project dom tests/dom/{preferences,security,licence-sheet}-screen*.test.tsx`
  (12/12 passed), `pnpm exec vitest run tests/unit/derived-file-headers.test.ts` (2/2 passed).
  Did not run e2e/integration per instructions (shared DB, another agent owns those).

## Overall Assessment

Solid, faithful port of the openGym Section/Row grammar. Explicit-save flow,
seeding, one-PUT-with-full-body, and the invalidations for `workoutKeys.snapshots()`
/ `onboardingKeys.all` are all correct and covered by tests. Derived-file headers
are complete and consistent (path, 40-hex commit, AGPL-3.0). Server-side auth/
rate-limit/last-passkey guards on the passkey and invite routes are unchanged and
correct. No new lint/type errors.

One real UI regression (duplicate visible label on the rest-timer row) and one
small state-hygiene gap (a stale action error can outlive a later successful
mutation) are worth fixing before ship.

## Critical Issues

None.

## High Priority Findings

None.

## Medium Priority Improvements

1. **Rest-timer row shows two overlapping labels.**
   `src/features/settings/preferences-screen.tsx:289-301`. The `Row` already
   supplies the visible title `"Rest timer"` (`.lrow-t`). Passing
   `label="Rest timer default, in seconds"` to `<Stepper>` also renders that
   text visibly (`src/components/controls/stepper.tsx:47-51`, `.stp-l` — not an
   aria-only caption; see CSS at `globals.css:1093-1096`), so the row prints
   both "Rest timer" and "Rest timer default, in seconds" stacked in a
   two-line block, taller and visually noisier than every other row in this
   section. Every other `Stepper` caller in the codebase (`group-settings-sheet.tsx`,
   `exercise-settings-sheet.tsx`) uses `label` as the row's _only_ caption in a
   grid, not alongside a `Row` that already has its own title — this is the
   first time `Stepper` is nested inside a `Row`, and the combination wasn't
   accounted for. openGym's own rest-timer control (`SelectRow`, `views/Settings.jsx:120-122`)
   had no such duplication because `SelectRow` shows only the `Row`'s own title.
   **Fix**: drop the `label` prop here (the Row's title already names the
   control) — `aria-label` for the underlying `NumberField` can be sourced
   another way if a distinct accessible name is wanted (e.g. give `Stepper` an
   `aria-label`-only prop, or fall back to `Row`'s own `aria-label`).

2. **Stale action error can survive a later successful mutation.**
   `src/features/settings/security-screen.tsx:87-122`. `rename`, `remove`,
   `revokeInvite` set `actionError` only in `onError`; none of their `onSuccess`
   handlers clear it, and `createInvite`'s `onSuccess` doesn't clear it either.
   `actionError` is only reset from `openPasskey` and `handleAddPasskey`. So: a
   failed rename leaves the error banner (`data-testid="security-error"`) up,
   and a subsequent _successful_ revoke or invite-create leaves that stale
   error message displayed underneath the now-succeeded action, which reads as
   if the new action also failed. **Fix**: `setActionError(null)` in each
   mutation's `onSuccess` (or centrally, before firing any of the four
   mutations).

## Low Priority Suggestions

3. **`outputFileTracingIncludes` key for the settings route, and a silent
   fallback if it's wrong.** `next.config.ts:34-36` uses `"/settings"` for
   `src/app/(app)/settings/page.tsx`. Route groups (`(app)`) are stripped from
   the URL, so this should resolve the same as the existing `"/api/health"`
   entry in the same object (bare route path, no `/page` or `/route` suffix) —
   consistent with that established, presumably already-verified precedent in
   this file. I could not run an actual `pnpm build` in this sandbox (blocked
   tooling) to confirm `NOTICE.md` lands in `.next/standalone/NOTICE.md`.
   Compounding the risk: `settings/page.tsx:28` reads it as
   `.catch(() => null)` with no logging, so if the tracing key were ever wrong
   in a deployed image, the Licence row would silently fall back to its
   no-sheet variant on every instance with nothing to signal the regression.
   Worth a one-time build + `ls .next/standalone/NOTICE.md` check before
   relying on it in production; I don't expect the key itself to be wrong, but
   the failure mode is invisible if it ever is.

4. **Revoke button disables for every invite, not just the one being revoked.**
   `src/features/settings/security-screen.tsx:117-122` defines one
   `revokeInvite` mutation shared by the whole invites list, and each row's
   Revoke button at line 230 disables on `revokeInvite.isPending` — the
   mutation state isn't keyed per invite. An admin revoking invite A has invite
   B's (and every other row's) Revoke button disabled too until A's DELETE
   settles, which reads as an unrelated freeze rather than "this specific
   revoke is in flight." Low impact (a few hundred ms network round trip) but
   cheap to fix — key the pending state off `revokeInvite.variables === invite.id`
   when rendering `disabled`.

## Positive Observations

- `sign-out.ts` extraction removes the old duplicated/`window.prompt` logic
  cleanly and is shared identically by both screens.
- `Row` children render in the documented order (icon → `.lrow-m` → children →
  `.lrow-v` → accessory), so `Segmented`/`Stepper`/`Switch` land correctly
  before the accessory chevron; verified against `list.tsx:76-93`.
- Explicit-save + full-body-PUT + `defaultValues` seeded only after the GET
  resolves (no blank-form-over-real-answers risk) — matches
  `docs/FRONTEND_DATA_ARCHITECTURE.md`'s stated contract and is proven by the
  "PUTs the whole answer" test.
- Derived-file headers are complete and pass both header tests (path, 40-hex
  commit, AGPL-3.0-or-later).
- Passkey remove is properly gated behind a second confirm sheet
  (`confirm-remove-passkey`), and the last-passkey protection stays
  server-enforced, not just a client footer note.
- `.lrow > .btn { width: auto; flex: none }` correctly scopes to the one place
  a `Button` (invite Revoke) sits directly inside a `Row`, without touching
  `Segmented`/`Stepper`/`Switch`, which already size themselves via
  `seg-inline`/`.stp`/`.sw`. At 390px width none of Units/Effort (2-option
  `seg-inline`, `min-width:132px`) or the rest-timer `Stepper` (~130-150px
  minimum) crowds out the row's own title text — no horizontal overflow found.

## Recommended Actions

1. Drop the duplicate `label` on the rest-timer `Stepper`
   (preferences-screen.tsx:290-291); rely on the Row's own title.
2. Clear `actionError` in `rename`/`remove`/`revokeInvite`/`createInvite`'s
   `onSuccess` handlers (security-screen.tsx).
3. Optional: after any real deploy/build, spot-check that `NOTICE.md` lands in
   `.next/standalone` for the `/settings` route; consider logging the read
   failure instead of a silent `catch(() => null)`.
4. Optional: key each invite row's Revoke `disabled` state off
   `revokeInvite.variables === invite.id` instead of the shared
   `revokeInvite.isPending`.

## Metrics

- Type Coverage: `pnpm typecheck` — 0 errors.
- Test Coverage: 12/12 new/updated DOM tests pass; 2/2 derived-header tests pass.
- Linting Issues: 0 (eslint clean on all listed files).

## Unresolved Questions

- None — items 1 and 2 above are concrete, evidence-based findings; item 3 is a
  "verify once at build time" note, not a blocking defect.
