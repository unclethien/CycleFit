"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { Button, Section, Segmented } from "@/components/controls";
import { Icon } from "@/components/icon";
import { openExercisePicker } from "@/features/cycles/exercise-picker";
import { ImportedChip } from "@/features/history/imported-chip";
import {
  deleteWorkoutImportRun,
  getWorkoutImport,
  postWorkoutImport,
  postWorkoutImportMapping,
  WorkoutImportError,
} from "@/lib/imports/client";
import {
  MAX_IMPORT_FILE_BYTES,
  WORKOUT_IMPORT_UNITS,
  type PendingName,
  type WorkoutImportRun,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { importKeys } from "@/lib/query/keys";
import { entryUnitFor } from "@/lib/workouts/load-units";

/**
 * `/history/import` — a workout history from another app, becoming this one's
 * (PRODUCT_SPEC §26, §27 journey 36).
 *
 * Three states on one screen, because they are three parts of one answer: the
 * file to upload, what the import made of it, and the names it could not place.
 * Splitting them across routes would mean a person who answers one name loses
 * sight of how many rows are still waiting on the others.
 *
 * The summary leads with the counts, and the counts add up: every row of the
 * file is a set, a row waiting for a name, a repeat of an earlier upload, or a
 * row with a sentence about it. That is the promise the feature is judged on,
 * so it is the first thing the screen says rather than a detail behind a
 * disclosure.
 *
 * A name is answered with the same picker the plan builder uses, and a name
 * nothing in the library resembles goes to the same custom-exercise form as any
 * other exercise a person adds — this screen invents neither.
 */

const MEGABYTE = 1024 * 1024;

const TOO_LARGE_COPY = `That file is too large. An export may be up to ${String(
  MAX_IMPORT_FILE_BYTES / MEGABYTE,
)} MB.`;

const UNIT_OPTIONS = WORKOUT_IMPORT_UNITS.map((unit) => ({
  value: unit,
  label: unit === "kg" ? "Kilograms" : "Pounds",
}));

function errorCopy(error: unknown, fallback: string): string {
  if (error instanceof WorkoutImportError) {
    if (error.reason === "too_large" || error.status === 413) return TOO_LARGE_COPY;
    return error.message;
  }
  if (error instanceof Error && error.message !== "") return error.message;
  return fallback;
}

function countLabel(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`;
}

/**
 * One waiting name and its answer.
 *
 * Its own component so its pending and error state belong to that name: a
 * shared mutation would grey out every row in the list and put one name's
 * refusal under all of them.
 */
function MappingRow({ runId, pending }: { runId: string; pending: PendingName }) {
  const queryClient = useQueryClient();

  const decide = useMutation({
    mutationFn: (exerciseId: string) =>
      postWorkoutImportMapping(runId, {
        sourceName: pending.sourceName,
        exerciseId,
      }),
    onSuccess: (run) => {
      queryClient.setQueryData(importKeys.run(run.id), run);
    },
  });

  return (
    <div className="q" data-testid={`import-mapping-${pending.slug}`}>
      <div className="tt">{pending.sourceName}</div>
      {/*
        The sets carrying THIS name, which is not the same as the number of
        rows waiting: a workout is written whole, so one unanswered exercise
        holds back every set of the workout it appears in. The summary's
        "waiting for a name" is that larger number, and answering here releases
        it.
      */}
      <p className="small dim">{countLabel(pending.rows, "set")} carry this name.</p>

      {pending.matches.length === 0 ? (
        <p className="small dim">
          Nothing in the library resembles this name closely enough to suggest.
        </p>
      ) : (
        <div className="list picker-list">
          {pending.matches.map((match) => (
            <button
              key={match.exerciseId}
              type="button"
              className="item"
              disabled={decide.isPending}
              data-testid={`import-match-${match.exerciseId}`}
              onClick={() => {
                decide.mutate(match.exerciseId);
              }}
            >
              <span className="lrow-i">
                <Icon name="dumbbell" />
              </span>
              <div className="grow">
                <div className="tt">{match.name}</div>
                <div className="ss">
                  Matched on {match.rung} · {Math.round(match.score * 100)}%
                </div>
              </div>
              <Icon name="check" className="chev" />
            </button>
          ))}
        </div>
      )}

      {decide.isError ? (
        <p className="small err" role="alert">
          {errorCopy(decide.error, "Could not save that mapping.")}
        </p>
      ) : null}

      <div className="detail-tags">
        <Button
          variant="tinted"
          size="sm"
          icon="magnifier"
          disabled={decide.isPending}
          data-testid={`import-search-${pending.slug}`}
          onClick={() => {
            openExercisePicker((exercise) => {
              decide.mutate(exercise.id);
            });
          }}
        >
          Search the library
        </Button>
        {/*
          The custom-exercise form, unchanged. A name nothing resembles is
          usually a real movement the library has never heard of, and creating
          it here with a second form would be a second way for an exercise a
          person authored to come into being.
        */}
        <Link
          href="/library/new"
          className="btn ghost sm"
          data-testid={`import-create-${pending.slug}`}
        >
          Create new
        </Link>
      </div>
    </div>
  );
}

function Summary({ run }: { run: WorkoutImportRun }) {
  return (
    <Section title="What the import read" testId="import-summary">
      <p className="sect-note" data-testid="import-counts">
        {countLabel(run.counts.rowsSeen, "row")} read · {String(run.counts.imported)}{" "}
        imported · {String(run.counts.pending)} waiting for a name ·{" "}
        {String(run.counts.skipped)} already imported · {String(run.counts.failed)}{" "}
        reported
      </p>

      {run.sessions.length === 0 ? (
        <p className="small dim" data-testid="import-no-sessions">
          No workouts have been written yet.
        </p>
      ) : (
        // The container's id must not begin with the rows' own prefix: a test
        // counting written workouts by that prefix would count the box holding
        // them as one of them.
        <div className="list" data-testid="import-written">
          {run.sessions.map((session) => (
            <Link
              key={session.id}
              href={`/history/${session.id}`}
              className="item"
              data-testid={`import-session-${session.id}`}
            >
              <span className="lrow-i">
                <Icon name="dumbbell" />
              </span>
              <div className="grow">
                <div className="tt">{session.title ?? "Imported workout"}</div>
                <div className="ss">
                  {session.startedAt.slice(0, 10)} ·{" "}
                  {countLabel(session.setCount, "set")}
                </div>
              </div>
              <ImportedChip sessionId={session.id} />
              <Icon name="chevronRight" className="chev" />
            </Link>
          ))}
        </div>
      )}

      {run.problems.length === 0 ? null : (
        <div data-testid="import-problems">
          <p className="small dim">
            These rows produced no set. Nothing was dropped — each one is kept with the
            reason.
          </p>
          {run.problems.map((problem) => (
            <p
              key={problem.row}
              className="small dim"
              data-testid={`import-problem-${String(problem.row)}`}
            >
              Row {problem.row}: {problem.error}
            </p>
          ))}
        </div>
      )}
    </Section>
  );
}

export function ImportScreen({ unitSystem }: { unitSystem: "imperial" | "metric" }) {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [unit, setUnit] = useState<WorkoutImportUnit>(entryUnitFor(unitSystem));
  const [runId, setRunId] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (chosen: File) => postWorkoutImport({ file: chosen, unit }),
    onSuccess: (run) => {
      setFile(null);
      setRunId(run.id);
      queryClient.setQueryData(importKeys.run(run.id), run);
    },
  });

  const discard = useMutation({
    mutationFn: (id: string) => deleteWorkoutImportRun(id),
    onSuccess: () => {
      setRunId(null);
      void queryClient.invalidateQueries({ queryKey: importKeys.all });
    },
  });

  const query = useQuery({
    queryKey: importKeys.run(runId ?? "none"),
    queryFn: ({ signal }) => getWorkoutImport(runId as string, signal),
    enabled: runId !== null,
  });

  const run = query.data ?? null;

  return (
    <main className="page">
      <div className="hdr back">
        <Link
          href="/stats?tab=history"
          className="iconbtn"
          aria-label="Back to history"
          data-testid="import-back-link"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>Import a workout history</h1>
          <div className="sub">
            A CSV export from Strong. Every row is imported, queued for a name, or
            reported — never dropped.
          </div>
        </div>
      </div>

      <Section title="The file">
        <input
          type="file"
          className="field"
          accept="text/csv,.csv"
          aria-label="The CSV export to import"
          data-testid="import-file"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
          }}
        />

        <div className="q" data-testid="import-unit">
          <p className="small dim">
            Which unit the file&rsquo;s weights are in. An export that states its own
            unit overrules this.
          </p>
          {/*
            A wrapper carries the group's test id and `Segmented` stamps each
            cell `pick-import-unit-<unit>`, which is the convention every other
            picker in the app follows.
          */}
          <Segmented
            options={UNIT_OPTIONS}
            value={unit}
            onChange={setUnit}
            aria-label="The unit the file's weights are in"
            testId="import-unit"
          />
        </div>

        {upload.isError ? (
          <p className="small err" role="alert" data-testid="import-error">
            {errorCopy(upload.error, "Could not import that file.")}
          </p>
        ) : null}

        <Button
          icon="upload"
          disabled={file === null || upload.isPending}
          data-testid="import-submit"
          onClick={() => {
            if (file === null) return;
            upload.mutate(file);
          }}
        >
          {upload.isPending ? "Importing…" : "Import"}
        </Button>
      </Section>

      {query.isError ? (
        <p className="small err" role="alert">
          {errorCopy(query.error, "Could not read that import.")}
        </p>
      ) : null}

      {run === null ? null : (
        <>
          <Summary run={run} />

          {run.pendingNames.length === 0 ? (
            <p className="sect-note" data-testid="import-nothing-pending">
              Every exercise in that file is in your library.
            </p>
          ) : (
            <Section title="Which exercise is this?" testId="import-pending">
              <p className="sect-note">
                These names are not in your library yet. Answering one writes every
                workout that was waiting on it, and the answer is remembered for the
                next export.
              </p>
              {run.pendingNames.map((pending) => (
                <MappingRow key={pending.slug} runId={run.id} pending={pending} />
              ))}
            </Section>
          )}

          <Button
            variant="ghost"
            icon="trash"
            disabled={discard.isPending}
            data-testid="import-discard"
            onClick={() => {
              discard.mutate(run.id);
            }}
          >
            {discard.isPending ? "Discarding…" : "Discard this import"}
          </Button>

          {discard.isError ? (
            <p className="small err" role="alert">
              {errorCopy(discard.error, "Could not discard that import.")}
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
