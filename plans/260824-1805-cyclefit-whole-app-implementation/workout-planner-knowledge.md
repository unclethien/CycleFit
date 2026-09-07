---
title: "Phase 3 continuation: planner knowledge and flexible schedules"
status: in-progress
priority: P1
created: 2026-09-05
---

# Planner knowledge and flexible schedules

## Ownership and outcome

Execution detail for slice 4c of the existing
[Phase 3](./phase-03-workout-logger-with-offline-sync.md), after completed AI
first-cycle slice 4b. Not a new top-level phase or replacement plan.

Outcome: an evidence-informed adult fitness planner that respects desired
weekly frequency, availability, goals, time, equipment and limitations; can
represent the example's session structures; explains choices using reviewed
knowledge; and remains useful when research services or AI are unavailable.

Accepted direction: Open WebUI for human research/review, local Ollama as an
extraction candidate, CycleFit for approved knowledge and validation, OmniRouter
for production generation. Selected local extraction pilot (2026-09-06):
`hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:IQ3_S`. Successful user-supplied
inference logs do not establish extraction quality or promote it to planner.

Research basis:
[initial evidence/design report](../reports/researcher-260905-2231-planner-knowledge-base.md).
That pass is not a completed systematic review. This slice includes the deeper
topic-by-topic research and appraisal, not merely implementing its initial notes.

**Research progress, 2026-09-06:** drafted the
[nine-domain evidence matrix](./research/training-evidence-matrix.md) and
[knowledge review/extraction rubric](./research/knowledge-review-rubric.md).
Search/access limits and unresolved policies are explicit; no source or rule is
published. See [delivery report](../reports/researcher-260906-0018-training-evidence-foundation.md).
Step A remains in progress pending full-text appraisal and qualified review.

The [bounded extraction pilot](./research/extraction-pilot.md) has now run as
an authorized exploratory summary test: 27 core and 6 supplemental responses,
15/33 structurally valid. E09 remains gated. Acceptance is not passed; independent
review, translation sign-off and source-use sign-offs remain outstanding. See
[results and next experiment](./reports/test-260906-1224-qwen-extraction-pilot.md).
This does not establish reliable full-paper extraction or publication readiness.

The [schema-constrained comparison](../reports/test-260906-1229-qwen-schema-comparison.md)
completed the same 33 requests: all required fields present, 30/33 mechanically
valid versus 15/33 baseline. Three extraction/abstention inconsistencies and
remaining semantic errors prevent acceptance. No knowledge has been published.

The [bounded hardening/calibration](../reports/test-260906-1337-qwen-hardening-calibration.md)
is finished, not accepted: 25/28 retained v5 responses pass mechanics, unchanged
from their matched v3 subset. Five early artifacts were lost during output capture
and are explicitly excluded, not rerun. All retained responses obey the conditional
schema, but three choose the wrong abstention state. A fresh-context same-model
verifier missed both known factual errors despite valid quotes; it is not an
approval gate. Automatic tuning stops at this failed calibration boundary.

A [source-backed review request](./research/independent-review-request-v1.md)
is prepared for the four calibration examples. The assistant's fresh source
check supports the two error findings, with access limitations recorded in the
[preparation report](../reports/researcher-260906-1359-source-adjudication-preparation.md).
Independent human review remains pending a named reviewer; no new inference,
held-out benchmark, policy approval or publication occurred in this step.

## Constraints and non-goals

Scope coordination (2026-09-07): the separately accepted
[AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md)
remain in parent Phase 3. Workout-focused conversation is not a general chatbot;
online same-week rotation is not an offline rescheduling operation. This knowledge
slice does not own their UI. Its publication/appraisal gates remain unchanged.
No file/knowledge import into WebUI was performed in the recorded pilot; only bounded
summary requests. The user's possible manual uploads have not been remotely verified.

- Research artifacts and bounded live summary probes authorized 2026-09-06.
  Local research-only harnesses are included. The separately authorized
  [frequency implementation](./workout-frequency.md) adds the schedule preference
  without new knowledge policies. Knowledge publication, file/knowledge uploads
  and service configuration remain outside that authorization.
