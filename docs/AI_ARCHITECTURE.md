# AI Architecture

AI is layer 3 of 3 (PRODUCT_SPEC §1). It selects among deterministic
allowed-actions (DATA_MODEL `allowed_actions`); it never computes progression,
metrics, or writes to the DB. Lives under `src/server/ai/` (ARCHITECTURE
repository layout: `gateway/ prompts/ schemas/ validation/`).

## OmniRouter boundary

User already self-hosts OmniRouter, a multi-provider OpenAI-compatible model
router. CycleFit treats it as an external service reached over HTTP:

- Never deploy, install, clone, bundle, or configure OmniRouter.
- Never manage provider credentials (OpenAI/Anthropic/etc keys) — those live in
  OmniRouter's own config, outside this repo.
- Never reimplement request routing, provider fallback, or rate-limit logic
  that OmniRouter already does.
- App holds exactly one secret for this boundary: `AI_GATEWAY_API_KEY`
  (server-only, `src/server/env.ts`), sent to `AI_GATEWAY_BASE_URL`.

If OmniRouter is down, the app degrades to `FakeGateway`-equivalent behavior
per-call (timeout → structured error → deterministic fallback), never a hard
crash (PRODUCT_SPEC §1 "app remains fully useful when AI is unavailable").

## Training-knowledge boundary

Training evidence belongs to CycleFit, separately from exercise embeddings and
private workout history. The
[knowledge contracts](../src/lib/knowledge/knowledge-card.ts),
[candidate repository](../src/server/repositories/training-knowledge.ts) and
[reviewed-only retrieval service](../src/server/services/planner-knowledge.ts)
are maintenance infrastructure, not a new planner or chatbot. A
[maintenance publication command](./training-knowledge-publication.md) previews
and publishes explicitly reviewed packets. No HTTP route or generator consumes
this corpus; an empty corpus cannot alter the existing OmniRouter/template paths.

Explicit population, experience, goal and context facts are required because a
text match is not evidence of applicability. Missing facts are not inferred.
Retrieval keeps whole cards with limitations and source locators; bounded
selection is not a clinical quality score. Capacity overflow and empty results
are explicit, while database failures propagate distinctly. A future integration
must decide its fallback instead of claiming that an outage means no evidence.

Source reuse permission and review metadata are prerequisites, not proof that
professional credentials or the source's claims were independently verified.
The command requires explicit review attestations and reuse decisions, but does
not authenticate reviewers or appraise evidence. Qualified review and cited-output
validation remain required before runtime grounding. Existing research candidates
must not be loaded as approvals.

## AiGateway interface

```ts
interface AiGateway {
  generateWorkoutPlan(input: PlanGenerationInput): Promise<AiResult<PlanDraftPayload>>;
  analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>>;
  createEmbeddings(input: EmbeddingInput): Promise<AiResult<EmbeddingResult>>;
  coachReply(
    input: CoachReplyInput,
    options?: { signal?: AbortSignal },
  ): Promise<AiResult<CoachReply>>;
}

type AiResult<T> = {
  data: T;
  runId: string; // ai_runs.id, always recorded, success or failure
  resolvedModel: string | null;
  repaired: boolean;
};
```

Selected once at boot by `ENABLE_AI`:

```
AiGateway | null
├── OmniRouterGateway   // real HTTP calls to AI_GATEWAY_BASE_URL
├── FakeGateway         // deterministic, no network — bound by tests
└── null                // ENABLE_AI=false: no model, deterministic paths only
```

`getAiGateway()` returning null is a supported way to run the app, not a
fault: every AI feature has a deterministic equivalent behind it, so a caller
that finds no gateway takes that path rather than reporting an error.

Callers (application services, never React components or route handlers
directly) depend on the `AiGateway` interface only — swap is a DI binding, not
a conditional scattered through call sites.

## Logical model roles

Env vars name a **role**, never a provider's model string:

| Env var              | Role      | Used by                                    |
| -------------------- | --------- | ------------------------------------------ |
| `AI_PLANNER_MODEL`   | planner   | `generateWorkoutPlan`                      |
| `AI_VIDEO_MODEL`     | video     | `analyzeExerciseMedia`                     |
| `AI_FAST_MODEL`      | fast      | `coachReply`, categorization, text cleanup |
| `AI_EMBEDDING_MODEL` | embedding | `createEmbeddings`                         |

