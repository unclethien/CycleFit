"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { startWorkout } from "@/features/workouts/start-workout";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * Said when this browser has no database to put a workout in. The cause is the
 * browser's storage, not the connection: a started workout is saved here first
 * and sent later, so being offline never stops one.
 */
export const NO_DEVICE_STORAGE_MESSAGE =
  "This browser cannot save workouts on this device. Try another browser.";

/**
 * The one way a planned day is started, for every screen that offers it.
 *
 * Today's card and the logger's Start tab draw the day differently but begin it
 * through this, so the guards (one start at a time, no start without the
 * device's database) and the order after it (durable first, then the engine,
 * then the logger) cannot drift apart between them.
 */
export function useStartToday(
  plan: SnapshotTodayPlanPayload,
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"],
): { start: () => Promise<void>; starting: boolean; error: string | null } {
  const router = useRouter();
  const { engine, db } = useSyncEngine();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(): Promise<void> {
    if (starting) return;
    setError(null);
    if (db === null) {
      setError(NO_DEVICE_STORAGE_MESSAGE);
      return;
    }

    setStarting(true);
    try {
      await startWorkout(db, plan, { exerciseNames });
    } catch {
      setError("This device could not start the workout. Nothing was recorded.");
      setStarting(false);
      return;
    }

    // The session is on disk; let the engine see it before anything reads its
    // state, and let the drain carry it without waiting for it here.
    await engine?.refreshState();
    void engine?.triggerDrain();
    router.push("/workout");
  }

  return { start, starting, error };
}
