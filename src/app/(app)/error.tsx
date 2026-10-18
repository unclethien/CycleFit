"use client";

import { RouteError, type RouteErrorProps } from "@/features/ui/route-error";

/**
 * The one boundary for every signed-in screen. It sits below the layout, so the
 * tab bar, the sheets and the coach stay up, and it nests over each segment
 * under it, `/today` and `/workout` included: their precached shells render the
 * same HTML with the boundary around it, and a failed refetch offline is the
 * router's own hard navigation, which the service worker answers, not a render
 * error this sees.
 */
export default function AppError(props: RouteErrorProps) {
  return <RouteError {...props} />;
}
