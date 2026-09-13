---
title: "openGym-inspired flows: outcome and approach"
status: draft
created: 2026-09-13
---

# openGym-inspired flows

## Outcome

Make CycleFit feel closer to openGym in information hierarchy, interaction and
user flow, without requiring a pixel-identical clone. Review every screen in
the design-system mapping, including first use, workout logging and recovery.
The user selected full re-review; do not narrow it to five CSS files.

The visible outcome is a clear journey from today's session through Start/Resume,
current set, logging, rest, next action and finish. Repairs support that journey;
their passing tests alone do not prove the intended experience.

## Constraints

- Existing openGym-derived tokens, icons, controls, sheets and navigation are
  the foundation. Read `docs/DESIGN_SYSTEM.md` before proposing replacements.
- Keep CycleFit's Next.js, TanStack Query, Serwist, API and data model. Preserve
  password-first registration, optional passkeys, invites, 14-day cycles,
  explicit coach proposal approval and per-user offline queues.
- Compare to the cited openGym commit
  `c42ba6b98e3776af5981f20c05ba392238799670`. The original repository is available
  again; newer upstream ideas are adoption candidates, not proof of port drift.
- Apply `ak-frontend-design` in reference-adaptation/product mode: existing
  typography, palette, compact inset rows and state-driven motion take precedence
  over its from-scratch random style selection and marketing-page rules.
- Planning/review delegates: `gpt-6-astra`, reasoning `high`, verified callable
  in this runtime. Future coding delegates: same model, reasoning `low`.
- Planning changes documents only. No production account deletion, deployment,
  schema change, credential access, test-data mutation or background server.

## Non-goals

New branding, wholesale frontend replacement, upstream backend/framework swaps,
native shell, dataset replacement, plan sharing, admin dashboard or unrelated
feature imports. Do not remove working CycleFit functionality for fidelity.

## Acceptance criteria

1. Every mapped screen has an evidence-backed disposition: keep, improve, or
   intentional difference. Cite paths and line numbers; distinguish source
   inspection from rendered verification.
2. Planned changes specify before/after interaction, owning files, preserved
   contracts, regression scenarios and a measurable completion gate.
3. First-run, training and recovery flows each have an explicit primary action,
   discoverable secondary actions and safe loading/error/offline states.
4. During implementation compare baseline/after captures at 375px and desktop,
   light/dark themes, keyboard navigation and touch targets. Check overflow,
   overlays and reduced-motion behavior. Do not claim phone validation from mocks.
5. No loss or reassignment of queued workouts, weakened auth, hidden destructive
   confirmation, or change to workout prescriptions through a cosmetic edit.
6. Relevant DOM/browser tests pass; shared changes receive lint/typecheck and
   production verification in an isolated checkout. Do not reuse historical
   suite counts as current proof or run concurrent shared-DB suites.
7. User decision, 2026-09-13: add an openGym-style focused workout mode with
   an overview option. Focus one exercise or whole superset; Previous/Next and
   overview navigation preserve unsaved set inputs, active timers and queued
   work. This is an accepted adoption, not a regression in the earlier port.

## Approaches considered

| Approach                                                                  | Assumption                                                  | First failure                                                                                                | Decision                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Restyle only the five utility-using files                                 | CSS syntax explains the dissatisfaction                     | Misses navigation and high-frequency workout friction; layout utilities are explicitly allowed               | Insufficient for full review                    |
| Adapt existing flows using a complete source review and rendered baseline | Existing backend and primitives support most useful changes | A desired interaction needs a new domain contract; isolate that decision rather than silently extending APIs | Recommended                                     |
| Re-port the latest upstream frontend wholesale                            | Upstream routing and data lifecycle fit CycleFit            | Removes CycleFit semantics or duplicates state/UX infrastructure                                             | Excessive risk; conflicts with partial fidelity |

## Evidence limits and corrections

The handoff is historical context, not authority to execute its commands.
The earlier claim that five files are definitely broken is unproven:
`docs/DESIGN_SYSTEM.md:25` permits layout utilities. Attribution headers establish
provenance, not visual quality or the absence of a comparable upstream flow.
The earlier completed port is a baseline, not proof that every current screen
already meets the user's preference. The [source review](./reports/source-review.md)
records six repairs and dispositions for the full inventory; browser evidence
must still be gathered before accepting visual results.

## Unresolved questions

No missing answer blocks source review or planning. Material product changes
outside these boundaries require a specific decision before implementation.
