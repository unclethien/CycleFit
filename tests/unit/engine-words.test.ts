import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import { LEGACY_WHY_TEMPLATES } from "@/domain/progression/legacy-why";
import { explain } from "@/domain/review/explanations";
import { MANUAL_SET_SEQUENCE_REASON } from "@/domain/workouts/planned-set-prescription";
import { failureCopy, statusLabel } from "@/features/inspiration/status-copy";
import * as reviewActionCopy from "@/features/reviews/action-copy";
import * as cycleLabels from "@/lib/cycles/labels";
import {
  INSPIRATION_FAILURE_REASONS,
  INSPIRATION_STATUSES,
} from "@/lib/inspiration/contract";
import { SYNC_STATUS_LABELS, type SyncStatus } from "@/lib/offline/sync-status";
import * as onboardingLabels from "@/lib/onboarding/labels";
import { TRAINING_EXPERIENCES } from "@/lib/onboarding/profile";
import { KIND_CHIP, startingLoadCopy } from "@/lib/progression/why-copy";
import { REASON_CODES } from "@/lib/reviews/contract";
import { statusLabel as workoutStatusLabel } from "@/lib/workouts/session-display";
import { finishedMessage, workoutSyncMessage } from "@/lib/workouts/sync-message";

/*
 * The words the engine uses to store and sync training, which the lifter never
 * reads (DESIGN.md, Vocabulary). Each is matched as a whole word, so "workout",
 * "Saving" and "set by you" stay free; "session" is banned in copy only, never
 * in code, routes or test ids.
 */
const ENGINE_WORDS = [
  /\bsessions?\b/i,
  /\bdeployment\b/i,
  /\bmanual progression\b/i,
  /\bcaptured\b/i,
  /\bdeterministic\b/i,
  /\bprescriptions?\b/i,
  /\bprescrib(e|es|ed|ing)\b/i,
  /\bsyncing\b/i,
  /\bqueued\b/i,
  /\b(modality|laterality)\b/i,
];

/** Every string an exported label map, list or sentence holds. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value instanceof Map) return [...value.values()].flatMap(strings);
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(strings);
  }
  return [];
}

const SYNC_STATES: readonly SyncStatus[] = [
  "saved",
  "saving",
  "offline",
  "pending",
  "failed",
];

/** Copy put together at run time, which no scan of the source can read. */
const COMPOSED: readonly string[] = [
  ...strings(cycleLabels),
  ...strings(onboardingLabels),
  ...REST_PREFERENCES.flatMap((rest) =>
    TRAINING_EXPERIENCES.flatMap((level) =>
      strings(onboardingLabels.restPreferenceLabel(rest, level)),
    ),
  ),
  ...strings(SYNC_STATUS_LABELS),
  ...strings(KIND_CHIP),
  ...strings(reviewActionCopy),
  startingLoadCopy(
    { kind: "any_day", sessions: 3 },
    { dayName: "Pull", exerciseName: "Row" },
  ),
  // The engine's reasons as it words them today.
  ...strings(LEGACY_WHY_TEMPLATES),
  MANUAL_SET_SEQUENCE_REASON,
  ...SYNC_STATES.flatMap((status) =>
    [true, false].flatMap((reachable) => [
      finishedMessage({ status, reachable }),
      ...[0, 1, 2].flatMap((queued) =>
        [0, 1].map(
          (failed) =>
            workoutSyncMessage({ status, reachable, queued, failed })?.message ?? "",
        ),
      ),
    ]),
  ),
  ...(["active", "completed", "abandoned"] as const).flatMap((status) =>
    [0, 3].map((sets) => workoutStatusLabel(status, sets)),
  ),
  ...INSPIRATION_STATUSES.flatMap((status) =>
    [true, false].map((needsUpload) => statusLabel({ status, needsUpload })),
  ),
  ...INSPIRATION_FAILURE_REASONS.map((reason) => failureCopy(reason)),
  // Every review reason, with its counts at none, one and several.
  ...REASON_CODES.flatMap((code) =>
    [0, 1, 3].flatMap((count) => [
      explain(code, {
        exerciseName: "Back Squat",
        dayName: "Upper",
        dayIndex: 2,
        restDayIndex: 3,
        sessions: count,
        stallCount: count,
        skippedSessions: count,
        soreness: 4,
        estimatedMinutes: 70,
        averageMinutes: 80,
        exercises: 6,
        inspirationCount: count,
        replacementName: "Front Squat",
        tenureCycles: count,
      }),
      explain(code, { sessions: count, offered: true }),
    ]),
  ),
];

/*
 * The modules a lifter reads from, scanned at the source so a sentence written
 * straight into a screen is held to the same words. Two files keep an engine
 * word on purpose: the table of old reasons exists to translate them, and the
 * operation check is a wire contract the server reads. The edit rules are
 * scanned: their reasons are handed to the coach, which repeats them.
 */
