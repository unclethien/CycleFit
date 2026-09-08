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
    case "not_json":
      return { status: 200, body: completion("I am afraid I cannot do that.") };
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
