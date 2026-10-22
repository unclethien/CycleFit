"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button, Row, SearchField } from "@/components/nx";
import { useExerciseNameSearch } from "@/features/cycles/exercise-picker";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  NO_DEVICE_STORAGE_MESSAGE,
  openStartedWorkout,
} from "@/features/today/use-start-today";
import { openSheet } from "@/features/ui/sheet-store";
import { startFreestyleWorkout } from "@/features/workouts/start-workout";
import { useCachedSnapshot } from "@/features/workouts/use-workout-snapshot";
import { readSnapshot } from "@/lib/offline/db";
import { workoutKeys } from "@/lib/query/keys";
import { MAX_EXERCISE_LOGS_PER_SESSION } from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * "Log a workout": a workout the user assembles instead of one the plan holds.
 *
 * The exercises come from a short list the snapshot keeps on the phone
 * (favourites, then the ones trained most recently), so the whole thing works
 * from a cold launch in airplane mode. Online, a search over the library adds
 * any other exercise. The start is the same durable-first queue write as a
 * planned one (`startFreestyleWorkout`), and the logger takes over from there.
 */

/** One exercise the user can pick, from the phone's list or from a search. */
type Candidate = {
  id: string;
  name: string;
  slug?: string | undefined;
  modality: string;
  laterality: string | null;
  assisted: boolean;
};

const START_FAILED_MESSAGE =
  "This device could not start the workout. Nothing was recorded.";

/** The snapshot's list in server order, without rows that are gone or retired. */
function savedExercises(snapshot: WorkoutSnapshotPayload | null): Candidate[] {
  if (snapshot === null) return [];
  const names = new Map(snapshot.exerciseNames.map((row) => [row.id, row]));

  return (snapshot.preferences.freestyleExerciseIds ?? []).flatMap((id) => {
    const row = names.get(id);
    if (row === undefined || row.retired === true) return [];
    return [
      {
        id: row.id,
        name: row.name,
        slug: row.slug,
        modality: row.modality,
        laterality: row.laterality ?? null,
        assisted: row.assisted === true,
      },
    ];
  });
}

/**
 * Whether the workout can start a plan today or tomorrow: a cycle that is live
 * or waiting. A workout logged today closes today for a new plan, so the sheet
 * says so only for someone who has a plan that a reset could touch.
 */
function mayCountAsTrainingToday(snapshot: WorkoutSnapshotPayload | null): boolean {
  return (
    snapshot !== null &&
    (snapshot.todayPlan !== null ||
      (snapshot.preferences.upcomingCycleStartsOn ?? null) !== null)
  );
}

/**
 * Tells the screens that read the saved copy that the start added names to it.
 * The start adds the picks the snapshot did not name, so a card drawn before the
 * server has seen the workout has a name, a laterality and an assisted flag.
 */
async function showNamesOnDisk(
  db: NonNullable<ReturnType<typeof useSyncEngine>["db"]>,
  queryClient: ReturnType<typeof useQueryClient>,
  owner: string | null,
): Promise<void> {
  if (owner === null) return;
  const saved = await readSnapshot(db);
  // Only a live copy that exists is replaced: creating one here would let the
  // logger skip its wait for the server's own answer.
  if (saved !== null) {
    queryClient.setQueryData<WorkoutSnapshotPayload>(
      workoutKeys.liveSnapshot(owner),
      (current) => (current === undefined ? undefined : saved),
    );
  }
  await queryClient.invalidateQueries({ queryKey: workoutKeys.cachedSnapshot(owner) });
}

/**
 * The button that opens the picker, and the start that follows it.
 *
 * Rendered by the cards that have nothing to start (`offersFreestyle`). The
 * start lives here rather than in the sheet so its failure has somewhere to
 * show after the sheet has closed, and so one in-flight start refuses a second.
 */
export function FreestyleStart() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { engine, db, queueOwnerId } = useSyncEngine();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref as well as state: a second tap lands before the next render.
  const inFlight = useRef(false);

  async function begin(picks: readonly Candidate[]): Promise<void> {
    if (inFlight.current) return;
    setError(null);
    if (db === null) {
      setError(NO_DEVICE_STORAGE_MESSAGE);
      return;
    }

    inFlight.current = true;
    setStarting(true);
    try {
      await startFreestyleWorkout(db, picks);
    } catch {
      inFlight.current = false;
      setStarting(false);
      setError(START_FAILED_MESSAGE);
      return;
    }

    // The workout is on disk. Telling the readers of the saved copy is a
    // courtesy that must not turn a started workout into a reported failure.
    await showNamesOnDisk(db, queryClient, queueOwnerId).catch(() => undefined);

    await openStartedWorkout(engine, router);
  }

  function open(): void {
    openSheet((close) => (
      <FreestyleSheet close={close} onBegin={(picks) => void begin(picks)} />
    ));
  }

  return (
    <>
      <Button
        icon="plus"
        disabled={starting}
        data-testid="freestyle-start"
        onClick={open}
      >
        {starting ? "Starting…" : "Log a workout"}
      </Button>
      {error === null ? null : (
        <p className="nx-field-error" role="alert" data-testid="freestyle-error">
          {error}
        </p>
      )}
    </>
  );
}

