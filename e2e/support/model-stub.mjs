#!/usr/bin/env node
/**
 * A stand-in for the OmniRouter endpoint, for the browser journeys that need a
 * model reply.
 *
 * The app resolves its gateway from `AI_GATEWAY_BASE_URL`, so pointing that at
 * this process exercises the real `OmniRouterGateway` — its transport policy,
 * its repair pass, its `ai_runs` accounting — with nothing leaving the machine
 * and no provider bill. The alternative would be a fake-gateway switch inside
 * the shipped bundle, which is a production code path that exists only for
 * tests; this is a URL.
 *
 * It answers by scenario, set over its own control endpoint, because what a
 * journey needs from a model is not a plausible reply but a specific one: an
 * answer with no proposal, a proposal naming an offer that was made, a proposal
 * naming one that was not, an outage, an answer that is not JSON at all. The
 * "propose" scenarios read the option id back out of the prompt they were sent
 * (e2e/support/coach-offers.mjs), so the stub proposes what the server actually
 * offered rather than a literal a test would have to keep in step with the
 * fixture. A prompt it cannot read an option from is answered with a 500 and a
 * line on stderr, never with an ordinary reply: the journey must fail on the
 * stub, not wait for a proposal that was never going to come.
 *
 * `next_cycle_plan` does the same for a plan: it reads the `previous-cycle`
 * block out of the prompt — the JSON on one line between
 * `<user-data label="previous-cycle">` and `</user-data>`, the fortnight
 * already folded onto one week — and answers with that week again, seven days
 * the app repeats, each exercise citing the first action it was offered
 * and carrying that action's proposed targets. So the journey exercises the
 * real gateway, the real gates, the real diff and the real activation against a
 * plan derived from the app's own data rather than a fixture. A prompt with no
 * such block gets the `not_json` body: a first-cycle request that reached this
 * scenario is a routing bug and must fail rather than quietly succeed.
 *
 * When that prompt also carries an `inspiration` block — the exercises the
 * inbox has approved and the review unblocked — the same scenario appends the
 * first offer to the first training day with the offered targets, that offer's
 * `allowedActionId` and `sourceType: "inspiration"`, so the journey sees an
 * approved inspiration exercise travel from the inbox into a live cycle through
 * the real gates.
 *
 * A `refresh` block — the review offering to rotate a stale accessory — is
 * answered the same way, and its `refresh` field says how: `"apply"` (the
 * default) puts the first offer's first candidate on every day the old exercise
 * appeared, `"decline"` keeps the exercise, which is a legal answer the gates
 * must accept, and `"forge"` cites the offer's action id while naming an
 * exercise the offer never ranked, which the gates must refuse.
 *
 * `week_plan` answers a first-cycle request, which is also what the rewrite of
 * a started plan sends: it reads the trainable offsets and the candidate table
 * out of the prompt and writes the same three loaded lifts on every trainable
 * day of the week. A prompt it cannot read them from is answered with a 500,
 * like the other scenarios that read the prompt back.
 *
 * A first-cycle prompt that carries a `schedule-request` block — the wish a
 * Kai reset passes on — is answered by `week_plan` with the wish honoured when
 * it asks to "start with <focus>": the first trainable day takes that focus as
 * its name. `propose_reset` is the coach side of that journey: it proposes the
 * reset the server offered, carrying the scenario's own `wish` and, when it
 * names one, the `startsOn` day and the `startWith` session. A `week_plan`
 * that carries `names` writes the plan itself: its trainable days take those
 * names in turn, and the wish renames nothing, so the order the app ends up
 * with is the server's own doing. `propose_catch_up` proposes doing the most recent
 * skipped workout today, a date the catch-up offer lists whenever one can be
 * brought to today. `propose_end`
 * proposes ending the plan, which the server offers whenever the plan is active
 * and no workout is running. `propose_extend` proposes adding the scenario's
 * `weeks` (one by default) to the end of the plan, a count the extend offer lists
 * whenever the plan has room for it. `propose_add_exercise` proposes adding the
 * first exercise the day-edit offer lists to the first day it lists, with the
 * scenario's `sets` (three by default) and `repMin`/`repMax` (10 and 12), as an
 * add_exercise item; it needs a client that claims the day-edit capability.
 *
 * `media_analysis` answers the vision role instead of the planner, and is
 * routed by the schema the request asked for rather than by guessing from the
 * prompt: a request whose `response_format.json_schema.name` is
 * `exercise_media_analysis_v1` is a media analysis, whatever scenario is set,
 * and any scenario other than this one answers it with prose so a misrouted
 * call fails loudly. It names one exercise, taking the name from the `caption`
 * block's title when the user typed one — so the journey decides what the clip
 * shows by typing it — or from the scenario's own `exercises` when a test wants
 * an exact analysis.
 *
 * Not a mock of the app's own code: the app sees HTTP, exactly as it will in
 * production. What this cannot prove is that the real provider's responses have
 * this shape — that is what an authorized live smoke is for.
 */

