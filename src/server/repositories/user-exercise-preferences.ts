import "server-only";
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { db, type TransactionRunner } from "@/server/db/client";
import { exercises, userExercisePreferences } from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";

/**
 * What one user thinks of one exercise (DATA_MODEL.md "Domain: exercises").
 *
 * The row is written from four directions — finishing a session, deciding an
 * inspiration candidate, a review offering an exercise, and the user pressing
 * favourite or dislike — and each of them owns different columns. That is why
 * there is no single `upsert`: a session finishing must not clear a dislike,
 * and a dislike must not reset how many times the exercise has been performed.
 * Every writer below names exactly the columns it owns and leaves the rest as
 * they are, which is what makes the four safe to interleave in any order.
 *
 * Every one of them is an `insert ... on conflict do update`, because the row
 * may not exist yet and the pair (user, exercise) is its primary key. A
 * read-then-write would race two tabs of the same screen.
 *
 * These preferences never widen what the app may plan. They are read as one
 * more signal by the review's refresh classifier (a dislike brings a swap
 * forward, a favourite holds one back), and a dislike also removes an exercise
 * from what may be offered — never the reverse.
 */

export type UserExercisePreference = {
  exerciseId: string;
  favorite: boolean;
  disliked: boolean;
  /** How interesting the user's own inbox found it; null when never scored. */
  interestScore: number | null;
  timesPerformed: number;
  lastPerformedAt: Date | null;
  lastSuggestedAt: Date | null;
};

/**
 * The user's rows for the exercises named, by exercise id.
 *
 * A missing entry means the user has never expressed anything about that
 * exercise, which every reader treats as "no opinion" rather than as a
 * negative one.
 */
export async function readForUser(
  userId: string,
  exerciseIds: readonly string[],
  tx: TransactionRunner = db,
): Promise<Map<string, UserExercisePreference>> {
  if (exerciseIds.length === 0) return new Map();

  const rows = await tx
    .select({
      exerciseId: userExercisePreferences.exerciseId,
      favorite: userExercisePreferences.favorite,
      disliked: userExercisePreferences.disliked,
      interestScore: userExercisePreferences.interestScore,
      timesPerformed: userExercisePreferences.timesPerformed,
      lastPerformedAt: userExercisePreferences.lastPerformedAt,
      lastSuggestedAt: userExercisePreferences.lastSuggestedAt,
    })
    .from(userExercisePreferences)
    .where(
      and(
        eq(userExercisePreferences.userId, userId),
        inArray(userExercisePreferences.exerciseId, [...new Set(exerciseIds)]),
      ),
    );

  return new Map(rows.map((row) => [row.exerciseId, row]));
}

/** One user's row for one exercise, or null when they have never had one. */
export async function readOne(
  userId: string,
  exerciseId: string,
  tx: TransactionRunner = db,
): Promise<UserExercisePreference | null> {
  const rows = await readForUser(userId, [exerciseId], tx);
  return rows.get(exerciseId) ?? null;
}

/**
 * Records that the user actually trained these exercises.
 *
 * Counted per session rather than per set: the question every reader asks is
 * how often a movement has been trained, and a session with five sets of one
 * exercise is one session of it. `times_performed` is incremented in SQL
 * rather than read and written back, so two sessions finishing at once cannot
 * lose a count between them.
 */
export async function upsertPerformed(
  tx: TransactionRunner,
  input: {
    userId: string;
    exerciseIds: readonly string[];
    performedAt: Date;
  },
): Promise<void> {
  const exerciseIds = [...new Set(input.exerciseIds)];
  if (exerciseIds.length === 0) return;

  await tx
    .insert(userExercisePreferences)
    .values(
      exerciseIds.map((exerciseId) => ({
        userId: input.userId,
        exerciseId,
        timesPerformed: 1,
        lastPerformedAt: input.performedAt,
      })),
    )
    .onConflictDoUpdate({
      target: [userExercisePreferences.userId, userExercisePreferences.exerciseId],
      set: {
        timesPerformed: sql`${userExercisePreferences.timesPerformed} + 1`,
        /*
         * The later of the two instants. A session recovered days after it was
         * trained arrives after a newer one has already been written, and
         * "last performed" must not travel backwards because a queued log
         * finally drained.
         */
        lastPerformedAt: sql`greatest(${userExercisePreferences.lastPerformedAt}, excluded.last_performed_at)`,
        updatedAt: input.performedAt,
      },
    });
}

/**
 * Records how interesting the user's own inbox found an exercise.
 *
 * Written when a candidate is decided, so an approval and a rejection both
 * leave a score: the refresh ranking puts the exercises somebody went looking
 * for ahead of the ones the app found, and it can only do that if the decision
 * left a number behind. The score replaces whatever was there — the newest
 * decision is the current opinion.
 */
export async function upsertInterest(
  tx: TransactionRunner,
  input: {
    userId: string;
    exerciseId: string;
    interestScore: number;
    decidedAt: Date;
  },
): Promise<void> {
  await tx
    .insert(userExercisePreferences)
    .values({
      userId: input.userId,
      exerciseId: input.exerciseId,
      interestScore: input.interestScore,
    })
    .onConflictDoUpdate({
      target: [userExercisePreferences.userId, userExercisePreferences.exerciseId],
      set: {
        interestScore: input.interestScore,
        updatedAt: input.decidedAt,
      },
    });
}

