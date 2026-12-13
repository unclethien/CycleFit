import type { Metadata } from "next";

import { LibraryScreen } from "@/features/exercises/library-screen";
import {
  exerciseListParamsSchema,
  parseExerciseListParams,
} from "@/lib/exercises/list-params";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { listExerciseTaxonomy } from "@/server/repositories/taxonomy";

export const metadata: Metadata = { title: "Library" };
export const dynamic = "force-dynamic";

/**
 * `/library` — a Server Component shell around the client list.
 *
 * The shell exists for two reasons. It already has a database connection, so
 * the facet options come back with the page instead of costing a second
 * endpoint and a second round-trip. And it parses the incoming query string
 * with the same schema the client will serialize back into — which is what
 * makes a filtered library URL actually restore its filters when someone opens
 * the link, rather than merely looking like it should.
 *
 * The list itself is a client component: §1 puts "exercise search / library
 * filtering" under TanStack Query because the user acts on the data
 * client-side. Only the non-search detail page is a Server Component.
 */
export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageUser();

  const [taxonomy, resolved] = await Promise.all([
    listExerciseTaxonomy(user.id),
    searchParams,
  ]);

  const parsed = parseExerciseListParams(toUrlSearchParams(resolved));

  // A malformed link falls back to defaults rather than erroring: the visitor
  // did not type this query string, and an unreadable one is no reason to deny
  // them the library. The API still rejects bad params on its own boundary.
  const initialParams = parsed.ok ? parsed.params : exerciseListParamsSchema.parse({});

  return (
    <LibraryScreen
      taxonomy={taxonomy}
      initialParams={initialParams}
      meaningSearch={env.ENABLE_EMBEDDINGS}
    />
  );
}

/** Next hands search params as a record; the shared parser wants the real thing. */
function toUrlSearchParams(
  record: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) search.append(key, entry);
    } else {
      search.set(key, value);
    }
  }

  return search;
}
