---
title: Re-verifying the remediation and planning D6
date: 2026-09-02
summary: "Mutation test overturned a review agent's fallback claim; ten e2e runs cleared the flake; D6 planned and validated."
---

# Re-verifying the remediation and planning D6

## What happened

- Verified the D5 handoff's Current state against the repo (every probe matched), then pushed `54b9343`, the offline navigation-fallback fix.
- Re-verified the review agent's Phase 2/3 remediation summary on the clean tree: 755 unit/DOM, 393 integration, 30 e2e, migrations 0000-0009, 3,240 embeddings with no gaps. The "74 precached URLs" figure did not reproduce (37 in three compiles).
- The remediation commit `0281212` had rewritten `docs/PWA.md`, the Phase 3 revision log and the `sw.ts` comment to say the `/~offline` fallback already worked without the explicit same-origin navigation route. Disabling that route's matcher, recompiling and running `e2e/pwa.spec.ts` failed the uncached-route test with `net::ERR_FAILED`. The route is load-bearing; the three texts were wrong. Corrected in `373cbe3`, plus a stale precache-exclusion comment left by D5 itself.
- Ten consecutive full `pnpm test:e2e` runs, each logged to its own file: 30/30 every time. The two unexplained failures from the D5 session stay attributed to mid-run file copies.
- Planned Phase 3 slice D6 at `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/` (equipment presets, settings screen, bottom navigation, five-button check-in scales and readable labels). Validation confirmed all seven decisions as planned and corrected two factual slips (equipment chip picks live in DOM tests, not the e2e; six `selectOptions`, not eight).

## Decision

- Two agents disagreeing about behaviour is settled by experiment, not by whichever wrote last. The mutation test took four minutes and reversed a committed rationale.
- Equipment categories go in the existing `equipment.category` column via a data-only migration; bodyweight gets its own one-row bucket so presets can be unions without a slug special case.
- The bottom nav shows on `/workout`; revisit after the first phone session.

## Next steps

- Commit the D6 plan, then `/ak:cook plans/260902-1433-phase-03-slice-d6-ui-finish-pass/plan.md` starting with Phase 1 (back up the dev DB first).
- TrueNAS hosting remains the critical path for the hardware smoke and the 2026-10-15 dogfood date.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