/**
 * Records that the app has offered these exercises to the user.
 *
 * Stamped when a review's refresh offer is stored, so the next review can tell
 * a suggestion nobody took from one never made. Nothing reads the stamp as a
 * veto — an exercise offered and passed over is simply not the first thing
 * offered again.
 */
export async function stampSuggested(
  tx: TransactionRunner,
  input: {
    userId: string;
    exerciseIds: readonly string[];
    suggestedAt: Date;
  },
): Promise<void> {
  const exerciseIds = [...new Set(input.exerciseIds)];
  if (exerciseIds.length === 0) return;

  await tx
    .insert(userExercisePreferences)
    .values(
      exerciseIds.map((exerciseId) => ({
        userId: input.userId,
        exerciseId,
        lastSuggestedAt: input.suggestedAt,
      })),
    )
    .onConflictDoUpdate({
      target: [userExercisePreferences.userId, userExercisePreferences.exerciseId],
      set: {
        lastSuggestedAt: sql`greatest(${userExercisePreferences.lastSuggestedAt}, excluded.last_suggested_at)`,
        updatedAt: input.suggestedAt,
      },
    });
}

/**
 * The user's own verdict on an exercise: favourite, disliked, or neither.
 *
 * Both flags are written together because they are one answer with three
 * states, and storing them as two independent booleans is what would let a
 * screen mark an exercise as both. The caller is responsible for never sending
 * both as true; the route's schema is where that is refused.
 */
export async function setFlags(
  tx: TransactionRunner,
  input: {
    userId: string;
    exerciseId: string;
    favorite: boolean;
    disliked: boolean;
    updatedAt?: Date | undefined;
  },
): Promise<UserExercisePreference> {
  const [row] = await tx
    .insert(userExercisePreferences)
    .values({
      userId: input.userId,
      exerciseId: input.exerciseId,
      favorite: input.favorite,
      disliked: input.disliked,
    })
    .onConflictDoUpdate({
      target: [userExercisePreferences.userId, userExercisePreferences.exerciseId],
      set: {
        favorite: input.favorite,
        disliked: input.disliked,
        updatedAt: input.updatedAt ?? new Date(),
      },
    })
    .returning({
      exerciseId: userExercisePreferences.exerciseId,
      favorite: userExercisePreferences.favorite,
      disliked: userExercisePreferences.disliked,
      interestScore: userExercisePreferences.interestScore,
      timesPerformed: userExercisePreferences.timesPerformed,
      lastPerformedAt: userExercisePreferences.lastPerformedAt,
      lastSuggestedAt: userExercisePreferences.lastSuggestedAt,
    });

  if (!row) {
    throw new Error(
      `The exercise preference for ${input.exerciseId} was neither inserted nor updated.`,
    );
  }

  return row;
}

/** The exercises this user has disliked, for the pools that must exclude them. */
export async function listDislikedExerciseIds(
  userId: string,
  tx: TransactionRunner = db,
): Promise<string[]> {
  const rows = await tx
    .select({ exerciseId: userExercisePreferences.exerciseId })
    .from(userExercisePreferences)
    .where(
      and(
        eq(userExercisePreferences.userId, userId),
        eq(userExercisePreferences.disliked, true),
      ),
    );

  return rows.map((row) => row.exerciseId);
}

/**
 * The exercises a user is likeliest to pick for a workout outside the plan:
 * favourites first, then the ones they trained most recently.
 *
 * An exercise qualifies on a favourite flag or a recorded performance, so a row
 * written only by a dislike, an inbox score or a review offer never lists. One
 * the user marked "Not for me" stays out even if they trained it before: the
 * list is what they would pick from, and they said no. Only
 * active exercises the viewer may see are returned, which is what keeps a
 * retired or another user's custom exercise out of a list that is cached on the
 * phone and later sent in a start. The order is total (name and id break ties),
 * so two refreshes of the same data return the same list.
 *
 * Reads the `(user_id, exercise_id)` primary-key prefix.
 */
export async function findFreestyleExerciseIds(
  userId: string,
  limit: number,
  tx: TransactionRunner = db,
): Promise<string[]> {
  const rows = await tx
    .select({ exerciseId: userExercisePreferences.exerciseId })
    .from(userExercisePreferences)
    .innerJoin(exercises, eq(exercises.id, userExercisePreferences.exerciseId))
    .where(
      and(
        eq(userExercisePreferences.userId, userId),
        eq(userExercisePreferences.disliked, false),
        or(
          eq(userExercisePreferences.favorite, true),
          isNotNull(userExercisePreferences.lastPerformedAt),
        ),
        eq(exercises.active, true),
        visibleExercisesFor(userId),
      ),
    )
    .orderBy(
      desc(userExercisePreferences.favorite),
      sql`${userExercisePreferences.lastPerformedAt} desc nulls last`,
      exercises.name,
      exercises.id,
    )
    .limit(limit);

  return rows.map((row) => row.exerciseId);
}