import { createServer } from "node:http";

import {
  offeredAddition,
  offeredCatchUpDate,
  offeredRescheduleDates,
  offeredTargetOptionId,
} from "./coach-offers.mjs";

const PORT = Number(process.env.MODEL_STUB_PORT ?? 3199);

/** The reply the next turn gets, until a test says otherwise. */
let scenario = { kind: "answer", reply: "Here is what your plan says for today." };

/** Every request the app made, so a test can assert what was sent. */
const requests = [];

/** `COACH_RESPONSE_SCHEMA_VERSION`, repeated for the same reason as the plan's below. */
const SCHEMA_VERSION = 2;

/**
 * `PLAN_DRAFT_SCHEMA_VERSION`, repeated because this file may not import from
 * `src/` — it runs as a plain Node process outside the app. A drift shows up as
 * a plan the gateway's schema refuses, which is the AI journey failing loudly.
 */
const PLAN_SCHEMA_VERSION = 2;

/**
 * `MEDIA_ANALYSIS_SCHEMA_NAME` and `EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION`,
 * repeated for the same reason: this file may not import from `src/`. The name
 * is how a media request is recognised, so a rename shows up as the AI
 * inspiration journey failing rather than as a subtly wrong answer.
 */
const MEDIA_SCHEMA_NAME = "exercise_media_analysis_v1";
const MEDIA_SCHEMA_VERSION = 1;

/** The name the stub falls back to when the user gave the media no title. */
const DEFAULT_ANALYZED_NAME = "Barbell Back Squat";

/**
 * A well-formed id no catalogue row carries, for the forged refresh row.
 *
 * Shaped like a uuid so the draft parses and the refusal comes from the gate
 * that checks which exercises an offer actually ranked, rather than from the
 * schema — a malformed id would prove nothing about the gate.
 */
const FORGED_EXERCISE_ID = "00000000-0000-4000-8000-0000feed0000";

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function json(response, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  response.end(payload);
}

/**
 * The accounting headers the real router sends.
 *
 * Sent so an `ai_runs` row written during a browser journey has the same shape
 * as one written in production — a resolved model, a provider, a cost — rather
 * than a row full of nulls that would hide a regression in how they are read.
 */
const ROUTER_HEADERS = {
  "x-omniroute-model": "stub/coach-model",
  "x-omniroute-provider": "stub",
  "x-omniroute-latency-ms": "42",
  "x-omniroute-response-cost": "0.000100",
};

/**
 * The whole prompt as one string, for reading offers back out of it.
 *
 * A multimodal turn carries an array of parts rather than a string, so the text
 * parts are joined and an image is reduced to a marker: the frames are megabytes
 * of base64 and the recorded request has to stay something a test can read.
 */
function promptText(body) {
  try {
    const parsed = JSON.parse(body);
    return (parsed.messages ?? []).map(messageText).join("\n");
  } catch {
    return "";
  }
}

function messageText(message) {
  if (typeof message.content === "string") return message.content;

  return (message.content ?? [])
    .map((part) => (part.type === "text" ? part.text : `[${String(part.type)}]`))
    .join("\n");
}

