---
type: researcher
date: 2026-09-05
status: proposed
---

# Evidence-informed workout planner: research and brainstorm

## Summary

Research conducted 2026-09-05, 22:41 America/Chicago. Recommended direction:
curated training knowledge, explicit scheduling/programming policies, and a
source-grounded planner. Keep exercise catalog, public training evidence, and
private user history logically separate, initially within existing PostgreSQL.
Do not equate a larger corpus with better or medically safe plans.

User decisions: six-day workbook is an example, not a mandatory schedule;
frequency follows user preference. Phone testing is deferred at the user's
request, not passed. This document proposes a direction; it is not an accepted
implementation plan. No source, database, environment, or workout changes made.

## Proposed outcome contract

- **Outcome:** user chooses training frequency and availability; planner proposes
  a feasible fourteen-day cycle with explainable exercise selection, workload,
  rest, and progression grounded in reviewed evidence and actual user context.
- **Constraints:** preserve subscription-backed OmniRouter, deterministic
  progression/fallback, user approval, immutable history, existing equipment and
  restriction gates, and server-side privacy allowlists. Evidence cannot bypass
  those gates. Do not invent first-session loads.
- **Non-goals for this brainstorm:** deployment/phone testing, importing the
  example into the user's account, model training, or automatic medical care.
  Whether health scope extends beyond fitness coaching requires a user decision.
- **Acceptance:** a research evidence matrix and reviewed knowledge cards;
  explicit schedule semantics; cited explanations; a fixed evaluation suite
  comparing current and proposed planners; no regression in hard constraints or
  AI-disabled behavior. Detailed release thresholds must be agreed before build.

## Method and limits

Five bounded web research calls, plus repo inspection. Priority: source-authored
guidelines/position stands, original trials, original retrieval research, and
official database documentation. No social posts used as authority. Selected
research spans 2016–2026, with foundational retrieval research from 2020 and
PostgreSQL 17 documentation matching the local database major version.

Eight core sources support the synthesis below. Access depth varies: ACSM's
position-stand abstract and official summary were accessible; its PMC full text
hit a bot challenge. Additional trial findings were examined through PubMed
abstracts/search excerpts, not full risk-of-bias appraisal. This is a foundational
research/design pass, not a completed systematic review or clinician-certified
knowledge corpus. Screening/rehabilitation, nutrition, sleep, deload dose, and
special-population protocols still need dedicated research if accepted in scope.

## Current repository evidence

| Surface                                                      | Verified behavior                                                                     | Implication                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `src/lib/onboarding/profile.ts`                              | Chooses 2–7 available weekdays; no separate desired weekly session count              | Availability and intended frequency are conflated                    |
| `src/domain/planning/template-first-cycle.ts`                | 2–3 days full body; 4 upper/lower; 5+ push/pull/legs; mirrors the first week          | Existing heuristics, not a personalized evidence engine              |
| `src/domain/planning/validate-first-cycle.ts`                | Schedule gate excludes unavailable weekdays; does not require a desired session count | A valid draft can train fewer days than the user expects             |
| `src/server/ai/prompts/first-cycle-v1.ts`                    | Sends allowlisted profile and filtered candidates; no training-evidence retrieval     | Current AI relies on prompt instructions and model knowledge         |
| `src/domain/planning/contract.ts`                            | Candidates carry modality, laterality, difficulty, one pattern and equipment slug     | Weekly muscle-volume analysis needs richer/validated muscle mappings |
| `src/domain/planning/validate-first-cycle.ts`, `toCyclePlan` | AI conversion writes `groups: []` and `groupId: null`                                 | Manual group support does not imply AI superset/circuit support      |
| `src/lib/cycles/plan-input.ts`                               | Exercise-level rep range, sets, targets, rest, notes                                  | Per-set rep/load sequences and structured tempo are absent           |
| `src/domain/planning/estimate-duration.ts`                   | Fixed 3-second rep estimate and 3-minute general warm-up; no explicit setup time      | Does not model the example's tempos or group transitions             |
| `src/server/db/schema/exercises.ts`                          | Catalog provenance, muscle relationships, model-tagged exercise vectors               | Reuse infrastructure, not exercise embeddings as evidence citations  |
| `docs/AI_SAFETY.md`                                          | No diagnosis/treatment; AI cannot override progression/approval rules                 | Broad medical-agent scope would change an explicit product boundary  |

The template comment claiming 2–3 days cannot support a split is stronger than
the code needs. Treat the split mapping as a default choice to evaluate, not a
scientific impossibility. No existing behavior or comment changed in this pass.

## Research findings and planner consequences

### Individual goals and adherence, not six mandatory days

