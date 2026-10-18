import type { ComponentType } from "react";

/**
 * A `next/dynamic` stand-in for suites that exercise the coach conversation
 * itself rather than how it is loaded.
 *
 * The real one resolves its chunk a tick after the first render, so a suite
 * that reads the conversation straight after `render` would see the loading
 * placeholder. This hands back the conversation already loaded, so those suites
 * read what they always did. Used as
 * `vi.mock("next/dynamic", () => eagerCoachConversation())`; the suite that
 * pins the lazy load itself does not use it.
 */
export async function eagerCoachConversation(): Promise<{
  default: () => ComponentType<Record<string, unknown>>;
}> {
  const { CoachConversation } = await import("@/features/coach/coach-conversation");
  return {
    default: () =>
      CoachConversation as unknown as ComponentType<Record<string, unknown>>,
  };
}
