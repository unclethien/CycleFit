# Code Review: Phase 1 — Licence, Inventory and Design-System Doc

Scope: `LICENSE`, `NOTICE.md`, `package.json` (license field), `README.md`,
`docs/PRODUCT_SPEC.md` §4, `docs/DESIGN_SYSTEM.md`,
`tests/unit/derived-file-headers.test.ts`, and the four plan sync-back edits
listed in the task. Docs-and-licence only; no `src/` changes reviewed (none
exist).

## High Priority Findings

### 1. Scope-change note contradicts the rest of the same file

`plans/260824-1805-cyclefit-whole-app-implementation/phase-04-deterministic-engine-and-cycle-review.md:19-27`
adds a "Scope change (2026-09-03)" note saying the progression engine (strategy
registry, stall/deload, e1RM/effort functions, workout prefill) now ships in
Phase 4 of `plans/260903-0934-opengym-look-on-cyclefit/`. But the rest of the
file was not edited to match:

- Requirements, line 48: `"ProgressionStrategy registry (manual, linear,
double, ..."` still specs building it here.
- Related Code Files, lines 72-77: still lists
  `Create: src/domain/progression/{types.ts,registry.ts,guards.ts,stall.ts,
deload.ts,explanations.ts}` and `src/domain/records/{prs.ts,e1rm.ts}`.
- Success Criteria, lines 108, 110: `"All strategies pass the
PROGRESSION_ENGINE.md test matrix"` and `"PR + e1RM rows appear from real
logged sets"` still require it here.

A developer scoping this phase from Requirements/Related-Code-Files/Success-
Criteria (the sections that drive implementation, not the Overview) would
still build the engine here, duplicating Phase 4 of the openGym plan. The
plan's own Docs impact list (`plan.md:248-249`) says
`docs/PROGRESSION_ENGINE.md` moves to the port's Phase 4, which is consistent
with the intent — only this one file's body wasn't reconciled with its own new
Overview note.

## Medium Priority Findings

### 2. `docs/DESIGN_SYSTEM.md` primitives table is broken by unescaped `|`

`docs/DESIGN_SYSTEM.md:195` (`Row`) and `:197` (`Button`) write TypeScript
union types as bare text inside a markdown table cell:

```
| `Row`    | `icon, iconTint, title, subtitle, value, accessory='none' | 'chevron' | 'check', onClick, danger, children` | renders `button` ... |
| `Button` | `variant='plain' | 'primary' | 'tinted' | 'danger' | 'ghost', size?: 'sm' | 'xs', ...` | class `btn <variant> <size>`; ... |
```

Counting `|` per row confirms the break: the header row (line 183) and every
other data row have 4 pipes (3 columns); line 195 has 6 pipes and line 197 has
9 pipes. Any markdown renderer (GitHub, a docs site) splits these two rows
into 5 and 8 cells respectively instead of 3, misaligning the whole table
underneath them. Fix: wrap the prop signatures in a single code span with the
`|` escaped (`\|`) or backtick-quoted as one token, e.g.
`` `accessory='none' \| 'chevron' \| 'check'` ``. This is the one document
later phases are told to treat as the primitives source of truth
(`plan.md:246`), so the corruption matters beyond cosmetics.

### 3. `docs/DATA_SOURCES.md` cross-reference is now stale

`docs/DATA_SOURCES.md:108-109` still says wger gets "the same 'study for
ideas, never copy source/data wholesale' boundary as openGym applies to
code" — but this diff's `docs/PRODUCT_SPEC.md` §4 rewrite flips openGym's own
boundary from "never copy" to "copy, with a header." The two docs now
disagree about which boundary "same as openGym" refers to: DATA_SOURCES.md's
wording, read on its own, points a reader toward the old (superseded)
boundary. Not in Phase 1's explicit Docs-impact list (`plan.md:253-255` only
schedules DATA_SOURCES.md for Phase 7 dataset provenance), so this is a
pre-existing gap the phase surfaced rather than one it introduced, but it's a
real, checkable inconsistency and cheap to fix in the same pass — one clause
(e.g. "the boundary as it stood before 2026-09-03") would remove the
ambiguity.

## Low Priority Findings

### 4. Header-guard test's second assertion is broader than the derivation case it targets

`tests/unit/derived-file-headers.test.ts:51-61` fails any file whose first
block comment contains the literal substring `"openGym"` without also
containing `"Derived from openGym"`. This correctly catches a sloppy/partial
derivation header (e.g. "adapted from openGym" instead of the exact marker).
It would also fail a file with a legitimate explanatory comment that merely
references openGym in prose without claiming derivation — e.g. a header
noting "unlike openGym, CycleFit stores sets in `set_logs`" on an original
CycleFit file. No such file exists yet (confirmed: both tests pass trivially,
0 files match `MARKER` today), so this is a forward-looking risk, not a
current failure. Worth a one-line comment in the test explaining the
trade-off, or scoping the second regex to phrases that look like derivation
claims (`derived|adapted|ported|copied ... from openGym`) rather than any
mention of the word.

## Informational

