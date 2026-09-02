---
phase: 2
title: "Settings screen"
status: completed
priority: P1
effort: "1.5d"
dependencies: [1]
---

# Phase 2: Settings screen

## Overview

A general `/settings` screen that owns the four logger preferences and the
equipment set, closing the promise onboarding makes ("You can change any of it
later"). Online, DB-authoritative, modelled on `/settings/security`.

## Requirements

- Functional:
  - `/settings` shows and saves: units (imperial/metric), effort scale
    (RIR/RPE), rest timer default (seconds, 1–3600), Wake Lock default (on/off),
    equipment (via `EquipmentPicker` from Phase 1). Links to
    `/settings/security` for passkeys and invites.
  - `GET /api/settings/preferences` returns current values plus the equipment
    catalog; `PUT` replaces all of them in one transaction, re-validating with
    the same Zod schema the form uses (FRONTEND_DATA_ARCHITECTURE.md §6).
  - Unknown equipment slugs are refused as a whole (existing `UnknownSlugError`
    behaviour).
  - After a save the logger's next snapshot read reflects the change:
    invalidate `workoutKeys.snapshots()` and `onboardingKeys.all` (status
    carries `unitSystem`).
  - Onboarding copy: "You can change any of it later in Settings." Today's
    header Settings link points to `/settings`.
- Non-functional: no offline requirement; rate-limited like other mutations;
  `force-dynamic` page with `requirePageUser()`.

## Architecture

**Contract** `src/lib/settings/preferences.ts` (browser-safe):

```ts
export const MIN_REST_SECONDS = 1; // snapshot: z.int().positive()
export const MAX_REST_SECONDS = 3600; // snapshot: .max(3600)
export const preferencesSchema = z.object({
  unitSystem: z.enum(UNIT_SYSTEMS),
  effortScale: z.enum(EFFORT_SCALES),
  restTimerDefaultSeconds: z.int().min(MIN_REST_SECONDS).max(MAX_REST_SECONDS),
  wakeLockEnabled: z.boolean(),
  equipmentSlugs: z.array(slug).max(200).transform(dedupeSort),
});
```

Reuse `UNIT_SYSTEMS`, `EFFORT_SCALES` and the slug rule from
`src/lib/onboarding/profile.ts` (export the slug schema there rather than
duplicating it). A unit test pins `MAX_REST_SECONDS` to the snapshot schema's
bound by parsing `{ restTimerDefaultSeconds: 3601 }` through both and expecting
both to fail — the Phase 3 file requires the two to agree.

**Repository** (`src/server/repositories/profile.ts`):

- `findPreferences(userId)` → the five fields (equipment as slugs, reuse the
  join `findOnboardingState` already performs — extract a private
  `listUserEquipmentSlugs(tx, userId)`).
- `savePreferences(userId, input)` → one transaction: `update user_profiles`
  for the four columns, then replace `user_equipment`. Extract the delete +
  slug-resolve + insert block from `saveOnboarding` (lines ~239–250 and the
  slug check around line 300) into `replaceUserEquipment(tx, userId, slugs)`
  and call it from both, so the two writers cannot drift.
- Does NOT touch `onboarded_at`, `primary_goal`, days or restrictions.

**Route** `src/app/api/settings/preferences/route.ts`: `GET`/`PUT`, same shape
as `src/app/api/onboarding/route.ts` (auth, rate limit key
`preferences-save`, `parseJsonBody`, `UnknownSlugError` → `bad_request`).

**Page** `src/app/settings/page.tsx` (or `src/app/(app)/settings/page.tsx` if
Phase 3's route-group move has already landed — same URL either way): server
guard, passes nothing but identity; **Screen** `src/features/settings/preferences-screen.tsx`: RHF +
`zodResolver(preferencesSchema)`, `useQuery(settingsKeys.preferences())` for
the initial values (seed `defaultValues` from it, like onboarding seeds from
`state`), `useMutation` PUT, on success invalidate as above and show "Saved".
Sections: Units, Effort scale, Rest timer default (number input, seconds, with
the bounds in the label), Wake Lock (checkbox/switch, copy from PWA.md §3:
"keeps the screen awake during a workout; never affects what gets logged"),
Equipment (`EquipmentPicker`), Security link.

**Query keys** (`src/lib/query/keys.ts`): add
`settingsKeys = { all: ["settings"], preferences: () => [...all, "preferences"] }`.

## Related Code Files

- Create: `src/lib/settings/preferences.ts`
- Create: `src/app/api/settings/preferences/route.ts`
- Create: `src/app/settings/page.tsx`
- Create: `src/features/settings/preferences-screen.tsx`
- Modify: `src/server/repositories/profile.ts` (`findPreferences`,
  `savePreferences`, extracted `replaceUserEquipment`)
- Modify: `src/lib/onboarding/profile.ts` (export the slug schema)
- Modify: `src/lib/query/keys.ts` (`settingsKeys`)
- Modify: `src/features/onboarding/onboarding-form.tsx` (copy: "…later in
  Settings", with a link)
- Modify: `src/features/today/today-screen.tsx` (Settings link → `/settings`)
- Modify: `src/features/settings/security-screen.tsx` (back link to `/settings`)
- Create: `tests/unit/preferences-schema.test.ts`,
  `tests/integration/preferences-route.test.ts`,
  `tests/dom/preferences-screen.test.tsx`
- Modify: `tests/integration/onboarding-route.test.ts` only if the extraction
  changes an error message (it should not)

## Implementation Steps

1. Contract + unit test (bounds, dedupe/sort, the shared 3600 pin).
2. Repository: extract `replaceUserEquipment`, run
   `tests/integration/onboarding-route.test.ts` to prove `saveOnboarding` is
   unchanged, then add `findPreferences`/`savePreferences`.
3. Route + integration test: GET shape; PUT happy path updates the four columns
   and replaces equipment; 3601 and 0 seconds refused; unknown slug refused
   whole; a PUT does not change `onboarded_at` or restrictions.
4. Keys, page, screen + DOM test: seeds from GET; refuses out-of-range rest;
   PUTs the full body; invalidates snapshot and onboarding keys on success;
   surfaces a failed save.
5. Copy and links (onboarding, Today header, security back link).
6. Manual check: change units in `/settings`, open `/workout` — after the live
   snapshot refetch the set rows show the new unit.
7. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit.

## Success Criteria

- [x] `/settings` renders current values and saves all five in one PUT.
- [x] Integration: 0 and 3601 seconds → 400; unknown slug → 400 with the
      offending slugs; `onboarded_at` untouched.
- [x] Unit: preferences bound and snapshot bound agree on 3600.
- [x] `saveOnboarding` behaviour unchanged (existing integration tests green
      after the extraction, before the new code lands).
- [x] Onboarding copy names Settings; Today links to `/settings`.

## Risk Assessment

- **Two writers of `user_equipment` drift.** Mitigated by the shared
  `replaceUserEquipment`. Signal: an onboarding test failing after step 2.
  Response: fix the extraction before proceeding.
- **A saved preference does not reach the logger offline until one online
  refresh.** Inherent to the snapshot design (OFFLINE_SYNC.md §2) and accepted;
  the screen is online-only. Copy says "applies the next time the workout screen
  loads" so nobody expects a live-update mid-set.
- **Cached snapshots from older builds** are unaffected: no key or field is
  added to the snapshot.
