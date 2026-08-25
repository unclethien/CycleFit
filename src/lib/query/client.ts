import { QueryClient, isServer } from "@tanstack/react-query";

/**
 * QueryClient factory + per-environment caching
 * (FRONTEND_DATA_ARCHITECTURE.md).
 *
 * The database is always the source of truth; this cache never is
 * (ARCHITECTURE.md). Durable writes go through the Dexie op queue in Phase 3,
 * not through query-cache persistence.
 */

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Long enough that navigating back to a screen does not refetch
        // immediately, short enough that a phone waking up gets fresh data.
        staleTime: 60_000,
        gcTime: 10 * 60_000,
        retry: (failureCount, error) => {
          // A 401 means the session is gone (OFFLINE_SYNC.md reauth-required);
          // retrying just burns battery on a request that cannot succeed.
          if (error instanceof HttpError && error.status === 401) return false;
          if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
            return false;
          }
          return failureCount < 3;
        },
        refetchOnWindowFocus: true,
        // The gym has no signal. A refetch on every reconnect blip would
        // stampede; the Phase 3 sync engine drives reconciliation instead.
        refetchOnReconnect: false,
      },
      mutations: {
        // Mutation retry is the op queue's job, not the query client's — two
        // retry mechanisms over the same write is how duplicates happen.
        retry: false,
      },
    },
  });
}

/** Thrown by the fetch helper so retry logic can see the status code. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

let browserQueryClient: QueryClient | undefined;

/**
 * Server renders get a fresh client per request (never share cache between
 * users); the browser keeps one across renders so the cache survives navigation.
 */
export function getQueryClient(): QueryClient {
  if (isServer) return makeQueryClient();
  return (browserQueryClient ??= makeQueryClient());
}