- `SOURCE_PATH` (`tests/unit/derived-file-headers.test.ts:20`) requires a
  header to contain a literal `frontend/src/...` (or `LICENSE`/`NOTICE.md`)
  path. It correctly accepts a header naming `frontend/src/index.css`
  verbatim — exactly the form used in Phase 1's own example
  (`NOTICE.md:22`, `DESIGN_SYSTEM.md:20`) and what Phase 2 will need for
  `src/app/globals.css`'s header. This is a design constraint future phases
  must follow literally, not a Phase 1 defect.
- `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md` is entirely
  untracked (`??`) and out of the reviewed file set per the task's
  instructions (another agent owns it), so its "relation note" requirement
  (`phase-01-start.md:53-54`) was not verified here — see Unresolved
  Questions.

## Checklist (a)-(f)

**(a) Requirements/Success Criteria met** — Yes, with the caveats above.
`LICENSE` is the canonical AGPL-3.0 text: sections 0-17 present in order
(including the AGPL-specific §13 "Remote Network Interaction"), correct
Preamble/Terms/End-of-Terms/"How to Apply" structure (verified by grepping
section headers, 661 lines total — matches the canonical FSF layout). `NOTICE.md`
names openGym, the commit (`c42ba6b98e3776af5981f20c05ba392238799670`),
MuscleMap (MIT, Melih Colpan), and has the planned `hasaneyldrm/exercises-dataset`
entry. `README.md` has the licence badge, derivation paragraph and updated
status line. `docs/PRODUCT_SPEC.md` §4 states the header rule and no longer
forbids copying openGym source. `docs/DESIGN_SYSTEM.md` (285 lines, within the
≤400 budget) has the token alias table, the 8-accent `--on-acc` table,
geometry/motion tokens, the 13-primitive inventory, sheet API, 77-name icon
list, 5-slot tab bar spec, screen grammar and the copied-vs-rebuilt table —
see Medium Finding #2 for its one rendering defect.

**(b) Header-guard test** — Correct on the required behaviour: scans `src/**`
`.ts/.tsx/.css` (readdirSync recursive + extension filter), reads the first
block comment only, and the first assertion requires all three of commit SHA,
source path and licence together. Regex correctly accepts a header naming
`frontend/src/index.css` (Phase 2's `globals.css` case). Both tests currently
pass trivially (0 matching files). Second assertion has a plausible but
currently-inert false-positive surface — see Low Finding #4.

**(c) Factual accuracy** — Verified. Cross-checked `docs/DESIGN_SYSTEM.md`'s
token/accent tables against the pinned commit's actual `frontend/src/index.css`
(fetched via `gh api` at `c42ba6b98e3776af5981f20c05ba392238799670`): every
dark/light hex and rgba value, all 8 accent `--acc-2` values, and every
`--on-acc` per accent/theme combination match exactly, including the
non-obvious cases (orange/gold `--on-acc` inherits `#000` in light theme via
CSS cascade order, not an explicit override — the doc gets this right).
Geometry/motion tokens match verbatim. Against the plan's Overview: 8 accents
(`lime sky orange violet pink red teal gold`), the 13 `ui.jsx` exports, the
sheet-store API shape (`kind: sheet | center`, `locked`), and the 5 tab-bar
test ids (`nav-today`, `nav-plan`, `nav-start`, `nav-stats`, `library-link`)
all match `plan.md` with no contradictions found.

**(d) No plan ids/phase numbers in code or tests** — Confirmed.
`tests/unit/derived-file-headers.test.ts` has no plan-directory or phase
references; wording is generic ("Every file that carries code copied or
translated from openGym...").

**(e) No runtime code touched** — Confirmed: `git status --short src` is
empty.

**(f) Prettier** — All listed Markdown/TS/JSON files pass
`pnpm exec prettier --check` except `LICENSE`, which has no file extension so
prettier can't infer a parser ("No parser could be inferred") — expected and
correct, since `LICENSE` must stay byte-identical canonical GNU text, not
reformatted.

## Positive Observations

- The licence text was pulled from the pinned openGym commit via `gh api`
  rather than from memory, per the plan's own risk mitigation
  (`phase-01-start.md:116-117`), and it verifiably is the canonical text.
- `docs/DESIGN_SYSTEM.md`'s token/accent data is accurate to the byte against
  live source, including a subtle CSS-cascade-order case (orange/gold
  `--on-acc` in light theme) that would have been easy to get wrong.
- The header-guard test's first assertion is a genuinely useful compliance
  gate: it fails closed (requires all three of SHA/path/licence together)
  rather than accepting a partial header.

## Unresolved Questions

1. `plans/260902-1955-phase-03-slice-4b-ai-first-cycle/plan.md`'s relation
   note (required by `phase-01-start.md:53-54`) was not verified — the task
   scoped this file out as owned by another agent, and it is entirely
   untracked in git. Confirm separately that plan.md carries the relation
   note before closing Phase 1's success criteria.

Status: DONE_WITH_CONCERNS
Summary: Licence/notice/README/spec/design-system content meets Phase 1's
requirements and is factually accurate against the pinned openGym source, but
one plan file has an internal contradiction (engine scope both moved and kept)
and the design-system doc has a markdown table broken by unescaped pipes —
both cheap, mechanical fixes, no re-scoping needed.
Concerns/Blockers: High finding #1 (phase-04 file self-contradiction) should
be fixed before Phase 4 work starts, to avoid duplicated engine
implementation across two plans.
