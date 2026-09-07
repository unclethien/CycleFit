import fs from "node:fs";
import { createHash } from "node:crypto";
import { sendPilotRequest } from "./pilot-transport.mjs";
import {
  pilotJsonSchema,
  consistentPilotJsonSchema,
  validatePilotResponse,
} from "./pilot-output-contract.mjs";

// The caller supplies OPENWEBUI_API_KEY through the process environment.
// One isolated request: no retries, explicit chat writes, tools or publication.
// The remote service can still retain its normal request logs.
const [caseId, runId, mode, profile = "params-thinking-v2"] = process.argv.slice(2);
if (
  ![
    "top-level-thinking-v1",
    "params-thinking-v2",
    "schema-grounded-v3",
    "consistent-state-v4",
    "partial-answer-v5",
  ].includes(profile)
)
  throw new Error("Unknown request profile");
const structured = [
  "schema-grounded-v3",
  "consistent-state-v4",
  "partial-answer-v5",
].includes(profile);
const schema = ["consistent-state-v4", "partial-answer-v5"].includes(profile)
  ? consistentPilotJsonSchema
  : pilotJsonSchema;
const root = new URL("./", import.meta.url);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const bytes = fs.readFileSync(new URL("extraction-pilot-inputs.json", root));
if (
  hash(bytes) !== "215ec9e54d20aa61bc572cccd1df2663a64e99abfab2d6e65fb890dc343ac859"
) {
  throw new Error("Input fingerprint mismatch");
}
const suite = JSON.parse(bytes);
const selected = suite.cases.find((entry) => entry.caseId === caseId);
if (!selected || selected.runGate || !/^[a-zA-Z0-9-]+$/.test(runId || "")) {
  throw new Error("Missing or gated case/run ID");
}
if (!["--dry-run", "--run"].includes(mode)) throw new Error("Explicit mode required");
if (
  mode === "--run" &&
  fs.existsSync(new URL(`pilot-${caseId.toLowerCase()}-${runId}.json`, root))
)
  throw new Error("Recorded run already exists; no automatic replay");
const unretained = JSON.parse(
  fs.readFileSync(new URL("pilot-attempts-without-artifacts.json", root), "utf8"),
);
if (
  mode === "--run" &&
  unretained.attempts.some(
    (attempt) => attempt.caseId === caseId && attempt.runId === runId,
  )
)
  throw new Error(
    "Previously attempted run has no retained artifact; reconcile before any replay",
  );
const passages = selected.passageIds.map((id) =>
  suite.passages.find((p) => p.passageId === id),
);
const sources = [...new Set(passages.map((p) => p.sourceId))].map((id) => {
  const { appraisalOverrides, reuseOverrides, ...source } = suite.sources.find(
    (s) => s.sourceId === id,
  );
  return {
    ...suite.sourceDefaults,
    ...source,
    appraisal: { ...suite.sourceDefaults.appraisal, ...appraisalOverrides },
    reuse: { ...suite.sourceDefaults.reuse, ...reuseOverrides },
  };
});
const input = JSON.stringify({
  suiteVersion: suite.suiteVersion,
  case: selected,
  passages,
  sources,
});
const guide = fs.readFileSync(
  new URL(structured ? "extraction-prompt-v3.md" : "extraction-pilot.md", root),
  "utf8",
);
let prompt = guide.match(/```text\n([\s\S]*?)\n```/)[1];
if (profile === "partial-answer-v5") {
  const extra = fs.readFileSync(
    new URL("extraction-partial-answers-v5.md", root),
    "utf8",
  );
  prompt += "\n\n" + extra.match(/```text\n([\s\S]*?)\n```/)[1];
}
if (structured) prompt += "\n\nOutput JSON schema:\n" + JSON.stringify(schema);
const expectedPromptHash =
  profile === "partial-answer-v5"
    ? "e09f95f44c73c538e1aefd525ecdc5d3bce86969ae2a3addda0ee8aa1639ef58"
    : profile === "consistent-state-v4"
      ? "ae2278f6f5e467c8b9eb83d8e43d074e96ad6c56489927ab993a527e6780ec4e"
      : profile === "schema-grounded-v3"
        ? "34dd5998552d3c66051e238837f811c6c9e9f2fc7dc402c464b85f229c6498a4"
        : "124f29374a3ffad49649272e22f5a7275d3c4cfa48231911a7fcdf9c3d4eef69";
if (hash(prompt) !== expectedPromptHash)
  throw new Error(
    "Prompt/schema fingerprint mismatch; version the experiment before running",
  );
const request = {
  model: "hf.co/ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF:IQ3_S",
  messages: [
    { role: "system", content: prompt },
    { role: "user", content: input },
  ],
  stream: false,
  temperature: 1,
  top_p: 0.95,
  max_tokens: 2048,
  options: {
    num_ctx: 16384,
    num_predict: 2048,
    top_k: 20,
    min_p: 0,
    repeat_penalty: 1,
  },
  think: false,
  tool_ids: [],
  features: { web_search: false, code_interpreter: false, memory: false },
};
if (profile !== "top-level-thinking-v1") request.params = { think: false };
if (structured) {
  request.response_format = {
    type: "json_schema",
    json_schema: {
      name: "candidate_extraction",
      strict: true,
      schema,
    },
  };
}
const artifact = {
  caseId,
  runId,
  profile,
  group: selected.group,
  startedAt: new Date().toISOString(),
  suiteHash: hash(bytes),
  promptHash: hash(prompt),
  inputHash: hash(input),
  requestHash: hash(JSON.stringify(request)),
  endpoint: "http://192.168.0.199:31028/api/chat/completions",
  request,
  reviewStatus: "exploratory-assistant-review-only",
};
if (mode === "--dry-run") {
  console.log(
    JSON.stringify({
      caseId,
      runId,
      profile,
      inputHash: artifact.inputHash,
      promptHash: artifact.promptHash,
      requestHash: artifact.requestHash,
      inputBytes: Buffer.byteLength(input),
    }),
  );
} else {
  Object.assign(
    artifact,
    await sendPilotRequest(artifact, process.env.OPENWEBUI_API_KEY),
  );
  if (structured) {
    const checked = validatePilotResponse(artifact);
    artifact.validation = {
      structuralPass: checked.structuralPass,
      errors: checked.errors,
      semanticReview: "required separately",
    };
  }
  console.log(JSON.stringify(artifact));
  if (artifact.error || artifact.status !== 200) process.exitCode = 1;
  else if (artifact.validation?.structuralPass === false) process.exitCode = 2;
}
