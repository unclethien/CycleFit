import {
  MutationCache,
  QueryClient,
  isServer,
  type DefaultError,
  type FetchQueryOptions,
  type QueryKey,
} from "@tanstack/react-query";

/**
 * QueryClient factory + per-environment caching
 * (FRONTEND_DATA_ARCHITECTURE.md).
 *
 * The database is always the source of truth; this cache never is
 * (ARCHITECTURE.md). Durable writes go through the Dexie op queue in Phase 3,
 * not through query-cache persistence.
 */

/** Thrown by a retired client for any new fetch or mutation it is asked for. */
export class RetiredQueryClientError extends Error {
  constructor() {
    super("This account's query cache has been retired.");
    this.name = "RetiredQueryClientError";
  }
}

/**
 * A client that belongs to one account epoch and can be retired.
 *
 * Retiring is final. Anything that captured this client — a mutation's
 * `onSuccess`, a request that ignored its abort signal, an event handler from a
 * screen that has since unmounted — keeps a reference to it, so it must never
 * become anyone else's cache. Once retired it drops every entry written to it
 * and refuses to start new fetches or mutations.
 */
class ScopedQueryClient extends QueryClient {
  #retired = false;

  constructor() {
    super({
      ...clientConfig(),
      mutationCache: new MutationCache({
        // Runs before the mutation function, so a retired client never sends
        // the write at all.
        onMutate: () => {
          if (this.#retired) throw new RetiredQueryClientError();
        },
      }),
    });
  }

  get retired(): boolean {
    return this.#retired;
  }

  override fetchQuery<
    TQueryFnData,
    TError = DefaultError,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = never,
  >(
    options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  ): Promise<TData> {
    // `prefetchQuery`, `ensureQueryData` and the infinite variants all start
    // here, so this one refusal covers every imperative read.
    if (this.#retired) return Promise.reject(new RetiredQueryClientError());
    return super.fetchQuery(options);
  }

  retire(): void {
    if (this.#retired) return;
    this.#retired = true;

    // Cancel first: that aborts each in-flight request's signal and settles its
    // query, so a response that arrives anyway resolves a retryer nobody is
    // waiting on. Then drop everything, queries and mutations alike.
    void this.cancelQueries();
    this.clear();

    // Whatever a late continuation writes is removed as it arrives.
    const queries = this.getQueryCache();
    queries.subscribe((event) => {
      if (event.type === "added") queries.remove(event.query);
    });
    const mutations = this.getMutationCache();
    mutations.subscribe((event) => {
      if (event.type === "added") mutations.remove(event.mutation);
    });
  }
}

function clientConfig(): ConstructorParameters<typeof QueryClient>[0] {
  return {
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
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient(clientConfig());
}

/** Thrown by the fetch helper so retry logic can see the status code. */
export class HttpError extends Error {
  readonly status: number;
  /** The server's machine-readable `error.code`, when it sent one. */
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

/**
 * A fresh client for one server render.
 *
 * Never shared between requests: a cache that outlived one request would carry
 * one user's data into another's render. The browser has no equivalent — its
 * clients belong to an account scope (`createQueryScopes`, owned by the account
 * provider), and handing out a process-wide one there is what used to let one
 * account's cache survive into the next.
 */
export function getQueryClient(): QueryClient {
  if (!isServer) {
    throw new Error(
      "Browser query clients belong to an account scope; read one with useQueryClient().",
    );
  }
  return makeQueryClient();
}

/** One account epoch's cache, or the shared public one. */
export type QueryScope = Readonly<{
  /** Changes exactly when the client does; the provider remounts on it. */
  key: string;
  ownerId: string | null;
  client: QueryClient;
}>;

export type QueryScopes = {
  /** The scope most recently entered. */
  current(): QueryScope;
  /**
   * Moves to the scope for this owner and epoch, retiring the private client
   * being left. Entering the current scope again is a no-op.
   */
  enter(ownerId: string | null, epoch: number): QueryScope;
  dispose(): void;
};

const PUBLIC_SCOPE_KEY = "public";

/**
 * The browser's query clients: one per (owner, authentication epoch), plus one
 * for public state such as the registration mode.
 *
 * The epoch is part of the key so that an owner who leaves and comes back —
 * a failed sign-out, a reauthentication — gets a new client rather than the one
 * whose late responses may still be arriving. Existing query keys stay as they
 * are; the client, not the key, is what carries the owner.
 *
 * The public client is emptied on every change of scope. Nothing private should
 * be read into it, but a screen that did so before its owner was known must not
 * leave that data for the next account to find.
 */
export function createQueryScopes(): QueryScopes {
  const publicClient = makeQueryClient();
  const publicScope: QueryScope = {
    key: PUBLIC_SCOPE_KEY,
    ownerId: null,
    client: publicClient,
  };
  let active: QueryScope = publicScope;
  let privateClient: ScopedQueryClient | null = null;

  return {
    current: () => active,

    enter(ownerId, epoch) {
      const key = ownerId === null ? PUBLIC_SCOPE_KEY : `owner:${ownerId}:${epoch}`;
      if (key === active.key) return active;

      privateClient?.retire();
      privateClient = null;
      void publicClient.cancelQueries();
      publicClient.clear();

      if (ownerId === null) {
        active = publicScope;
      } else {
        privateClient = new ScopedQueryClient();
        active = { key, ownerId, client: privateClient };
      }
      return active;
    },

    dispose() {
      privateClient?.retire();
      privateClient = null;
      publicClient.clear();
    },
  };
}
