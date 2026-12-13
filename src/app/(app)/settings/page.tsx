import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Metadata } from "next";

import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { requirePageUser } from "@/server/auth/middleware";
import { hasPassword } from "@/server/auth/password";
import { listPasskeys } from "@/server/auth/passkeys";
import { db } from "@/server/db/client";
import { env } from "@/server/env";

import pkg from "../../../../package.json";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

/**
 * `/settings` — Server Component guard around the preferences form.
 *
 * Like `/settings/security`, this is online and DB-authoritative with no
 * offline requirement, so the guard runs on the server; the screen fetches its
 * own values because a save must be able to refresh them in place.
 *
 * The licence notice is read from disk here rather than bundled: NOTICE.md is
 * the file the AGPL derivation points at, and shipping one copy keeps the
 * sheet and the repository from drifting apart. `next.config.ts` traces the
 * file into the standalone output for this route.
 */
export default async function SettingsPage() {
  const user = await requirePageUser();
  // The account row says how this account signs in, so it reads the same two
  // facts `/settings/security` shows: whether a password is set, and the
  // passkeys. Re-read on every visit, so a change made there shows on return.
  const signIn = await Promise.all([hasPassword(db, user.id), listPasskeys(user.id)])
    .then(([passwordSet, passkeys]) => ({
      hasPassword: passwordSet,
      passkeys: passkeys.length,
    }))
    .catch((error: unknown) => {
      // One subtitle is not worth the whole page: the row falls back to its
      // plain line, and the logs say why.
      console.warn("The account's sign-in methods could not be read.", error);
      return null;
    });
  const notice = await readFile(path.join(process.cwd(), "NOTICE.md"), "utf8").catch(
    (error: unknown) => {
      // Not fatal — the row still names the licence — but a deployment that
      // lost the file should say so in its logs rather than quietly drop the sheet.
      console.warn(
        "NOTICE.md could not be read; the licence sheet is unavailable.",
        error,
      );
      return null;
    },
  );

  return (
    <PreferencesScreen
      displayName={user.displayName}
      version={pkg.version}
      notice={notice}
      signIn={signIn}
      // Read on the server so the notification section is absent from the tree
      // entirely on a deployment without push, rather than hidden by a client
      // check against an endpoint that answers 404.
      pushEnabled={env.ENABLE_PUSH}
      aiEnabled={env.ENABLE_AI}
    />
  );
}