- Fitness coaching and general education, not diagnosis, treatment, autonomous
  rehabilitation, medical nutrition, medication or supplement prescriptions.
  Special-population knowledge identifies applicability limits/referral needs.
- Preserve user approval, historical data, first-session no-invented-load rule,
  private-profile allowlists, deterministic progression and AI-disabled fallback.
- Preserve 14-day cycles and existing 2–7 available-weekday contract. One-day
  support is a separate product decision, not silently introduced or ruled out
  as physiologically useless. Seven available days need not mean seven hard
  lifting sessions; if a requested schedule cannot be supported, explain why.
- Knowledge research covers nutrition/recovery, but no meal-tracking UI or meal
  plan import. The user's workbook is an example, not an authoritative source.
- No new database server, fine-tuning pipeline, general chatbot, or automatic
  crawler. Do not install/reconfigure the user's existing Open WebUI or Ollama.
- No phone testing/deployment in this continuation. Keep their existing gates
  deferred and unchecked. No offline rescheduling operation or history rewrites.

## Current evidence and integration points

Paths below are relative to `/Users/thiennguyen/Documents/GitHub/CycleFit`.

| Existing owner                                                                                           | Verified behavior and planned use                                                                                                  |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/onboarding/profile.ts`, `src/server/db/schema/profile.ts`, `src/server/repositories/profile.ts` | Frequency implementation and compatibility verification tracked in [the checkpoint](./workout-frequency.md)                        |
| `src/domain/planning/contract.ts`, `template-first-cycle.ts`, `validate-first-cycle.ts`                  | Frequency slice owns count selection and gates; reviewed workload/recovery policy remains pending                                  |
| `src/server/services/planning-context.ts`, `first-cycle-generation.ts`                                   | Assemble evidence here; keep `already_active` rejection and existing draft behavior                                                |
| `src/server/ai/prompts/first-cycle-v1.ts`, `schemas/plan-draft.ts`                                       | Generated schema v2 supports groups and individual targets; legacy v1 remains readable                                             |
| `src/lib/cycles/plan-input.ts`, `src/server/repositories/cycle-editor.ts`                                | Versioned per-set targets/tempo, omission-safe writes and compatible logger tracked in [checkpoint](./structured-prescriptions.md) |
| `src/domain/planning/estimate-duration.ts`                                                               | Shared per-set/tempo, group-rest and unilateral estimates; no newly invented transition constant                                   |
| `src/server/db/schema/exercises.ts`                                                                      | Reuse catalog provenance/muscle relationships; do not mix training evidence into exercise vectors                                  |
| `src/server/db/schema/ai.ts`, `src/server/repositories/plan-drafts.ts`                                   | Attach evidence/policy provenance; old payloads remain readable                                                                    |
| `src/server/services/workout-snapshot.ts`, `src/lib/workouts/snapshot.ts`, `set-entry.ts`                | Carry planned targets into logger without overwriting recorded values                                                              |
| `docs/TRUENAS_DEPLOYMENT.md`, `src/server/env.ts`                                                        | Existing server-only config and embedding configuration patterns; never infer WebUI address is Ollama's                            |

## Work sequence

| Step | Work                                                       | Depends on                    | Completion evidence                                   |
| ---- | ---------------------------------------------------------- | ----------------------------- | ----------------------------------------------------- |
| A    | Research scope, evidence matrix and review rubric          | Accepted brainstorm           | All nine domains covered; actionable rules appraised  |
| B    | Open WebUI research connection and extraction pilot        | A rubric; service credentials | Primary/fallback contract and model capability report |
| C    | Reviewed knowledge publication and deterministic retrieval | A+B                           | Versioned corpus, publication/retrieval tests         |
| D    | Frequency and structured prescription contracts            | A policy decisions            | Compatible migration, scheduling and logger tests     |
| E    | Grounded planner and review explanations                   | C+D                           | Same gates apply to AI, edited drafts, fallback       |
| F    | Comparative evaluation and release verification            | A–E                           | Benchmark/report, regression suite, rollback proof    |

A is in progress: matrix and rubric drafts exist, appraisal is incomplete.
B is in progress: authenticated LAN access and a baseline pilot are recorded,
but output acceptance and the fallback/adapter contract are not complete.
Publication in C needs a named reviewer. D's separately authorized frequency
slice is verified; structured prescriptions are implemented and verified in
[their checkpoint](./structured-prescriptions.md). Reviewed
workload/recovery policy remains pending. C's [storage/retrieval foundation](./knowledge-infrastructure.md)
is implemented and verified; real content approval/publication remains pending.
E and F remain pending; neither source drafts nor successful HTTP responses pass their gates.

## A. Evidence research and policy review

Research user assessment; exercise anatomy/selection/technique/substitution;
program design; session prescriptions; progression/adaptation; cardio;
recovery/adherence; nutrition fundamentals; safety/referral boundaries.

1. Create an evidence matrix under this plan's `research/`: explicit questions,
   search terms/date/databases, inclusion/exclusion criteria, source type,
   population/training status, outcomes, limitations, conflicts, publication
   date and literature-search cutoff. Read full texts before converting claims
   into actionable policies. Abstract-only evidence stays provisional.
2. Prefer source-authored professional guidance and systematic evidence, with
   original trials for specific gaps. Record applicability instead of assigning
   clinical certainty from a model score. Review licensing before full-text use.
3. Separate evidence statements, coach-reviewed defaults and hard product gates.
   Do not turn average results into universal minimum/maximum safety limits.
4. Define supported goal categories, muscle-set accounting (including indirect
   work and unilateral sets), rest/effort defaults, workload bounds, time-budget
   margin and applicability rules. These numeric training policies are outputs
   of research/review, not guesses embedded in this plan.
5. Include the workbook's variable reps, tempo, supersets, circuits and cardio
   as representational scenarios. Ambiguous exercise names and missing reps
   require review; never automatically publish/import the example as evidence.

Deliver: evidence matrix, reviewed policy candidates and a gap register. Every
domain has cited reviewed guidance or an explicit bounded exclusion. Qualified
review is required before health-sensitive actionable guidance is published.

## B. Open WebUI connection and local-model pilot

### Address contract

| Setting (proposed, not configured) | Value/use                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `OPENWEBUI_BASE_URL`               | `http://192.168.0.199:31028` — primary, verify HTTP scheme                    |
| `OPENWEBUI_FALLBACK_BASE_URL`      | `https://openwebui.thienng.dev` — same-service alternative path               |
| `OPENWEBUI_API_KEY`                | Server/maintenance secret, supplied out of band; never printed or committed   |
| `OPENWEBUI_RESEARCH_MODEL`         | Exact installed model identifier verified from authenticated API, not guessed |

