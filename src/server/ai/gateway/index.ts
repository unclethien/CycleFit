import "server-only";

import { env } from "@/server/env";
import { aiRunWriter } from "@/server/repositories/ai-runs";

import { OmniRouterGateway, resolveOmniRouterConfig } from "./omnirouter-gateway";
import type { AiGateway } from "./types";

/**
 * The single place ENABLE_AI decides anything (AI_ARCHITECTURE.md: "selected
 * once at boot"). Callers ask for `getAiGateway()` and never branch on the flag
 * to pick a code path; a screen may still read it to know whether an
 * AI-only affordance is worth offering.
 *
 * Null means this deployment has no model, which is a supported way to run the
 * app rather than a fault: every AI feature has a deterministic path behind it,
 * and PRODUCT_SPEC §1 requires the product to work with AI switched off.
 */

let cached: AiGateway | null = null;

export function getAiGateway(): AiGateway | null {
  if (cached) return cached;

  if (!env.ENABLE_AI) return null;

  cached = new OmniRouterGateway({
    config: resolveOmniRouterConfig(env),
    runs: aiRunWriter,
  });

  return cached;
}

/** Test seam: drops the cached binding between cases. */
export function resetAiGateway(): void {
  cached = null;
}

/**
 * Test seam: bind a gateway directly.
 *
 * The fallback ladder is only worth having if its failure branches are tested,
 * and every one of them starts with the gateway behaving badly. Reaching that
 * through the environment would mean a test that turns ENABLE_AI on and then
 * needs a real key; binding the fake with a fault instead keeps the ladder
 * exercised and the network out of it.
 */
export function setAiGatewayForTests(gateway: AiGateway): void {
  cached = gateway;
}

export type { AiGateway };
export * from "./types";
