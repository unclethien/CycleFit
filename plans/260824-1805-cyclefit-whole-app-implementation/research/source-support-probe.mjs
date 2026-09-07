import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildSupportInput,
  sourceSupportJsonSchema,
  validateSupportReview,
} from "./source-support-contract.mjs";
import { sendPilotRequest } from "./pilot-transport.mjs";

const [candidateName, runId, mode] = process.argv.slice(2);
const allowed = [
  "pilot-e04-v3-3.json",
  "pilot-e11-v3-3.json",
  "pilot-e05-v2-2.json",
  "pilot-e06-v3-1.json",
];
assert(allowed.includes(candidateName), "Candidate outside bounded calibration");
assert(/^[a-z0-9-]+$/.test(runId ?? ""), "Invalid run ID");
assert(["--run", "--dry-run"].includes(mode), "Explicit mode required");
const root = new URL("./", import.meta.url);
const artifactName = `support-${candidateName.replace(/^pilot-|\.json$/g, "")}-${runId}.json`;
assert(
  mode !== "--run" || !fs.existsSync(new URL(artifactName, root)),
  "Recorded review exists; no automatic replay",
);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const candidate = JSON.parse(fs.readFileSync(new URL(candidateName, root), "utf8"));
assert.equal(candidate.rawResponseHash, sha(candidate.rawResponse));
assert.equal(candidate.inputHash, sha(candidate.request.messages[1].content));
assert.equal(candidate.requestHash, sha(JSON.stringify(candidate.request)));
assert.equal(
  candidate.suiteHash,
  "215ec9e54d20aa61bc572cccd1df2663a64e99abfab2d6e65fb890dc343ac859",
);
assert.equal(
  candidate.request.model,
  "hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:IQ3_S",
);
assert.equal(
  candidateName,
  `pilot-${candidate.caseId.toLowerCase()}-${candidate.runId}.json`,
);
const input = JSON.stringify(buildSupportInput(candidate));
const guide = fs.readFileSync(new URL("source-support-prompt.md", root), "utf8");
const prompt =
  guide.match(/```text\n([\s\S]*?)\n```/)[1] +
  "\n\nOutput JSON schema:\n" +
  JSON.stringify(sourceSupportJsonSchema);
assert.equal(
  sha(prompt),
  "2e3f6e864caafec1126fbdff82a1beb407c2859dc7ec8f0022572d2dcac2887a",
  "Frozen verifier prompt changed",
);
const request = {
  model: candidate.request.model,
  messages: [
    { role: "system", content: prompt },
    { role: "user", content: input },
  ],
  stream: false,
  temperature: 0,
  max_tokens: 3072,
  params: { think: false },
  options: { num_ctx: 16384, num_predict: 3072, temperature: 0 },
  tool_ids: [],
  features: { web_search: false, code_interpreter: false, memory: false },
  response_format: {
    type: "json_schema",
    json_schema: {
      name: "candidate_source_review",
      strict: true,
      schema: sourceSupportJsonSchema,
    },
  },
};
const artifact = {
  candidateName,
  runId,
  artifactName,
  profile: "source-support-v1",
  startedAt: new Date().toISOString(),
  candidateRawResponseHash: candidate.rawResponseHash,
  inputHash: sha(input),
  promptHash: sha(prompt),
  requestHash: sha(JSON.stringify(request)),
  endpoint: "http://192.168.0.199:31028/api/chat/completions",
  request,
};
if (mode === "--dry-run")
  console.log(
    JSON.stringify({
      artifactName,
      inputHash: artifact.inputHash,
      promptHash: artifact.promptHash,
      requestHash: artifact.requestHash,
    }),
  );
else {
  Object.assign(
    artifact,
    await sendPilotRequest(artifact, process.env.OPENWEBUI_API_KEY),
  );
  let output, body;
  try {
    body = JSON.parse(artifact.rawResponse);
    output = JSON.parse(body.choices?.[0]?.message?.content);
  } catch {
    /* Invalid responses remain preserved. */
  }
  artifact.validation = validateSupportReview(JSON.parse(input), output);
  if (
    artifact.status !== 200 ||
    body?.choices?.[0]?.finish_reason !== "stop" ||
    body?.choices?.[0]?.message?.tool_calls?.length
  ) {
    artifact.validation.valid = false;
    artifact.validation.errors.push("transport/completion/tool-call failure");
    artifact.validation.result = "invalid_review_not_approval";
  }
  console.log(JSON.stringify(artifact));
  if (artifact.error || artifact.status !== 200) process.exitCode = 1;
  else if (!artifact.validation.valid) process.exitCode = 2;
}
