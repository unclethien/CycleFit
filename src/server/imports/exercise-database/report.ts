import type { ImportWarning } from "./normalize.ts";
import type { HeaderDiffEntry } from "./parser.ts";

/**
 * The `import_runs.report` envelope (docs/EXERCISE_IMPORT.md "Summary report").
 *
 * Deliberately a summary, not a log: the per-row detail already lives in
 * `exercise_import_records`, and duplicating thousands of warnings into a jsonb
 * column would make the run record unreadable for the one question it answers —
 * "did this import go well enough to trust?"
 */

export type RecordStatus = "created" | "updated" | "skipped_duplicate" | "failed";

/** Columns with no DATA_MODEL home, preserved only in `raw_data`. */
export const UNMAPPED_COLUMNS = [
  "Single or Double Arm",
  "Continuous or Alternating Arms",
  "Grip",
  "Continuous or Alternating Legs",
  "Foot Elevation",
  "Combination Exercises",
] as const;

/** How many warnings the report keeps inline before it stops being useful. */
export const WARNING_SAMPLE_LIMIT = 50;

export type ReportWarning = {
  row: number;
  field: string;
  message: string;
  value: string | null;
};

export type ImportReport = {
  countsByStatus: Record<RecordStatus, number>;
  /** field → offending value → occurrences, e.g. `{ mechanics: { Pull: 2 } }`. */
  enumViolations: Record<string, Record<string, number>>;
  unmappedColumnsCaptured: string[];
  warningsSample: ReportWarning[];
  totalWarnings: number;
  headerDiff: HeaderDiffEntry[] | null;
  durationMs: number;
};

/**
 * Accumulates report state while rows stream past, so the importer never holds
 * every warning in memory just to summarize them.
 */
export class ReportBuilder {
  private readonly counts: Record<RecordStatus, number> = {
    created: 0,
    updated: 0,
    skipped_duplicate: 0,
    failed: 0,
  };

  private readonly enumViolations: Record<string, Record<string, number>> = {};
  private readonly sample: ReportWarning[] = [];
  private warningCount = 0;

  countRow(status: RecordStatus): void {
    this.counts[status] += 1;
  }

  addWarnings(sourceRowNumber: number, warnings: ImportWarning[]): void {
    for (const warning of warnings) {
      this.warningCount += 1;

      if (this.sample.length < WARNING_SAMPLE_LIMIT) {
        this.sample.push({
          row: sourceRowNumber,
          field: warning.field,
          message: warning.message,
          value: warning.value,
        });
      }

      // Only value-carrying warnings are enum violations; a structural warning
      // ("row names no muscles") has no offending value to tally.
      if (warning.value === null) continue;

      const byField = (this.enumViolations[warning.field] ??= {});
      byField[warning.value] = (byField[warning.value] ?? 0) + 1;
    }
  }

  get rowsCreated(): number {
    return this.counts.created;
  }

  get rowsUpdated(): number {
    return this.counts.updated;
  }

  get rowsSkipped(): number {
    return this.counts.skipped_duplicate;
  }

  get rowsFailed(): number {
    return this.counts.failed;
  }

  build(durationMs: number): ImportReport {
    return {
      countsByStatus: { ...this.counts },
      enumViolations: this.enumViolations,
      unmappedColumnsCaptured: [...UNMAPPED_COLUMNS],
      warningsSample: this.sample,
      totalWarnings: this.warningCount,
      headerDiff: null,
      durationMs,
    };
  }
}

/** Report for a run that processed nothing. */
export function emptyReport(durationMs: number): ImportReport {
  return {
    countsByStatus: {
      created: 0,
      updated: 0,
      skipped_duplicate: 0,
      failed: 0,
    },
    enumViolations: {},
    unmappedColumnsCaptured: [],
    warningsSample: [],
    totalWarnings: 0,
    // Non-null only on an actual header failure, per
    // docs/EXERCISE_IMPORT.md — a reader uses this field to tell the two
    // no-op outcomes apart.
    headerDiff: null,
    durationMs,
  };
}

/** Report for a run that died at the header check, before any row was read. */
export function headerFailureReport(
  diff: HeaderDiffEntry[],
  durationMs: number,
): ImportReport {
  return { ...emptyReport(durationMs), headerDiff: diff };
}