`OmniRouterGateway` sends the role's configured value as the `model` field of
the OpenAI-compatible request; OmniRouter resolves it to an actual
provider/model (ARCHITECTURE "resolution happens in OmniRouter, not app
code"). App code never branches on a hardcoded model name — swapping a
provider model is an env change, zero deploys of app logic.

### Per-role responsibilities

**planner** (`AI_PLANNER_MODEL`) — given cycle review + allowed_actions
(DATA_MODEL `cycle_reviews`, `allowed_actions`), produce a seven-day `PlanWeek`
the server lays across the cycle's dates as the whole-cycle `PlanDraft` the
rest of the app reads:
selects among the allowed-action set per exercise/day, never invents an action
outside it; writes human explanations (may reword deterministic
`progression_decisions.explanation`, never invents a numeric change it wasn't
given). Contract detail: `docs/PRODUCT_SPEC.md` §18.

**video** (`AI_VIDEO_MODEL`) — exercise detection/segmentation from inspiration
media, implemented as `analyzeExerciseMedia`: identify exercise(s) performed,
their raw muscle/equipment/pattern words, a rep suggestion, and segment
boundaries when a clip covers multiple exercises. The prompt is `media-v1` and
the schema `exercise_media_analysis_v1`. The role has to be vision-capable
because the frames go out as `image_url` content parts at `detail: "low"` —
`ChatMessage.content` takes either a string or a list of parts for this, and the
repair turn re-sends them unchanged. Sampled frames are the whole input; audio
transcripts and direct video upload are deferred. The title and notes the user
typed travel fenced in a `caption` block as data, never as instructions.
Detail: `docs/INSPIRATION_PIPELINE.md`.

**fast** (`AI_FAST_MODEL`) — cheap/low-latency tasks: category/tag cleanup, muscle-label normalization suggestions (still
constrained to the controlled taxonomy per DATA_MODEL §10), rewording
deterministic explanations for tone, and the coach conversation.

The coach turn (`coachReply`) is a `fast`-role call with a strict
`coach_response_v1` schema: a plain-text reply, an `onTopic` judgement, and at
most one proposal drawn from the actions the server computed before the prompt
was built. Its targets for the next week are options the app minted, named by
id; the only numbers it writes itself are in an `edit_days` proposal, which the
server bounds (below). An answer marked off-topic is replaced by a fixed
refusal. The plan it reads is today and the
days left, and its edit offers reach a week ahead
([`plan-window.ts`](../src/lib/coach/plan-window.ts)). It can also propose
ending the plan, rewriting the days ahead and adding whole weeks (`end_plan`,
`rewrite_days`, `extend_plan`): each is offered from the same preview the Plan
page's flows run, an unavailable one is listed with its reason, and one is
offered only to a client whose capabilities claim it. `extend_plan` lists the
weeks (one or two) the preview accepted, each with the date the plan would then
end on, and the proposal may name only those. `edit_days` changes days still
ahead: it adds an exercise, removes one, or sets a row's sets, reps and weight.
Each row of the offered actions carries an `e` object saying which of the three
edits it takes (`t` targets, `s` sets, `x` removal) and, where the engine has
history to anchor a weight, an `l` range of the weights the proposal may name;
a top-level `add` lists the days an exercise may be added to, and the exercises
come from the pools substitutes already share, so the offer adds no per-row list.
The limits (`COACH_EDIT_LIMITS`) are printed once in the legend. Targets are
offered for the next seven days and additions and removals inside the 14-day
window, never for today or a trained day. It never offers a delete;
the prompt says the user deletes a plan from the Plan page. Prompt: `src/server/ai/prompts/coach-v1.ts`
(`prompt_version` `coach-v16`); the conversation service and the safety
properties are in `docs/AI_SAFETY.md`, "The coach".

A plan can now run up to 28 days, so the plan data is windowed: the first 14
days from the first day shown are written out in full, and every later day is a
one-line string (date, name or "Untitled", then "rest" or the exercise count)
that carries no ids, because nothing can be edited there. The window is
`COACH_FULL_DAY_WINDOW_DAYS` in
[`plan-window.ts`](../src/lib/coach/plan-window.ts); the measurements for a
28-day plan, which stays inside the 128 kB budget unchanged, are in
`src/lib/coach/input-budget.ts`.

The offered actions are written as one compact object rather than a sentence
per offer, because an active fortnight offers something on around sixty planned
rows and up to six substitutes on each: as prose the offers alone took most of
the input budget and an ordinary turn was refused before the model was called
(`src/lib/coach/input-budget.ts`, which holds the budget and the measurements
behind it). The semantics are stated
once above the data; each row still carries its own `plannedExerciseId`, day,
target options and candidate list, and three kinds of repetition are factored
out: an identical candidate list into `pools`, a user-authored exercise name
into the fenced `exercise-names` block, and a server-written sentence — an
option's summary or the engine's reason a row has no next target — into `text`.
Ids are never factored: an `optionId` and a candidate `exerciseId` are what a
proposal must name, so they are written out in full.

That sharing is identity, not authority — a candidate is offered only to a row
whose `s` names its pool, a key stands for exactly the sentence it maps to, and
approval re-derives every option from the live plan regardless of what the reply
names.

The swap capability is written the same way and for the same reason: the dates
a swap may name, rather than the pairs it could make. Fourteen dates offer 91
pairs, and enumerating them would cost more of the budget than the entire rest
of the offer object while telling the model nothing the two lists do not. So
the block carries the eligible dates, the dates already trained on,
and one sentence on what pairing means; the server decides whether a particular
pair is legal when the proposal arrives, and again under the lock at approval.

The reschedule capability proposes `reschedule_days` with `assignments`, a list
of `{date, from}` meaning "put the day that now sits on `from` onto `date`". It
is for arrangements a swap cannot say — "start with Pull", "move legs to
Monday", "shift the rest" — and the model names every date that changes. The
response schema checks the shape that needs no plan to judge (the dates that
receive a day are the dates that give one up, each once, and something moves),
so a partial list goes back for the one schema repair instead of failing the
turn. The offer lists the swap's dates from today on, written once beside the
swap's own list, and a build sends the `reschedule_days` client capability to be
offered it. The server then checks every date against the offer, previews the
arrangement against the live plan (nothing before today moves, nothing trained
moves, nothing lost or doubled) and records a `reschedule` request; approval
re-runs the same check under the lock. Exercises are never touched, only the
offset each moved day sits at.

The catch-up capability proposes `catch_up_day` with one `missedDate`, a date
from the offer's `missed` list (skipped workouts, most recent first, each with
its name behind an `exercise-names` key because the plan block starts at today).
The offer is written only when a day could be brought to today, or as unavailable
with the reason while a workout is open. The model never writes the arrangement:
the server previews `reschedule` with `catchUpFrom`, records the date and the
arrangement it computed, and approval computes it again under the lock. A build
sends the `catch_up_day` client capability to be offered it.

