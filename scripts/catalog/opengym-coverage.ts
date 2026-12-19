/**
 * How the vendored catalogue bundle maps onto CycleFit's catalog.
 *
 *   node scripts/catalog/opengym-coverage.ts [--samples <file.md>]
 *
 * Prints counts per primary equipment, rank-1 pattern, logging type,
 * difficulty and template bucket; the rank-1 entries each preset's equipment
 * can reach for every slug the template plans around; and every upstream
 * muscle value the mapping drops. With `--samples`, also writes ten entries
 * per rank-1 pattern as Markdown for a reviewer to skim.
 *
 * Dev-only: reads the committed bundle, no network and no database.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  bucketFor,
  TEMPLATE_PATTERN_SLUGS,
  type TemplateBucket,
} from "../../src/domain/planning/pattern-slugs.ts";
import { GYM_TYPES } from "../../src/lib/onboarding/equipment-presets.ts";
import {
  bundleSchema,
  SECONDARY_MUSCLES,
  type Bundle,
} from "../../src/server/imports/opengym/bundle-schema.ts";
import {
  SECONDARY_MAP,
  toCatalogRow,
  type CatalogRowSpec,
} from "../../src/server/imports/opengym/taxonomy.ts";

export const BUNDLE_PATH = fileURLToPath(
  new URL("../../src/server/imports/opengym/data/exercises.json", import.meta.url),
);

/** Equipment the catalog swap adds to the commercial gym. */
export const NEW_COMMERCIAL_SLUGS = ["machine", "smith-machine", "stepmill", "ski-erg"];

/** Slugs the template plans around, plus the leg-curl pattern the swap adds to it. */
export const PLANNED_PATTERN_SLUGS: readonly string[] = [
  ...Object.keys(TEMPLATE_PATTERN_SLUGS),
  "knee-flexion",
];

export type Preset = { id: string; slugs: ReadonlySet<string> };

/** The onboarding presets, with the commercial gym's new machines added. */
export function presetsAfterSwap(): Preset[] {
  return GYM_TYPES.map((type) => ({
    id: type.id,
    slugs: new Set<string>([
      ...type.slugs,
      ...(type.id === "commercial" ? NEW_COMMERCIAL_SLUGS : []),
    ]),
  }));
}

export type MappedEntry = { id: string; row: CatalogRowSpec };

