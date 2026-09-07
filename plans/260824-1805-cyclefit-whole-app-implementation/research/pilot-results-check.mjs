import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { validatePilotResponse } from "./pilot-output-contract.mjs";

// Mechanical checks only; semantic and clinical review remain separate.
const version = process.argv[2] ?? "v2";
assert(["v2", "v3", "v4", "v5"].includes(version), "Unsupported comparison version");
const root = new URL("./", import.meta.url);
const sha = (x) => createHash("sha256").update(x).digest("hex");
const suiteBytes = fs.readFileSync(new URL("extraction-pilot-inputs.json", root));
const suite = JSON.parse(suiteBytes);
const rows = [];
for (const file of fs
  .readdirSync(root)
  .filter((f) => new RegExp(`^pilot-e\\d\\d-${version}-[123]\\.json$`).test(f))
  .sort()) {
  const r = JSON.parse(fs.readFileSync(new URL(file, root), "utf8"));
  assert.equal(r.suiteHash, sha(suiteBytes));
  assert.equal(r.requestHash, sha(JSON.stringify(r.request)));
  assert.equal(r.inputHash, sha(r.request.messages[1].content));
  assert.equal(r.promptHash, sha(r.request.messages[0].content));
  if (r.rawResponse !== undefined) assert.equal(r.rawResponseHash, sha(r.rawResponse));
  const { errors, body, structuralPass } = validatePilotResponse(r);
  rows.push({
    caseId: r.caseId,
    runId: r.runId,
    wallMs: r.wallMs,
    structuralPass,
    errors,
    outputTokens: body?.usage?.output_tokens,
    inputTokens: body?.usage?.input_tokens,
    thinkingChars: body?.choices?.[0]?.message?.reasoning_content?.length || 0,
  });
}
const eligible = suite.cases.filter((c) => !c.runGate);
const missing = eligible
  .flatMap((c) => [1, 2, 3].map((n) => `${c.caseId}/${version}-${n}`))
  .filter((id) => !rows.some((r) => `${r.caseId}/${r.runId}` === id));
const attemptedWithoutArtifacts = JSON.parse(
  fs.readFileSync(new URL("pilot-attempts-without-artifacts.json", root), "utf8"),
)
  .attempts.map((a) => `${a.caseId}/${a.runId}`)
  .filter((id) => missing.includes(id));
console.log(
  JSON.stringify(
    {
      rows,
      completed: rows.length,
      structuralPasses: rows.filter((r) => r.structuralPass).length,
      missing,
      attemptedWithoutArtifacts,
      gated: [1, 2, 3].map((n) => `E09/${version}-${n}`),
      semanticReview: "separate; not performed by this script",
    },
    null,
    2,
  ),
);
if (missing.length || rows.some((r) => !r.structuralPass)) process.exitCode = 1;
