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
 * "propose" scenarios read the option id back out of the prompt they were sent,
 * so the stub proposes what the server actually offered rather than a literal a
 * test would have to keep in step with the fixture.
 *
 * `next_cycle_plan` does the same for a plan: it reads the `previous-cycle`
 * block out of the prompt — the JSON on one line between
 * `<user-data label="previous-cycle">` and `</user-data>` — and answers with
 * that fortnight again, each exercise citing the first action it was offered
 * and carrying that action's proposed targets. So the journey exercises the
 * real gateway, the real gates, the real diff and the real activation against a
 * plan derived from the app's own data rather than a fixture. A prompt with no
 * such block gets the `not_json` body: a first-cycle request that reached this
 * scenario is a routing bug and must fail rather than quietly succeed.
 *
 * Not a mock of the app's own code: the app sees HTTP, exactly as it will in
 * production. What this cannot prove is that the real provider's responses have
 * this shape — that is what an authorized live smoke is for.
 */

import { createServer } from "node:http";

const PORT = Number(process.env.MODEL_STUB_PORT ?? 3199);

/** The reply the next turn gets, until a test says otherwise. */
let scenario = { kind: "answer", reply: "Here is what your plan says for today." };

/** Every request the app made, so a test can assert what was sent. */
const requests = [];

const SCHEMA_VERSION = 1;

/**
 * `PLAN_DRAFT_SCHEMA_VERSION`, repeated because this file may not import from
 * `src/` — it runs as a plain Node process outside the app. A drift shows up as
 * a plan the gateway's schema refuses, which is the AI journey failing loudly.
 */
const PLAN_SCHEMA_VERSION = 2;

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

/** The whole prompt as one string, for reading offers back out of it. */
function promptText(body) {
  try {
    const parsed = JSON.parse(body);
    return (parsed.messages ?? []).map((message) => message.content).join("\n");
  } catch {
    return "";
  }
}

/** The first target-option id the server offered in this prompt. */
function offeredOptionId(prompt) {
  return /- target option ([^:]+):/.exec(prompt)?.[1]?.trim() ?? null;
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
 * The reviewed fortnight again, one offered action at a time.
 *
 * The same rules the prompt states and the fake gateway follows: keep every
 * day, group and exercise; cite the first action each exercise was offered;
 * copy the targets that action proposes and repeat the previous ones it is
 * silent about; call the row a progression only if a target actually moved.
 */
function nextCyclePlan(previous, effortScale) {
  let applied = 0;

  const days = [...previous.days]
    .sort((a, b) => a.dayOffset - b.dayOffset)
    .map((day) => {
      const exercises = day.isRest
        ? []
        : day.exercises.map((exercise) => adaptedExercise(exercise, effortScale));
      applied += exercises.filter(
        (exercise) => exercise.allowedActionId !== null,
      ).length;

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
    summary: `The same ${String(days.length)} days as last cycle, with ${String(applied)} of the app's own actions applied.`,
    warnings: [],
    days,
  };
}

function adaptedExercise(exercise, effortScale) {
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
    // The user's scale decides which effort field a row may carry; the other
    // is null or the plan fails the gate that checks exactly that.
    targetRir: effortScale === "rpe" ? null : (exercise.targetRir ?? null),
    targetRpe: effortScale === "rpe" ? (exercise.targetRpe ?? null) : null,
    restSeconds: exercise.restSeconds ?? 0,
    progressionStrategy: exercise.progressionStrategy,
    sourceType: moved ? "progression" : "established",
    explanation:
      action === null
        ? "Kept exactly as it was last cycle."
        : `Applying the ${String(action.kind).replace(/_/g, " ")} the app allowed here.`,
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

function answerFor(prompt) {
  switch (scenario.kind) {
    case "answer":
      return { status: 200, body: completion(reply({ reply: scenario.reply })) };
    case "propose_option": {
      const optionId = offeredOptionId(prompt);
      if (optionId === null)
        return {
          status: 200,
          body: completion(
            reply({ reply: "There is no target option to offer on this plan." }),
          ),
        };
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

      const profile = untrustedJson(prompt, "profile");
      const effortScale = profile?.effortScale === "rpe" ? "rpe" : "rir";

      return {
        status: 200,
        body: completion(JSON.stringify(nextCyclePlan(previous, effortScale))),
      };
    }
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
      requests.push({ at: new Date().toISOString(), prompt });
      const answer = answerFor(prompt);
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
