"use client";

import {
  useInfiniteQuery,
  useIsMutating,
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { Button, FieldError, Section, Segmented } from "@/components/nx";
import { Icon } from "@/components/icon";
import { openExercisePicker } from "@/features/cycles/exercise-picker";
import { ImportedChip } from "@/features/history/imported-chip";
import { getUiState, openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import {
  customExerciseHref,
  deleteWorkoutImportRun,
  findWorkoutImport,
  IMPORT_SCREEN_PATH,
  importRunHref,
  isImportNotFound,
  listWorkoutImportRuns,
  postWorkoutImport,
  postWorkoutImportAssistedWeight,
  postWorkoutImportMapping,
  readImportExerciseId,
  readImportRunSelection,
  WorkoutImportError,
} from "@/lib/imports/client";
import {
  MAX_IMPORT_FILE_BYTES,
  WORKOUT_IMPORT_UNITS,
  type AssistedWeightAnswer,
  type AssistedWeightQuestion,
  type PendingName,
  type WorkoutImportFilter,
  type WorkoutImportRun,
  type WorkoutImportRunSummary,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { HttpError } from "@/lib/query/client";
import { importKeys, statsKeys, workoutKeys } from "@/lib/query/keys";
import { entryUnitFor, fromKilograms } from "@/lib/workouts/load-units";

/**
 * `/history/import` — a workout history from another app, becoming this one's
 * (PRODUCT_SPEC §26, §27 journey 36).
 *
 * Three states on one screen, because they are three parts of one answer: the
 * file to upload, what the import made of it, and the names it could not place.
 * Splitting them across routes would mean a person who answers one name loses
 * sight of how many rows are still waiting on the others.
 *
 * Which run is on screen is the address bar's `?run=<id>`, so a run survives a
 * reload, a closed tab and a trip to the custom-exercise form. With no run
 * selected the screen lists the runs still waiting on a name and the recent
 * ones, which is how a run left half-answered is found again. Moving between
 * the list and a run writes a history entry and reads the query cache; it is
 * not a server navigation, so back and forward are instant and keep the
 * selection. A run that is not the reader's, no longer exists or is not a run
 * id at all is one "not here" state that names nothing about it. The link
 * pressed leaves the page with the view it was in, so the new view's heading
 * takes focus and a screen reader says where the person now is.
 *
 * The summary leads with the counts, and the counts add up: every row of the
 * file is a set, a row waiting for an answer, a repeat of an earlier upload, or a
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
 * What the server loaded for the address the page was requested with: the
 * run, or null when there is no such run of this user's. Only ever the run
 * `?run=` named at that request. `loadedAt` is when it was read, in epoch
 * milliseconds, so the copy ages like any other answer in the cache.
 */
export type InitialImportRun = {
  runId: string;
  run: WorkoutImportRun | null;
  loadedAt: number;
};

/**
 * An exercise the custom-exercise form has just created for one name of one
 * run, looked up by the server. It is offered on that name's row and applied
 * only if the person picks it: making an exercise is not answering the import.
 */
export type CreatedExerciseOffer = {
  runId: string;
  exerciseId: string;
  name: string;
  sourceName: string;
};

/**
 * A cursored page the server can no longer continue — its secret rotated, so
 * every outstanding cursor died. Its own class so the list can tell "start
 * from page one again" from a list that failed.
 */
class ExpiredCursorError extends WorkoutImportError {
  constructor() {
    super(400, "That page of imports cannot be continued.", null);
    this.name = "ExpiredCursorError";
  }
}

/**
 * Retries for a failure that might pass, and none for a refusal. The shared
 * default only knows `HttpError`; the importer's own refusals are
 * `WorkoutImportError`, and retrying a 404 or a dead cursor three times would
 * only delay the answer the screen needs to show.
 */
function retryTransient(failureCount: number, error: unknown): boolean {
  if (error instanceof WorkoutImportError && error.status < 500) return false;
  if (error instanceof HttpError && error.status < 500) return false;
  return failureCount < 3;
}

/** One run's read, shared by its screen and its discard confirmation. */
function runQuery(runId: string) {
  return {
    queryKey: importKeys.run(runId),
    queryFn: ({ signal }: { signal: AbortSignal }) => findWorkoutImport(runId, signal),
    retry: retryTransient,
  };
}

/**
 * The mutation key of one run's name answers. An answer writes workouts, so the
 * discard confirmation waits on these rather than state counts about to change.
 */
function mappingKey(runId: string) {
  return [...importKeys.run(runId), "mapping"] as const;
}

/**
 * A link that moves within this screen by writing a history entry.
 *
 * Not `next/link`: that would re-render the page on the server for a change
 * the screen reads from the address bar itself. A modified click still opens
 * the address as an ordinary link would, because it is one.
 */
function InPlaceLink({
  href,
  className,
  variant,
  size,
  testId,
  children,
}: {
  href: string;
  className: string;
  /** The button look, for a link drawn as `nx-btn`. */
  variant?: "tinted" | "ghost";
  size?: "sm";
  testId: string;
  children: ReactNode;
}) {
  function onClick(event: MouseEvent<HTMLAnchorElement>): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    window.history.pushState(null, "", href);
  }

  return (
    <a
      href={href}
      className={className}
      data-variant={variant}
      data-size={size}
      data-tappable={className === "nx-row" ? "true" : undefined}
      data-testid={testId}
      onClick={onClick}
    >
      {children}
    </a>
  );
}

/**
 * What every answer of a run does with the run it gets back: it replaces the
 * cached run, and a 404 means the run was discarded in another tab.
 */
function answerCallbacks(queryClient: QueryClient, runId: string) {
  return {
    onSuccess: (run: WorkoutImportRun) => {
      // A read that started before the answer would land the run as it was.
      void queryClient.cancelQueries({ queryKey: importKeys.run(run.id) });
      queryClient.setQueryData(importKeys.run(run.id), run);
      void queryClient.invalidateQueries({ queryKey: importKeys.lists() });
    },
    onError: (error: unknown) => {
      // Answered another way, or no longer asked, in another tab: what this
      // screen shows is stale, so read the run again rather than leave a
      // question that cannot be answered.
      if (
        error instanceof WorkoutImportError &&
        (error.reason === "answered_differently" || error.reason === "unknown_name")
      ) {
        void queryClient.invalidateQueries({ queryKey: importKeys.run(runId) });
        return;
      }
      // Discarded in another tab since this screen read it. The run is gone,
      // so the screen says so rather than leaving a question nobody can answer.
      if (!isImportNotFound(error)) return;
      void queryClient.cancelQueries({ queryKey: importKeys.run(runId) });
      queryClient.setQueryData(importKeys.run(runId), null);
      void queryClient.invalidateQueries({ queryKey: importKeys.lists() });
    },
  };
}

/**
 * One waiting name and its answer.
 *
 * Its own component so its pending and error state belong to that name: a
 * shared mutation would grey out every row in the list and put one name's
 * refusal under all of them.
 */
function MappingRow({
  runId,
  pending,
  created,
}: {
  runId: string;
  pending: PendingName;
  created: CreatedExerciseOffer | null;
}) {
  const queryClient = useQueryClient();
  // Set the moment an answer is sent, not on the next render: two presses
  // inside one frame would otherwise both find the buttons still enabled.
  const answering = useRef(false);

  const decide = useMutation({
    mutationKey: mappingKey(runId),
    mutationFn: (exerciseId: string) =>
      postWorkoutImportMapping(runId, {
        sourceName: pending.sourceName,
        exerciseId,
      }),
    ...answerCallbacks(queryClient, runId),
  });

  function choose(exerciseId: string): void {
    if (answering.current) return;
    answering.current = true;
    decide.mutate(exerciseId, {
      onSettled: () => {
        answering.current = false;
      },
    });
  }

  // The new exercise leads, once: the ladder may well have found it too.
  const matches = pending.matches.filter(
    (match) => match.exerciseId !== created?.exerciseId,
  );

  return (
    <div className="nx-imp-name" data-testid={`import-mapping-${pending.slug}`}>
      <h3>{pending.sourceName}</h3>
      {/*
        The sets carrying THIS name, which is not the same as the number of
        rows waiting: a workout is written whole, so one unanswered exercise
        holds back every set of the workout it appears in. The summary's
        "waiting for an answer" is that larger number, and answering here
        releases it.
      */}
      <p className="tabular-nums">
        {countLabel(pending.rows, "set")} {pending.rows === 1 ? "carries" : "carry"}{" "}
        this name.
      </p>

      {matches.length === 0 && created === null ? (
        <p>Nothing in the library resembles this name closely enough to suggest.</p>
      ) : (
        <div className="nx-box">
          {created === null ? null : (
            <button
              type="button"
              className="nx-row"
              data-tappable="true"
              disabled={decide.isPending}
              data-testid={`import-created-${created.exerciseId}`}
              onClick={() => {
                choose(created.exerciseId);
              }}
            >
              <span className="nx-row-icon">
                <Icon name="plus" />
              </span>
              <span className="nx-row-main">
                <span className="nx-row-title">{created.name}</span>
                <span className="nx-row-sub">Just created</span>
              </span>
              <Icon name="check" className="nx-row-mark" />
            </button>
          )}
          {matches.map((match) => (
            <button
              key={match.exerciseId}
              type="button"
              className="nx-row"
              data-tappable="true"
              disabled={decide.isPending}
              data-testid={`import-match-${match.exerciseId}`}
              onClick={() => {
                choose(match.exerciseId);
              }}
            >
              <span className="nx-row-icon">
                <Icon name="dumbbell" />
              </span>
              <span className="nx-row-main">
                <span className="nx-row-title">{match.name}</span>
                <span className="nx-row-sub tabular-nums">
                  Matched on {match.rung} · {Math.round(match.score * 100)}%
                </span>
              </span>
              <Icon name="check" className="nx-row-mark" />
            </button>
          ))}
        </div>
      )}

      {decide.isError && !isImportNotFound(decide.error) ? (
        <p className="nx-field-error" role="alert">
          {errorCopy(decide.error, "Could not save that mapping.")}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="tinted"
          size="sm"
          icon="magnifier"
          disabled={decide.isPending}
          data-testid={`import-search-${pending.slug}`}
          onClick={() => {
            openExercisePicker((exercise) => {
              choose(exercise.id);
            });
          }}
        >
          Search the library
        </Button>
        {/*
          The custom-exercise form, unchanged. A name nothing resembles is
          usually a real movement the library has never heard of, and creating
          it here with a second form would be a second way for an exercise a
          person authored to come into being. The link names this run and this
          name, so the form's way out leads back here.
        */}
        <Link
          href={customExerciseHref({ runId, sourceName: pending.sourceName })}
          className="nx-btn"
          data-variant="ghost"
          data-size="sm"
          data-testid={`import-create-${pending.slug}`}
        >
          Create new
        </Link>
      </div>
    </div>
  );
}

/**
 * One assisted exercise's weight, and how to read it.
 *
 * An assisted exercise records the assistance a band or machine gave, and
 * Strong's sign for that number is not known, so the person says whether the
 * number is the assistance or is left out. Its own component for the reason `MappingRow` is:
 * its pending and error state belong to that name.
 */
function AssistedWeightRow({
  runId,
  question,
}: {
  runId: string;
  question: AssistedWeightQuestion;
}) {
  const queryClient = useQueryClient();
  // Set the moment an answer is sent, not on the next render.
  const answering = useRef(false);

  const decide = useMutation({
    mutationKey: mappingKey(runId),
    mutationFn: (answer: AssistedWeightAnswer) =>
      postWorkoutImportAssistedWeight(runId, {
        sourceName: question.sourceName,
        answer,
      }),
    ...answerCallbacks(queryClient, runId),
  });

  function choose(answer: AssistedWeightAnswer): void {
    if (answering.current) return;
    answering.current = true;
    decide.mutate(answer, {
      onSettled: () => {
        answering.current = false;
      },
    });
  }

  const titleId = useId();
  const { kg, unit } = question.sampleWeight;
  const sample = `${String(fromKilograms(kg, unit))} ${unit}`;

  return (
    <div className="nx-imp-name" data-testid={`import-assisted-${question.slug}`}>
      <h3 id={titleId}>{question.sourceName}</h3>
      <p>
        Matched to {question.exerciseName}, which records the assistance a band or
        machine gave and not a weight lifted.
      </p>
      <p className="tabular-nums">
        {countLabel(question.rows, "set")} {question.rows === 1 ? "lists" : "list"} a
        weight, such as {sample}.
      </p>

      {/* The two buttons answer for this exercise: a group named by its title,
          so a screen reader hears which one when several are waiting. */}
      <div className="nx-box" role="group" aria-labelledby={titleId}>
        <button
          type="button"
          className="nx-row"
          data-tappable="true"
          disabled={decide.isPending}
          data-testid={`import-assisted-help-${question.slug}`}
          onClick={() => {
            choose("help");
          }}
        >
          <span className="nx-row-main">
            <span className="nx-row-title">The number is the assistance</span>
            <span className="nx-row-sub">
              Saved as assistance on each set, with no weight lifted.
            </span>
          </span>
          <Icon name="check" className="nx-row-mark" />
        </button>
        <button
          type="button"
          className="nx-row"
          data-tappable="true"
          disabled={decide.isPending}
          data-testid={`import-assisted-omit-${question.slug}`}
          onClick={() => {
            choose("omit");
          }}
        >
          <span className="nx-row-main">
            <span className="nx-row-title">Leave the weight out</span>
            <span className="nx-row-sub">
              The reps are imported, and no weight or assistance is saved.
            </span>
          </span>
          <Icon name="check" className="nx-row-mark" />
        </button>
      </div>

      {decide.isError && !isImportNotFound(decide.error) ? (
        <p className="nx-field-error" role="alert">
          {errorCopy(decide.error, "Could not save that answer.")}
        </p>
      ) : null}
    </div>
  );
}

function Summary({ run }: { run: WorkoutImportRun }) {
  return (
    <Section title="What the import read" testId="import-summary">
      <p className="nx-box-text tabular-nums" data-testid="import-counts">
        {countLabel(run.counts.rowsSeen, "row")} read · {String(run.counts.imported)}{" "}
        imported · {String(run.counts.pending)} waiting for an answer ·{" "}
        {String(run.counts.skipped)} already imported · {String(run.counts.failed)}{" "}
        reported
      </p>

      {run.sessions.length === 0 ? (
        <p className="nx-box-text" data-testid="import-no-sessions">
          No workouts have been written yet.
        </p>
      ) : (
        // The container's id must not begin with the rows' own prefix: a test
        // counting written workouts by that prefix would count the box holding
        // them as one of them.
        <div data-testid="import-written">
          {run.sessions.map((session) => (
            <Link
              key={session.id}
              href={`/history/${session.id}`}
              className="nx-row"
              data-tappable="true"
              data-testid={`import-session-${session.id}`}
            >
              <span className="nx-row-icon">
                <Icon name="dumbbell" />
              </span>
              <span className="nx-row-main">
                <span className="nx-row-title">
                  {session.title ?? "Imported workout"}
                </span>
                <span className="nx-row-sub tabular-nums">
                  {session.startedAt.slice(0, 10)} ·{" "}
                  {countLabel(session.setCount, "set")}
                </span>
              </span>
              <ImportedChip sessionId={session.id} />
              <Icon name="chevronRight" />
            </Link>
          ))}
        </div>
      )}

      {run.problems.length === 0 ? null : (
        <div data-testid="import-problems">
          <p className="nx-box-text">
            These rows produced no set. Nothing was dropped: each one is kept with the
            reason.
          </p>
          {run.problems.map((problem) => (
            <p
              key={problem.row}
              className="nx-box-text"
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

/** The list's first entry, which every "not here" and "back" leads to. */
function BackToList({ testId }: { testId: string }) {
  return (
    <InPlaceLink
      href={IMPORT_SCREEN_PATH}
      className="nx-btn"
      variant="tinted"
      size="sm"
      testId={testId}
    >
      All imports
    </InPlaceLink>
  );
}

/**
 * A run this reader cannot see: another person's, discarded, or an address
 * that names no run. One state for all of them, naming nothing about the run,
 * so the screen never confirms that an id exists.
 */
function MissingRun() {
  return (
    <Section title="That import is not here" testId="import-run-missing">
      <p className="nx-box-text">It may have been discarded, or the link is wrong.</p>
      <div className="nx-box-acts">
        <BackToList testId="import-run-missing-back" />
      </div>
    </Section>
  );
}

function runSubtitle(run: WorkoutImportRunSummary): string {
  const waiting =
    run.counts.pending === 0
      ? "nothing waiting"
      : `${String(run.counts.pending)} waiting for an answer`;
  return `${run.startedAt.slice(0, 10)} · ${countLabel(run.workouts, "workout")} · ${waiting}`;
}

/**
 * One filter's runs, a page at a time.
 *
 * "Show more" passes the last page's cursor back. When the server refuses it —
 * cursors die when its secret rotates — the list starts again from page one
 * rather than showing an error about a page the person never saw.
 */
function RunList({
  filter,
  title,
  testId,
}: {
  filter: WorkoutImportFilter;
  title: string;
  testId: string;
}) {
  const queryClient = useQueryClient();

  const list = useInfiniteQuery({
    queryKey: importKeys.list(filter),
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await listWorkoutImportRuns(filter, pageParam, signal);
      } catch (error) {
        if (
          pageParam !== null &&
          error instanceof WorkoutImportError &&
          error.status === 400
        ) {
          throw new ExpiredCursorError();
        }
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    retry: retryTransient,
  });

  const expired = list.error instanceof ExpiredCursorError;

  useEffect(() => {
    if (!expired) return;
    void queryClient.resetQueries({ queryKey: importKeys.list(filter), exact: true });
  }, [expired, filter, queryClient]);

  const runs = list.data?.pages.flatMap((page) => page.runs) ?? [];

  // Nothing waiting is not news; the recent list says whether there is
  // anything at all.
  if (filter === "pending" && runs.length === 0) return null;

  return (
    <Section title={title} testId={testId}>
      {list.isPending ? (
        <p className="nx-box-text" role="status">
          Loading…
        </p>
      ) : null}

      {list.isError && !expired ? (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="import-list-error"
        >
          {errorCopy(list.error, "Could not load your imports.")}
        </p>
      ) : null}

      {list.isSuccess && runs.length === 0 ? (
        <p className="nx-box-text" data-testid="import-no-runs">
          No imports yet.
        </p>
      ) : null}

      {runs.length === 0 ? null : (
        <div>
          {runs.map((run) => (
            <InPlaceLink
              key={run.id}
              href={importRunHref(run.id)}
              className="nx-row"
              testId={`import-${filter}-run-${run.id}`}
            >
              <span className="nx-row-icon">
                <Icon name="upload" />
              </span>
              <span className="nx-row-main">
                <span className="nx-row-title">{run.fileName ?? "Imported file"}</span>
                <span className="nx-row-sub tabular-nums">{runSubtitle(run)}</span>
              </span>
              <Icon name="chevronRight" />
            </InPlaceLink>
          ))}
        </div>
      )}

      {list.hasNextPage ? (
        <div className="nx-box-acts">
          <Button
            variant="tinted"
            size="sm"
            className="w-full"
            disabled={list.isFetchingNextPage}
            data-testid={`${testId}-more`}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {list.isFetchingNextPage ? "Loading…" : "Show more"}
          </Button>
        </div>
      ) : null}
    </Section>
  );
}

/**
 * What a run's discard changed, dropped from this device's caches.
 *
 * The run's sessions are ordinary history, so their going reaches past this
 * screen: the stats count them, a record they held has gone back to the best
 * that is left, and a workout's "last time" may have named one. History is
 * server-rendered, so it is the router's cache that is refreshed rather than a
 * query. The offline queue is not touched: what this device has not sent yet is
 * not the server's history, and a discard is no reason to drop it.
 *
 * The address is replaced, not pushed, and only while it still names this run:
 * back must not lead to a run that is gone, and a confirmation that outlived a
 * move to another run must not take that run's address with it.
 */
function forgetDiscardedRun(
  queryClient: QueryClient,
  refresh: () => void,
  runId: string,
): void {
  const selection = readImportRunSelection(
    new URLSearchParams(window.location.search).getAll("run"),
  );
  if (selection.kind === "run" && selection.runId === runId) {
    window.history.replaceState(null, "", IMPORT_SCREEN_PATH);
  }
  // A read that started before the delete would put the run back.
  void queryClient.cancelQueries({ queryKey: importKeys.run(runId) });
  queryClient.setQueryData(importKeys.run(runId), null);
  void queryClient.invalidateQueries({ queryKey: importKeys.lists() });
  // Every stats answer can hold the run's sets, the records above all.
  void queryClient.invalidateQueries({ queryKey: statsKeys.all });
  void queryClient.invalidateQueries({ queryKey: workoutKeys.snapshots() });
  refresh();
}

const UNREACHABLE_COPY =
  "Could not reach CycleFit. Check your connection and try again.";

const OFFLINE_DISCARD_COPY =
  "Discarding an import needs a connection. Reconnect and try again.";

const UNANSWERED_COPY = "Could not reach CycleFit. Try again in a moment.";

const REFUSED_COPY = "Could not discard that import. Try again in a moment.";

const CHANGED_COPY =
  "This import changed since you opened it. Check the numbers and confirm again.";

/**
 * Why a discard did not go through, in words that say what to do next.
 *
 * The server's own message is shown as it is, except when the reason is
 * `"changed"`: that copy is this screen's own regardless of the server's
 * wording, the way `errorCopy` overrides "too_large" — a bare proxy 409 has no
 * reason at all, so it is never mistaken for this one. A request that never
 * got an answer is not given the browser's "Failed to fetch", and a proxy's
 * error page is not given a bare status: the client leaves
 * `Request failed (<status>)` exactly when the body carried no message of the
 * server's.
 */
function discardErrorCopy(error: unknown): string {
  if (error instanceof TypeError) {
    return onlineManager.isOnline() && navigator.onLine
      ? UNREACHABLE_COPY
      : OFFLINE_DISCARD_COPY;
  }
  if (error instanceof WorkoutImportError && error.reason === "changed") {
    return CHANGED_COPY;
  }
  if (
    error instanceof WorkoutImportError &&
    error.reason === null &&
    error.message === `Request failed (${String(error.status)})`
  ) {
    return error.status >= 500 ? UNANSWERED_COPY : REFUSED_COPY;
  }
  return errorCopy(error, "Could not discard that import.");
}

/**
 * "Discard this import?", with what it would delete.
 *
 * The counts are the workouts and sets the run has written — what the delete
 * removes — and never the file's rows: a row waiting for an answer or reported
 * with a reason is not in the history to lose. They are read from the run's
 * cache entry, so an answer saved while this is open updates them, and the
 * discard waits while one is still being saved or the run is being read again.
 *
 * The sheet renders outside the screen's tree and outlives a move to another
 * run, so it holds its own read of the run and its own mutation. It is locked
 * while the delete is in flight, so the outcome always has somewhere to show.
 * The delete is never held back for a connection: a request paused offline
 * would keep the sheet locked and then delete on reconnect, unasked. It is
 * sent, fails at once, and the refusal says what to do.
 */
function DiscardConfirm({
  runId,
  close,
  lock,
}: {
  runId: string;
  close: () => void;
  lock: (locked: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const countsId = useId();
  const warningId = useId();
  const confirmId = useId();
  // Set the moment the delete is sent, as the mapping buttons do: two presses
  // inside one frame would otherwise both find the button enabled.
  const sending = useRef(false);

  const query = useQuery(runQuery(runId));
  const answering = useIsMutating({ mutationKey: mappingKey(runId) }) > 0;

  // Read early so the mutation always sends the pair the sheet is showing at
  // the moment it is pressed, whichever render that turns out to be: zero
  // while the run is not yet known, which is unreachable — the confirm button
  // below only exists once `run` is not null or undefined.
  const run = query.data;
  const workouts = run == null ? 0 : run.sessions.length;
  const sets =
    run == null
      ? 0
      : run.sessions.reduce((total, session) => total + session.setCount, 0);

  const discard = useMutation({
    mutationFn: () => deleteWorkoutImportRun(runId, { workouts, sets }),
    networkMode: "always",
    onSuccess: () => {
      close();
      forgetDiscardedRun(queryClient, () => router.refresh(), runId);
    },
    onError: (error) => {
      // Discarded elsewhere first: gone either way, so the screen says so
      // rather than offering to delete it again.
      if (isImportNotFound(error)) {
        close();
        forgetDiscardedRun(queryClient, () => router.refresh(), runId);
        return;
      }
      // Another tab wrote or discarded since this sheet read the run: the
      // counts it showed are stale. Read it again rather than let a second
      // press repeat the same mismatch.
      if (error instanceof WorkoutImportError && error.reason === "changed") {
        void queryClient.invalidateQueries({ queryKey: importKeys.run(runId) });
      }
    },
    onSettled: () => {
      sending.current = false;
      lock(false);
    },
  });

  function confirm(): void {
    if (sending.current) return;
    sending.current = true;
    lock(true);
    discard.mutate();
  }

  const refused = discard.isError && !isImportNotFound(discard.error);

  // The button pressed was disabled while the delete was out, which drops
  // focus to the page; after a refusal it goes back to the way to try again.
  useEffect(() => {
    if (refused) document.getElementById(confirmId)?.focus();
  }, [refused, confirmId]);

  if (run === null || run === undefined) {
    return (
      <div className="grid gap-4" data-testid="import-discard-confirm">
        <div>
          <h3>That import is not here</h3>
          <p className="text-[length:var(--nx-fs-secondary)] leading-normal text-nx-muted">
            {run === null
              ? "It may have been discarded already."
              : errorCopy(query.error, "Could not read that import.")}
          </p>
        </div>
        <Button
          variant="ghost"
          className="w-full"
          data-testid="import-discard-cancel"
          onClick={close}
        >
          Close
        </Button>
      </div>
    );
  }

  const busy = discard.isPending;
  const waiting = answering || query.isFetching;

  return (
    <div className="grid gap-4" data-testid="import-discard-confirm">
      <div>
        <h3>Discard this import?</h3>
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted [overflow-wrap:anywhere]"
          data-testid="import-discard-file"
        >
          {run.fileName ?? "Imported file"}
        </p>
      </div>
      <div className="grid gap-2">
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-normal"
          id={countsId}
          data-testid="import-discard-counts"
        >
          {workouts === 0
            ? "No workouts have been written from it yet."
            : `${countLabel(workouts, "workout")} and ${countLabel(sets, "set")} will be deleted from your history.`}
        </p>
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted"
          id={warningId}
        >
          {workouts === 0
            ? "This cannot be undone. Remembered exercise mappings remain."
            : "This cannot be undone. Records they set go back to your next best. Remembered exercise mappings remain."}
        </p>
      </div>

      {answering ? (
        <p className="nx-form-note" role="status" data-testid="import-discard-waiting">
          An answer is still being saved. Discard once it has finished.
        </p>
      ) : query.isFetching ? (
        <p className="nx-form-note" role="status" data-testid="import-discard-waiting">
          Checking this import…
        </p>
      ) : null}

      {refused ? (
        <p className="nx-field-error" role="alert" data-testid="import-discard-error">
          {discardErrorCopy(discard.error)}
        </p>
      ) : null}

      {/*
        Focus lands on the way out, not on the delete above it: a key held
        down on the button that opened this must not fall through onto it.
      */}
      <div className="grid gap-2">
        <Button
          variant="danger"
          icon="trash"
          className="w-full"
          id={confirmId}
          disabled={busy || waiting}
          aria-describedby={`${countsId} ${warningId}`}
          data-testid="import-discard-confirmed"
          onClick={confirm}
        >
          {busy ? "Discarding…" : "Discard import"}
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          disabled={busy}
          aria-describedby={`${countsId} ${warningId}`}
          data-autofocus
          data-testid="import-discard-cancel"
          onClick={close}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** One run: what it read, the names still waiting, and discarding it. */
function RunView({
  runId,
  initialRun,
  createdExercise,
}: {
  runId: string;
  initialRun: InitialImportRun | null;
  createdExercise: CreatedExerciseOffer | null;
}) {
  // Only the answer loaded for THIS id: after moving to another run in place,
  // the server's answer describes the run the page was opened on.
  const served = initialRun?.runId === runId ? initialRun : null;

  const query = useQuery({
    ...runQuery(runId),
    initialData: served === null ? undefined : served.run,
    // Dated when the server read it, so a copy older than the cache would keep
    // is shown while it is read again, never as if it were new.
    initialDataUpdatedAt: () => served?.loadedAt,
  });

  const confirming = useRef<SheetHandle | null>(null);

  // The run is taken now, from this view, and handed to the confirmation as a
  // value: whatever the address says by the time it is pressed, it deletes
  // the run it named when it opened.
  function askToDiscard(): void {
    const open = confirming.current;
    if (open !== null && getUiState().sheets.some((sheet) => sheet.id === open.id)) {
      return;
    }
    const target = runId;
    const handle = openSheet(
      (close) => (
        <DiscardConfirm
          runId={target}
          close={close}
          lock={(locked) => {
            handle.lock(locked);
          }}
        />
      ),
      { kind: "center" },
    );
    confirming.current = handle;
  }

  const run = query.data;

  if (run === null) return <MissingRun />;

  if (run === undefined) {
    return query.isError ? (
      <Section title="Could not open this import">
        <p className="nx-box-text" data-tone="error" role="alert">
          {errorCopy(query.error, "Could not read that import.")}
        </p>
        <div className="nx-box-acts">
          <BackToList testId="import-run-error-back" />
        </div>
      </Section>
    ) : (
      <p className="nx-note" role="status" data-testid="import-run-loading">
        Loading the import…
      </p>
    );
  }

  const created = createdExercise?.runId === run.id ? createdExercise : null;

  return (
    <>
      <div className="flex">
        <InPlaceLink
          href={IMPORT_SCREEN_PATH}
          className="nx-btn"
          variant="ghost"
          size="sm"
          testId="import-all-runs"
        >
          <Icon name="chevronLeft" />
          <span>All imports</span>
        </InPlaceLink>
      </div>

      {query.isError ? (
        <p className="nx-note" data-tone="error" role="alert">
          {errorCopy(query.error, "Could not read that import.")}
        </p>
      ) : null}

      <Summary run={run} />

      {run.pendingNames.length === 0 && run.pendingAssisted.length === 0 ? (
        <p className="nx-boxnote" data-testid="import-nothing-pending">
          Every exercise in that file is in your library.
        </p>
      ) : null}

      {run.pendingNames.length === 0 ? null : (
        <Section title="Which exercise is this?" testId="import-pending">
          <p className="nx-box-text">
            These names are not in your library yet. Answering one writes every workout
            that was waiting on it, and the answer is remembered for the next export.
          </p>
          {run.pendingNames.map((pending) => (
            <MappingRow
              key={pending.slug}
              runId={run.id}
              pending={pending}
              created={created?.sourceName === pending.sourceName ? created : null}
            />
          ))}
        </Section>
      )}

      {run.pendingAssisted.length === 0 ? null : (
        <Section title="How is the weight read?" testId="import-pending-assisted">
          <p className="nx-box-text">
            These exercises record assistance, not a weight lifted. Say how to read the
            weight the file lists for each. Answering writes every workout that was
            waiting on it, and the answer applies to this import only.
          </p>
          {run.pendingAssisted.map((question) => (
            <AssistedWeightRow key={question.slug} runId={run.id} question={question} />
          ))}
        </Section>
      )}

      <Button
        variant="ghost"
        icon="trash"
        className="w-full"
        data-testid="import-discard"
        onClick={askToDiscard}
      >
        Discard this import
      </Button>
    </>
  );
}

export function ImportScreen({
  unitSystem,
  initialRun,
  createdExercise,
}: {
  unitSystem: "imperial" | "metric";
  initialRun: InitialImportRun | null;
  createdExercise: CreatedExerciseOffer | null;
}) {
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const selection = readImportRunSelection(searchParams.getAll("run"));
  const selectedRunId = selection.kind === "run" ? selection.runId : null;
  const runParam = searchParams.get("run");
  const [file, setFile] = useState<File | null>(null);
  const [unit, setUnit] = useState<WorkoutImportUnit>(entryUnitFor(unitSystem));

  const upload = useMutation({
    mutationFn: (chosen: File) => postWorkoutImport({ file: chosen, unit }),
    onSuccess: (run) => {
      setFile(null);
      // Primed before the address changes, so the run's screen opens on the
      // answer the upload already gave rather than asking for it again.
      queryClient.setQueryData(importKeys.run(run.id), run);
      void queryClient.invalidateQueries({ queryKey: importKeys.lists() });
      window.history.pushState(null, "", importRunHref(run.id));
    },
  });

  // Offered only while the address still says the form just made it: the
  // same run opened again from the list is not coming back from the form.
  const offer =
    createdExercise !== null &&
    readImportExerciseId(searchParams.getAll("created")) === createdExercise.exerciseId
      ? createdExercise
      : null;

  // One run, one address: an upper-case id opens the run already, and the bar
  // is rewritten to the lower-case form every link and cache entry uses.
  useEffect(() => {
    if (selectedRunId === null || runParam === selectedRunId) return;
    const canonical = new URLSearchParams(searchParams);
    canonical.set("run", selectedRunId);
    window.history.replaceState(
      null,
      "",
      `${IMPORT_SCREEN_PATH}?${canonical.toString()}`,
    );
  }, [runParam, searchParams, selectedRunId]);

  const view = useRef<HTMLDivElement>(null);
  const viewKey = selectedRunId ?? selection.kind;
  const shownView = useRef(viewKey);
  const focusOwed = useRef(false);

  // A move in place, never the first load: the heading of the view now
  // showing takes focus. A run still being read has no heading yet, so the
  // focus waits for the one it renders — unless the person has gone on to
  // something else on the page meanwhile, which it does not take back from.
  useEffect(() => {
    if (shownView.current !== viewKey) {
      shownView.current = viewKey;
      focusOwed.current = true;
    }
    const root = view.current;
    if (!focusOwed.current || root === null) return;
    const focusedAtMove = document.activeElement;

    function focusHeading(within: HTMLElement): boolean {
      const heading = within.querySelector("h2");
      if (heading === null) return false;
      focusOwed.current = false;
      const focused = document.activeElement;
      if (focused === null || focused === document.body || focused === focusedAtMove) {
        heading.tabIndex = -1;
        heading.focus();
      }
      return true;
    }

    if (focusHeading(root)) return;
    const observer = new MutationObserver(() => {
      if (focusHeading(root)) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [viewKey]);

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        <Link
          href="/stats?tab=history"
          className="nx-iconbtn"
          aria-label="Back to history"
          data-testid="import-back-link"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>Import a workout history</h1>
          <p className="nx-pagehdr-sub">
            A CSV export from Strong. Every row is imported, waiting for a name or
            reported. None is dropped.
          </p>
        </div>
      </header>

      <div className="grid gap-4">
        <Section title="The file">
          <div className="nx-box-body">
            <input
              type="file"
              className="nx-file"
              accept="text/csv,.csv"
              aria-label="The CSV export to import"
              data-testid="import-file"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
              }}
            />

            <div className="nx-field" data-testid="import-unit">
              <p className="nx-form-note">
                Which unit the file&rsquo;s weights are in. An export that states its
                own unit overrules this.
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

            <FieldError
              message={
                upload.isError
                  ? errorCopy(upload.error, "Could not import that file.")
                  : undefined
              }
              testId="import-error"
            />

            <Button
              variant="primary"
              icon="upload"
              className="w-full"
              disabled={file === null || upload.isPending}
              data-testid="import-submit"
              onClick={() => {
                if (file === null) return;
                upload.mutate(file);
              }}
            >
              {upload.isPending ? "Importing…" : "Import"}
            </Button>
          </div>
        </Section>

        <div ref={view} className="grid gap-4">
          {selection.kind === "none" ? (
            <>
              <RunList
                filter="pending"
                title="Waiting for an answer"
                testId="import-pending-runs"
              />
              <RunList
                filter="recent"
                title="Recent imports"
                testId="import-recent-runs"
              />
            </>
          ) : selection.kind === "unreadable" ? (
            <MissingRun />
          ) : (
            <RunView
              key={selection.runId}
              runId={selection.runId}
              initialRun={initialRun}
              createdExercise={offer}
            />
          )}
        </div>
      </div>
    </main>
  );
}
