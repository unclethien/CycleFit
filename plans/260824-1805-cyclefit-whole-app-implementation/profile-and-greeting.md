# Profile and greeting slice

## Context and outcome

Phase 3 kept onboarding minimal — "profile basics + equipment + effort scale —
full preference tuning arrives with Phase 4/5 needs"
([phase-03](./phase-03-workout-logger-with-offline-sync.md), assumptions). Later
slices gave `/settings` units, effort scale, rest default, Wake Lock, equipment,
weekly frequency, appearance and the coach's preferences. Four things a user
would call "my profile" never got there, and one of them is wrong for everyone:

| Field               | Today                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| Display name        | Typed once at registration; `/settings` shows it read-only (`preferences-screen.tsx`, Account row)             |
| Primary goal        | Onboarding only; not in `preferencesSchema`                                                                    |
| Training experience | Onboarding only; not in `preferencesSchema`                                                                    |
| Timezone            | Written as `env.DEFAULT_TIMEZONE` at registration (`src/server/auth/webauthn.ts:231`); no writer anywhere else |

The timezone is not cosmetic: every "what is today" decision — the snapshot,
the planner, the rest-day rotation, the coach's `context.today` — reads
`user_profiles.timezone`. A user who is not in Chicago is on the wrong day.

Brainstorm decisions (2026-09-08, user-accepted): enrich what exists rather
than add a login method or a `/profile` page; passkey login stays as it is
(PRODUCT_SPEC §20); onboarding captures the device timezone.

**Outcome.** `/today` greets by time of day and name. Settings → Account renames
the user. Settings gains a Profile section — goal, experience, timezone — saved
through the existing preferences PUT. Onboarding stores the device's timezone
instead of the deployment default.

## Constraints

- Device clock decides the greeting bucket, as `formatToday()` already decides
  the date line: offline the profile is unreachable and the shell must still
  render (PWA.md §2). Signed out or offline, the greeting is the bare
  time-of-day phrase — today that slot says "Today".
- The name lives on `users`, not `user_profiles`, and `savePreferences`
  replaces the profile columns wholesale. The name therefore gets its own
  `PUT /api/settings/account`, guarded like every mutation here
  (`enforceRateLimit(MUTATION_RATE_LIMIT)` → `requireApiUser` → `parseJsonBody`).
- The `z.string().trim().min(1).max(80)` name rule is duplicated in
  `src/app/api/auth/webauthn/options/route.ts:24` and
  `.../verify/route.ts:40`. It moves to one shared schema all three routes import.
- Goal, experience and timezone join `preferencesSchema` as **optional** fields
  — "omission means preserve" is the established contract for old clients
  (`coachName` comment in `src/lib/settings/preferences.ts`). No new column,
  no migration.
- Timezone: the **select list** comes from `Intl.supportedValuesOf("timeZone")`;
  **validation** accepts any id `new Intl.DateTimeFormat("en-US", { timeZone })`
  will construct, because a device may report an alias (`Asia/Calcutta`) the
  canonical list omits, and refusing the user's own device zone would be
  absurd. Never store an id that fails construction — the planner does date
  math with it.
- Onboarding sends `Intl.DateTimeFormat().resolvedOptions().timeZone`; the
  field is optional in `onboardingSchema`, so a client that sends nothing keeps
  `DEFAULT_TIMEZONE` and the existing route tests stay meaningful.
- No back-fill of existing rows. Existing zones are valid and editable.
- Settings stays online and DB-authoritative; the logger sees a changed
  timezone on its next snapshot read (`ProfileSnapshotSettings` already
  carries it). Changing the zone mid-cycle moves which calendar day is "today";
  that is the correct behaviour, and the Settings row says so in one line.
- Repository rules: preserve another agent's edits, stage explicit paths, no
  `pnpm build` while a `next dev` holds `.next`, conventional commits with no
  AI references, back up before any database change (none is planned).

## Non-goals

Second login method (§20 requires an ADR) · `/profile` route or avatar ·
caching the display name for the offline greeting · back-filling timezones ·
welcome-back or notification screens · auto-switching the zone when the device
moves (the user changes it in Settings).

## Design

### Greeting

`src/lib/today/greeting.ts` — pure, clock-injected:

```ts
export type Greeting = "Good morning" | "Good afternoon" | "Good evening";
/** 05:00–11:59 morning, 12:00–16:59 afternoon, otherwise evening. */
export function greetingFor(hour: number): Greeting;
export function greetingLine(greeting: Greeting, name: string | null): string; // "Good morning, Thien" | "Good morning"
```