/** Which schema the request asked for, which is what it is asking for. */
function schemaNameOf(body) {
  try {
    return JSON.parse(body).response_format?.json_schema?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * The contents of one labelled untrusted block, parsed.
 *
 * The prompt fences everything the app tells the model inside
 * `<user-data label="...">` ... `</user-data>` markers, and writes the
 * previous cycle as JSON on a single line inside that fence, so the text
 * between the markers is the whole value. Null when the block is absent or is
 * not JSON, which the caller reads as "this prompt is not the one I expected".
 */
function untrustedJson(prompt, label) {
  const open = `<user-data label="${label}">`;
  const start = prompt.indexOf(open);
  if (start === -1) return null;

  const from = start + open.length;
  const end = prompt.indexOf("</user-data>", from);
  if (end === -1) return null;

  try {
    return JSON.parse(prompt.slice(from, end).trim());
  } catch {
    return null;
  }
}

/**
 * The week the prompt shows again, one offered action at a time.
 *
 * The previous cycle arrives folded onto seven days, so copying what is there
 * is the whole job — and a block carrying fourteen would be answered with
 * fourteen and refused by the wire schema, loudly, instead of quietly losing a
 * session.
 *
 * The same rules the prompt states and the fake gateway follows: keep every
 * day, group and exercise; cite the first action each exercise was offered;
 * copy the targets that action proposes and repeat the previous ones it is
 * silent about; call the row a progression only if a target actually moved.
 */
function nextCyclePlan(previous, inspiration, refresh, refreshMode) {
  let applied = 0;
  const offer = inspiration?.[0] ?? null;
  let addedInspiration = false;
  const swap = refreshSwap(refresh, refreshMode);

  const days = [...previous.days]
    .sort((a, b) => a.dayOffset - b.dayOffset)
    .map((day) => {
      const exercises = day.isRest
        ? []
        : day.exercises.map((exercise) =>
            swap !== null && exercise.exerciseId === swap.outgoingExerciseId
              ? refreshedExercise(exercise, swap)
              : adaptedExercise(exercise),
          );
      applied += exercises.filter(
        (exercise) => exercise.allowedActionId !== null,
      ).length;

      // The inbox's first offer joins the first training day. One offer, not
      // all of them: the gates allow one inspiration exercise per plan week,
      // and one is what the journey follows into the diff.
      if (offer !== null && !addedInspiration && !day.isRest) {
        addedInspiration = true;
        exercises.push(inspirationExercise(offer));
      }

      return {
        dayOffset: day.dayOffset,
        name: day.name,
        isRest: day.isRest,
        groups: day.groups ?? [],
        exercises,
      };
    });

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    cycleTitle: "Adapted from your last cycle",
    summary: `The same ${String(days.length)} days as last cycle's week, repeated, with ${String(applied)} of the app's own actions applied.`,
    warnings: [],
    days,
  };
}

function adaptedExercise(exercise) {
  const action = exercise.offeredActions?.[0] ?? null;
  const proposed = action?.proposed ?? null;

  const sets = Math.max(1, proposed?.sets ?? exercise.sets ?? 1);
  const repMin = proposed?.repMin ?? exercise.repMin ?? null;
  const repMax = proposed?.repMax ?? exercise.repMax ?? null;
  const targetDurationSeconds =
    proposed?.targetDurationSeconds ?? exercise.targetDurationSeconds ?? null;

  const moved =
    sets !== exercise.sets ||
    repMin !== exercise.repMin ||
    repMax !== exercise.repMax ||
    targetDurationSeconds !== exercise.targetDurationSeconds;

  return {
    groupId: exercise.groupId ?? null,
    plannedSets: null,
    exerciseId: exercise.exerciseId,
    allowedActionId: action?.id ?? null,
    sets,
    repMin,
    repMax,
    targetDurationSeconds,
    // Everyone rates a set Hard, Right or Easy, which is saved as a RIR, so a
    // plan row carries a RIR target and never an RPE one.
    targetRir: exercise.targetRir ?? null,
    targetRpe: null,
    restSeconds: exercise.restSeconds ?? 0,
    progressionStrategy: exercise.progressionStrategy,
    sourceType: moved ? "progression" : "established",
    explanation:
      action === null
        ? "Kept exactly as it was last cycle."
        : `Applying the ${String(action.kind).replace(/_/g, " ")} the app allowed here.`,
  };
}

/** An exercise the inbox approved, taking the offer's own targets. */
function inspirationExercise(offer) {
  return {
    groupId: null,
    plannedSets: null,
    exerciseId: offer.exerciseId,
    allowedActionId: offer.actionId,
    sets: offer.sets,
    repMin: offer.repMin,
    repMax: offer.repMax,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    sourceType: "inspiration",
    explanation: `Adding ${String(offer.name)} from your inspiration inbox.`,
  };
}

/**
 * The rotation this answer takes, or null for the fortnight left as it is.
 *
 * One offer, the first, with its first candidate: the review may offer several
 * and the block carries every ranked candidate of each, but a journey follows
 * one swap from the review card into the diff. `"forge"` keeps the action id and
 * swaps in an id the offer never ranked; `"decline"` returns null, which is the
 * planner keeping the exercise.
 */
function refreshSwap(refresh, refreshMode) {
  if (refreshMode === "decline") return null;

  const offer = refresh?.[0] ?? null;
  const candidate = offer?.candidates?.[0] ?? null;
  if (offer === null || candidate === null) return null;

  return {
    outgoingExerciseId: offer.exerciseId,
    actionId: offer.actionId,
    exerciseId: refreshMode === "forge" ? FORGED_EXERCISE_ID : candidate.exerciseId,
    name: candidate.name,
    sets: candidate.sets,
    repMin: candidate.repMin,
    repMax: candidate.repMax,
  };
}

/**
 * The replacement standing where the stale accessory stood.
 *
 * Its group and rest come from the row it replaces, so the day keeps its shape;
 * its sets and reps come from the offer, because those are the only numbers the
 * gates will accept for a row the previous fortnight did not carry. No duration
 * and no load: a rotation is not a progression, and the app decides both from
 * the first session of the new cycle.
 */
function refreshedExercise(exercise, swap) {
  return {
    groupId: exercise.groupId ?? null,
    plannedSets: null,
    exerciseId: swap.exerciseId,
    allowedActionId: swap.actionId,
    sets: swap.sets,
    repMin: swap.repMin,
    repMax: swap.repMax,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: exercise.restSeconds ?? 120,
    progressionStrategy: "double_progression",
    sourceType: "refresh",
    explanation: `Rotating in ${String(swap.name)} for variety.`,
  };
}

/**
 * The loaded lifts the candidate table offers, in table order.
 *
 * Rows are `- id | name | pattern | equipment | laterality | difficulty | muscles | fields`
 * inside the `candidates` block; a lift is a row whose fields include reps and
 * effort, which is what the strength targets below need.
 */
function offeredLifts(prompt) {
  const open = '<user-data label="candidates">';
  const start = prompt.indexOf(open);
  if (start === -1) throw new Error("the prompt has no candidates block");
  const end = prompt.indexOf("</user-data>", start);
  return prompt
    .slice(start + open.length, end === -1 ? undefined : end)
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) =>
      line
        .slice(2)
        .split(" | ")
        .map((part) => part.trim()),
    )
    .filter((parts) => parts.length === 8)
    .filter(
      ([, , , , , , , fields]) =>
        fields.includes("repMin+repMax") && fields.includes("effort"),
    )
    .map(([exerciseId, name]) => ({ exerciseId, name }));
}

