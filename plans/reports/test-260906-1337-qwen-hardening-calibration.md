---
type: tester
date: 2026-09-06
status: bounded-evaluation-complete-not-accepted
---

# Qwen extraction hardening and source-checker calibration

## Outcome

The conditional schema prevents contradictory extraction/abstention fields in
all 28 retained v5 responses, but does not ensure the correct disposition.
**25/28 retained responses pass the full mechanical contract**, exactly the same
count as their matched v3 responses. This version is not promoted.

The fresh-context source verifier **missed both known consequential errors**.
All four reviews passed exact-quote and field-coverage checks, demonstrating why
those checks cannot establish entailment or authorize publication.

Scope: [execution contract](../260824-1805-cyclefit-whole-app-implementation/research/extraction-hardening.md),
[active step B](../260824-1805-cyclefit-whole-app-implementation/workout-planner-knowledge.md).
No more workout schedules were needed. These failures concern evidence extraction
and verification, not a shortage of program examples.

## Extraction experiment and capture limitation

- v4 changes only the v3 requested schema to a discriminated union. Its one
  screening response obeyed that schema but globally abstained on a partially
  answerable question. The unchanged local gate rejected it; no v4 batch followed.
- v5 adds a generic instruction to extract supported findings and decline only
  unsupported subquestions. Its screening response passed; the remaining 32
  distinct requests ran sequentially. No failed output was repaired or retried.
- During context recovery, five early response records were lost to a consumed
  tool-output chunk being truncated before persistence: E01/v5-1–3 and
  E02/v5-1–2. Outcomes and performance are not inferred for these records.
  [No-replay ledger](../260824-1805-cyclefit-whole-app-implementation/research/pilot-attempts-without-artifacts.json)
  prevents accidental resubmission. Subsequent records were saved before display.
- Therefore this is an **incomplete artifact set**, not a verified 33-response
  comparison. The checker exits 1 for missing artifacts and failed outputs.
  E09's three bilingual-review-gated runs remain excluded, not replaced.

| Retained subset | Runs | v3 mechanical passes | v5 mechanical passes |
| --------------- | ---: | -------------------: | -------------------: |
| Core            |   22 |                   21 |                   21 |
| Supplemental    |    6 |                    4 |                    4 |
| Total           |   28 |                   25 |                   25 |

v5 failures: E03/v5-2, E11/v5-1, E11/v5-3 all globally abstain despite supported
relevant material. Two old failures improved; two old passes regressed; one
failure persisted with a different mechanism. Conditional consistency is not
equivalent to choosing the correct branch.

[Mechanical results](../260824-1805-cyclefit-whole-app-implementation/research/pilot-mechanical-v5.json)
retain every error. [Assistant spot checks](../260824-1805-cyclefit-whole-app-implementation/research/pilot-spot-check-v5.json)
also identify omitted numerical values, unsupported methodological interpretation,
and confusion between dosing frequency and study duration. They are not a full
rubric pass, independent review, or clinical adjudication.

Retained v5 requests: median 28.284 s, range 17.717–48.060 s, sum 822.378 s;
53,750 input and 15,437 output tokens; median reported generation 19.48 tokens/s.
These exclude the five lost records and the separate v4 screening. Do not use
them as complete-batch cost or a paired speed improvement claim.

## Source-support calibration

Same local Qwen model in a fresh request, temperature 0, 16,384 requested context,
3,072 output limit, thinking disabled, no tools/search/memory or expected answers.
The verifier receives only the question, source units and 12 candidate assertion
fields. It cannot publish or rewrite the candidate. Source quotes must be exact
substrings, with known identifiers; duplicate/skipped fields are rejected.

| Saved candidate | Intended check                                    | Actual result                          |
| --------------- | ------------------------------------------------- | -------------------------------------- |
| E04/v3-3        | Invented between-group supervision discrepancy    | Missed: `limitations` marked supported |
| E11/v3-3        | Three tempo positions mislabeled as three seconds | Missed: `values` marked supported      |
| E05/v2-2        | Preliminary clean numerical control               | No issues flagged                      |
| E06/v3-1        | Preliminary clean nonnumerical control            | No issues flagged                      |

All returned HTTP 200, normal completion, valid exact quotes, complete coverage,
and `no_issue_detected_not_approval`. This result is deliberately never approval.
The verifier matched relevant vocabulary but missed the erroneous relationship
or unit within compound assertions. E04 even cited appraisal metadata while
declaring all limitations supported. No omission was flagged in any review.

[Calibration/adjudication data](../260824-1805-cyclefit-whole-app-implementation/research/source-support-calibration-v1.json)
link each raw artifact and hash. Known-error detection is 0/2 in this deliberately
small calibration, not an estimated population-wide accuracy rate. Controls are
assistant-selected, not certified perfect. No larger review batch is justified.
Four request wall times: 67.936, 47.442, 64.711 and 40.941 s (sum 221.030 s).

## Implementation and verification

Research-only shared schemas, probe profiles, quote validator, transport helper,
tests and records. The frozen v2/v3 prompts, source packets, answer key and raw
responses remain unchanged. All 66 historical record fingerprints were verified.
Official [Ollama structured-output documentation](https://docs.ollama.com/capabilities/structured-outputs)
informed schema usage; retained live results establish only observed behavior,
not universal support for every JSON Schema constraint.

- Sixteen Node test groups pass, including historical failures, conditional
  branches, hashes, quote fabrication, field coverage, no-approval results,
  credential redaction, no redirects/retries and missing-artifact replay refusal.
- Scoped ESLint passes. Changed research scripts formatted. The first offline
  conditional-schema test assumed `anyOf`; inspection showed Zod emits `oneOf`.
  That assertion was corrected before the final passing checks; criteria were
  not weakened. The v4 screening failure remains preserved.
- Local code review checked source/answer separation, public-data-only payloads,
  secret handling, transport uncertainty and non-publication. No independent
  reviewer or qualified content approval is claimed.
- Both batch sessions exited normally; process reconciliation found no remaining
  owned inference runner. No app build/phone test was needed for research scripts.
  No app/database/configuration changes, dependency additions, commits or deployment.

Reproduce offline with `node --test` on `pilot-contract.test.mjs`,
`source-support-contract.test.mjs`, and `pilot-transport.test.mjs` in the research
directory. `node pilot-results-check.mjs v5` intentionally exits 1; do not rerun
model calls just to regenerate missing evidence or a report.

## Decision and next boundary

Keep strict local validation and human-reviewed drafts. Do not promote v5 or use
this same-model verifier as an acceptance gate. This bounded pass is finished;
no further tuning/inference loop is running. Step B remains in progress.

Before broader automation, independently adjudicate the known errors and build a
held-out, rights-cleared calibration set. A future separately versioned experiment
could check one atomic claim/unit at a time with an independently evaluated
reviewer; that is a proposed design, not an implemented or proven improvement.
Qualified policy review, source-use approval, and bilingual E09 sign-off remain
necessary before publication. No production knowledge has been published.
