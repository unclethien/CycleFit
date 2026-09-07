import { z } from "zod";

// These fields contain claims, not mechanical provenance/status metadata.
export const assertionFields = [
  "claim",
  "population",
  "trainingStatus",
  "intervention",
  "comparator",
  "duration",
  "outcomes",
  "values",
  "limitations",
  "exclusions",
  "uncertainty",
  "interpretation",
];
const quote = z.strictObject({
  sourceUnitId: z.string().min(1),
  text: z.string().min(1).max(400),
});
export const sourceSupportReview = z.strictObject({
  reviewStatus: z.literal("candidate_review"),
  checks: z
    .array(
      z.strictObject({
        field: z.enum(assertionFields),
        verdict: z.enum(["supported", "unsupported", "uncertain", "not_applicable"]),
        quotes: z.array(quote).max(2),
        reason: z.string().min(1).max(240),
      }),
    )
    .length(assertionFields.length),
  missingMaterial: z
    .array(z.strictObject({ quote, reason: z.string().min(1).max(240) }))
    .max(8),
});
export const sourceSupportJsonSchema = z.toJSONSchema(sourceSupportReview, {
  target: "draft-7",
});

export function buildSupportInput(record) {
  const packet = JSON.parse(record.request.messages[1].content);
  const candidate = JSON.parse(
    JSON.parse(record.rawResponse).choices[0].message.content,
  );
  const sourceUnits = packet.passages.map((p) => ({
    id: `passage:${p.passageId}`,
    text: p.text,
  }));
  function flatten(value, path) {
    if (typeof value === "string") sourceUnits.push({ id: path, text: value });
    else if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value))
        flatten(child, `${path}/${key}`);
  }
  for (const source of packet.sources) flatten(source, `source:${source.sourceId}`);
  const assertions = Object.fromEntries(
    assertionFields.map((field) => [field, candidate[field]]),
  );
  return { question: packet.case.question, sourceUnits, assertions };
}

export function validateSupportReview(input, output) {
  const parsed = sourceSupportReview.safeParse(output);
  if (!parsed.success)
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      result: "invalid_review_not_approval",
    };
  const errors = [],
    seen = new Set();
  const sources = new Map(input.sourceUnits.map((s) => [s.id, s.text]));
  function checkQuote(q) {
    if (!q.text.trim() || !sources.get(q.sourceUnitId)?.includes(q.text))
      errors.push(`unmatched source quote: ${q.sourceUnitId}`);
  }
  for (const check of output.checks) {
    if (seen.has(check.field)) errors.push(`duplicate field: ${check.field}`);
    seen.add(check.field);
    const value = input.assertions[check.field];
    const empty =
      value === null ||
      value === "not_reported_in_packet" ||
      (Array.isArray(value) && value.length === 0);
    if (check.verdict === "not_applicable" && !empty)
      errors.push(`substantive field skipped: ${check.field}`);
    if (check.verdict === "supported" && check.quotes.length === 0)
      errors.push(`unsupported quote-free verdict: ${check.field}`);
    check.quotes.forEach(checkQuote);
  }
  for (const field of assertionFields)
    if (!seen.has(field)) errors.push(`missing field: ${field}`);
  output.missingMaterial.forEach((item) => checkQuote(item.quote));
  const flagged =
    output.checks.some((c) => ["unsupported", "uncertain"].includes(c.verdict)) ||
    output.missingMaterial.length > 0;
  return {
    valid: errors.length === 0,
    errors,
    result: errors.length
      ? "invalid_review_not_approval"
      : flagged
        ? "needs_human_review"
        : "no_issue_detected_not_approval",
  };
}