ACSM's March 2026 official guidance emphasizes individualization and consistent
participation rather than complex routines. Its associated position stand
synthesized 137 reviews of healthy adults; searches ended October 2024 despite
2026 publication. Findings differ by outcome: strength, hypertrophy, and power
do not share one optimal prescription. Complex methods and failure training did
not consistently improve outcomes. These are population findings, not proof
that every novice should receive the same dose. Sources:
[ACSM summary](https://acsm.org/resistance-training-guidelines-update-2026/),
[position stand abstract](https://pubmed.ncbi.nlm.nih.gov/41843416/).

Product inference: distinguish total workout days from per-muscle exposure and
weekly workload. A three-day plan is not a six-day plan with three days deleted;
rebalance the content, preserve feasibility, and explain the trade-off.

### General health guidance is not a bodybuilding template

WHO's 2020 adult guidance includes aerobic activity and muscle strengthening,
and recognizes activity outside formal workouts. Some activity is preferable
to none, with gradual increases. Its population-specific sections should not
be collapsed into a universal prescription.
[WHO recommendations](https://www.ncbi.nlm.nih.gov/books/NBK566046/).

Product inference: track the distinction between gym sessions, cardio, and
other activity. Do not automatically add the entire public-health activity
target on top of the user's existing activity, or reject a limited schedule
because it falls below a recommended target. The current two-day minimum is a
product constraint; changing it to permit one day needs an explicit decision.

### Rest and effort need context

A 2016 randomized trial of 21 trained young men compared one- and three-minute
rest periods over eight weeks; longer rests improved measured strength and
some hypertrophy outcomes. It neither tested the workbook's 30-second rule nor
establishes a universal three-minute prescription.
[Original rest trial](https://pubmed.ncbi.nlm.nih.gov/26605807/).

A 2024 study reported similar quadriceps hypertrophy with failure versus
1–2 repetitions in reserve, with greater acute fatigue at failure. Its scope
does not establish one effort target for all exercises or inexperienced users.
[Original proximity-to-failure study](https://pubmed.ncbi.nlm.nih.gov/38393985/).

Product inference: do not adopt the example's blanket rest time, maximum-effort
plank, or increasing load every set as universal rules. Separate observed
evidence from reviewed defaults, and reviewed defaults from hard prohibitions.

### Cardio and lifting belong in the same time/recovery budget

A small 2024 randomized study of 23 resistance-trained men examined several
time-equated combinations, including cardio on non-resistance days. It supports
investigating combined training, not a blanket claim that interference never
occurs or that HIIT should accompany every session.
[Original concurrent-training study](https://pubmed.ncbi.nlm.nih.gov/38689592/).

Product inference: research sequencing, modality, intensity, and recovery
together. Avoid adding arbitrary cardio blocks to every strength day without
checking time, goals, and what the user already does.

### Retrieval is useful infrastructure, not a safety certificate

The original RAG work combines retrieval with generation and reports improved
results on knowledge-intensive language tasks; those experiments do not
validate workout prescriptions.
[Original RAG paper](https://arxiv.org/abs/2005.11401).

PostgreSQL 17 provides full-text document/query matching and ranking, so a
separate search service is not required just to search a modest curated corpus.
[PostgreSQL full-text search](https://www.postgresql.org/docs/17/textsearch-intro.html).

Architecture inference: start with approved cards selected by structured tags
and lexical search. Add semantic retrieval only if a retrieval benchmark shows
material missed evidence. Existing exercise vectors are a different corpus;
do not mix models or assume exercise similarity measures evidence relevance.

## Three approaches

| Approach                                                             | Benefit                                                                   | Load-bearing assumption                                         | First/worst plausible failure                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Reviewed guide embedded in prompts                                   | Fast, versionable, easy to remove                                         | Few rules fit all supported profiles                            | Context bloat and exceptions; prose sounds correct but constraints remain unenforced      |
| Curated knowledge plus deterministic policies in existing PostgreSQL | Traceability, retrieval, shared evidence for AI and fallback; recommended | Evidence can be reviewed and applicability tagged               | Stale/misapplied cards produce confidently wrong guidance; requires review and evaluation |
| Separate training/health database service                            | Independent ownership, access, deployment, reuse across products          | Multiple consumers or isolation requirements justify operations | More backups/sync and stale services without improved evidence quality                    |

Recommend the second. A separate logical knowledge area is valuable; an
independent database/server is not yet justified by demonstrated requirements.
This is an architectural recommendation, not a schema migration approval.

## Proposed knowledge design

Three distinct domains, not one giant document store:

1. **Exercise catalog:** existing exercises, equipment, muscles, technique/media.
2. **Training evidence:** public sources, bounded claims, applicability, reviewed
   practical guidance. Proposed logical records: sources and knowledge cards.
3. **Personal context:** private preferences, restrictions, logs, recovery and
   progression. Never publish these into a shared knowledge corpus.

Each knowledge card should record source identifier/URL, publication date,
evidence-search cutoff when known, population and training status, goal/outcome,
claim summary, applicability/exclusions, uncertainty/limitations, review status,
review date/version, and supersession/retraction state. Record reuse permission
before storing full text; prefer source links and original bounded summaries.
Model-generated confidence is not an evidence-quality rating.

A reviewed policy references card versions but is a separate product decision.
Record whether it is a hard constraint, a default, or explanatory guidance.
Uncertain research must not quietly become a universal safety threshold.

Proposed generation path:

```text
Preferences + availability + eligible exercises + permitted history
  → applicable reviewed evidence cards + versioned programming policies
  → deterministic schedule/workload envelope
  → AI exercise selection and explanations within that envelope
  → schema + domain checks → user review → activation
```

Store the policy version and selected evidence IDs with generation provenance,
so a rejected or poor draft is reproducible after sources change. Resolve cited
IDs server-side; reject unknown or inapplicable citations. Retrieved text stays
untrusted data and cannot change tools, permissions, gates, or system rules.
Sending more detailed health context to OmniRouter would require a deliberate
privacy decision, not a broader object spread in the current input assembler.

## Research-to-product work packages

1. **Define population and health boundary.** Recommended starting scope:
   adult fitness coaching; restrictions supported, diagnosis and rehabilitation
   prescriptions excluded. A medical/rehab scope needs different evidence,
   qualified review, intake, and escalation behavior.
2. **Build evidence matrix.** Cover scheduling/splits, weekly workload and muscle
   distribution, sets/reps/load/effort, rest, progression and deloads, concurrent
   cardio, warm-up, tempo, supersets/circuits, adherence/recovery, and conservative
   handling of reported pain. Identify evidence gaps instead of inventing rules.
3. **Review and publish a bounded initial corpus.** Abstract triage first, full
   texts for actionable rules, population-specific appraisal, conflicting
   results recorded, qualified training review. Nutrition/clinical evidence
   requires its own scope decision rather than absorbing the workbook's meals.
4. **Specify contracts.** Desired frequency versus available days; first-cycle
   baseline versus history-driven adaptation; structured groups; per-set targets;
   time estimates. Knowledge cannot compensate for missing output fields.
5. **Evaluate before integration.** Use fixed profiles across supported weekday
   counts, different goals/experience/equipment, consecutive/irregular weekdays,
   short sessions, restrictions and no history. Include the spreadsheet's
   features as acceptance scenarios, not medical authority or a copied default.
6. **Plan implementation.** Reuse first-cycle gateway and validators. Connect
   later review-driven adaptation to the existing Phase 4/5 boundaries; do not
   let knowledge retrieval invent allowed actions or compute progression.

## Proposed evaluation and completion evidence

- Schedule count matches the request when feasible, with no unavailable-day
  workouts. Conflicts produce explicit user-visible options, not hidden changes.
- Weekly workload is recalculated when frequency changes; no accidental loss
  of whole muscle groups from deleting days.
- Every cited claim resolves to an approved, applicable evidence version;
  no invented references or claims of certainty beyond the underlying evidence.
- Invalid IDs, missing equipment, restricted movements, fabricated first-session
  loads, and attempts to overwrite completed history cannot activate.
- Missing/stale/inapplicable retrieval cannot bypass constraints. Exercise
  examples containing instructions cannot alter the planner's authority.
- AI and deterministic fallback share approved policies; no network dependency
  in AI-disabled mode. Track fallback rate separately from valid AI generation.
- Compare current prompt, enriched prompt, and retrieved-card planner on the
  same held-out profiles and repeated generations. Measure feasibility,
  citation correctness, reviewer-rated appropriateness, edits needed, latency,
  token usage, and gateway usage metadata. Subscription cost is not inferred
  from a router's nominal response-cost header.
- Automated validity is not real-world training effectiveness. Phone/offline
  testing and actual use remain separate, explicitly unverified evidence.

## Next step and unresolved questions

Next: settle the health boundary, then produce the full topic-by-topic evidence
matrix and reviewed policy candidates before any database design is committed.

- Does PT mean personal-training/fitness coaching only, or also rehabilitation
  and medical-condition-specific exercise planning?
- Should one-day schedules be supported, and should desired workout count be
  separate from the days the user is available? Current contract permits 2–7.
- Who will provide qualified review of actionable training/health rules?
