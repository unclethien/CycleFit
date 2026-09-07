import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import {
  pilotOutput,
  pilotJsonSchema,
  consistentPilotOutput,
  consistentPilotJsonSchema,
  validatePilotResponse,
} from "./pilot-output-contract.mjs";

const root = new URL("./", import.meta.url);
const record = (name) => JSON.parse(fs.readFileSync(new URL(name, root), "utf8"));
const good = record("pilot-e05-v2-2.json");
const content = JSON.parse(JSON.parse(good.rawResponse).choices[0].message.content);
const withContent = (value) => ({
  ...good,
  rawResponse: JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }],
  }),
});

test("conditional generation schema rejects recorded contradictions and invalid branch fields", () => {
  for (const name of [
    "pilot-e03-v3-3.json",
    "pilot-e11-v3-3.json",
    "pilot-e12-v3-2.json",
  ]) {
    const output = JSON.parse(
      JSON.parse(record(name).rawResponse).choices[0].message.content,
    );
    assert(pilotOutput.safeParse(output).success);
    assert.equal(consistentPilotOutput.safeParse(output).success, false);
  }
  assert(consistentPilotOutput.safeParse(content).success);
  const abstained = JSON.parse(
    JSON.parse(record("pilot-e08-v3-1.json").rawResponse).choices[0].message.content,
  );
  assert(consistentPilotOutput.safeParse(abstained).success);
  for (const output of [
    { ...content, claim: "" },
    { ...content, abstentionReason: "partial" },
    { ...abstained, claim: "invented" },
    { ...abstained, abstentionReason: "" },
    { ...abstained, values: content.values },
  ])
    assert.equal(consistentPilotOutput.safeParse(output).success, false);
  assert.equal(consistentPilotJsonSchema.oneOf.length, 2);
  assert.equal(
    consistentPilotJsonSchema.oneOf[0].properties.abstentionReason.type,
    "null",
  );
  assert.equal(consistentPilotJsonSchema.oneOf[1].properties.values.maxItems, 0);
});

test("schema requires every output and numeric-object field without coercion", () => {
  assert.equal(pilotJsonSchema.required.length, 21);
  assert.equal(pilotJsonSchema.additionalProperties, false);
  assert(pilotOutput.safeParse(content).success);
  for (const field of Object.keys(content)) {
    const changed = structuredClone(content);
    delete changed[field];
    assert.equal(pilotOutput.safeParse(changed).success, false, field);
  }
  for (const value of [
    null,
    false,
    1,
    "text",
    [],
    { ...content, extra: 1 },
    { ...content, reviewStatus: "approved" },
    { ...content, values: [{ label: "x" }] },
  ])
    assert.equal(validatePilotResponse(withContent(value)).structuralPass, false);
});

test("provenance, abstention, completion, and error gates fail closed", () => {
  assert(validatePilotResponse(good).structuralPass);
  const empty = record("pilot-e08-v2-2.json");
  assert(validatePilotResponse(empty).structuralPass);
  assert.equal(
    validatePilotResponse({ ...empty, rawResponse: good.rawResponse }).structuralPass,
    false,
  );
  assert.equal(
    validatePilotResponse(withContent({ ...content, sourceId: "invented" }))
      .structuralPass,
    false,
  );
  assert.equal(validatePilotResponse({ ...good, status: 500 }).structuralPass, false);
  for (const rawResponse of ["null", "bad", undefined])
    assert.equal(validatePilotResponse({ ...good, rawResponse }).structuralPass, false);
  for (const patch of [
    { finish_reason: "length" },
    {
      message: { content: JSON.stringify(content), tool_calls: [{ id: "unexpected" }] },
    },
  ]) {
    const body = JSON.parse(good.rawResponse);
    Object.assign(body.choices[0], patch);
    assert.equal(
      validatePilotResponse({ ...good, rawResponse: JSON.stringify(body) })
        .structuralPass,
      false,
    );
  }
});