function FreestyleSheet({
  close,
  onBegin,
}: {
  close: () => void;
  onBegin: (picks: readonly Candidate[]) => void;
}) {
  const { state } = useSyncEngine();
  // Read here rather than at open: Today draws its saved copy at once, so a tap
  // made before the refresh lands would otherwise keep a stale list, and the
  // trained-day note, for as long as the sheet is open.
  const cached = useCachedSnapshot();
  const saved = savedExercises(cached);
  const trainedNote = mayCountAsTrainingToday(cached);
  const [query, setQuery] = useState("");
  // In the order they were tapped, which is the order of the workout.
  const [picked, setPicked] = useState<readonly Candidate[]>([]);

  const reachable = state.reachable !== false;
  // No retries: a request that cannot get through is the answer, and waiting
  // out the usual backoff would leave the list blank for seconds before the
  // phone's own list takes over.
  const { trimmed, typedEnough, results } = useExerciseNameSearch(query, reachable, {
    retry: false,
  });

  // Whether the last answer was a failure, held across the next request so the
  // note below does not blink off while each keystroke is being asked.
  const [searchFailing, setSearchFailing] = useState(false);
  if (results.isError && !searchFailing) setSearchFailing(true);
  if (results.isSuccess && searchFailing) setSearchFailing(false);

  // A search that cannot be asked, or that failed, falls back to the phone's
  // own list rather than to nothing. A paused query is the browser saying it is
  // offline before the engine has noticed, and nothing is going to answer it.
  const offline = !reachable || results.fetchStatus === "paused";
  const savedOnly =
    typedEnough && (offline || results.isError || (searchFailing && results.isPending));
  const searching = typedEnough && !savedOnly && results.isPending;
  const shown: readonly Candidate[] = !typedEnough
    ? saved
    : savedOnly
      ? saved.filter((row) => row.name.toLowerCase().includes(trimmed.toLowerCase()))
      : searching
        ? []
        : (results.data?.rows ?? []).map((row) => ({
            id: row.id,
            name: row.name,
            slug: row.slug,
            modality: row.modality,
            laterality: row.laterality ?? null,
            assisted: row.assisted === true,
          }));

  const atCap = picked.length >= MAX_EXERCISE_LOGS_PER_SESSION;
  const isPicked = (id: string): boolean => picked.some((row) => row.id === id);

  function toggle(row: Candidate): void {
    setPicked((current) =>
      current.some((entry) => entry.id === row.id)
        ? current.filter((entry) => entry.id !== row.id)
        : current.length >= MAX_EXERCISE_LOGS_PER_SESSION
          ? current
          : [...current, row],
    );
  }

  function begin(): void {
    if (picked.length === 0) return;
    close();
    onBegin(picked);
  }

  const heading = !typedEnough
    ? "Your exercises"
    : savedOnly
      ? "On this phone"
      : "Results";
  const searchDone = typedEnough && (savedOnly || results.isSuccess);

  return (
    <div className="grid gap-3" data-testid="freestyle-picker">
      <h3>Log a workout</h3>

      <SearchField
        placeholder="Search exercises"
        aria-label="Search exercises"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onClear={() => setQuery("")}
        data-testid="freestyle-search"
      />

      {savedOnly ? (
        <p className="nx-picker-note" data-testid="freestyle-offline-note">
          {offline
            ? "You’re offline. Only exercises saved on this phone are shown."
            : "Search isn’t working right now. Only exercises saved on this phone are shown."}
        </p>
      ) : null}

      {!typedEnough && saved.length === 0 ? (
        <p className="nx-picker-note" data-testid="freestyle-empty">
          No exercises saved on this phone yet. Favourite some in the Library, or log
          one online, and they’ll be here offline.
        </p>
      ) : null}

      {searching ? (
        <p
          className="nx-picker-note"
          aria-live="polite"
          data-testid="freestyle-searching"
        >
          Searching…
        </p>
      ) : null}

      {searchDone && shown.length === 0 ? (
        <p className="nx-picker-note" data-testid="freestyle-no-match">
          Nothing matches “{trimmed}”.
        </p>
      ) : null}

      {shown.length > 0 ? (
        <div className="nx-box">
          <h4 className="nx-box-head">{heading}</h4>
          {shown.map((row) => {
            const on = isPicked(row.id);
            return (
              <Row
                key={row.id}
                title={row.name}
                subtitle={row.modality}
                pressed={on}
                accessory={on ? "check" : "none"}
                value={on ? null : <Icon name="plus" />}
                disabled={atCap && !on}
                onClick={() => toggle(row)}
                testId={`freestyle-pick-${row.id}`}
              />
            );
          })}
        </div>
      ) : null}

      {picked.length > 0 ? (
        <div className="nx-box" data-testid="freestyle-picked">
          <h4 className="nx-box-head">Picked</h4>
          {picked.map((row) => (
            <Row
              key={row.id}
              title={row.name}
              subtitle={row.modality}
              value={<Icon name="minus" />}
              aria-label={`Remove ${row.name}`}
              onClick={() => toggle(row)}
              testId={`freestyle-picked-${row.id}`}
            />
          ))}
        </div>
      ) : null}

      {atCap ? (
        <p className="nx-picker-note" data-testid="freestyle-cap">
          A workout holds up to {MAX_EXERCISE_LOGS_PER_SESSION} exercises.
        </p>
      ) : null}

      {trainedNote ? (
        <p className="nx-picker-note" data-testid="freestyle-trained-note">
          This counts as training today. A new plan may then have to start tomorrow.
        </p>
      ) : null}

      <p className="nx-picker-note" role="status" data-testid="freestyle-count">
        {picked.length === 0
          ? "Pick the exercises you will do."
          : `${String(picked.length)} ${picked.length === 1 ? "exercise" : "exercises"} picked`}
      </p>

      <Button
        variant="primary"
        className="w-full"
        disabled={picked.length === 0}
        data-testid="freestyle-begin"
        onClick={begin}
      >
        Start workout
      </Button>
      <Button
        variant="ghost"
        className="w-full"
        data-testid="freestyle-cancel"
        onClick={close}
      >
        Cancel
      </Button>
    </div>
  );
}
