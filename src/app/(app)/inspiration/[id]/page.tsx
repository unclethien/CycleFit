import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { InspirationReviewScreen } from "@/features/inspiration/review-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { findInspiration } from "@/server/repositories/inspirations";
import { listExerciseTaxonomy } from "@/server/repositories/taxonomy";

export const metadata: Metadata = { title: "Inspiration" };
export const dynamic = "force-dynamic";

/**
 * `/inspiration/[id]` — a Server Component shell around the review screen.
 *
 * Two things only the server can answer: whether this entry belongs to the
 * person asking, and what muscles and equipment they may choose from when they
 * approve a candidate into their library. Someone else's entry is not found
 * rather than forbidden, matching the Route Handlers — answering differently
 * would confirm the id exists.
 *
 * The entry itself is fetched by the client, not passed down: the candidate
 * list carries the name of every exercise the matching ladder ranked, which
 * the API resolves in one pass, and a second resolution here would be the same
 * join written twice.
 */
export default async function InspirationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePageUser();
  const { id } = await params;

  const [entry, taxonomy] = await Promise.all([
    findInspiration(user.id, id),
    listExerciseTaxonomy(user.id),
  ]);

  if (entry === null) notFound();

  return <InspirationReviewScreen inspirationId={id} taxonomy={taxonomy} />;
}