`TodayScreen` (`src/features/today/today-screen.tsx:134`) replaces
``user ? `Hi ${user.displayName}` : "Today"`` with
`greetingLine(greetingFor(new Date().getHours()), user?.displayName ?? null)`.
The hour comes from `useSyncExternalStore` with a `null` server snapshot, so
the `force-static` shell — rendered once at build time and precached — says
"Today" and the greeting appears on the client's first render (the same reason
the date line waits for the session query; a clock read during the static
render produced a hydration mismatch on 2026-09-08). The `today-greeting` test
id stays. The onboarding-redirect branch (`<h1>Today</h1>` at line 120) is a
screen with nothing to click and keeps its heading.

### Display name

- `src/lib/auth/display-name.ts`: `export const displayNameSchema = z.string().trim().min(1, …).max(80, …)`.
  Both WebAuthn routes import it; behaviour unchanged.
- `src/server/repositories/account.ts`: `renameUser(userId, displayName): Promise<SessionUser>`
  — `update users set display_name … where id = $1 returning …`; throws a
  named error when no row matched (deleted between auth and write, same
  reasoning as `findPreferences`).
- `src/app/api/settings/account/route.ts`: `PUT { displayName }` →
  `{ user: SessionUser }`. Rate-limit key `"account-save"`.
- UI: the Account row (`preferences-screen.tsx:118`) becomes tappable
  (`accessory="chevron"`, `testId="account-name"`) and opens a sheet through
  the existing sheet store (`src/features/ui/sheet-store`, as
  `openLicenceSheet` does) with one `TextField` bound to `displayNameSchema`
  and a Save button. On success: `queryClient.invalidateQueries({ queryKey: authKeys.all })`
  so `/today` re-reads the session, then `router.refresh()` so the Server
  Component that passed `displayName` re-renders. Errors render inline with
  `role="alert"`, matching the preferences form.

### Profile section in Settings

- `src/lib/profile/timezone.ts`: `isValidTimeZone(id)` (DateTimeFormat
  construction in try/catch), `timezoneSchema = z.string().refine(isValidTimeZone, …)`,
  `listTimeZones()` (`Intl.supportedValuesOf("timeZone")`, with the current
  value prepended when the list lacks it so the select never shows blank),
  `deviceTimeZone()` (`resolvedOptions().timeZone`, `null` when unavailable).
- `src/lib/onboarding/profile.ts`: export `primaryGoalSchema` and
  `trainingExperienceSchema` (already defined inline at lines 105–113) so
  Settings and onboarding share one rule; add `timezone: timezoneSchema.optional()`
  to `onboardingSchema`.
- `src/lib/settings/preferences.ts`: `primaryGoal`, `trainingExperience`,
  `timezone` — all `.optional()`.
- `src/server/repositories/profile.ts`: `findPreferences` selects the three;
  `savePreferences` sets each only when present (`...(input.timezone !== undefined ? { timezone: input.timezone } : {})`);
  `saveOnboarding` writes `timezone` when present, otherwise leaves the
  registration default.
- `src/features/onboarding/onboarding-form.tsx`: the mutation body gains
  `timezone: deviceTimeZone() ?? undefined`. No new field on screen — the
  device already knows.
