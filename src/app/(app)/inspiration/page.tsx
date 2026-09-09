import type { Metadata } from "next";

import { InboxScreen } from "@/features/inspiration/inbox-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { getInspirationList } from "@/server/services/inspirations";

export const metadata: Metadata = { title: "Inspiration" };

/**
 * `force-dynamic`. The inbox is a queue: its answer changes while the reader is
 * looking at it, and the media it lists is private to one user, so nothing
 * here may be cached or precached (PWA.md "Exercise media").
 */
export const dynamic = "force-dynamic";

/**
 * `/inspiration` — a Server Component shell around the client inbox.
 *
 * The shell answers what the client cannot: who is asking, and whether this
 * deployment has a model to analyse anything. It also hands over the first
 * page of the list, because it already has a connection — the alternative is
 * an empty screen and a spinner on every open, for data the request already
 * had in hand. That list comes from the same service the route uses, so the
 * first paint and the first refetch cannot disagree about a shape.
 */
export default async function InspirationPage() {
  const user = await requirePageUser();

  const entries = await getInspirationList(user.id);

  return (
    <InboxScreen
      initialItems={entries}
      // Whether the media gets analysed at all is a server fact, read at boot;
      // with no model the screen says so and asks for the name instead.
      aiEnabled={env.ENABLE_AI}
    />
  );
}