/** The day offsets, 0 to 6, the prompt lists as trainable. */
function trainableOffsetsOf(prompt) {
  const heading = "Trainable day offsets";
  const start = prompt.indexOf(heading);
  if (start === -1) throw new Error("the prompt lists no trainable day offsets");
  const block = prompt.slice(start, prompt.indexOf("\n\n", start));
  return [...block.matchAll(/^- (\d+) \(/gm)].map((match) => Number(match[1]));
}

/**
 * The focus a schedule request asks to start with ("start with pull" gives
 * "Pull"), or null when the prompt has no request or it asks for no focus.
 */
function requestedFirstFocus(prompt) {
  const request = untrustedJson(prompt, "schedule-request")?.request;
  if (typeof request !== "string") return null;
  const match = /start with ([a-z]+)/i.exec(request);
  if (match === null) return null;
  const word = match[1];
  return `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`;
}

/**
 * One seven-day week of the same three lifts on every trainable day.
 *
 * Repeating one list is the point: whatever the plan being rewritten holds,
 * a rewritten day carries exercises the journey can name, and the server's own
 * top-up and gates still run on it.
 */
function weekPlan(prompt, names) {
  const lifts = offeredLifts(prompt).slice(0, 3);
  if (lifts.length < 3)
    throw new Error("the prompt offers fewer than three loaded lifts");
  const trainableOffsets = trainableOffsetsOf(prompt);
  const trainable = new Set(trainableOffsets);
  // The lifter's schedule request, when the prompt carries one: "start with
  // Pull" names the focus the first training day takes.
  // A scenario that names the week's days writes the plan itself, so the wish
  // does not rename its first day.
  const firstFocus = names === undefined ? requestedFirstFocus(prompt) : null;
  const first = Math.min(...trainableOffsets);
  const nameOf = (dayOffset) =>
    names === undefined
      ? `Planned day ${String(dayOffset + 1)}`
      : names[trainableOffsets.indexOf(dayOffset) % names.length];

  const days = Array.from({ length: 7 }, (_unused, dayOffset) => ({
    dayOffset,
    name: !trainable.has(dayOffset)
      ? "Rest"
      : firstFocus !== null && dayOffset === first
        ? firstFocus
        : nameOf(dayOffset),
    isRest: !trainable.has(dayOffset),
    groups: [],
    exercises: trainable.has(dayOffset)
      ? lifts.map((lift) => ({
          groupId: null,
          plannedSets: null,
          exerciseId: lift.exerciseId,
          allowedActionId: null,
          sets: 3,
          repMin: 8,
          repMax: 12,
          targetDurationSeconds: null,
          targetRir: 2,
          targetRpe: null,
          restSeconds: 90,
          progressionStrategy: "double_progression",
          sourceType: "established",
          explanation: `Starting work for ${lift.name}.`,
        }))
      : [],
  }));

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    cycleTitle: "Stub week",
    summary:
      "The same three lifts on every training day, repeated each week of the cycle.",
    warnings: [],
    days,
  };
}