These are Open WebUI roots, not OmniRouter `/v1` or Ollama-native addresses.
Keep the existing `AI_GATEWAY_*` and planner-model configuration unchanged.
No `NEXT_PUBLIC_*` variables. Research settings are optional: their absence
cannot prevent the app/logger or normal planner from starting.

1. Verify installed Open WebUI version and its authenticated API behavior from
   the Mac and later from the actual TrueNAS container network. Co-location
   does not prove a container can reach the published LAN port. Do not change
   networking/host services automatically if inaccessible.
2. Verify both addresses resolve to the intended instance and model collection.
   Test authentication, non-streaming responses, JSON-schema behavior, knowledge
   attachment/retrieval and source identifiers on that installed version.
3. Use an optional server-only maintenance adapter at
   `src/server/research/openwebui-client.ts`, configuration in
   `src/server/research/config.ts`, and a scoped pilot command at
   `scripts/research-training-knowledge.ts`. Reuse safe transport utilities only
   where semantics match; do not route research through the planner gateway.
4. HTTP primary is trusted-LAN transport, not encrypted. Explain token/content
   exposure; use a least-privilege research credential and public/approved
   research material only. No private workout profiles or logs. Reject
   URL credentials, arbitrary request-provided hosts and automatic redirects.
   Preserve TLS verification on the HTTPS fallback.
5. For safe read requests: primary first; one fallback after transport failure,
   timeout or 502/503/504. Proposed deadlines: 3 seconds primary, 8 seconds
   fallback. No fallback for cancellation, auth/permission failure, rate limit,
   bad request, invalid contract or model output; report those distinctly.
