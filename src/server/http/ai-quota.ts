import "server-only";
import type { NextResponse } from "next/server";

import { env } from "@/server/env";
import { apiError } from "@/server/http/request";
import { checkQuota, peekQuota } from "@/server/http/rate-limit";

/**
 * What one signed-in user may ask of a model.
 *
 * The per-address limiter that fronts every route counts requests, not cost: a
 * stolen session, or a client stuck in a retry loop, can still send a hundred
 * and twenty model calls a minute from one address. These are per-USER ceilings
 * on the routes that reach the gateway, in an hour and in a day, counted
 * separately for planning, the coach and inspiration analysis so a long coach
 * conversation never uses up the planning budget.
 *
 * The limits come from `AI_USER_HOURLY_LIMIT` and `AI_USER_DAILY_LIMIT` and are
 * generous by default; they exist for the bill, not for rationing. Like the
 * rate limiter they are held in memory, which suits one container for one
 * household and means a restart resets them. They are kept apart from the
 * per-address windows, so a flood of new client addresses cannot shed them.
 */

export type AiQuotaKind = "planner" | "coach" | "analysis";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const LABEL: Record<AiQuotaKind, string> = {
  planner: "planning requests",
  coach: "coach messages",
  analysis: "inspiration analyses",
};

function waitPhrase(seconds: number): string {
  if (seconds < 90) return "in a minute";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 90) return `in about ${String(minutes)} minutes`;
  return `in about ${String(Math.ceil(minutes / 60))} hours`;
}

/**
 * Spends one call from the user's budget, or answers 429 with the wait.
 *
 * Nothing is spent when either window is already full, so a refused request
 * does not push the moment of the next allowed one further away.
 */
export function enforceAiQuota(userId: string, kind: AiQuotaKind): NextResponse | null {
  const hourKey = `ai-quota:${kind}:${userId}:hour`;
  const dayKey = `ai-quota:${kind}:${userId}:day`;
  const hourRule = { limit: env.AI_USER_HOURLY_LIMIT, windowMs: HOUR_MS };
  const dayRule = { limit: env.AI_USER_DAILY_LIMIT, windowMs: DAY_MS };

  const hour = peekQuota(hourKey, hourRule);
  const day = peekQuota(dayKey, dayRule);

  const blocked = !hour.ok ? hour : !day.ok ? day : null;
  if (blocked) {
    const which = !hour.ok ? "this hour" : "today";
    return apiError(
      "rate_limited",
      `You've reached the limit for ${LABEL[kind]} ${which}. Try again ${waitPhrase(blocked.retryAfterSeconds)}.`,
      { headers: { "Retry-After": String(blocked.retryAfterSeconds) } },
    );
  }

  checkQuota(hourKey, hourRule);
  checkQuota(dayKey, dayRule);
  return null;
}

const running = new Map<string, number>();

/**
 * Takes the user's single slot for a kind of model call, or returns null when
 * one is already running.
 *
 * For calls with no server-side single-flight of their own. Release in a
 * `finally`: a slot never given back would refuse that user until a restart.
 */
export function acquireAiSlot(userId: string, kind: AiQuotaKind): (() => void) | null {
  const key = `${kind}:${userId}`;
  if ((running.get(key) ?? 0) >= 1) return null;

  running.set(key, 1);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    running.delete(key);
  };
}

/** Test-only: forgets every slot, so cases cannot leak into each other. */
export function resetAiSlots(): void {
  running.clear();
}