/**
 * One analysis of the frames the app sent.
 *
 * The scenario may state the exercises verbatim; otherwise the stub names one,
 * taking the caption's title when the user typed one so the journey chooses
 * what the clip shows.
 */
function mediaAnalysis(prompt) {
  const caption = untrustedJson(prompt, "caption");
  const title =
    typeof caption?.title === "string" && caption.title.trim() !== ""
      ? caption.title.trim()
      : null;

  const wanted = Array.isArray(scenario.exercises)
    ? scenario.exercises
    : [{ proposedName: title ?? DEFAULT_ANALYZED_NAME }];

  return {
    schemaVersion: MEDIA_SCHEMA_VERSION,
    exercises: wanted.map(analyzedExercise),
    notes: "Stub analysis of the frames the app sent.",
  };
}

/** One analysis entry, with every field the strict schema requires present. */
function analyzedExercise(exercise) {
  return {
    proposedName: exercise.proposedName ?? DEFAULT_ANALYZED_NAME,
    movementPatternRaw: exercise.movementPatternRaw ?? null,
    primaryMusclesRaw: exercise.primaryMusclesRaw ?? ["quadriceps"],
    secondaryMusclesRaw: exercise.secondaryMusclesRaw ?? [],
    equipmentRaw: exercise.equipmentRaw ?? ["bodyweight"],
    benefits: exercise.benefits ?? [],
    suggestedRepMin: exercise.suggestedRepMin ?? 8,
    suggestedRepMax: exercise.suggestedRepMax ?? 12,
    confidence: exercise.confidence ?? 0.9,
    segment: exercise.segment ?? null,
  };
}

