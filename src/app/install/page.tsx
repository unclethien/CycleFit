import type { Metadata } from "next";

import { InstallWalkthrough } from "@/features/pwa/install-walkthrough";
import { requirePageUser } from "@/server/auth/middleware";

export const metadata: Metadata = { title: "Install" };
export const dynamic = "force-dynamic";

/**
 * `/install` — the Add-to-Home-Screen walkthrough a new account lands on.
 *
 * A sibling of `/onboarding` rather than a member of the `(app)` group: the
 * tab bar would invite someone to leave a one-screen step they have not read,
 * and there is nothing to navigate to yet anyway.
 *
 * Guarded like every signed-in page, so a link shared out of context sends a
 * signed-out visitor to sign in rather than showing them install steps for an
 * app they have no account on.
 */
export default async function InstallPage() {
  await requirePageUser();

  return <InstallWalkthrough />;
}
