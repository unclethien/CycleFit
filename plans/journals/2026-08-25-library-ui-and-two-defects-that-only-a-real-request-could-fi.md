---
title: "Library UI, and two defects that only a real request could find"
date: 2026-08-25
summary: "Phase 2 Slice B UI shipped; e2e exposed a taxonomy-slug SQL defect that had passed every hermetic gate, and review found a TOCTOU race on custom-exercise slugs."
---

# Library UI, and two defects that only a real request could find

## What happened

Built the exercise library UI on top of the backend committed last session:
`/library` (desktop table plus phone cards from one param object), the detail
page, the create-custom-exercise form, `POST /api/exercises`, the semantic
search affordance, a jsdom Vitest project, and the browse/filter/create e2e
journeys. Six commits, `b6f9dc2..ae52683`.

Gates moved 137 → 159 unit+component, 111 → 125 integration, 16 → 23 e2e.
`pnpm verify` exit 0 on the committed tree. Reference catalog unchanged at
3,240.

## The defect worth remembering

`countKnownSlugs` interpolated a JS array into a raw `sql` template.
Drizzle expands that as a parameter _list_, so a single slug rendered
`= any(($1))` with `$1` bound to the bare string `'quadriceps'`. Postgres
tried to parse it as an array literal and raised 22P02. Every muscle,
equipment and movement-pattern filter on `/api/exercises` answered **500 in a
real build**.

It shipped green. The reason is the part worth keeping: `countKnownSlugs` was
mocked in the only test that covered its caller, so its SQL had never once
been executed. The unit suite proved the caller's branching. The integration
suite exercised the repository's own filters, which were fine, and reached the
service only through the mock. Nothing in either suite could have caught it.
The e2e journey did, on its first run — and only because it goes through the
real standalone build.

A mocked collaborator proves the caller's logic and nothing about the
collaborator. Where the collaborator _is_ the SQL, that is most of the risk.

Second-order lesson: the "verified" claim from the previous session was
narrower than it read. Filters had been probed by calling `listExercises`
directly, which bypasses the service's pre-check entirely. Real-data probes
that skip a layer verify that layer not at all.

## The race review found

`createCustomExercise` did `SELECT ... WHERE slug = $1` then `INSERT` inside
one transaction. Under READ COMMITTED both concurrent creates of the same name
pass the check, and the loser surfaces the unique index as a 500 where the
caller is told to expect 409. The repo already had `isUniqueViolation` and
already used it this way in the passkey path; I just did not reach for it.

The concurrent test reproduces deterministically — the second INSERT blocks on
the index tuple until the first commits, then raises 23505 — so this was a
live bug, not a theoretical one.

## Decisions

- Routes are flat (`src/app/library/...`). The plan's `(app)` group predates
  the built convention and the URL is identical.
- The validated param object is the screen's single state; table state derives
  from it. Two stores of "what is being shown" is how a client-side filter
  layer returns by accident.
- Table v9 as installed: `useTable` + explicit `tableFeatures()`. No filtering
  feature is registered, which is stronger than `manualFiltering: true` —
  there is no client-side filter path in the bundle to disable. Recorded in
  the frontend doc so nobody restores the option and then registers the
  feature to make it valid.
- Duplicate custom-exercise name is a 409, never a suffixed slug.
- The screen syncs params into the address bar, which is what makes the
  earlier slug-over-id decision true in practice rather than in principle.

## Process notes

Twelve mutation proofs, each confirmed applied by grep count before its result
was believed. One silently failed to apply and was caught by the count, not by
the green run it produced — third session running that this guard has earned
itself.

Both review agents ran read-only behind a sha256 tree fingerprint, and this
time the fingerprint matched afterwards: no agent wrote to the tree. Three of
the tester's findings were declined with reasons — untested rate-limit wiring
is repo-wide rather than new here, the e2e seed's counts derive from a single
constant, and the dom tests' Next mocks are backstopped by e2e against the
real artifact. Subagent findings arrive as claims; every one of them was
marked "inferred, not reproduced".

## Next steps

- Phase 2 is closed; all seven success criteria ticked. Phase 3 (workout
  logger with offline sync) is next on the 2026-10-15 contingency path.
- Unclaimed: `GET /api/exercises` has no rate limit; route-level rate-limit
  wiring is untested for every route in the repo; `scripts/backup.sh` is
  production-only and fails against the dev stack.
- 20 commits are unpushed and the diff is unreviewed.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