A build claims only the capabilities it can display, and the server offers,
records and replays nothing a build did not claim. `COACH_CAPABILITIES` is every
capability the server can gate; `COACH_CLIENT_CAPABILITIES` is what the shipped
client sends. One table, `KIND_CAPABILITY` in `coach-conversation.ts`, pairs each
kind with its capability, and one function, `clientCanShow`, is asked both when
the offers are built and when a recorded request is replayed, so a client that
did not claim a capability (including one that sends none) is neither offered
the kind nor shown it later. A client also
parses a proposal kind or edit mode it has never heard of instead of failing the
reply: an unknown kind renders "Update the app to see this suggestion" with
nothing to approve.

The client half is `src/lib/coach/coach-client.ts` and `src/features/coach/`.
It parses every response rather than casting it, and it has its own fetch
instead of `fetchJson` for one reason: the endpoints answer a failure with a
`reason`, and "the coach is off here", "it timed out", "you cancelled it" and
"a reply is already running" ask different things of the user. A screen built
on the status alone would offer a retry for a turn the user deliberately
stopped.

**embedding** (`AI_EMBEDDING_MODEL`) — vectors for similarity/search/dedupe/
matching (exercise KB semantic search, inspiration candidate matching against
`exercise_embeddings`). Rules (DATA_MODEL `exercise_embeddings`, PRODUCT_SPEC
§5):

- never compare vectors produced by different embedding models;
- every stored vector carries `embedding_model` + `embedding_dimensions`
  metadata; queries always filter `WHERE embedding_model = $1`;
- changing `AI_EMBEDDING_MODEL` does not retroactively invalidate old rows —
  old rows stay queryable under their own model value, but a full
  regeneration pass is required before an old and new model's rows are
  comparable in the same result set. Regeneration is a maintenance job, not
  triggered automatically by an env change.

## Structured-output strategy

Workout generation requests schema v2 with group references and optional
versioned individual set targets; the runtime reader retains v1 compatibility.
The strict wire schema is generated from
[`plan-draft.ts`](../src/server/ai/schemas/plan-draft.ts); the prompt version is
owned by [`first-cycle-v1.ts`](../src/server/ai/prompts/first-cycle-v1.ts), not its
historical filename (`prompt_version` `first-cycle-v15`). Group/per-set business rules still run in domain validation
and again at activation. See [AI safety](./AI_SAFETY.md) for those boundaries.

A reset can carry a schedule wish (`reset_plan.wish`, 1-200 trimmed characters,
or null), recorded on the `reset` request and read back when the replacement is
drafted, including each time it is drafted again. It reaches `generateFirstCycle`
as `wish`, the planner as `PlanGenerationInput.scheduleWish`, and the v11 prompt
as a fenced `schedule-request` block plus rule 17 and a sentence naming that
block as the one exception to the shared data note; with no wish the message is
what v10 sent (the v12 bump changed only the rewrite wording below). It is part of the run's `input_hash`. The template fallback never
sees it, and the reset's replacement is sized as a first cycle either way. A
reset proposal may also carry `startsOn`, one of the dates the offer listed
(`startDates`, only to clients claiming `reset_starts_on`); it is recorded on the
request, and drafting reads it back with an injected `now`, so the plan is sized
from that day and a clock that crossed midnight is a refusal rather than a throw.
A reset may also carry `startWith`, the name of a training day of the current
plan, chosen from the `resetStartWith` keys the coach prompt lists (only to
clients claiming `reset_start_with`). Drafting reads it back and, on both the AI
and the template path, rotates the week's training days after they are produced
and before the starting weights are seeded, so the first training day on or after
`startsOn` has that name; the first-cycle gates run again on the result. The
planner prompt does not change, so a wish that says the same thing is still only
advice to the model.

No prompt tells a model that a rating scale exists or is chosen: the planner and
coach profile blocks leave out the stored scale, and the shared rule 5 asks only
for `targetRir` with `targetRpe` null.

A cycle is one week the app repeats, so the request carries `planWeekSchema` —
seven days at offsets 0-6 — and not the whole cycle. `generateWorkoutPlan` lays
the answered week across the cycle's dates by weekday before the envelope
leaves the gateway ([`mirror-week.ts`](../src/domain/planning/mirror-week.ts)):
offsets 7-13 again for a fortnight, and for a first cycle of another length
(PRODUCT_SPEC §12) each date takes the week's day for its own weekday. Each
copy re-keys its group ids so they stay unique across the cycle and re-points
each row at its own copy's group. Everything downstream — gates, diff,
`plan_drafts.payload`, activation — sees the whole cycle, and a seven-day
payload exists nowhere else. The deterministic template lays its week out the
same way. `FakeGateway` takes the same two steps: it answers the one-week block
it is shown and lays it out;
`planDraftJsonSchema` is kept as the converter's reference and is no longer sent
to anyone.

