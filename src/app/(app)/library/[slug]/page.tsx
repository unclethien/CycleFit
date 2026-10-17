import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ExerciseDetailView } from "@/features/exercises/exercise-detail";
import { requirePageUser } from "@/server/auth/middleware";
import { findExerciseBySlug } from "@/server/repositories/exercises";
import { readOne } from "@/server/repositories/user-exercise-preferences";

/**
 * `/library/[slug]` — a Server Component (FRONTEND_DATA_ARCHITECTURE.md §1:
 * "Exercise library detail (non-search) → Server Component"). Read-only,
 * DB-authoritative, no offline requirement, and the user does nothing with the
 * data before the next navigation.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const user = await requirePageUser();
  const { slug } = await params;
  const exercise = await findExerciseBySlug(slug, user.id);

  return { title: exercise?.name ?? "Exercise" };
}

export default async function ExerciseDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const user = await requirePageUser();

  const { slug } = await params;
  const exercise = await findExerciseBySlug(slug, user.id);

  // The repository returns null rather than throwing precisely so this can be
  // a 404 — a mistyped or retired link is not a server error.
  if (!exercise) notFound();

  // Read after the 404 rather than beside it: there is no verdict to look up
  // for an exercise that does not exist. A user who has never said anything
  // about it has no row, which reads as no opinion.
  const preference = await readOne(user.id, exercise.id);

  return (
    <ExerciseDetailView
      exercise={exercise}
      preference={{
        favorite: preference?.favorite ?? false,
        disliked: preference?.disliked ?? false,
      }}
    />
  );
}