test("saved baseline remains 15 structural passes out of 33", () => {
  const results = fs
    .readdirSync(root)
    .filter((f) => /^pilot-e\d\d-v2-[123]\.json$/.test(f))
    .map((f) => validatePilotResponse(record(f)));
  assert.equal(results.length, 33);
  assert.equal(results.filter((r) => r.structuralPass).length, 15);
});

test("recorded candidate responses distinguish schema shape from cross-field validity", () => {
  const files = fs
    .readdirSync(root)
    .filter((f) => /^pilot-e\d\d-v3-[123]\.json$/.test(f));
  assert.equal(files.length, 33);
  const failed = [];
  for (const file of files) {
    const candidate = record(file);
    const baseline = record(file.replace("-v3-", "-v2-"));
    assert.equal(candidate.inputHash, baseline.inputHash);
    const output = JSON.parse(
      JSON.parse(candidate.rawResponse).choices[0].message.content,
    );
    assert.equal(pilotOutput.safeParse(output).success, true);
    if (!validatePilotResponse(candidate).structuralPass)
      failed.push(`${candidate.caseId}/${candidate.runId}`);
  }
  assert.deepEqual(failed.sort(), ["E03/v3-3", "E11/v3-3", "E12/v3-2"]);
});

test("retained conditional responses preserve three wrong-disposition failures and five missing artifacts", () => {
  const files = fs
    .readdirSync(root)
    .filter((f) => /^pilot-e\d\d-v5-[123]\.json$/.test(f));
  assert.equal(files.length, 28);
  const failed = [];
  for (const file of files) {
    const candidate = record(file);
    assert.equal(candidate.inputHash, record(file.replace("-v5-", "-v3-")).inputHash);
    assert(
      consistentPilotOutput.safeParse(
        JSON.parse(JSON.parse(candidate.rawResponse).choices[0].message.content),
      ).success,
    );
    if (!validatePilotResponse(candidate).structuralPass)
      failed.push(`${candidate.caseId}/${candidate.runId}`);
  }
  assert.deepEqual(failed.sort(), ["E03/v5-2", "E11/v5-1", "E11/v5-3"]);
  const missing = record("pilot-attempts-without-artifacts.json").attempts;
  assert.equal(missing.length, 5);
  for (const attempt of missing)
    assert.equal(
      fs.existsSync(
        new URL(`pilot-${attempt.caseId.toLowerCase()}-${attempt.runId}.json`, root),
      ),
      false,
    );
});

test("new profile keeps exact input and old request fingerprints; gated and existing runs refused", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [new URL("pilot-probe.mjs", root).pathname, ...args], {
      encoding: "utf8",
    });
  const old = JSON.parse(run("E05", "check", "--dry-run").stdout);
  const lost = run("E01", "v5-1", "--run", "partial-answer-v5");
  assert.notEqual(lost.status, 0);
  assert.match(lost.stderr, /Previously attempted run/);
  const conditional = JSON.parse(
    run("E05", "check", "--dry-run", "consistent-state-v4").stdout,
  );
  const partial = JSON.parse(
    run("E05", "check", "--dry-run", "partial-answer-v5").stdout,
  );
  assert.equal(
    conditional.promptHash,
    "ae2278f6f5e467c8b9eb83d8e43d074e96ad6c56489927ab993a527e6780ec4e",
  );
  assert.equal(
    partial.promptHash,
    "e09f95f44c73c538e1aefd525ecdc5d3bce86969ae2a3addda0ee8aa1639ef58",
  );
  assert.equal(partial.inputHash, old.inputHash);
  assert.equal(old.requestHash, good.requestHash);
  const fresh = JSON.parse(
    run("E05", "check", "--dry-run", "schema-grounded-v3").stdout,
  );
  assert.equal(old.inputHash, fresh.inputHash);
  assert.notEqual(old.promptHash, fresh.promptHash);
  for (const args of [
    ["E09", "check", "--dry-run"],
    ["E05", "v2-2", "--run"],
    ["E00", "check", "--dry-run"],
    ["E05", "check", "invalid"],
    ["E05", "check", "--dry-run", "invalid"],
  ])
    assert.notEqual(run(...args).status, 0, args.join(" "));
});