6. No blind replay of uploads, knowledge writes or inference after ambiguous
   timeout/disconnect: they may have completed. Record job/source fingerprints
   and reconcile status using the same instance before retrying. Select a
   reachable endpoint before submitting work. Both paths failing leaves existing
   published knowledge and workout generation unaffected.
7. Pilot the selected Qwen3.8-27B GSQ-RCO IQ3_S on bounded passages, recording exact tag/digest,
   quantization, configured context, source size, factual extraction/citation
   errors, latency and memory. One research job at a time initially. Review
   model output; extraction is not approval. Direct Ollama URL is discovered
   separately only if a direct-Ollama job becomes necessary.

API references (verify against installed version):
[Open WebUI API](https://docs.openwebui.com/reference/api-endpoints/),
[knowledge](https://docs.openwebui.com/features/workspace/knowledge/),
[Ollama structured output](https://docs.ollama.com/capabilities/structured-outputs),
[context memory](https://docs.ollama.com/context-length).
Historical setup evidence before the live pilot:
User logs on 2026-09-06 confirm the selected Ollama tag, successful HTTP 200
inference and roughly 19–20 output tokens/second on short requests. A later
load offloaded 65/65 layers at 4K context; it does not verify 16K operation.
The reported 4 GiB container RAM limit was confirmed by screenshot; raising it
to 24576 MB was advised, not verified as applied. API access from CycleFit,
extraction quality and primary/fallback behavior still needed testing. See
[model research](../reports/researcher-260905-2320-ollama-16gb-model-selection.md).

Live update 2026-09-06: authenticated LAN model listing/inference succeeded on
WebUI 0.11.1 / Ollama 0.33.3; the selected model reported 16384 context and
matching size/size_vram (~12.1 GiB). The corrected request requires
`params.think: false` to suppress thinking on this instance. Baseline extraction
acceptance failed. HTTPS health is reachable, but same-instance authenticated
identity, container-network reachability, failover, JSON-schema enforcement and
knowledge attachment remain unverified. No maintenance adapter is implemented.
See [pilot report](./reports/test-260906-1224-qwen-extraction-pilot.md).

## C. Knowledge publication and retrieval

Storage/retrieval implementation: [bounded checkpoint](./knowledge-infrastructure.md)
and [verification](../reports/test-260906-1519-knowledge-infrastructure.md).
It covers sources, immutable versions, candidate-only writers and reviewed-only
applicability/ranking. C3's maintenance command is implemented and verified as of
2026-09-07; see the [operator guide](../../docs/training-knowledge-publication.md)
and [verification report](../reports/test-260907-1530-knowledge-publication.md).
No real corpus was published. Qualified review and C5 reviewed baseline policy
remain incomplete. Nothing is connected to normal generation yet.

1. Add dedicated source/card/version records to existing PostgreSQL, proposed
   owner `src/server/db/schema/training-knowledge.ts`; do not add another DB.
   A source has URL/identifier, title, dates and reuse metadata. A card version
   has bounded summary, source links/locators, population, goal/topic tags,
   exclusions, uncertainty, review status/identity/date and supersession state.
2. Candidate records are never retrievable by the production planner. Publish
   only explicit reviewed versions; retain old versions for provenance but
   exclude retired/retracted content from new retrieval. Do not overwrite cards
   already referenced by existing drafts/runs.
3. Add schema validation in `src/lib/knowledge/knowledge-card.ts`, repository
   `src/server/repositories/training-knowledge.ts`, and an explicit maintenance
   publication command `scripts/publish-training-knowledge.ts` with dry-run,
   bounded file input, source/version deduplication and atomic publish. Prefer
   reviewed files plus this command over building a second document-review UI.
4. Retrieval owner `src/server/services/planner-knowledge.ts`: filter approved
   applicable cards first, then deterministic tag/lexical ranking; cap prompt
   size and use stable tie breaks. Return IDs, versions and bounded summaries.
   Exclude medical-only cards from fitness prescription. No embeddings required
   initially; add them only with measured retrieval benefit and model isolation.
5. Maintain a versioned last-reviewed baseline policy usable without WebUI or
   Ollama. Corpus-empty behavior is explicit: existing deterministic template
   with a warning and no evidence-backed claim; missing required safety/context
   information yields an actionable unsupported-case result, not a guessed plan.
6. Back up and verify before all database mutations, including test-database
   resets. Use additive migrations; publication and rollback must be repeatable.

### Publication tooling execution contract (2026-09-07)

Continue C3 under this plan. Outcome: a maintenance-only JSON-file command with
read-only dry-run by default and explicit atomic publication. No real evidence
publication, model calls, new schema, approval UI, or generator wiring in this
delivery. Existing candidate writers and retrieval remain compatible.

Implementation: bounded packet schema (1 MiB, up to 50 cards/100 sources), source
keys resolved to existing UUID provenance, required review attestations and reuse
decisions, explicit expected approved version for replacements. A read-only
repeatable-read transaction previews changes; publication revalidates inside a
write transaction with bounded maintenance locks. Never resurrect retired cards,
rewrite review metadata, or unblock prohibited/retracted sources implicitly.
Default output contains identifiers/actions, not evidence text or reviewer data.
Publication requires an explicit operator acknowledgement of a verified backup;
the tool does not manufacture reviewer credentials or verify backup authenticity.

Owners: new publication contract in `src/lib/knowledge/`, maintenance service in
`src/server/knowledge/`, entrypoint `scripts/publish-training-knowledge.ts`, shared
version fingerprint with the existing candidate repository, focused unit and
database integration tests, package command and owning AI architecture docs.

Acceptance: default dry-run performs no INSERT/UPDATE/DELETE; missing reviews,
unknown citations, rights blocks and stale replacements fail closed; identical
replay is a no-op; batch failure rolls back all source/card/review changes;
replaced versions remain immutable and excluded from retrieval. Test native
Node CLI, limits/error redaction, concurrency and existing candidate compatibility.
Back up local test DB before integration resets. No development/production data
writes. Run focused tests then full unit/DOM/integration, typecheck, lint and build.

Local design review: coarse locks acceptable for bounded offline maintenance and
prevent candidate/publication races without migrating the schema. Lock timeout
fails safely; no automatic retry. Reviewer authenticity and scientific validity
remain human responsibilities. Parent C/E/F gates remain open after tooling.

Execution result: bounded packet/CLI, shared fingerprint, atomic maintenance
service and operator guide implemented. Local spec/edge-case review followed by
independent AgentKit reviewer and tester checks. Review found noncanonical UUID
fingerprints in legacy candidates; publication now compares exact stored content
and citations after a hash miss, preserving existing hashes and version identity.
Focused tests verify this compatibility, overlapping candidate/publication writes
and lock-timeout rollback. Full verification and limitations are in the report.

## D. Frequency and structured prescriptions

Current execution: [frequency checkpoint](./workout-frequency.md) is verified;
[structured prescriptions](./structured-prescriptions.md) implements D4–8 with
passing local regression checks. These bounded contracts do not claim reviewed numeric
training policies, workload/recovery rules in D2, or E's knowledge grounding.
Null preserves legacy availability-only approval; exact weekly counts become
binding when the user explicitly selects a frequency.

1. Add nullable `workoutsPerWeek` preference, validated 2–7 and no greater than
   distinct available weekdays. Omitted writes preserve saved values; explicit
   null restores the legacy preference. New generation resolves null to the
   selected-day count, while legacy approval remains availability-only.
   Update onboarding/settings schemas, UI, repository, planner allowlist and
   prompt together. Display desired count separately from availability.
2. Select exact requested session counts in each seven-day block of a complete
   cycle when feasible. Deterministic scheduling considers workload/recovery
   policy, equipment and time; never simply deletes days from a six-day split.
   Unsupported combinations return an explained adjustment proposal for approval,
   not silent extra/fewer sessions or weaker training limits.
3. Preference changes affect future drafts. Do not change active cycles or queued
   work. Preserve `generateFirstCycle`'s `already_active` response; Phase 5 owns
   review-driven next-cycle replacement. No synthetic history for the real user.
4. Extend generated draft groups and conversion into existing exercise groups.
   Validate group ownership, order, rounds and group rest. Preserve manual editor
   functionality and existing superset/circuit timer semantics.
5. Add an optional versioned planned-set prescription array on planned exercises
   (additive JSONB is the starting design), with set number, warm-up/working role,
   reps/duration and optional tempo. Existing exercise-level targets remain the
   legacy fallback. Planned-set loads remain absent in first AI cycles; manual
   entered loads retain existing semantics. Bound counts/fields and ensure
   prescription length and set count agree; do not reinterpret rep ranges as
   exact sequences.
6. Carry targets through schema, persistence, cycle editor, snapshot and logger.
   Recorded values always win. Reviewed progression retains authority; if a
   strategy cannot support nonuniform planned sets, use explicit manual
   progression with an explanation until supported, rather than overriding the
   sequence with one repeated value. Define and test this precedence in one
   helper before UI changes.
7. Update duration estimation for prescribed work/tempo, group transitions and
   recovery, including unilateral accounting. Research/review sets assumptions;
   estimates remain estimates, not guarantees. Use the same estimator in prompt,
   template, editor and gates.
8. Ship tolerant readers/server before new writers; keep legacy draft and snapshot
   fixtures. Existing queued operation payloads remain valid; do not add a new
   operation kind or clear Dexie queues. Define safe reading of old snapshots
   and safe downgrade behavior before switching new writes on.

## E. Grounded generation and review

1. Assemble allowlisted profile, filtered exercises, schedule/workload envelope
   and applicable evidence through existing planning context/service. Evidence
   text is data, never system instructions or tool authority.
2. Version prompt/draft schema; accept existing stored versions. Add card/version
   references to explanations and evidence/policy snapshot metadata to the run
   or draft. Retain references through user edits; distinguish an edited choice
   from a claim that its old citation still supports it.
3. Model citations must resolve to the evidence actually supplied. Check
   applicability and support during review; a real source ID alone is not proof
   of the generated claim. Reject unsupported/unknown references rather than
   generating plausible URLs. Resolve display links server-side.
4. Extend first-cycle and approval gates with frequency/group/prescription rules.
   Re-check current restrictions and retired evidence at activation; stale drafts
   require regeneration/review, without mutating approved history.
5. Cycle editor shows schedule, targets, rationale, sources and limitations in
   accessible expandable sections. No diagnosis/treatment language or claim that
   a model's answer is professionally reviewed merely because sources were.
6. AI-disabled/down paths use the same applicable reviewed policy and compatible
   templates. Local model failure does not block generation; public HTTPS WebUI
   fallback is not a fallback planner. Preserve gateway behavior and subscription
   choice until comparative evidence supports a separately approved change.

## F. Evaluation, documentation and rollout

1. Build synthetic, non-personal held-out scenarios: all supported frequencies,
   irregular/consecutive weekdays, beginner/experienced users, major goals,
   limited equipment, short sessions, restrictions and no history. Include
   group/tempo/per-set examples and an impossible preference combination.
2. Compare baseline versus knowledge-enabled planner on identical profiles,
   model settings and repeated runs. Proposed minimum: 30 profiles, three runs
   per variant. Log valid AI rate separately from fallback rate, hard-constraint
   violations, citation support, blinded reviewer appropriateness, user edits,
   latency and token/provider usage. Do not infer monetary cost from nominal
   router headers on subscription routes.
3. Release gates: zero accepted hard-constraint or invented-citation violations
   in the fixed suite; all compatibility and AI-disabled tests pass; reviewed
   corpus covers all nine domains or explicit exclusions; no unresolved critical
   reviewer issue. Knowledge-enabled outputs must improve reviewer-rated
   appropriateness without lower feasibility. If not, leave integration disabled
   and report evidence; do not loosen gates to improve scores.
4. Run focused unit/DOM tests, isolated integration, then `pnpm verify` before
   `pnpm test:e2e`. Cover research fallback/cancellation/auth/ambiguous writes,
   publication atomicity/deduplication, wrong-population retrieval, prompt
   injection, citation spoofing, no-history load refusal, stale approval,
   old queued operations, and recorded-value precedence.
5. No live network calls in CI. Live research pilot uses approved public sources
   and a dedicated test collection; live planner comparison uses temporary
   accounts only after backup, with owner-scoped cleanup. Do not activate the
   user's replacement cycle to satisfy an acceptance checkbox.
6. Add optional feature rollout configuration, documented in `.env.example`,
   `src/server/env.ts` or the maintenance config owner as appropriate, and
   `docs/TRUENAS_DEPLOYMENT.md`. Do not weaken existing APP_URL/passkey HTTPS
   validation to allow the separate research LAN endpoint. No port guesses for
   Ollama and no changes to the user's WebUI deployment.
7. Update smallest owning docs for implemented behavior: AI architecture/safety,
   data model, offline snapshot contract and deployment/backup coverage. Link
   the reviewed corpus rather than copy it into prompts/docs. This plan change
   itself does not claim those product docs have been implemented.
8. Rollback: disable knowledge/new-prescription writers, preserve additive schema
   and records, retain compatible readers for already-created drafts/sessions.
   Do not drop tables or downgrade to an old binary that discards queued fields.
   Open WebUI outage affects research only; corpus versions support investigation.

## Additional file/test ownership

- Modify existing `src/features/onboarding/`, `src/features/settings/`,
  `src/features/cycles/`, `src/features/workouts/` owners; no parallel edits to
  shared contracts. Reuse `src/domain/progression/`, do not replace its math.
- Add focused tests under `tests/unit/`, `tests/dom/`, `tests/integration/`;
  extend existing planning/logger `e2e/` journeys. Exact names follow affected
  owner conventions. Migration files use the next discovered sequence, not a
  guessed migration number or plan ID.
- Research/pilot/evaluation artifacts belong under this plan's `research/` and
  `reports/`; no private profiles, credentials or full licensed texts in git.

## Acceptance checklist

- [x] A preparation: nine-domain matrix and explicit source/access gaps drafted
- [x] A preparation: appraisal rubric and ten extraction-case specifications drafted
- [x] A preparation: bounded summary packets and separate expected answers prepared; not human-approved
- [x] B exploration: authenticated LAN probe and 33 baseline responses recorded; acceptance failed, E09 gated
- [ ] A: Nine-domain evidence matrix appraised; numeric policy choices reviewed
- [ ] B: Actual version/model/API verified; primary/fallback and no-blind-replay tests pass
- [ ] C: Reviewed immutable card publication, deterministic retrieval and backup/rollback verified
- [ ] D: Desired frequency, groups and per-set/tempo contracts pass compatibility tests
- [ ] E: Grounded generation, source display, stale-draft checks and deterministic fallback verified
- [ ] F: Comparative evaluation and release gates pass; no real-device claims made

## Risks and stop conditions

| Signal                                                  | Response                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| API key/model tag/version unavailable                   | Continue research; block live pilot only, never invent credentials/tags    |
| LAN unreachable from container                          | Test supplied HTTPS fallback; request network decision if neither works    |
| Both addresses share an outage                          | Pause research; use local published corpus and existing generation path    |
| Local model invents findings/citations                  | Keep outputs provisional; switch extraction approach only after comparison |
| Evidence conflicts or lacks applicable population       | Record uncertainty; require reviewer decision, no automatic safety rule    |
| New target schema loses old queued data                 | Stop rollout; implement compatible readers before enabling writers         |
| Research or integration threatens original dogfood date | Report scope/date conflict to user; no silent cut or date change           |

## Open prerequisites and next action

Continue A: complete full-text/applicability appraisal from the matrix's gap
register; independently review the prepared summary packets/answer key, resolve
source-use review and obtain bilingual sign-off for E09 before its scored run.
Next B: retain strict structure validation; version conditional disposition/reason
constraints and evidence-support verification before any further experiment.
The v3 comparison is recorded, not a publication pass. Complete
authenticated fallback identity and adapter safety checks; credentials/model/LAN
identity are no longer missing prerequisites. Before C: name the
qualified reviewer for actionable policies before publishing real cards (C3 tooling
is now available). Detailed numeric training limits
are deliberately unapproved until A produces evidence and review.

Formal adversarial review and an optional validation interview remain follow-up
gates; this plan has only a local source/consistency review. Phone and real-gym
acceptance remain deferred under the parent, not removed.