Between a planner's answer and the gates the draft passes one more app-owned
step, [`finish-draft.ts`](../src/domain/planning/finish-draft.ts): the app's
own cardio rows are taken out, a first cycle's short training days are filled
toward the session length
([`fill-to-budget.ts`](../src/domain/planning/fill-to-budget.ts)), and the
cardio block is placed again last, after the lifting and any core circuit
([`cardio-block.ts`](../src/domain/planning/cardio-block.ts)). The order is the
point: the model is asked for lifting only, and the gates judge the plan as it
will be stored. The template runs the same fill and placement itself, and the
model-written and deterministic next cycles run the same step with the fill off,
because their gates cap each row at what the review offered (a day may then
finish short of the band; the next-cycle prompt says rule 10 wins over the
band's floor). With the fill off, a carried-over day that now estimates over the
session is ended sooner instead, by whole exercises from the back, before the
gates read the model's draft and in the deterministic carry-over alike. Cardio exercises are withheld from the candidate list the model
sees (`liftingCandidates`) and from the previous cycle it is shown, so it is
never invited to plan or keep one; the profile block says whether cardio is
actually planned, and the minute-budget line gives the model the lifting's share
of the 80-90% band, in minutes. The user-facing rules for the toggle and the day shape are in
[PRODUCT_SPEC §7](./PRODUCT_SPEC.md); the gate consequences are in
[AI safety](./AI_SAFETY.md).

How a lifting day is shaped is a prompt rule as well as a template one
(`dayStructureRules` in `plan-rules.ts`, rule 16 in both prompts): compound
first, then the same muscle from another angle, then isolation; main lifts as
4-set 15/12/10/10 pyramids on manual progression; arm isolation as a superset;
a core circuit to close a leg day (and a full-body, upper or lower day), and
none on a push or pull day; every group of a push, pull or leg day gets an
exercise before any group gets a second; and the rest between sets comes from
the user's rest preference. The rule spells
out a push, a pull and a leg day in order, and asks the model to name the exact
lift (squat, deadlift, sumo deadlift, Romanian deadlift, rack pull), never two
of the same lift on one day. The candidate pool spreads its hinge and knee
picks across those styles (`hingeStyleOf` and `kneeStyleOf` in
[`exercise-name-traits.ts`](../src/domain/planning/exercise-name-traits.ts)) so
each is on offer. The shape is guidance, but a model's first-cycle week is
held to its muscle groups by gate 15 ([AI safety](./AI_SAFETY.md)). The template's version of the same shape is
[`template-first-cycle.ts`](../src/domain/planning/template-first-cycle.ts)
with its per-row prescriptions in
[`prescribe-exercise.ts`](../src/domain/planning/prescribe-exercise.ts).

The same module answers the question backwards: `isSymmetricFortnight` reads
whether a fortnight already trained was one week repeated. It changes nothing
about whether the model is called — it never is skipped — and only names the
fallback. When the gates refuse the model's week and the previous fortnight was
two different weeks, the deterministic draft is stored with
`fallbackReason: "asymmetric_previous"` instead of `failed_gates`, which is the
sentence the plan screen shows the user.

`generateWorkoutPlan` has two modes, chosen by whether the input names a cycle
review. Without one it is a first cycle and uses the prompt above. With one it
is a review-driven next cycle, always fourteen days, and uses
[`next-cycle-v2.ts`](../src/server/ai/prompts/next-cycle-v2.ts)
(`prompt_version` `next-cycle-v10`; the filename is historical), which shares its numbered rules with the
first-cycle prompt through
[`plan-rules.ts`](../src/server/ai/prompts/plan-rules.ts) and replaces the one
about progression: every kept exercise names one of the unblocked
`allowed_actions` it was offered and copies that action's proposed targets. The
transport, the repair pass and the `ai_runs` accounting are the same code in
both modes; only the messages and the prompt version differ. The review, the
previous fortnight and the exercise candidates travel as labelled untrusted-data
blocks. When the previous cycle was a first cycle of another length, its
"fortnight" is the fourteen days ending on its last date: its last fourteen, or
its last full week twice when it is shorter (`reviewWindow` in
[`next-cycle.ts`](../src/domain/review/next-cycle.ts)), so the prompt, the
gates and the diff all read the same days. The previous fortnight travels as
JSON on one line so a test double can read it
back. It travels folded onto one week (`foldFortnight`): the rotated offsets `k`
and `k + 7` share a weekday, so they are merged before the prompt is written and
a session trained in only one of the two weeks is listed on its own weekday
rather than left for the model to move. The lower offset wins a repeated
exercise. Only the prompt reads the folded week — the gates, the load carry and
the diff go on reading the rotated fortnight. When the two weeks differ, one
extra sentence says the week below merges them and asks the summary to say that
the cycle is now one week repeated.

Version two adds the `refresh` block: the review may offer to rotate an
accessory that has gone stale, and each offer carries the exercise being
replaced, the reason in the review's own words, and the ranked exercises that
may take its place. Taking an offer means dropping that exercise from every day
of the fortnight, putting one of that offer's candidates in its place with the
offer's `actionId` and `sourceType: "refresh"`, and copying the candidate's sets
and rep range. Declining is legal; mixing candidates between offers, or keeping
the old exercise alongside a new one, is refused by gate 13. Both the `refresh`
and `inspiration` blocks are absent rather than empty when there is nothing to
offer, so the model is never invited to reason about a route that is closed.

The output schema still has no load field in either mode. For a next cycle the
weight is copied in afterwards from the action each row named
([`apply-action-loads.ts`](../src/domain/planning/apply-action-loads.ts)), and
what the plan changes about the fortnight it follows is computed once
([`diff-plan.ts`](../src/domain/planning/diff-plan.ts)) and stored on
`plan_drafts.diff` under the shared contract in
[`plan-diff.ts`](../src/lib/cycles/plan-diff.ts) — for the deterministic draft
as well as the model's, so the plan screen renders both the same way.

All four operations request strict JSON matching a schema, then validate
before any caller sees the result:

```
1. Build request: system/user messages + JSON schema (or response_format)
   describing the exact expected shape, sent with stream: true.
2. Call OmniRouterGateway → the answer arrives as server-sent events and the
   transport reassembles choices[0].delta.content into one raw JSON string
   (a gateway that replies with a single JSON envelope instead is still read
   that way; usage and finish_reason come from the stream's final chunk).
3. Strip a Markdown code fence if the model wrapped the object in one →
   JSON.parse → Zod .safeParse against the domain schema
   (src/server/ai/schemas/). Success → return.
4. Failure → ONE repair attempt: re-prompt the same model with the original
   output + the Zod error list, ask for a corrected JSON object only.
   Re-parse + re-validate.
5. Still failing → deterministic fallback (never a broken/partial AI result
   surfaces to the user):
   - generateWorkoutPlan → deterministic-engine-only draft (allowed_actions
     applied via fixed precedence, no AI wording) + plan_drafts.status = "invalid"
     path is NOT used here — this is a valid deterministic draft, distinct from
     a Zod-rejected AI draft, which does become status "invalid" for review.
     For a first cycle the deterministic draft is the template in
     src/domain/planning/template-first-cycle.ts.
   - analyzeExerciseMedia → inspiration status "needs_review" with no
     candidate and a stored reason (`analysis_failed`, `analysis_invalid` or
     `analysis_empty`); the review screen says which one happened and offers
     the name-it form, so the entry is still usable.
   - createEmbeddings → skip write, log failure, entity remains
     unembedded (excluded from vector search, still browsable/searchable by
     text/taxonomy).
```

Every attempt — success, repair, or fallback — is one `ai_runs` row
(`repair_attempted`, `validation_error_count`, `status`).

A first-cycle week that parses can still leave a push, pull or leg day without
a muscle group it is named for (chest, shoulders and triceps; back, biceps and
traps; legs and abs). The planner call carries a semantic check for that
(`PlanGenerationInput.semanticIssues`): the service finishes the week as it will
be stored (fill, cardio block, coverage-aware trims) and asks the same coverage
gate, in `error` mode, what is missing. A non-empty answer spends the exchange's
one repair, never a second, and only while the answer was not cut off and the
time left is at least what the first answer took. The repair resends the
conversation with the model's answer and the gaps in a `<plan-gaps>` block; any
way it fails, the first answer is kept and the gates judge it. The run records
`cost_metadata.repairKind` (`schema` or `coverage`) beside `repair_attempted`.
The coverage gate (gate 15) refuses a model's or the template's first-cycle
draft only for a group the template could itself fit in the session; review and
re-gated drafts only warn, and activation, stored-plan revalidation and Kai's
single-day edits never check it.

### One planner run at a time

A planner call takes a minute or two and costs a model call, so a user has at
most one in flight. The gateways open their `plan_generation` run with
`exclusive: true`, and `startRun`
([`ai-runs.ts`](../src/server/repositories/ai-runs.ts)) claims it under a
per-user advisory lock: a second request finds the first's `running` row and is
refused with `PlannerBusyError`, which the services report as
`planning_in_progress` (HTTP 409) instead of racing to a second draft. A
`running` row older than `PLANNER_RUN_LEASE_MS` (the planner's whole 210-second
exchange deadline plus a 30-second margin, so a live call is never overtaken) no
longer counts, and the next claim closes it as `timeout`, so
a process that died mid-call cannot lock its user out. The lock is held only
while claiming the run and while committing the draft, never across the model
call; the `running` row is what stands in for it meanwhile.

The draft is committed under the same lock in one transaction
(`storeDraft` for a first cycle, `storeNextCycle` for a next one): a live cycle
that appeared meanwhile stops the write, a waiting draft that was decided or
replaced meanwhile is left alone (`draft_changed`), a draft a concurrent request
wrote first is handed back instead of joined by a second, and the replaced
draft is superseded and deleted in the same transaction as the insert of its
successor, so a failed write leaves the previous draft as it was.

A client may send a `requestId` on the generate and review `ai-plan` calls. It
is kept in the run's `cost_metadata.plannerRequestId`, and a request replayed
with an id that already ran answers from the draft that run wrote instead of
planning again. A model attempt that throws (a dropped connection, a database
error) falls back to the engine's plan exactly as an unreachable model does.

## Rewrite days ahead

A started plan whose remaining days no longer fit the user's session can be
re-planned from its change menu ("Rewrite days ahead"). It is the one place the
planner is asked to write into a live plan, so it is built like a reset: three
requests (record the intent as a `rewrite` plan change, draft the replacement
days as a `plan_drafts` row while the live plan stays as it is, then approve),
and only approval writes, under the cycle's row lock, to the days the rewrite
named. Owner: [`plan-rewrite.ts`](../src/server/services/plan-rewrite.ts).

- **Which days.** The remaining days, today included only when no workout of
  any status exists for it, and none the user has trained
  ([`rewritable-days.ts`](../src/domain/planning/rewritable-days.ts)). A
  discarded start still blocks today because another device may hold a queued
  start that names today's rows. The control is online only and waits for this
  device's queue to drain, like every plan control
  ([`rewrite-remaining-control.tsx`](../src/features/cycles/rewrite-remaining-control.tsx)).
- **Model first, trim as the fallback.** The planner is asked for a whole cycle
  from the plan's own start date and length (`askThePlanner`), with the schedule
  pinned to the weekdays the plan already trains, and only the replaceable days
  are taken: a rewrite changes exercises, never which days are workouts. When
  the model is off, unreachable, answers a plan that misses a workout day, or
  fails the gates, the trim takes over. It ends each day sooner by whole
  exercises from the back, with the same selector as the logger's "Short on
  time?" choice ([`trim-day-to-session.ts`](../src/domain/planning/trim-day-to-session.ts)),
  so it needs no model and never adds or swaps an exercise. The proposal
  records which rung wrote it and why the model's was not used.
- **The coach can propose it, with a wish.** `rewrite_days` may carry a short
  wish (1-200 trimmed characters, or null), recorded on the `rewrite` request
  next to a `requestedDate` the server sets from the user's own today, never one
  the model names. Drafting reads the wish back from the recorded intent and
  hands it to `askThePlanner` as `scheduleWish` together with `rewrite: true`;
  the trim fallback ignores it. A rewrite prompt differs from a first-cycle
  one: the system message says the plan already exists and the user's log is the
  history (it drops "no training history" and "first training cycle"), the
  wish rule lets the wish steer only a choice among the candidate exercises and
  the trainable offsets the prompt lists, and `rewrite` joins the run's
  `input_hash` only when set. Which gates judge a rewrite is in
  [AI safety](./AI_SAFETY.md).
- **A rewrite tells the model where it starts.** The model writes one week that
  the app lays across the plan by weekday, and only the days from today on are
  taken, so `planWithModel` passes the first workout offset the rewrite replaces as
  `rewriteFromOffset` (part of `input_hash` only when set). Since v15 the user
  message says "The rewrite replaces the days from offset 6 (Thursday
  2026-10-22) on", and that a request for which focus comes first means the first
  training day from that weekday on, the other focuses running on from there.
  Without it "first" meant the cycle's first day, which a rewrite never touches.
