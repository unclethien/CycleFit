"use client";

import { useState } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";

/**
 * `value`, with every part that is deeply equal to the last answer replaced by
 * that answer's own object.
 *
 * The workout projections build a whole new tree each time they run. Folding
 * the new tree onto the previous one keeps the identity of everything that did
 * not change, which is what lets a memoized exercise card or set row skip a
 * render when a different set was the one that moved.
 *
 * Adjusted during render, the way the held session in `useActiveSession` is: a
 * ref written in render is what React warns against, and an effect would lag a
 * render behind. The comparison runs only when `value` is a new object, so a
 * caller that memoizes its input pays for it once per change.
 */
export function useStructuralSharing<T>(value: T): T {
  const [held, setHeld] = useState<{ source: T; shared: T }>({
    source: value,
    shared: value,
  });

  if (held.source === value) return held.shared;

  const shared = replaceEqualDeep(held.shared, value);
  setHeld({ source: value, shared });
  return shared;
}
