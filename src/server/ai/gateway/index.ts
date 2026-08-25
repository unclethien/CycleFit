import "server-only";

import { env } from "@/server/env";
import { FakeGateway } from "./fake-gateway";
import type { AiGateway } from "./types";

/**
 * The single place ENABLE_AI is read (AI_ARCHITECTURE.md: "selected once at
 * boot"). Callers ask for `getAiGateway()` and never branch on the flag
 * themselves.
 *
 * Phase 5 adds OmniRouterGateway here; until then AI is off in every
 * environment and the app is fully functional, per PRODUCT_SPEC §1.
 */

let cached: AiGateway | null = null;

export function getAiGateway(): AiGateway {
  if (cached) return cached;

  if (env.ENABLE_AI) {
    // Phase 5 replaces this with OmniRouterGateway. Failing loudly beats
    // silently serving fake plans to someone who switched AI on and believes
    // they are getting real ones.
    throw new Error(
      "ENABLE_AI=true but OmniRouterGateway ships in Phase 5. Set ENABLE_AI=false.",
    );
  }

  cached = new FakeGateway();
  return cached;
}

/** Test seam: drops the cached binding between cases. */
export function resetAiGateway(): void {
  cached = null;
}

export type { AiGateway };
export * from "./types";