- **A rewrite can name its opening session.** `rewrite_days` may also carry
  `startWith`, a training-day name chosen from the `rewriteStartWith` keys the
  coach prompt lists (only to clients claiming `rewrite_start_with`; coach v16),
  recorded on the `rewrite` request like a reset's. A name the list does not
  carry is never a forgery here: one that differs from listed names only by the
  variant letter ("Pull" for "Pull A" and "Pull B") is taken for the one the
  rewrite meets first (the first of them among the days it replaces, else the
  first in plan order), a generic stem such as "Day" being no variant group, and
  any other (junk, fitting unrelated names, or from a
  client shown no list) is dropped, the proposal and the reply staying, with a
  line added to the reply that the new days start wherever the planner puts
  them. A reset keeps its strict check.
  After the planner answers, `planWithModel` reorders the week
  (`startWithDay`, through `openRewriteOnSession`) from the first workout the
  rewrite replaces, the same offset the prompt names: the week's sessions rotate
  among the plan's training days, so that day (today when today trains) carries
  the named session and the others follow in the planner's order, wrapping
  round. Rest days and days outside the rewrite stay as they are, and the
  rotation runs before the gates judge the composite and before the new rows are
  seeded. The planner is never shown the plan's own day names, so a name is
  matched in turn as written, without its trailing one-letter or number token,
  and by the kind (push, pull or legs; `classifyDay`) of the stored day that
  carries it. A reset matches only the written name. The reordered week is then
  judged again with muscle coverage refusing on the days the rewrite replaces
  (a rotation can bring a gap from a day it leaves alone onto one it takes). A
  refusal keeps the model's own, unrotated week, which passed the gates, rather
  than falling to the trim. When that happens, or no session matches, the
  planner's order stands and the proposal records `startWithUnmet`
  (the name asked for and the session the first replaced day carries). The trim
  rung never reorders sessions, so under it the first workout keeps the session
  it is: unless that is already the one named, the trim's proposal carries
  `startWithUnmet` too, and the card says so instead of "Starts with".

