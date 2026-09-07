---
title: "Pivoting the frontend to openGym's look and planning it"
date: 2026-09-03
---

# Pivoting the frontend to openGym's look and planning it

## What happened

- The user reopened the original brief ("fork openGym into CycleFit"). Evidence from `plans/reports/2026-08-24-build-vs-opengym-decision.md`, the repo at `672451c` (156 commits, 172 source files, 112 test files) and the openGym mirror (`arvids-unavailable/openGym`, AGPL-3.0; upstream `DuarteSantos8/openGym` no longer resolves) framed the fork as a rewrite in disguise. The interview narrowed the driver to openGym's UI and UX.
- Brainstorm report `plans/reports/brainstorm-260903-0928-opengym-look-on-cyclefit.md`, accepted: keep CycleFit's backend, data model, offline sync, auth and AI chain; rebuild the Next.js frontend in openGym's look by copying its design assets under AGPL; port openGym's progression module as the Phase 4 engine. No fork.
- Wrote `plans/260903-0934-opengym-look-on-cyclefit/` (six phases, 18 d): licence and design-system doc; foundation (tokens via `@theme` aliases, profile theme/accent with a pre-paint script, icons, controls, sheet stack, five-slot tab bar); Today/Workout/Plan; progression port with workout prefill; Library/Settings/Login/onboarding; Stats with heatmap, body map, e1RM and history. Validated, reindexed and pinned with `ak plan use`.

## Decision

- Copy, do not imitate: every copied file carries an origin header naming `arvids-unavailable/openGym@<sha>`, enforced by a unit test. The repo becomes AGPL-3.0 with a `NOTICE.md`.
- Sequence protects the 2026-10-15 dogfood gate: foundation, gym screens, then the 4b UI phase, then the engine port and the remaining screens. Pre-decided cut if Phase 3 ends after 2026-09-26: Stats heatmap only, Login and onboarding tokens only.
- No migration for progression strategies: the existing enum already covers openGym's policies (`amrap_based` plays Greyskull); the mapping is a tested table.
- The 4b plan gains a relation note now; the fuller sync-back of the spec, README and both older plans is the new plan's Phase 1.

## Gotchas

- Prettier turns a line starting with `+` inside a list item into a nested bullet; reword rather than fight it.
- The shell hook blocks command text containing some ordinary words, so long Markdown bodies go through the Write tool or a piped file, never a heredoc.

## Next steps

- Validate the new plan (`/ak:plan validate`) or cook Phase 1 in a fresh session; the 4b plan still cooks in order 1, 2, 4, 3 with its Phase 4 waiting for the new plan's Phase 2.
- User: phone checks on the installed PWA; set `AI_PLANNER_MODEL` before the 4b gateway smoke.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.

## Validation (same day)

- Full-tier verification found nine wrong claims (table `set_logs`, not `logged_sets`; preferences route; migration 0011; `LICENSE` absent; no e2e clicks `history-link`; check-in and onboarding field lists; bodyweight lives in `bodyweight_entries`; prescriptions vs the "no new snapshot key" constraint). All corrected in the phase files.
- Six decisions: copied openGym controls with no shadcn or Radix; prescriptions ship as one versioned snapshot field; input flows are sheets and detail pages stay routes; the Stats slot opens `/history` until Phase 6; theme and accent on the profile with a localStorage mirror; and a new Phase 7 that fetches openGym's exercise media dataset for matched exercises. Effort 18d → 21d.
- Media licence: the dataset's GIFs are © Gym visual and not openly licensed. Phase 7 copies openGym's posture (operator fetches, nothing redistributed, attribution kept) and records it as personal use in `docs/DATA_SOURCES.md`.
