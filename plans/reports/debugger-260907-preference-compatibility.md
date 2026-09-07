# Independent preference compatibility review

Status: DONE

No concrete correctness, security, concurrency or compatibility defects found in
the reviewed preference changes. This review covers the starter preference
contract and UI; it does not claim delivery of coach conversation or plan controls.

## Evidence

- Legacy request omissions stay absent in `src/lib/settings/preferences.ts:62`.
  The separate read/default schema does not reset omitted write values.
- Both preference saves and onboarding call the same owned profile-row lock in
  `src/server/repositories/profile.ts:297`. The merge reads stored coach values
  after `FOR UPDATE`, so either ordering of an old onboarding request and a new
  coach update preserves the explicit new coach choices. Equipment and schedule
  writes retain their existing transaction and validation behavior.
- Defaults match the accepted Kai/supportive/concise contract at validation,
  database and form-read boundaries. The additive profile defaults cover old
  rows; missing fields in old client responses receive compatible UI defaults.
- `src/lib/coach/preferences.ts:19` rejects control characters before trimming,
  then enforces the nonempty bounded name. Null, invalid enums and arbitrary
  prompt fields cannot enter this preference contract through the route parser.
  Database checks back enum/name bounds; the controller separately verified the
  live PostgreSQL control-character regex with C0 and C1 examples.
- `src/features/settings/preferences-screen.tsx:274` registers the name as an
  ordinary native input through `TextField`; text is never interpreted as HTML.
  Error text is associated with the field, and the personality/length controls
  use existing components. The section explicitly identifies AI and says chat is
  upcoming, without exposing an unavailable route.
- Public existing preference fields, onboarding completion, restrictions,
  appearance handling and workout cache invalidation remain present. No model
  calls or new raw prompt sink were introduced by this slice.

## Verification

Independently ran the focused unit and DOM preference suites: **65 tests passed
across 2 files** (2026-09-07 16:56 local). Tests include omitted legacy values,
control/name bounds, enum validation, markup as a text value, defaults, form
validation and the existing settings behaviors.

Read the added route/integration cases for legacy settings + onboarding saves,
concurrent omission handling, partial coach updates and atomic invalid-request
rejection. Did not run database suites because the controller assigned that
database slot to the tester. Global gates and build verification remain the
controller/tester's evidence, not independent claims by this review.

No source files changed. No unresolved questions or requested fixes.