## Starting weights are server-seeded

The planner never writes a load: rule 6 of the first-cycle prompt still forbids
it, and a model's output carries no load field the app trusts. After the gates
accept a plan (the model's or the template's) `seedStartingLoads`
([`seed-starting-loads.ts`](../src/server/services/seed-starting-loads.ts))
fills the rows with no load from the user's recent days of the same name, then
any day, then leaves them empty, and the gates run again on the seeded plan. If
the seeded plan is refused, the unseeded plan is kept and a warning is logged.
The seeds are recorded as `startingLoads` in the stored draft payload, an
app-written field the model-output schema does not have, and the same seed is
applied for the days a rewrite replaces. The prompt is unchanged. Details:
[PROGRESSION_ENGINE](./PROGRESSION_ENGINE.md).

Two readers of history stay different on purpose. The coach's context
(`readHistory` in `coach-context.ts`) keeps any-day history, because it reports
when an exercise was last performed whatever the day was called. Kai's prescribed
weight bundle for a plan edit uses the same-day history as Today and the seed, so
the three agree.

## ai_runs tracking

Schema: DATA_MODEL `ai_runs`. Written by every `AiGateway` call, pass or fail:
`task`, `requested_model` (the logical role value sent), `resolved_model`
(what OmniRouter reports back, if it does), `provider`, `prompt_version`,
`schema_version`, timing, `status`, `validation_error_count`,
`repair_attempted`, `input_hash`/`output_hash` (dedupe + FakeGateway fixture
keys, see below), `user_approved`, `cost_metadata`.

`resolved_model`, `provider`, `latency_ms` and `cost_metadata` come from
`x-omniroute-*` response headers rather than the body (live probe 2026-08-25;
header names are constants in `structured-output.ts`). The body carries only
`usage`, whose `total_tokens` is not the sum of the other two and is therefore
persisted as received, never derived. On a streamed answer the router omits
`x-omniroute-response-cost` (probe 2026-09-18), so `cost_metadata` for those
runs carries `usage` and the request id with a null cost; the token counts
still arrive, in the stream's final chunk. A run that needed a repair paid for
two requests, so the earlier attempt is recorded beside the final one under
`cost_metadata.priorAttempts`.