function completion(content) {
  return {
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 800, completion_tokens: 120, total_tokens: 920 },
  };
}

function reply(fields) {
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    reply: "Here is what your plan says.",
    onTopic: true,
    proposal: null,
    proposalReason: null,
    unsupportedRequest: null,
    ...fields,
  });
}

/** An answer no schema can parse: the model talked instead of returning JSON. */
function notJson() {
  return { status: 200, body: completion("I am afraid I cannot do that.") };
}

function answerFor(prompt, schemaName) {
  // A media analysis is recognised by the schema it asked for, not by the
  // scenario: the journey sets one scenario and the app may make either call,
  // so the request itself has to say which it is.
  if (schemaName === MEDIA_SCHEMA_NAME) {
    if (scenario.kind !== "media_analysis") return notJson();
    return { status: 200, body: completion(JSON.stringify(mediaAnalysis(prompt))) };
  }

  switch (scenario.kind) {
    case "answer":
      return { status: 200, body: completion(reply({ reply: scenario.reply })) };
    case "propose_option": {
      // Throws when the prompt offers none or the format moved; see the handler.
      // `mode` asks for an option of that mode; without it, the first offered.
      const optionId = offeredTargetOptionId(prompt, scenario.mode);
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: { kind: "apply_target_option", optionId },
            proposalReason: "The app computed this from your logged sets.",
          }),
        ),
      };
    }
    case "propose_unoffered_option":
      // An id the server never minted. The turn must fail rather than record a
      // proposal, and this is the only way to see that from a browser.
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: {
              kind: "apply_target_option",
              optionId: "forged-option-id-never-offered",
            },
            proposalReason: "Trust me.",
          }),
        ),
      };
    case "off_topic":
      // The coach judging a message not to be about training, and trying to
      // propose something anyway: the app must show its fixed refusal and no
      // proposal, whatever the model wrote.
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            onTopic: false,
            proposal: { kind: "rest_today" },
            proposalReason: "Off-topic, but proposing anyway.",
          }),
        ),
      };
    case "propose_reschedule": {
      // Throws when the prompt offers no reschedule or fewer than three dates.
      const [first, second, third] = offeredRescheduleDates(prompt);
      if (third === undefined)
        throw new Error("fewer than three dates the reschedule may name");
      // A rotation of three dates: the first gets the second's day, the second
      // the third's, and the third the first's. No swap can say it.
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: {
              kind: "reschedule_days",
              assignments: [
                { date: first, from: second },
                { date: second, from: third },
                { date: third, from: first },
              ],
            },
            proposalReason: "You asked for the days in a different order.",
          }),
        ),
      };
    }
    case "propose_catch_up":
      // Throws when the prompt offers no catch-up or lists no skipped day. The
      // model names the date and never the slide; the server arranges it.
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: { kind: "catch_up_day", missedDate: offeredCatchUpDate(prompt) },
            proposalReason: "You skipped a workout and asked to do it today.",
          }),
        ),
      };
    case "propose_reset":
      // The reset the server offered, carrying the user's schedule wish. The
      // scenario states the wish verbatim, as the model would copy it.
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: {
              kind: "reset_plan",
              wish: scenario.wish ?? null,
              // A day the scenario names from the dates the server offered.
              startsOn: scenario.startsOn ?? null,
              // A session the scenario names from the days the server offered.
              startWith: scenario.startWith ?? null,
            },
            proposalReason: "You asked for a fresh plan.",
          }),
        ),
      };
    case "propose_end":
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: { kind: "end_plan" },
            proposalReason: "You asked to stop this plan.",
          }),
        ),
      };
    case "propose_extend":
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: { kind: "extend_plan", weeks: scenario.weeks ?? 1 },
            proposalReason: "You asked for more weeks on this plan.",
          }),
        ),
      };
    case "propose_add_exercise": {
      // Throws when the prompt offers no day or exercise to add.
      const { dayOffset, exerciseId } = offeredAddition(prompt);
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: {
              kind: "edit_days",
              items: [
                {
                  mode: "add_exercise",
                  dayOffset,
                  exerciseId,
                  sets: scenario.sets ?? 3,
                  repMin: scenario.repMin ?? 10,
                  repMax: scenario.repMax ?? 12,
                  targetLoad: null,
                },
              ],
            },
            proposalReason: "You asked for one more exercise on that day.",
          }),
        ),
      };
    }
    case "propose_rest":
      return {
        status: 200,
        body: completion(
          reply({
            reply: scenario.reply,
            proposal: { kind: "rest_today" },
            proposalReason: "You asked for a rest day.",
          }),
        ),
      };
    case "next_cycle_plan": {
      const previous = untrustedJson(prompt, "previous-cycle");
      // No previous cycle in the prompt means this was not the next-cycle
      // request the journey set the scenario for. Answering prose fails the
      // call rather than inventing a fortnight nobody asked for.
      if (previous === null) return notJson();

      // Present only when the inbox has something approved to offer.
      const inspiration = untrustedJson(prompt, "inspiration");
      // Present only when the review is offering to rotate something.
      const refresh = untrustedJson(prompt, "refresh");

      return {
        status: 200,
        body: completion(
          JSON.stringify(
            nextCyclePlan(
              previous,
              Array.isArray(inspiration) ? inspiration : null,
              Array.isArray(refresh) ? refresh : null,
              scenario.refresh ?? "apply",
            ),
          ),
        ),
      };
    }
    case "week_plan":
      // Throws when the prompt carries no offsets or lifts; see the handler.
      return {
        status: 200,
        body: completion(JSON.stringify(weekPlan(prompt, scenario.names))),
      };
    case "media_analysis":
      // The media scenario answers media requests only; a planner or coach
      // request that reached it is a routing bug, not something to invent an
      // analysis for.
      return notJson();
    case "not_json":
      return notJson();
    case "down":
      return { status: 503, body: { error: { message: "upstream unavailable" } } };
    default:
      return { status: 500, body: { error: { message: `unknown scenario` } } };
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://localhost:${String(PORT)}`);

  if (request.method === "GET" && url.pathname === "/__health")
    return json(response, 200, { ok: true, scenario: scenario.kind });

  if (request.method === "GET" && url.pathname === "/__requests")
    return json(response, 200, { requests });

  if (request.method === "POST" && url.pathname === "/__scenario") {
    void readBody(request).then((body) => {
      scenario = JSON.parse(body);
      requests.length = 0;
      json(response, 200, { ok: true, scenario: scenario.kind });
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/chat/completions") {
    void readBody(request).then((body) => {
      const prompt = promptText(body);
      const schemaName = schemaNameOf(body);
      const recorded = { at: new Date().toISOString(), prompt, schemaName };
      requests.push(recorded);
      let answer;
      try {
        answer = answerFor(prompt, schemaName);
      } catch (error) {
        // The scenario could not be answered from this prompt. Loud on both
        // sides: the app sees an upstream failure, the run log says why, and
        // `__requests` carries it for a test that wants to assert it.
        const message = `model stub: ${scenario.kind}: ${error instanceof Error ? error.message : String(error)}`;
        process.stderr.write(`${message}\n`);
        recorded.error = message;
        answer = { status: 500, body: { error: { message } } };
      }
      json(response, answer.status, answer.body, {
        ...ROUTER_HEADERS,
        "x-omniroute-request-id": `stub_${String(requests.length)}`,
      });
    });
    return;
  }

  json(response, 404, { error: { message: "no such path" } });
});

server.listen(PORT, () => {
  process.stdout.write(`model stub listening on ${String(PORT)}\n`);
});