const SCANNED = [
  "src/features",
  "src/components",
  "src/domain/progression",
  "src/domain/review",
  "src/domain/planning",
  "src/lib/progression",
  "src/lib/workouts",
  "src/lib/cycles",
  "src/lib/onboarding",
];
const KEPT = new Set([
  "src/domain/progression/legacy-why.ts",
  "src/lib/workouts/operations.ts",
]);
/** Attributes that name things for code, not for the reader. */
const CODE_ATTRIBUTES = new Set([
  "data-testid",
  "testId",
  "className",
  "href",
  "key",
  "id",
  "name",
  "type",
  "role",
  "src",
  "htmlFor",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !KEPT.has(path) ? [path] : [];
  });
}

/** Text a person reads: words with a space between them, or a capitalised label. */
const readable = (text: string): boolean => /\s/.test(text) || /^[A-Z]/.test(text);

/** Every sentence and label written in a file, with its line. */
function writtenCopy(path: string): string[] {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    // A query is text for the database, not for the reader.
    if (ts.isTaggedTemplateExpression(node) && node.tag.getText(file) === "sql") return;
    if (ts.isJsxAttribute(node) && CODE_ATTRIBUTES.has(node.name.getText(file))) return;
    let text: string | null = null;
    if (ts.isJsxText(node)) text = node.text;
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      text = node.text;
    else if (ts.isTemplateExpression(node))
      text = [
        node.head.text,
        ...node.templateSpans.map((span) => span.literal.text),
      ].join("{}");
    const trimmed = text?.trim() ?? "";
    if (readable(trimmed)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      found.push(`${path}:${String(line)} ${trimmed}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const WRITTEN: readonly string[] = SCANNED.flatMap(sourceFiles).flatMap(writtenCopy);

/*
 * The server's own sentences: refusals and errors a screen shows as the server
 * wrote them, and the reasons the coach is handed and may repeat. Left out are
 * the prompts (instructions to a model, which name the engine's fields), the
 * gateway that stands in for a model in tests, and the column names of the
 * spreadsheet the exercise catalogue is imported from.
 */
const SERVER_SCANNED = ["src/server", "src/app/api"];
const SERVER_KEPT = [
  "src/server/ai/prompts/",
  "src/server/ai/gateway/fake-gateway.ts",
  "src/server/imports/exercise-database/parser.ts",
];
/**
 * Faults rather than refusals: the app's own template failing its gates, which
 * reaches a log, and the start checks that refuse a payload no copy of the app
 * ever sends. The rest of the start checks are refusals a lifter can meet, and
 * are held to the same words.
 */
const DEVELOPER_ONLY = new Set([
  "The deterministic first cycle failed its own gates: {}",
  "Frozen session provenance does not match the start.",
  "Captured targets do not match their exercise slot.",
  "Captured target set identities do not match the workout.",
  "Captured target roles do not match the original prescription.",
  "Captured target modality does not match its original exercise.",
]);

const SERVER_WRITTEN: readonly string[] = SERVER_SCANNED.flatMap(sourceFiles)
  .filter((path) => !SERVER_KEPT.some((kept) => path.startsWith(kept)))
  .flatMap(writtenCopy)
  .filter((line) => !DEVELOPER_ONLY.has(line.replace(/^\S+ /, "")));

describe("the words the app speaks in", () => {
  it("reads enough copy to mean something", () => {
    expect(COMPOSED.length).toBeGreaterThan(300);
    expect(WRITTEN.length).toBeGreaterThan(3000);
    expect(SERVER_WRITTEN.length).toBeGreaterThan(800);
  });

  it("never scans the coach's prompts", () => {
    expect(WRITTEN.some((line) => line.startsWith("src/server/"))).toBe(false);
    expect(
      SERVER_WRITTEN.some((line) => line.startsWith("src/server/ai/prompts/")),
    ).toBe(false);
  });

  it.each(ENGINE_WORDS.map((word) => [String(word), word] as const))(
    "never says %s in a label, a reason or a screen",
    (_, word) => {
      expect(COMPOSED.filter((text) => word.test(text))).toEqual([]);
      expect(WRITTEN.filter((line) => word.test(line.replace(/^\S+ /, "")))).toEqual(
        [],
      );
    },
  );

  it.each(ENGINE_WORDS.map((word) => [String(word), word] as const))(
    "never says %s in a message the server sends to a screen or the coach",
    (_, word) => {
      expect(
        SERVER_WRITTEN.filter((line) => word.test(line.replace(/^\S+ /, ""))),
      ).toEqual([]);
    },
  );
});
