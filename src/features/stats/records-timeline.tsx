"use client";

import {
  RECORD_LABELS,
  type RecordEntry,
  type RecordSetSummary,
} from "@/domain/stats/records";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * The records this lifter currently holds, grouped by exercise, newest first.
 *
 * A list of standing bests rather than an event log, because that is what
 * `personal_records` holds: beating a record replaces the row. So each line is
 * "this is where you are, and this is when you got there" — the reading a
 * records screen is opened for.
 *
 * Every load arrives in kilograms and is put into the reader's unit here, where
 * the preference already is. Rep counts, holds and distances are not loads and
 * are left alone.
 */
export function RecordsTimeline({
  records,
  unit,
}: {
  records: readonly RecordEntry[];
  unit: EntryUnit;
}) {
  if (records.length === 0) {
    return (
      <p className="nx-box-text" data-testid="records-empty">
        No records yet. Finish a workout and your first bests land here.
      </p>
    );
  }

  return (
    <div className="nx-table nx-records" data-testid="records-timeline">
      {/* For the eye: every row names its own kind, value and date. */}
      <div className="nx-tcols" aria-hidden="true">
        <span>Record</span>
        <span className="nx-tnum">Value</span>
        <span className="nx-tnum">Date</span>
      </div>
      {groupByExercise(records).map((group) => {
        const headingId = `record-group-head-${group.exerciseId}`;

        return (
          <section
            className="nx-recgroup"
            key={group.exerciseId}
            aria-labelledby={headingId}
            data-testid={`record-group-${group.exerciseId}`}
          >
            <h3 className="nx-recgroup-head" id={headingId}>
              {group.exerciseName}
            </h3>
            {group.records.map((record) => {
              // The headline already says the assistance and the reps, and the
              // set's own load reads negative: there is nothing more to add.
              const set =
                record.category === "least_assistance"
                  ? null
                  : describeSet(record.setSummary, unit);

              return (
                <div
                  className="nx-trow"
                  key={record.id}
                  data-testid={`record-${record.id}`}
                >
                  <span className="nx-tmain">
                    <b>
                      {/* Each row still says whose record it is when read alone. */}
                      <span className="sr-only">{record.exerciseName}: </span>
                      {RECORD_LABELS[record.category]}
                    </b>
                    {set === null ? null : <span>{set}</span>}
                  </span>
                  <span className="nx-tnum" data-testid={`record-value-${record.id}`}>
                    {formatRecordValue(record, unit)}
                  </span>
                  <span className="nx-tnum nx-tsmall">
                    {relativeDay(record.achievedAt)}
                  </span>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

type RecordGroup = {
  exerciseId: string;
  exerciseName: string;
  records: RecordEntry[];
};

/**
 * One group per exercise, in the order the records arrived: the lift with the
 * newest record first, and its records newest first inside it. A lift holds
 * several kinds of best from the same set, and listing each under the lift's
 * name again read as the same record three times.
 */
export function groupByExercise(records: readonly RecordEntry[]): RecordGroup[] {
  const groups = new Map<string, RecordGroup>();
  for (const record of records) {
    const group = groups.get(record.exerciseId) ?? {
      exerciseId: record.exerciseId,
      exerciseName: record.exerciseName,
      records: [],
    };
    group.records.push(record);
    groups.set(record.exerciseId, group);
  }

  return [...groups.values()];
}

/** At most one decimal, and no trailing `.0`. */
function fmtNum(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** Seconds as a clock when they run past a minute, so 95 does not read as 95. */
function fmtSeconds(seconds: number): string {
  if (seconds < 60) return `${fmtNum(seconds)} s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  return `${String(minutes)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Metres up to a kilometre, then kilometres — the way a run is talked about. */
function fmtDistance(metres: number): string {
  return metres < 1000
    ? `${fmtNum(metres)} m`
    : `${fmtNum(Math.round(metres / 10) / 100)} km`;
}

/**
 * The number a record row is read for, in the reader's unit.
 *
 * A pace is seconds per kilometre and lower is better, so it is spelled as a
 * clock per kilometre rather than as a bare figure that would look like a loss.
 */
export function formatRecordValue(record: RecordEntry, unit: EntryUnit): string {
  switch (record.unit) {
    case "kg":
      return `${fmtNum(fromKilograms(record.value, unit))} ${unit}`;
    case "reps":
      return record.secondaryValue === null
        ? `${fmtNum(record.value)} reps`
        : `${fmtNum(record.value)} × ${fmtNum(fromKilograms(record.secondaryValue, unit))} ${unit}`;
    case "s":
      return fmtSeconds(record.value);
    case "m":
      return fmtDistance(record.value);
    case "s/km":
      return `${fmtSeconds(record.value)} / km`;
    case "kg-assist": {
      // A minus sign, because less help is the lift getting heavier.
      const assistance = `−${fmtNum(fromKilograms(record.value, unit))} ${unit}`;
      return record.secondaryValue === null
        ? assistance
        : `${assistance} × ${fmtNum(record.secondaryValue)}`;
    }
  }
}

/**
 * What the set that set the record actually was, or null when its columns say
 * nothing the headline number does not already.
 */
function describeSet(summary: RecordSetSummary, unit: EntryUnit): string | null {
  const parts: string[] = [];
  if (summary.loadKg !== null && summary.reps !== null) {
    parts.push(
      `${fmtNum(fromKilograms(summary.loadKg, unit))} ${unit} × ${String(summary.reps)}`,
    );
  } else if (summary.reps !== null) {
    parts.push(`${String(summary.reps)} reps`);
  }
  if (summary.distanceM !== null) parts.push(fmtDistance(summary.distanceM));
  if (summary.durationSeconds !== null) parts.push(fmtSeconds(summary.durationSeconds));

  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * How long ago, in the units a person would use.
 *
 * Relative rather than dated, because the question a records list answers is
 * "how current is this" — "three weeks ago" says that and "12 Aug" makes the
 * reader do the arithmetic. Past a season the date is the more useful of the
 * two, so that is where it switches.
 */
export function relativeDay(achievedAt: string, now = new Date()): string {
  const then = Date.parse(achievedAt);
  if (Number.isNaN(then)) return "";

  const days = Math.floor((now.getTime() - then) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${String(days)} days ago`;
  if (days < 28) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? "1 week ago" : `${String(weeks)} weeks ago`;
  }
  if (days < 90) {
    const months = Math.max(1, Math.round(days / 30));
    return months === 1 ? "1 month ago" : `${String(months)} months ago`;
  }

  return new Date(then).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