Not built in MVP but the schema anticipates future model-evaluation queries
without a migration:

- schema success rate per (task, requested_model);
- user approval rate per model (`plan_drafts.status = 'approved'` joined via
  `ai_run_id`);
- edit count before approval (diff size between draft and approved cycle);
- latency (`latency_ms`) and cost (`cost_metadata`) per model/task.

No model is ever hardcoded as "best" — role env vars are the only place a
model choice lives, and `ai_runs` exists so a human can compare roles/models
later using real data, not guesses.

## ENABLE_AI=false behavior

- `getAiGateway()` returns null for every role, and each caller runs its own
  deterministic equivalent — the first cycle comes from the template directly.
  `FakeGateway` is the test binding for the structured-output pipeline, not
  something a dev sees as a product path.
- AI-only UI (plan-review AI diff/explanations, "regenerate with AI") is
  hidden; deterministic equivalents remain: manual cycle creation,
  deterministic-engine-proposed draft (see fallback above). The inbox stays
  open in this mode and says so: an entry is saved and reaches
  `needs_review` with no analysis, the reader names the exercise, and the same
  matching ladder and the same four outcomes follow.
- No network call to `AI_GATEWAY_BASE_URL` is ever made in this mode.
- Every core loop (log workout, review cycle, approve deterministic plan)
  works with zero AI involvement — this is a standing product invariant
  (PRODUCT_SPEC §1), not just a dev convenience.

## Timeout / retry policy

- Per-call timeout, role-specific default (video/media analysis allowed
  longer than fast/embedding): configurable via env, sane built-in defaults so
  omission doesn't hang a request indefinitely.