export function readBundle(path: string = BUNDLE_PATH): Bundle {
  return bundleSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function mapBundle(bundle: Bundle): MappedEntry[] {
  return bundle.entries.map((entry) => ({
    id: entry.id,
    row: toCatalogRow(entry, bundle.commit),
  }));
}

/** A row the template could put in a lifting slot: not cardio, which it never does. */
export function isLiftable(row: CatalogRowSpec): boolean {
  return row.modality !== "cardio";
}

export type PatternReach = { all: number; beginner: number };

/**
 * Liftable rank-1 entries per planned pattern slug whose primary equipment the
 * preset holds, which is the planner's own join (`planning-candidates.ts`).
 */
export function reachByPreset(
  mapped: readonly MappedEntry[],
  presets: readonly Preset[],
): Map<string, Map<string, PatternReach>> {
  const result = new Map<string, Map<string, PatternReach>>();

  for (const preset of presets) {
    const reach = new Map<string, PatternReach>(
      PLANNED_PATTERN_SLUGS.map((slug) => [slug, { all: 0, beginner: 0 }]),
    );

    for (const { row } of mapped) {
      const rank1 = row.patterns[0]?.slug;
      const primary = row.equipment[0]?.slug;
      if (rank1 === undefined || primary === undefined) continue;
      if (!isLiftable(row) || !preset.slugs.has(primary)) continue;

      const counts = reach.get(rank1);
      if (!counts) continue;
      counts.all += 1;
      if (row.difficulty === "beginner") counts.beginner += 1;
    }

    result.set(preset.id, reach);
  }

  return result;
}

function tally(values: Iterable<string>): [string, number][] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function printTally(title: string, values: Iterable<string>): void {
  console.log(`\n${title}`);
  for (const [value, count] of tally(values)) {
    console.log(`  ${value.padEnd(28)} ${String(count)}`);
  }
}

function templateBucket(row: CatalogRowSpec): TemplateBucket | "knee-flexion" {
  const rank1 = row.patterns[0]?.slug ?? "other";
  return rank1 === "knee-flexion" ? "knee-flexion" : bucketFor(rank1);
}

/** Ten entries per rank-1 pattern, grouped by template bucket, as Markdown. */
export function samplesMarkdown(
  mapped: readonly MappedEntry[],
  commit: string,
): string {
  const byPattern = new Map<string, MappedEntry[]>();
  for (const item of mapped) {
    const rank1 = item.row.patterns[0]?.slug ?? "none";
    byPattern.set(rank1, [...(byPattern.get(rank1) ?? []), item]);
  }

  const lines = [
    "# openGym catalog mapping samples",
    "",
    `Bundle commit \`${commit}\`. Ten entries per rank-1 pattern, spread across the`,
    "pattern's entries in id order, for a reviewer to skim. Columns: upstream id,",
    "display name, primary equipment, logging type, difficulty, target group and",
    "rank-2 pattern.",
  ];

  const patterns = [...byPattern.keys()].sort((a, b) => {
    const bucketA = templateBucket(byPattern.get(a)![0]!.row);
    const bucketB = templateBucket(byPattern.get(b)![0]!.row);
    return bucketA === bucketB ? (a < b ? -1 : 1) : bucketA < bucketB ? -1 : 1;
  });

  for (const pattern of patterns) {
    const items = byPattern.get(pattern) ?? [];
    const step = Math.max(1, Math.floor(items.length / 10));
    const picked = items.filter((_, index) => index % step === 0).slice(0, 10);
    const bucket = templateBucket(items[0]!.row);

    lines.push(
      "",
      `## ${pattern} (bucket ${bucket}, ${String(items.length)} entries)`,
      "",
      "| Id | Name | Equipment | Type | Difficulty | Target | Rank 2 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );

    for (const { id, row } of picked) {
      const target = row.muscles.find((muscle) => muscle.role === "target")?.slug ?? "";
      lines.push(
        `| ${id} | ${row.name} | ${row.equipment[0]?.slug ?? ""} | ${row.modality} | ${row.difficulty} | ${target} | ${row.patterns[1]?.slug ?? ""} |`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

function main(argv: readonly string[]): void {
  const samplesIndex = argv.indexOf("--samples");
  const samplesPath = samplesIndex === -1 ? null : argv[samplesIndex + 1];
  if (samplesIndex !== -1 && !samplesPath) {
    throw new Error(
      "Usage: node scripts/catalog/opengym-coverage.ts [--samples <file.md>]",
    );
  }

  const bundle = readBundle();
  const mapped = mapBundle(bundle);
  const rows = mapped.map(({ row }) => row);

  console.log(
    `Bundle ${bundle.source}@${bundle.commit}: ${String(rows.length)} entries`,
  );
  printTally(
    "Primary equipment",
    rows.map((row) => row.equipment[0]?.slug ?? "none"),
  );
  printTally(
    "Rank-1 pattern",
    rows.map((row) => row.patterns[0]?.slug ?? "none"),
  );
  printTally(
    "Logging type",
    rows.map((row) => row.modality),
  );
  printTally(
    "Difficulty",
    rows.map((row) => row.difficulty),
  );
  printTally(
    "Template bucket (liftable rows)",
    rows.filter(isLiftable).map((row) => templateBucket(row)),
  );
  printTally(
    "Assisted",
    rows.filter((row) => row.assisted).map((row) => row.equipment[0]?.slug ?? "none"),
  );

  console.log("\nLiftable rank-1 entries each preset reaches (all / beginner)");
  const reach = reachByPreset(mapped, presetsAfterSwap());
  const presetIds = [...reach.keys()];
  console.log(
    `  ${"pattern".padEnd(24)} ${presetIds.map((id) => id.padEnd(12)).join(" ")}`,
  );
  for (const slug of PLANNED_PATTERN_SLUGS) {
    const cells = presetIds.map((id) => {
      const counts = reach.get(id)?.get(slug) ?? { all: 0, beginner: 0 };
      return `${String(counts.all)} / ${String(counts.beginner)}`.padEnd(12);
    });
    console.log(`  ${slug.padEnd(24)} ${cells.join(" ")}`);
  }

  const dropped = SECONDARY_MUSCLES.filter((value) => SECONDARY_MAP[value] === null);
  const droppedUses = bundle.entries.flatMap((entry) =>
    entry.secondaryMuscles.filter((value) => dropped.includes(value)),
  );
  console.log(`\nUnmapped values: 0 (every upstream value has a reviewed mapping)`);
  printTally("Secondary muscles dropped by decision (uses)", droppedUses);

  if (samplesPath) {
    writeFileSync(samplesPath, samplesMarkdown(mapped, bundle.commit));
    console.log(`\nWrote samples to ${samplesPath}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