- `src/features/settings/preferences-screen.tsx`: new `<Section title="Profile">`
  between Account and General: `TextField` for goal (reuse the onboarding
  field's `aria-invalid`/`FieldError` pattern), `Segmented`/`SelectRow` for
  experience with `TRAINING_EXPERIENCE_LABELS`, `SelectRow` for timezone
  listing `listTimeZones()` with subtitle "Decides which day is today for your
  plan." Seeded from the read like every other field; travels in the one PUT.

### Docs

- `docs/PRODUCT_SPEC.md` §7: profile fields editable in Settings; timezone
  captured from the device at onboarding, default only when the device gives
  none. §13 Today: greeting by time of day and name.
- `docs/DESIGN_SYSTEM.md` Today row: "`.hdr` greeting (time of day + name) + date".
- `docs/FRONTEND_DATA_ARCHITECTURE.md` (or wherever the settings routes are
  listed — discover, do not assume): the account route beside the preferences route.

## Related code files

Create: `src/lib/today/greeting.ts`, `src/lib/auth/display-name.ts`,
`src/lib/profile/timezone.ts`, `src/server/repositories/account.ts`,
`src/app/api/settings/account/route.ts`, `src/features/settings/account-name-sheet.tsx`,
`tests/unit/greeting.test.ts`, `tests/unit/timezone.test.ts`,
`tests/integration/account-route.test.ts`.

Modify: `src/features/today/today-screen.tsx`, `src/features/settings/preferences-screen.tsx`,
`src/features/onboarding/onboarding-form.tsx`, `src/lib/settings/preferences.ts`,
`src/lib/onboarding/profile.ts`, `src/server/repositories/profile.ts`,
`src/app/api/auth/webauthn/options/route.ts`, `src/app/api/auth/webauthn/verify/route.ts`,
`tests/dom/today-screen.test.tsx` (line 175 asserts `"Hi Planner"`),
`tests/dom/preferences-screen.test.tsx`, `tests/unit/preferences-schema.test.ts`,
`tests/unit/onboarding-schema.test.ts`, `tests/integration/preferences-route.test.ts`,
`tests/integration/onboarding-route.test.ts`, `e2e/auth.spec.ts` or
`e2e/planning.spec.ts` (line 159 asserts `toContainText("Planner")` — still
true under the new copy), the three docs above.

## Execution checklist

- [x] Read the installed Next.js guides for route handlers and client
      components (`node_modules/next/dist/docs/`) before writing code
- [x] Greeting module + unit tests for the three buckets and both name states;
      `TodayScreen` uses it; DOM test updated to the new copy, not loosened
- [x] Shared `displayNameSchema` (`src/lib/auth/display-name.ts`); both
      WebAuthn routes import it; `auth-challenges` and `first-user-bootstrap`
      pass unchanged
- [x] `renameUser` + `PUT /api/settings/account`; `account-route.test.ts`
      covers 401 anonymous, 429 with a retry window, 400 on blank/whitespace/
      81-char/null/absent names, the persisted and returned name, and
      `getSessionUser()` reporting it (the guard runs unmocked there)
- [x] Account-name sheet in Settings; DOM test: opens from the `account-name`
      row, refuses an empty name before sending, PUTs to
      `/api/settings/account`, invalidates `authKeys.all`, and keeps the sheet
      open with the reason when the save fails
- [x] `timezone.ts`; unit tests: canonical id accepted, an unlisted alias
      accepted (discovered at runtime — Node 24 lists `Asia/Calcutta`, so the
      case uses whichever of `US/Central`/`Japan`/`GMT`/`Zulu` this ICU omits),
      garbage refused, list carries the current value exactly once
- [x] Shared `primaryGoalSchema`/`trainingExperienceSchema`;
      `preferencesSchema` and `onboardingSchema` extended; schema unit tests for
      presence, absence and an invalid zone
- [x] `findPreferences`/`savePreferences`/`saveOnboarding` read and write the
      three fields; route integration tests: omitted fields preserve stored
      values, sent fields persist and read back, a blank goal is 400 and leaves
      the stored one, onboarding with no zone keeps `DEFAULT_TIMEZONE`,
      onboarding with a zone stores it, an invalid zone is 400 and leaves the
      user un-onboarded
- [x] Profile section in Settings; DOM tests: seeds from the read, travels in
      the PUT, a cleared goal is an omission rather than a blocked save, and a
      stored zone the canonical list omits is still offered; onboarding form
      sends the device zone and omits it when `Intl` gives none (both assert the
      body)
- [x] One browser journey: rename in Settings → `/today` greets by the new
      name — the tail of the planning journey (`e2e/planning.spec.ts`,
      "Planner" → "Planner Prime"); run 2026-09-08 against the production
      standalone build of `8377357` in a throwaway worktree, full suite 52 passed
- [x] `pnpm test` 1883 passed / 145 files, `pnpm typecheck`, `pnpm lint`,
      `pnpm format:check` clean; `pnpm test:integration` 734 passed with 2
      pre-existing failures in `tests/integration/plan-edit-proposal.test.ts`
      (the coach slice's `explanations` map now holds `CoachEditLimit` objects
      where that test still expects strings — not this slice's files).
      `pnpm test:e2e` still owed
- [x] Docs updated: PRODUCT_SPEC §7 (where each profile field is edited, the
      device zone at onboarding, what changing it moves) and
      FRONTEND_DATA_ARCHITECTURE §6 (the account route beside the preferences
      PUT — the settings routes are listed nowhere else). §13, the DESIGN_SYSTEM
      Today row and the greeting box belong to the greeting change

## Risks

- **Greeting bucket flips during a long session.** The hour is read on the
  client's render, like the date line; a screen left open across noon says
  "morning" until it re-renders. Accepted — same as the date line today.
- **A device zone the validator refuses.** Signal: onboarding returns 400 on
  `timezone` for a real device. Response: the validator is construction-based
  precisely to avoid this; if it still happens, drop the zone client-side and
  submit without it (the field is optional) rather than block onboarding.
- **Changing timezone moves "today".** A user who switches zones while a
  workout is in progress could see the plan's day shift. The Settings row says
  what the field decides; no lock is added — the started-workout guards already
  protect the session itself.
- **Two writers to `user_profiles`.** Both already serialise through
  `mergedProfilePreferences`' row lock; the new fields ride in the same
  `update`, so no new race is introduced. Test the omitted-field-preserves case
  explicitly.
