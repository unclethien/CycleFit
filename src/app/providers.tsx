"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { getQueryClient } from "@/lib/query/client";

/**
 * Client providers mounted once in the root layout.
 *
 * `getQueryClient()` (not `new QueryClient()`) so a browser render reuses the
 * one cache while every server render gets its own — sharing a cache across
 * server requests would leak one user's data into another's render.
 */
export function Providers({ children }: { children: ReactNode }) {
  const queryClient = getQueryClient();

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
