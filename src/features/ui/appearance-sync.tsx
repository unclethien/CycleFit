"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";

import { activeAccount } from "@/lib/auth/active-account";
import { fetchJson } from "@/lib/query/fetch-json";
import { settingsKeys } from "@/lib/query/keys";
import type { Preferences } from "@/lib/settings/preferences";

import { applyAppearance } from "./theme";

type AppearancePayload = { preferences: Pick<Preferences, "theme" | "accent"> };

/**
 * Keeps the painted theme and accent equal to the profile's.
 *
 * The root layout's inline script already painted the last choice this browser
 * saw before first paint (PWA.md); this closes the loop with the account so a
 * change saved on another device lands here on the next load. Shares the
 * Settings screen's query key, so a save there updates this at once through
 * the cache. Offline the read fails quietly and the mirrored choice stands.
 *
 * The answer is mirrored as the signed-in account's. This component lives in
 * one account's scope, and the read that fed it was checked against that
 * account when it landed, so the account current when the effect runs is the
 * one whose profile this is.
 */
export function AppearanceSync() {
  const { data } = useQuery({
    queryKey: settingsKeys.preferences(),
    queryFn: () => fetchJson<AppearancePayload>("/api/settings/preferences"),
    staleTime: Infinity,
    retry: false,
  });
  const theme = data?.preferences.theme;
  const accent = data?.preferences.accent;

  useEffect(() => {
    if (theme === undefined || accent === undefined) return;
    applyAppearance({ theme, accent }, { mirrorFor: activeAccount()?.ownerId ?? null });
  }, [theme, accent]);

  return null;
}
