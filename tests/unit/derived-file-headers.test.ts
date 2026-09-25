import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every file that carries code copied or translated from openGym must say so
 * in its first comment: the openGym path, the pinned commit and the licence.
 *
 * CycleFit is AGPL-3.0 because of that derivation (NOTICE.md). The licence
 * asks that copied work stays attributable, and the per-file header is how a
 * reader — or a future licence audit — tells a copied control from one CycleFit
 * wrote. A header that names the derivation but not where it came from is the
 * failure mode this guards against: it looks compliant and points nowhere.
 */

const ROOT = "src";
const EXTENSIONS = new Set([".ts", ".tsx", ".css"]);
const MARKER = "Derived from openGym";
const COMMIT = /arvids-unavailable\/openGym@[0-9a-f]{40}\b/;
const SOURCE_PATH = /\b(frontend\/src\/[\w./-]+|LICENSE|NOTICE\.md)\b/;
const LICENCE = /AGPL-3\.0/;

/**
 * Every file known to carry openGym-derived code, pinned.
 *
 * The redesign replaces these one by one with CycleFit's own code, written
 * from an empty file. The list is the tripwire for that: a listed file must
 * keep its header until it is rewritten or deleted, and it leaves the list in
 * the same commit that does so. A file that gains a header must be added here,
 * so a derivation cannot appear unannounced either.
 */
const DERIVED_FILES = [
  "src/app/globals.css",
  "src/components/body-map.tsx",
  "src/components/body-paths.ts",
  "src/components/controls/button.tsx",
  "src/components/controls/check.tsx",
  "src/components/controls/list.tsx",
  "src/components/controls/number-field.tsx",
  "src/components/controls/segmented.tsx",
  "src/components/controls/select-row.tsx",
  "src/components/controls/slider.tsx",
  "src/components/controls/stepper.tsx",
  "src/components/controls/switch.tsx",
  "src/components/controls/text-field.tsx",
  "src/components/icon.tsx",
  "src/components/media.tsx",
  "src/domain/muscles/body-regions.ts",
  "src/domain/progression/effort.ts",
  "src/domain/progression/next-prescription.ts",
  "src/domain/progression/one-rm.ts",
  "src/domain/progression/policies.ts",
  "src/features/auth/login-form.tsx",
  "src/features/auth/register-form.tsx",
  "src/features/cycles/cycle-editor.tsx",
  "src/features/cycles/cycle-list.tsx",
  "src/features/cycles/day-card.tsx",
  "src/features/cycles/exercise-picker.tsx",
  "src/features/cycles/exercise-settings-sheet.tsx",
  "src/features/cycles/group-settings-sheet.tsx",
  "src/features/exercises/custom-exercise-form.tsx",
  "src/features/exercises/exercise-detail.tsx",
  "src/features/exercises/exercise-list.tsx",
  "src/features/exercises/filter-sheet.tsx",
  "src/features/exercises/library-screen.tsx",
  "src/features/history/session-detail.tsx",
  "src/features/onboarding/onboarding-form.tsx",
  "src/features/settings/appearance-section.tsx",
  "src/features/settings/preferences-screen.tsx",
  "src/features/settings/security-screen.tsx",
  "src/features/stats/body-segment.tsx",
  "src/features/stats/exercises-segment.tsx",
  "src/features/stats/heatmap.tsx",
  "src/features/stats/history-segment.tsx",
  "src/features/stats/line-chart.tsx",
  "src/features/stats/overview-segment.tsx",
  "src/features/stats/stats-screen.tsx",
  "src/features/stats/summary-tiles.tsx",
  "src/features/today/today-screen.tsx",
  "src/features/today/workout-card.tsx",
  "src/features/ui/sheet-store.ts",
  "src/features/ui/theme.ts",
  "src/features/workouts/bodyweight-sheet.tsx",
  "src/features/workouts/exercise-card.tsx",
  "src/features/workouts/finish-workout.tsx",
  "src/features/workouts/rest-timer.tsx",
  "src/features/workouts/set-row.tsx",
  "src/features/workouts/timer-bar.tsx",
  "src/features/workouts/work-timer.tsx",
  "src/features/workouts/workout-screen.tsx",
  "src/lib/stats/heatmap-grid.ts",
] as const;

function sourceFiles(): string[] {
  return readdirSync(ROOT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => EXTENSIONS.has(path.slice(path.lastIndexOf("."))));
}

/** The first block comment in the file, or null when the file has none. */
function firstComment(source: string): string | null {
  return /\/\*[\s\S]*?\*\//.exec(source)?.[0] ?? null;
}

describe("derived file headers", () => {
  const derived = sourceFiles()
    .map((path) => ({ path, header: firstComment(readFileSync(path, "utf8")) }))
    .filter(({ header }) => header?.includes(MARKER));

  it("names the openGym path, the pinned commit and the licence in every header", () => {
    const incomplete = derived
      .filter(
        ({ header }) =>
          !COMMIT.test(header!) || !SOURCE_PATH.test(header!) || !LICENCE.test(header!),
      )
      .map(({ path }) => path);

    expect(incomplete).toEqual([]);
  });

  it("carries the marker on every header that names an openGym source path or its licence", () => {
    // A header that points at `frontend/src/…` or cites the AGPL next to
    // openGym is a derivation header; prose that merely mentions openGym is not.
    const unmarked = sourceFiles()
      .map((path) => ({ path, header: firstComment(readFileSync(path, "utf8")) }))
      .filter(
        ({ header }) =>
          header !== null &&
          /openGym/.test(header) &&
          (SOURCE_PATH.test(header) || LICENCE.test(header)) &&
          !header.includes(MARKER),
      )
      .map(({ path }) => path);

    expect(unmarked).toEqual([]);
  });
  it("keeps the header on every pinned file that still exists", () => {
    const lost = DERIVED_FILES.filter(
      (path) =>
        existsSync(path) && !firstComment(readFileSync(path, "utf8"))?.includes(MARKER),
    );

    expect(lost).toEqual([]);
  });

  it("finds no derived file that is not pinned", () => {
    const pinned = new Set<string>(DERIVED_FILES);
    const unpinned = derived
      .map(({ path }) => path)
      .filter((path) => !pinned.has(path));

    expect(unpinned).toEqual([]);
  });
});