- Three constants bound plan generation, all fixed in
  `src/server/ai/gateway/structured-output.ts` and
  `src/server/ai/gateway/omnirouter-gateway.ts`, none of them env vars:
  - `REQUEST_TIMEOUT_MS`, 150 s: one request, headers and body together. The
    selected subscription planner takes about a minute with the full candidate
    pool and the strongest model took 82 s streamed on the 2026-09-18 probe.
  - `STREAM_IDLE_TIMEOUT_MS`, 60 s: how long a streamed answer may deliver no
    bytes at all. The router emits a keepalive chunk every 15 s while a model
    thinks, so a silent minute is a dead connection rather than slow work. The
    clock is reset by every chunk, keepalives included, and a request that
    trips it reports a timeout naming the idle window, so a run row tells a
    dead socket apart from a model that ran past the ceiling.
  - `PLANNER_TRANSPORT_POLICY.totalDeadlineMs`, 210 s: the whole exchange,
    transport retries and the one schema repair included. A repair is only
    started while the exchange still has time on the clock — what is left is
    not checked against what a repair needs, so a first answer that used
    almost all of it leaves a repair that may itself time out.
    The 210 s is sized to the client above it: the tunnel answers 524 at 100 s
    and the onboarding screen then polls the cycle list for two minutes, so an
    answer that lands after about three and a half minutes has nobody waiting for
    it. The coach's 45 s deadline is unaffected — its requests stream too, but
    the idle clock is longer than its whole budget, so its ceiling always wins.
    Generation remains synchronous; deployments must allow enough request time
    through their reverse proxy too. Where a proxy
    answers first anyway (Cloudflare's tunnel returns 524 after 100 s), the
    server keeps writing, so the onboarding client treats a 502/504/524 or a lost
    connection on the generate call as undecided: it reads `/api/cycles` back
    every five seconds for up to two minutes and opens the cycle if one appears,
    reporting the failure only when the list stays empty
    (`src/lib/cycles/await-written-cycle.ts`). The reset and rewrite reviews
    do the same for their draft after a cut request: they read it back by
    request id (`GET /changes/replacement` and `GET /changes/rewrite`,
    `DRAFT_POLL_PACE` in `src/lib/cycles/plan-change-client.ts`, 36 reads
    5 s apart) and show it when it appears. Planning a reset again reads back
    too, but only accepts a draft other than the one it replaces, which the
    server keeps bound until the new one lands. The review screen's "Let the
    coach plan it" and the editor's Regenerate do the same through
    `planOrAwaitDraft` (`GET /api/cycles/generate` and
    `GET /api/cycles/{id}/review/ai-plan` report whether the planner is busy and
    which draft waits); a conflict is waited through only while the planner is
    busy, since that is another request of the user's writing the draft.
- Embedding endpoints use `AI_EMBEDDING_TIMEOUT_MS` independently for primary
  and fallback calls (default 30 seconds). A primary request failure (transport,
  non-2xx response, or endpoint-local timeout) may try the optional fallback.
  Caller cancellation is authoritative and stops fallback; a structurally
  invalid provider response fails immediately rather than trying another endpoint.
- The coach's is a fixed 45 s (`COACH_REQUEST_DEADLINE_MS`), applied as both the
  per-request timeout and the whole turn's deadline, and carried in the pending
  `coach_messages` row so a second device sees the same expiry. A failed POST is
  never replayed: the user is waiting on a chat message, and a second attempt
  spends the rest of their deadline. One schema repair is allowed within
  whatever time is left. The caller's `AbortSignal` reaches the fetch, so a
  cancelled or deleted conversation stops the call rather than waiting it out.
- Exactly one repair attempt on schema validation failure (above) — not a
  network retry.
- Network/5xx from OmniRouter: bounded retry (two, at 500 ms then 1500 ms) for
  idempotent calls only (all four AiGateway methods are read-only against
  OmniRouter and safe to retry); exhausting retries routes to the same
  deterministic fallback as a validation failure. 4xx is terminal — the request
  is what it objected to, and sending it again only spends the user's wait.
  The one exception is a 400 whose body says `temperature` is deprecated or not
  supported, which newer models answer. The request is then sent once more
  without `temperature`, inside the same time budget, for every role including
  the coach: it is a corrected request, not a replay of a failed delivery. The
  refusal is remembered per model for the life of the process, so later requests
  to that model leave the setting out from the start, and one warning names the
  setting and the model. A second refusal, any other 4xx, or an exhausted budget
  is terminal. The `ai_runs` row records the final outcome only.
- A timeout is terminal too, rather than retried: three attempts at a 150-second
  deadline is seven and a half minutes in front of a spinner when the
  deterministic plan was available the whole time.
- No retry loop ever blocks the primary product loop (today/logger) — AI calls
  are always off the critical path for logging a workout.

## FakeGateway design

Purpose: mandatory for local dev without OmniRouter and for all automated
tests (ARCHITECTURE "AI: FakeGateway everywhere; CI never calls OmniRouter").

- Deterministic: same input → same output, always. No network, no randomness,
  no wall-clock dependence in the returned payload (timestamps in `ai_runs`
  are real, but payload content is fixed by input).
- Fixtures keyed by a hash of normalized input (`input_hash`, same field
  `ai_runs` persists) — `src/server/ai/gateway/fake/fixtures/`. Unknown input
  hash falls back to a small set of generic valid fixtures per task (so tests
  writing new scenarios don't need a fixture file per case, only when
  asserting exact content).
- Fixtures are hand-authored valid instances of each Zod schema (PlanDraft,
  ExerciseMediaAnalysis, EmbeddingResult) plus a few
  intentionally-invalid ones to exercise the repair/fallback path in tests.
- `analyzeExerciseMedia`/`generateWorkoutPlan` fixtures cover: happy path,
  triggers-repair-then-succeeds, triggers-repair-then-fails-fallback.
- Still writes real `ai_runs` rows (with `provider: "fake"`) so approval-rate
  and other downstream logic can be tested against real persisted state.
- `analyzeExerciseMedia` is computed too: it answers with the title the user
  typed as the exercise it saw, and a fixed squat when they typed nothing. A
  fake that always named one catalog exercise would make every journey test
  that one name; taking the title lets a test decide what the clip shows and
  run the matching ladder against it. Its `failWith` faults are the four ways
  an analysis is refused — `zod`, `timeout`, `error` and `empty_analysis` —
  which are the reasons stored on the entry.
- `coachReply` is computed rather than fixture-backed: the reply states the
  planned exercise count and what the log actually holds, and a proposal is
  produced only for a keyword that matches an available offer (rest, reset, an
  offered option id). It says out loud that it is a placeholder and no model was
  called. The `forged_action` fault makes it name an option nobody offered, so
  the conversation service's check has something real to refuse.
- In review mode `generateWorkoutPlan` is computed too: it reproduces the
  previous fortnight the input carries, names each exercise's first offered
  action and applies that action's proposed targets, so its answer passes the
  review gates by construction. It also enacts the review's own offers: an
  approved inspiration exercise, and a refresh offer's top candidate in place of
  the exercise it replaces. Its `failWith` faults are the ways a plan is
  refused — `forged_action`, `over_cap`, `outside_pool`, `forged_inspiration`,
  `forged_refresh` — plus `refresh_declined`, which is not a fault at all but
  the legal answer of leaving an offer alone, so both sides of an offer can be
  tested without a broken fixture.

The browser journeys use a different double: the model stub
(`e2e/support/model-stub.mjs`) answers over HTTP, so the real gateway and its
accounting run. Its `next_cycle_plan` scenario reads the `previous-cycle` block
back out of the prompt it was sent and answers the same way the fake does,
which makes the prompt's contents load-bearing — a prompt that stops carrying
the offered actions fails the AI journey rather than passing quietly. A
first-cycle prompt reaching that scenario is answered with prose on purpose,
because a next-cycle request that was routed as a first cycle is a bug. Its
`media_analysis` scenario works the same way: a media request is recognised by
the schema name the app asked for, and the exercise is named from the `caption`
block in the prompt, so a prompt that stops carrying the caption fails the
inspiration journey. Any other scenario answers a media request with prose,
which makes a misrouted vision call loud.

## Test list

- `AiGateway` contract test run against both implementations (shared test
  suite, swap the binding) — same input shape in, same result shape out.
- Structured-output pipeline: valid JSON passes, invalid JSON triggers repair,
  repair success returns corrected data, repair failure returns the correct
  per-task fallback, every path writes one `ai_runs` row with correct status.
- FakeGateway determinism: identical input twice → identical output +
  identical `input_hash`.
- Coach turn: the `fast` role and output cap are sent, the input hash follows
  the message without storing its text, a failed POST is not replayed, one
  repair is attempted, a truncated answer is refused, and the caller's signal
  aborts the call.
- Env: `ENABLE_AI=false` → DI resolves no gateway, no `fetch` to
  `AI_GATEWAY_BASE_URL` occurs (assert via network mock throwing on any call).
- Embedding model-mismatch guard: query helper rejects/filters cross-model
  comparison; a search never returns a vector from a different
  `embedding_model`.
- Timeout/retry: simulated timeout exhausts retries and reaches fallback
  without throwing to the caller.
- `ai_runs` fields populate correctly for success, repair, and failure paths
  (integration test against real Postgres per ARCHITECTURE `server/` testing
  strategy).
