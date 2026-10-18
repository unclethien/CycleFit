import { uuidv7 } from "uuidv7";
import { db } from "@/server/db/client";
import { exerciseLogs, setLogs, workoutSessions } from "@/server/db/schema";

/**
 * A session on a planned day with exactly `completedSets` ticked sets, for tests
 * that care whether the user logged anything and not what.
 *
 * Zero sets still writes one unticked set row, as `start_session` does, so the
 * fixture looks like a workout that was started and left alone rather than a
 * session with no exercises at all.
 */
export async function seedSessionWithSets(input: {
  userId: string;
  cycleId: string;
  workoutDayId: string;
  exerciseId: string;
  status: "active" | "completed" | "abandoned";
  completedSets: number;
  startedAt?: Date;
  /** The plan date written at start; absent on sessions that predate it. */
  originalPlannedFor?: string;
  timezone?: string;
}): Promise<string> {
  const startedAt = input.startedAt ?? new Date();
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId: input.userId,
      cycleId: input.cycleId,
      workoutDayId: input.workoutDayId,
      status: input.status,
      startedAt,
      completedAt: input.status === "active" ? null : startedAt,
      timezone: input.timezone ?? "America/Chicago",
      ...(input.originalPlannedFor
        ? { originalPlannedFor: input.originalPlannedFor }
        : {}),
    })
    .returning({ id: workoutSessions.id });
  const exerciseLogId = uuidv7();
  await db.insert(exerciseLogs).values({
    id: exerciseLogId,
    sessionId: session!.id,
    exerciseId: input.exerciseId,
    position: 0,
    exerciseNameSnapshot: "Session fixture lift",
    exerciseSlugSnapshot: "session-fixture-lift",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  const sets = Math.max(input.completedSets, 1);
  await db.insert(setLogs).values(
    Array.from({ length: sets }, (_, index) => ({
      id: uuidv7(),
      exerciseLogId,
      setNumber: index + 1,
      completed: index < input.completedSets,
      reps: index < input.completedSets ? 8 : null,
      completedAt: index < input.completedSets ? startedAt : null,
    })),
  );
  return session!.id;
}
