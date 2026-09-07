import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  assertionFields,
  buildSupportInput,
  validateSupportReview,
} from "./source-support-contract.mjs";

const root = new URL("./", import.meta.url);
const record = JSON.parse(
  fs.readFileSync(new URL("pilot-e05-v2-2.json", root), "utf8"),
);
const realInput = buildSupportInput(record);
// Synthetic verdicts test mechanical guards, not scientific entailment.
const input = {
  ...realInput,
  assertions: Object.fromEntries(assertionFields.map((f) => [f, null])),
};
const clean = () => ({
  reviewStatus: "candidate_review",
  checks: assertionFields.map((field) => ({
    field,
    verdict: "not_applicable",
    quotes: [],
    reason: "Empty test assertion.",
  })),
  missingMaterial: [],
});
const quote = {
  sourceUnitId: realInput.sourceUnits[0].id,
  text: realInput.sourceUnits[0].text.slice(0, 40),
};

test("review input contains only packet sources and selected candidate assertions", () => {
  assert.deepEqual(Object.keys(realInput), ["question", "sourceUnits", "assertions"]);
  assert.deepEqual(Object.keys(realInput.assertions), assertionFields);
  const packet = JSON.parse(record.request.messages[1].content);
  assert.equal(realInput.sourceUnits[0].text, packet.passages[0].text);
  assert(realInput.sourceUnits.some((s) => s.id.includes("/appraisal/")));
  assert.equal(
    new Set(realInput.sourceUnits.map((s) => s.id)).size,
    realInput.sourceUnits.length,
  );
});

test("every review outcome is non-approval, including structurally valid positive and negative results", () => {
  assert.equal(
    validateSupportReview(input, clean()).result,
    "no_issue_detected_not_approval",
  );
  const negative = clean();
  negative.checks[0] = {
    field: "claim",
    verdict: "unsupported",
    quotes: [quote],
    reason: "Deliberate negative test.",
  };
  assert.deepEqual(validateSupportReview(input, negative), {
    valid: true,
    errors: [],
    result: "needs_human_review",
  });
  const omitted = clean();
  omitted.missingMaterial.push({ quote, reason: "Deliberate omission test." });
  assert.equal(validateSupportReview(input, omitted).result, "needs_human_review");
});

test("fabricated, unknown and blank quotes are rejected in checks and omissions", () => {
  for (const bad of [
    { ...quote, text: "invented quotation" },
    { ...quote, sourceUnitId: "unknown" },
    { ...quote, text: " " },
  ]) {
    for (const location of ["check", "omission"]) {
      const output = clean();
      if (location === "check")
        output.checks[0] = {
          field: "claim",
          verdict: "supported",
          quotes: [bad],
          reason: "Test.",
        };
      else output.missingMaterial.push({ quote: bad, reason: "Test." });
      assert.equal(validateSupportReview(input, output).valid, false);
    }
  }
});

test("missing or duplicate coverage, quote-free support and skipped substantive claims fail closed", () => {
  const missing = clean();
  missing.checks.pop();
  const duplicate = clean();
  duplicate.checks[1] = duplicate.checks[0];
  const noQuote = clean();
  noQuote.checks[0].verdict = "supported";
  for (const output of [
    missing,
    duplicate,
    noQuote,
    null,
    {},
    { ...clean(), reviewStatus: "approved" },
  ]) {
    const result = validateSupportReview(input, output);
    assert.equal(result.valid, false);
    assert.equal(result.result, "invalid_review_not_approval");
  }
  assert.equal(
    validateSupportReview(
      { ...input, assertions: { ...input.assertions, claim: "Substantive assertion" } },
      clean(),
    ).valid,
    false,
  );
});

test("saved calibration demonstrates that exact quotes do not guarantee entailment", () => {
  const files = fs
    .readdirSync(root)
    .filter((f) => /^support-e\d\d-v[23]-[123]-calibration-1\.json$/.test(f));
  assert.equal(files.length, 4);
  for (const file of files) {
    const r = JSON.parse(fs.readFileSync(new URL(file, root), "utf8"));
    for (const [key, text] of [
      ["rawResponseHash", r.rawResponse],
      ["requestHash", JSON.stringify(r.request)],
      ["inputHash", r.request.messages[1].content],
      ["promptHash", r.request.messages[0].content],
    ])
      assert.equal(r[key], createHash("sha256").update(text).digest("hex"));
    const candidate = JSON.parse(
      fs.readFileSync(new URL(r.candidateName, root), "utf8"),
    );
    assert.equal(r.candidateRawResponseHash, candidate.rawResponseHash);
    assert.deepEqual(
      JSON.parse(r.request.messages[1].content),
      buildSupportInput(candidate),
    );
    const body = JSON.parse(r.rawResponse);
    assert.equal(r.status, 200);
    assert.equal(body.choices[0].finish_reason, "stop");
    assert.equal(body.choices[0].message.tool_calls?.length ?? 0, 0);
    const output = JSON.parse(body.choices[0].message.content);
    assert.deepEqual(validateSupportReview(buildSupportInput(candidate), output), {
      valid: true,
      errors: [],
      result: "no_issue_detected_not_approval",
    });
    if (r.candidateName.includes("e04"))
      assert.equal(
        output.checks.find((c) => c.field === "limitations").verdict,
        "supported",
      );
    if (r.candidateName.includes("e11"))
      assert.equal(
        output.checks.find((c) => c.field === "values").verdict,
        "supported",
      );
  }
});

test("dry-run is frozen and out-of-scope candidate requests are rejected before transport", () => {
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [new URL("source-support-probe.mjs", root).pathname, ...args],
      { encoding: "utf8" },
    );
  const dry = run("pilot-e04-v3-3.json", "calibration-1", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(
    JSON.parse(dry.stdout).promptHash,
    "2e3f6e864caafec1126fbdff82a1beb407c2859dc7ec8f0022572d2dcac2887a",
  );
  assert.equal(
    JSON.parse(dry.stdout).requestHash,
    "088f2cd13dcf44319d7fc073279dc23531b80ad8b73d03a80198dea836d86300",
  );
  for (const args of [
    ["../outside.json", "x", "--run"],
    ["pilot-e04-v3-3.json", "../x", "--run"],
    ["pilot-e04-v3-3.json", "x"],
  ])
    assert.notEqual(run(...args).status, 0);
});
