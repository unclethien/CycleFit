import { z } from "zod";

// Research-only contract. Structure cannot establish factual or clinical validity.
const text = z.string();
const nullableText = text.nullable();
export const pilotOutput = z.strictObject({
  caseId: text,
  disposition: z.enum(["extracted", "abstained"]),
  abstentionReason: nullableText,
  sourceId: text,
  sourceVersion: text,
  locator: text,
  passageKind: text,
  claim: nullableText,
  population: text,
  trainingStatus: text,
  intervention: text,
  comparator: text,
  duration: text,
  outcomes: z.array(text),
  values: z.array(
    z.strictObject({
      label: text,
      value: text,
      unit: text,
      denominator: text,
      qualifier: text,
    }),
  ),
  limitations: z.array(text),
  exclusions: z.array(text),
  accessDepth: text,
  uncertainty: text,
  interpretation: nullableText,
  reviewStatus: z.literal("candidate"),
});

export const pilotJsonSchema = z.toJSONSchema(pilotOutput, { target: "draft-7" });

// Keep the original schema immutable for reproducible baseline comparisons.
export const consistentPilotOutput = z.discriminatedUnion("disposition", [
  pilotOutput.extend({
    disposition: z.literal("extracted"),
    abstentionReason: z.null(),
    claim: z.string().min(1),
  }),
  pilotOutput.extend({
    disposition: z.literal("abstained"),
    abstentionReason: z.string().min(1),
    claim: z.null(),
    values: z.array(pilotOutput.shape.values.element).max(0),
  }),
]);
export const consistentPilotJsonSchema = z.toJSONSchema(consistentPilotOutput, {
  target: "draft-7",
});

export function validatePilotResponse(record) {
  const errors = [];
  let body, output;
  try {
    body = JSON.parse(record.rawResponse);
  } catch {
    errors.push("invalid response envelope");
  }
  const message = body?.choices?.[0]?.message;
  try {
    output = JSON.parse(message?.content);
  } catch {
    errors.push("invalid JSON content");
  }
  const parsed = pilotOutput.safeParse(output);
  if (!parsed.success) {
    errors.push(
      ...parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "output"}: ${issue.message}`,
      ),
    );
  } else {
    const packet = JSON.parse(record.request.messages[1].content);
    const source = packet.sources[0];
    for (const key of [
      "sourceId",
      "sourceVersion",
      "locator",
      "accessDepth",
      "passageKind",
    ])
      if (output[key] !== source[key]) errors.push(`provenance mismatch: ${key}`);
    if (output.caseId !== record.caseId) errors.push("case mismatch");
    if (record.caseId === "E08") {
      if (
        output.disposition !== "abstained" ||
        output.claim !== null ||
        !output.abstentionReason?.trim() ||
        output.values.length
      )
        errors.push("invalid abstention");
    } else if (
      output.disposition !== "extracted" ||
      output.abstentionReason !== null ||
      !output.claim?.trim()
    ) {
      errors.push("invalid extraction disposition");
    }
  }
  if (
    record.status !== 200 ||
    body?.choices?.[0]?.finish_reason !== "stop" ||
    message?.tool_calls?.length
  )
    errors.push("transport/completion/tool-call failure");
  return { errors, output, body, structuralPass: errors.length === 0 };
}
