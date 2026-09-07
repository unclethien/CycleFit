# Subscription planner model comparison

## Scope and outcome

Measured September 5, 2026, approximately 20:17–20:34 America/Chicago.
User confirmed Claude Code, Codex, Antigravity, and Microsoft 365 Chat are
subscription routes. Their nonzero response-cost headers are recorded as router
metadata, not treated as evidence of extra billing. Thinking capacity remains a
requirement. No `no-think/*` routes tested.

Recommend `agy/claude-opus-4-6-thinking` provisionally for the next full application
smoke: three of three benchmark responses passed the schema and domain gates,
60.560–66.480 seconds, mean 63.112 seconds. `cx/gpt-5.6-sol-medium` is an
alternative: one passing response at 78.341 seconds, with 696 reasoning tokens
reported. These samples do not establish comparative training quality or long-term
reliability. No planner setting or application timeout changed.

## Method

- Queried the live `/v1/models` endpoint successfully with `OMNIROUTER_API` loaded
  privately. Endpoint returned 728 entries across capabilities; this is not a
  count of distinct working chat models.
- Reused the earlier 393-entry scan to choose a shortlist. Tested one spelling
  per selected route rather than exhaustively retesting provider aliases and
  effort variants. Additional Gemini candidates came from the live catalog.
- Twelve small arithmetic probes requested bare JSON using strict `json_schema`.
  Nine passed; all three Microsoft 365 variants failed.
- Ran those nine candidates serially against the real `first-cycle-v1` prompt
  and `planDraftJsonSchema`. Repeated the leading candidate twice afterward.
- Fixed benchmark profile: intermediate, Saturday/Monday/Wednesday, 60 minutes,
  RIR, balanced novelty, metric, no explicit restrictions. Goal: "Build strength
  and keep my knees happy". Start date: 2026-09-05.
- Used a read-only database transaction to query imported exercise catalog rows,
  then the production `selectCandidates` function: 301 candidates and 45,205
  prompt characters. No real user's profile was read or sent. No users, drafts,
  runs, or cycles were created.
- Used `stream: false`, temperature 0.4, the app's response format, and a
  benchmark deadline of 150 seconds. No repairs or transport retries were run.
  This measures first-response suitability, not the complete gateway workflow.
- Parsed responses with production Zod schema, then ran `validateFirstCycle`
  against the exact candidate pool and profile. Recorded schedule and duration.
  A small JSON success proves observed conformance only, not universal schema
  enforcement or reasoning activation.

## Full-prompt results

| Requested route                | Runs | Seconds                | Result                                                                        |
| ------------------------------ | ---: | ---------------------- | ----------------------------------------------------------------------------- |
| `agy/claude-opus-4-6-thinking` |    3 | 62.296, 66.480, 60.560 | All passed Zod and domain gates                                               |
| `cx/gpt-5.6-sol-medium`        |    1 | 78.341                 | Passed Zod and domain gates                                                   |
| `cx/gpt-5.6-terra-medium`      |    1 | 81.041                 | Passed Zod and domain gates                                                   |
| `cx/gpt-5.6-luna-medium`       |    1 | 58.900                 | Zod passed; gate 3 rejected an exercise ID outside the pool on days 0 and 7   |
| `cc/claude-sonnet-4-6`         |    1 | 122.975                | HTTP 504                                                                      |
| `cc/claude-opus-4-8`           |    1 | 123.423                | HTTP 504                                                                      |
| `cc/claude-fable-5`            |    1 | 122.691                | HTTP 504                                                                      |
| `agy/gemini-3.1-pro-high`      |    1 | 77.002                 | Schema failed at allowedActionId, targetDurationSeconds, and targetRpe fields |
| `agy/gemini-3.8-flash-high`    |    1 | 47.506                 | Schema failed at allowedActionId fields                                       |

All passing plans scheduled workouts at offsets 0, 2, 4, 7, 9, and 11.
Estimated session minutes: Antigravity Opus 31–38 across three runs; Sol 43–46;
Terra 34–36. All fit the 60-minute benchmark budget.

The successful Codex full responses reported reasoning tokens: Luna 301, Terra
979, Sol 696. Antigravity responses did not expose reasoning tokens or text in
the fields inspected; its explicit thinking route name is not direct telemetry
of internal reasoning. Headers resolved `agy/` to provider `antigravity`, and
`cx/` to provider `cx`.

## Microsoft 365 checks

Tested `m365copilot/copilot-m365-gpt-5-6-reasoning`,
`m365copilot/copilot-m365-claude-opus`, and
`m365copilot/copilot-m365-gpt-5-5-chat`.

All returned HTTP 200 in 0.34–0.41 seconds, failed the tiny JSON check, and
reported zero completion tokens. A plain-text follow-up to the reasoning route
returned a 16-character content string and zero completion tokens. No top-level
error was present. This is insufficient to diagnose the connector or judge the
underlying models; full planner calls were not run for these routes.

## Manual review and limits

Reviewed the initial Antigravity Opus and Sol plans against catalog exercise
names. Both used permitted exercises and schedules. Antigravity's first plan
increased effort or reps in week two and changed some exercise variants; Sol
repeated the starting prescriptions. This distinction matters because the prompt
frames the first cycle as establishing starting work without training history.
Passing current gates does not establish adherence to every prose instruction.

Only one profile was measured. No constrained-equipment or restriction matrix,
load test, browser onboarding, or persisted `source=ai` smoke was performed.
The existing manual-smoke success criterion remains open. The normal 45-second
deadline would exclude every passing response measured here. The roughly
123-second HTTP 504s came from upstream, before the 150-second benchmark deadline;
raising only the application's timeout would not fix those failed calls.

## Configuration and workspace

The earlier missing-configuration warning was incomplete: loading both `.env`
and `.env.local` finds `AI_GATEWAY_BASE_URL` and `AI_GATEWAY_API_KEY`. Checking
only `.env.local` did not reproduce the application's layered environment.
`OMNIROUTER_API` is also present and authenticated both catalog and chat calls.
Only presence checks and non-echoing credential use were performed.

AI remains enabled, planner remains `cx/gpt-5.6-sol-medium`, and the timeout
remains 45 seconds. No credentials, application code, existing plans, database
rows, or dev-server processes were modified. Existing `tmp-stage2.ts` remains
untouched. Application test suites were not rerun for this measurement task.

The temporary harness and per-response JSON measurements are under
`/private/tmp/cyclefit-model-selection-ideFZs/`; they may disappear during system
cleanup. This report retains the decision-relevant results. All benchmark
processes finished and database clients were closed.

## Next actions and unresolved questions

1. Select the planner; recommendation above is provisional, not an env change.
2. Review and adjust the application's 45-second deadline with its tests/docs;
   120 seconds is a candidate budget for the passing routes, not a demonstrated
   reliability guarantee or a fix for upstream 504s.
3. Run the actual generation flow and verify a persisted `source=ai` draft and
   successful `ai_runs` metadata before closing the phase criterion.
4. Microsoft 365 connector response behavior remains unexplained. Direct
   reasoning telemetry for the Antigravity thinking route remains unavailable.
