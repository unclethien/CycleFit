# CycleFit Frontend Data Architecture

Elaborates ARCHITECTURE.md's "Data-flow patterns" and PRODUCT_SPEC §13
(workout experience) into concrete conventions: when to use Server Components
vs TanStack Query, query-key structure, invalidation, optimistic-update
scope, table patterns, form stack, and virtualization. Durable-write path
(critical mutations) is docs/OFFLINE_SYNC.md — this doc is the read/
interactive-state layer above it.

## 1. Server Components vs TanStack Query — decision table

Per ARCHITECTURE.md "Data-flow patterns" and PRODUCT_SPEC §13:

| Screen/data                                                                     | Mechanism                                                                          | Why                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today (`/today`)                                                                | **Client route** (TanStack Query + Dexie snapshot first, network second)           | MVP-critical offline cold-start: a force-quit → airplane-mode → cold-open must render today's workout from the Dexie snapshot; an RSC-rendered Today cannot produce HTML without the server. SW precaches this route's client shell (PWA.md §2).  |
| Active workout (`/workout`) shell                                               | **Client route**, SW-precached shell, hydrates from Dexie                          | same cold-start requirement as Today; no session id in the path because a dynamic route cannot be precached and one active session is already an invariant (PWA.md §2)                                                                            |
| Cycle summaries, history list/detail                                            | Server Component                                                                   | read-only, DB-authoritative, no offline requirement                                                                                                                                                                                               |
| Profile, settings display                                                       | Server Component                                                                   | read-only                                                                                                                                                                                                                                         |
| Exercise library detail (non-search)                                            | Server Component                                                                   | read-only                                                                                                                                                                                                                                         |
| Active workout / logger interactions                                            | TanStack Query (+ Dexie op queue for writes, OFFLINE_SYNC.md)                      | must survive offline, needs client mutation + optimistic UI                                                                                                                                                                                       |
| Workout mutations (complete/edit/add/remove set, finish, substitute, flag pain) | Route Handler via Dexie queue, TanStack Query invalidates read cache after confirm | durability requirement exceeds React state; see OFFLINE_SYNC.md §1                                                                                                                                                                                |
| Exercise search / library filtering                                             | TanStack Query                                                                     | client-driven filters, frequent refetch, no offline requirement                                                                                                                                                                                   |
| Inspiration processing status (post-MVP)                                        | TanStack Query (polling)                                                           | long-running async status, needs background refetch                                                                                                                                                                                               |
| AI plan-draft interaction / AI status                                           | TanStack Query                                                                     | async AI run status + draft edit/approve interaction                                                                                                                                                                                              |
| Plan review diff screen                                                         | TanStack Query                                                                     | user edits before commit; needs local mutable draft state synced to server on save                                                                                                                                                                |
| Coach conversation (`/coach`)                                                   | Server Component shell + TanStack Query (`coachKeys`)                              | the coach's name and whether this deployment has a model are server facts the client cannot guess, while the conversation itself is a client interaction (send, stop, delete, approve) with no offline requirement — the coach needs a connection |

Today draws in this order: the owner the device knows, then that owner's saved
Dexie copy, then — in the background and without holding the workout back — the
session check, the onboarding status (under its own 10 s deadline) and the
live snapshot read. OFFLINE_SYNC.md §2 "Today's load order" has the detail and
what each late answer does.

Rule of thumb: if the route must work in an offline cold start (`/today`, the
logger), it is a client route with a SW-precached shell hydrating
Dexie-snapshot-first — Server Components are structurally incapable of that.
Otherwise: if the data only needs to be shown once per navigation and the
user has no further interaction before the next server round-trip, use a
Server Component. If the user acts on the data client-side (edits, polls,
filters, must survive offline), use TanStack Query. DB is always the source
of truth; the query cache is never authoritative (ARCHITECTURE.md).

A decision taken before a workout starts follows the same rule and is drawn
entirely from the cached snapshot: the duration chooser on Today reads today's
plan and the server's signed statement of it out of the Dexie copy, decides
synchronously, and writes the result as one queued operation. It awaits no
request at any point, because the screen it lives on is the one a phone in a
gym basement opens onto.

## 2. Query-key factories

`src/lib/query/keys.ts` per ARCHITECTURE.md. Convention: a factory per
resource with the `all → lists → list(filters) → detail(id)` shape so
invalidation can target any level:

```ts
export const exerciseKeys = {
  all: ["exercises"] as const,
  lists: () => [...exerciseKeys.all, "list"] as const,
  list: (filters: ExerciseFilters) => [...exerciseKeys.lists(), filters] as const,
  details: () => [...exerciseKeys.all, "detail"] as const,
  detail: (id: string) => [...exerciseKeys.details(), id] as const,
};
```

Same shape applies to `sessionKeys`, `cycleKeys`, `planDraftKeys`,
`inspirationKeys`, etc. Query keys MUST include every input that affects the
result (ARCHITECTURE.md: "query keys include ALL state affecting results") —
`filters` in `list(filters)` is the entire filter/sort/pagination object, not
a partial. Never key on a subset and rely on client-side re-filtering of a
broader cached list — that reintroduces a second, divergent notion of "what
matches," and defeats server-side filtering (§4).

`statsKeys` is the same rule applied to windows. `/stats` is a Server Component
shell whose readings are client queries, and every reading's window is part of
its key: `heatmap(weeks)` for `/api/stats/heatmap`, `muscles(days)` for
`/api/stats/muscles`, `records(limit)` for `/api/stats/records`,
`volume(weeks)` for `/api/stats/volume` (4, 8 or 12), and
`series(exerciseId)` for `/api/stats/exercise/[exerciseId]/e1rm`, which carries the
lift's stored estimated-1RM history alongside its series so the curve and the
record marks on it can never come from two different reads. Picking a shorter
volume window therefore fetches those weeks rather than slicing the ones
already held: the buckets are aggregated per week on the server, and a client
that re-cut a longer answer would be a second implementation of the same
arithmetic. The Records tile counts the records inside the heatmap's own
window, from the timeline the card below it renders — one read, so the tile and
the list cannot disagree.

### Account scope

Keys do not carry the account; the client does. `AccountProvider`
(`src/features/auth/account-provider.tsx`, mounted by `src/app/providers.tsx`)
renders its own `QueryClientProvider` with one `QueryClient` per
(owner, epoch) from `createQueryScopes` (`src/lib/query/client.ts`). Nobody
signed in is one public scope whatever the epoch, so beginning a sign-in on
`/login` does not remount the form. A new owner, or a new epoch for the same
owner, is a new client: nothing cached for one account can be read under
another, and a late response lands in a client nobody renders. While a
confirmed owner is leaving, the provider shows a "Checking which account is
signed in…" notice in place of every screen and replaces the document once the
server has answered.

Identity has one source. Screens read the owner from `useAccount()` and what
the server said about them (the greeting's name) from `useAccountSession()`;
neither the companion cookie nor an `authKeys.session()` query of a screen's
own. The coordinator (`src/lib/auth/account-state.ts`) asks
`/api/auth/session` outside the query cache and seeds `authKeys.session()`
with the answer it accepted. A screen that changes what that answer holds
invalidates `authKeys.all`; the provider takes that as a request to ask the
server again and reseed.

Sign-in, registration, passkey sign-in and sign-out begin a transition before
their credential request, verify with the server after it, and end in a
full-document navigation (`src/features/auth/account-transition.ts`,
`src/features/auth/sign-out.ts`). Reauthentication as the same owner only
verifies; as someone else it replaces the document. Account-bound requests go
through `src/lib/query/account-fetch.ts`, which sends the expected owner and
drops a response that arrives after the account changed. The durable queue's
side of the same lifecycle is OFFLINE_SYNC.md §6.

## 3. Invalidation

Prefer targeted invalidation over broad:

```ts
// good — only this exercise's detail + any list it could appear in
queryClient.invalidateQueries({ queryKey: exerciseKeys.detail(id) });
queryClient.invalidateQueries({ queryKey: exerciseKeys.lists() });

// avoid — invalidates every exercise query including unrelated details
queryClient.invalidateQueries({ queryKey: exerciseKeys.all });
```

Broad invalidation (`.all`) is acceptable only after an operation with
wide-reaching effects (e.g., import run completing, which can touch thousands
of exercise rows) — the factory shape makes that an explicit, deliberate
choice rather than an accident of key structure.

The live snapshot query keeps its automatic mount and focus refetches, and its
`queryFn` goes through the shared fenced refresh (OFFLINE_SYNC.md §2). When a
newer request has overtaken it, it resolves to the committed copy on disk rather
than to its own now-stale response — the cache never holds a snapshot that lost
the race. Today's manual refresh invalidates both the cached and the live
snapshot keys after a commit.

Local readiness is NOT a query. It is derived from the device's own state — disk,
fence row, worker, clock — on foreground, profile-zone midnight, owner switch,
`controllerchange` and each committed snapshot write, and is never cached under a
key or persisted: a stored "ready" flag would outlive the eviction it describes.

## 4. Optimistic updates — rollback safety

Per ARCHITECTURE.md: "optimistic updates only where rollback is safe."

- **Set completion (mark set complete/edit reps-load, rate how it felt)**: optimistic YES.
  Rollback is trivial (revert the single set's local fields) and the cost of
  a wrong optimistic flash is low — user immediately sees if a correction is
  needed on next interaction. Also: this path goes through the Dexie op
  queue first (OFFLINE_SYNC.md §4) — the "optimistic" update IS the durable
  local write, not a throwaway UI guess.
- **Finish workout**: optimistic NO. Finishing closes out the session
  (`workout_sessions.status = 'completed'`, triggers progression/PR
  computation downstream in M3). A false-positive "finished" UI state that
  later rolls back is confusing and risks the user believing history is
  final when it isn't (PRODUCT_SPEC: "history never silently modified").
  Show a pending/confirming state instead (ties into OFFLINE_SYNC.md's
  Saving status) and only reflect "finished" once the server confirms — or,
  if offline, once the local Dexie write is durably queued AND the UI makes
  clear this is queued, not final, via the Pending Sync status.
- **Substitution, add/remove set**: optimistic YES for the same reason as set
  completion — local-first write already durable via the op queue, rollback
  is just reverting the local array mutation.
- **Plan draft approve/reject**: optimistic NO — transactional, one-shot,
  same reasoning as finish-workout (PRODUCT_SPEC §18: "Approval is
  transactional").

## 5. Server-side ops pattern (lists and TanStack Table)

Per ARCHITECTURE.md "Table views": TanStack Table only for data-heavy admin
surfaces — import preview/errors, candidate matching (M5), AI run history,
desktop history. Never for logger, Today, plan review, calendar, onboarding
(PRODUCT_SPEC §13: logger is "NOT a generic table"). The exercise library is
not a table either: it is a list (search, facet chips
that open sheets, "Show more"), but it follows the same pattern below with the
list's param object in place of table state.

Pattern — list or table state drives the query key, which drives the Route
Handler, which drives a Drizzle query with real
`LIMIT`/`OFFSET`/`ORDER BY`/`WHERE`:

```
useReactTable({ manualPagination: true, manualSorting: true, manualFiltering: true, ... })
  → { pageIndex, pageSize, sorting, columnFilters } (table state)
  → queryKey: exerciseKeys.list({ pageIndex, pageSize, sorting, columnFilters })
  → GET /api/exercises?... (Route Handler parses + validates params with Zod)
  → repository builds Drizzle query (LIMIT/OFFSET/ORDER BY/WHERE from validated params)
  → { rows, totalCount } returned, table state's manual counts set from totalCount
```

Note on the option names: the pseudocode above is TanStack Table v8. v9
renames `useReactTable` to `useTable` and requires features to be registered
explicitly with `tableFeatures()`; `manualFiltering` only exists once
`columnFilteringFeature` is registered, and the stronger form of the rule is
not to register that feature at all so there is no client-side filter code
path to disable. `@tanstack/react-table` left the dependency list with the
library's table and returns with the first admin table.

The exercise library (`src/features/exercises/library-screen.tsx`) keeps the
same shape without the table: one `ExerciseListParams` object is the whole
query key, the facet and "More" sheets write into it, `q` is debounced into
it, and `useInfiniteQuery` fetches the next `pageIndex` under the same key for
"Show more" — pages are concatenated, never re-sorted. The URL mirrors the
filters and sort so a library link is shareable; the page index is not in it.

Never load the full table into memory and filter/sort/paginate client-side —
ARCHITECTURE.md explicitly forbids this ("never load thousands of rows to
filter client-side"), relevant given the exercise library alone seeds ~3,240
rows from the Excel import (PRODUCT_SPEC §11).

### Screens: table vs custom UI

| Screen                                           | Pattern                                                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Exercise library (any viewport)                  | Custom list (search, facet chips opening sheets, "Show more"), not a table — server-side ops over one param object (§5) |
| Import preview/errors                            | TanStack Table                                                                                                          |
| Inspiration candidate matching (M5)              | TanStack Table                                                                                                          |
| AI run history                                   | TanStack Table                                                                                                          |
| History (desktop)                                | TanStack Table (admin table per PRODUCT_SPEC §13)                                                                       |
| History (phone)                                  | Cards, not a table (PRODUCT_SPEC §13: "cards on phone; admin tables on desktop")                                        |
| Today, Logger, Plan review, Calendar, Onboarding | Custom UI always, any viewport — never TanStack Table (PRODUCT_SPEC §13)                                                |

## 6. React Hook Form + Zod

Per ARCHITECTURE.md "Forms" — RHF + Zod is the only form stack; every schema
shared with the corresponding server-side Zod validation where the same
shape is re-validated at the Route Handler boundary (never trust client
validation alone). Forms:

- Onboarding (goals, height and weight, availability, equipment,
  preferences, limitations) — one form, four client-side steps, one `PUT` on
  the last. `Continue` validates only the fields of the step it is leaving,
  so a half-finished wizard writes nothing. The start date is the one value
  on screen that is not part of `onboardingSchema`: it describes the cycle
  generated after the profile is saved, so it travels with
  `POST /api/cycles/generate` and is range-checked by the same rule module
  on both sides.
- Settings (profile fields, unit system, novelty preference, wake-lock
  toggle, rest-timer default)
  - `PUT /api/settings/preferences` carries the whole answer, including the
    primary goal, training experience and timezone; those three are optional in
    `preferencesSchema` so an older client that omits them preserves what is
    stored instead of blanking it, and the goal/experience rules come from
    `src/lib/onboarding/profile.ts` rather than a second copy.
  - `effortScale` is optional in `preferencesSchema` and `onboardingSchema` for
    the same reason: no screen sets it any more (every set is rated Hard, Right
    or Easy), the form leaves it out of what it sends, and a client that still
    sends it is accepted while one that omits it keeps the stored value.
  - The display name saves beside it through `PUT /api/settings/account`: it
    lives on `users`, not on the profile that PUT replaces, and it shares
    `displayNameSchema` with the two WebAuthn registration routes. On success
    the sheet invalidates `authKeys.all`, which has the account provider ask
    the server again for the session `/today` greets from (§2, Account scope),
    and calls `router.refresh()` for the Server Component that passed the name
    down.
- Exercise editing (user-created/edited exercises)
- Profile fields
- Manual planning (creating/editing a `training_cycle`/`workout_day`/
  `planned_exercise` by hand, source=`manual`)
- Inspiration metadata (M5 — title/notes on an inspiration entry)

Logger inputs (set completion fields: reps/load, and the Hard/Right/Easy tap) are NOT RHF forms —
they're fast, direct-manipulation controls (steppers, selects, taps) feeding
directly into the op queue per-field, not a submitted form with validation
round-trip. RHF is for structured, multi-field, submit-once forms; the
logger's one-tap-at-a-time interaction model is a different UI class
entirely (PRODUCT_SPEC §13).

## 7. TanStack Virtual

Used only when a concretely large, unbounded-at-render list is justified —
not by default on any list. Currently justified case: **large import
previews** (Excel import can produce ~3,240 candidate rows for review before
commit, PRODUCT_SPEC §11) — virtualizing the preview table body avoids
mounting thousands of DOM rows at once. Not used for the exercise library
(paged server-side, §5, so the rendered list grows only by the pages the user
asks for) or any other current list — server-side pagination already
bounds render size elsewhere, making virtualization redundant there.

## 8. Test list

- Query key factory: `list(filters)` produces distinct keys for distinct
  filter objects; `detail(id)` stable across re-renders with same id.
- Targeted invalidation: invalidating `detail(id)` does not refetch unrelated
  `detail(otherId)` queries (RTL + TanStack Query test harness).
- Optimistic set-completion: UI reflects the change before the network
  request resolves; rollback restores prior value on a simulated Route
  Handler error for a case where rollback is expected to be reachable (e.g.
  a validation 4xx surfaced before the op reaches the durable queue path).
- Finish-workout non-optimistic: UI stays in a pending/confirming state
  until the server (or durable local-queue) confirmation resolves; never
  flips to "finished" from the mutation call alone.
- Table server-ops: changing sort/page/filter state updates the query key
  and the mocked Route Handler receives the expected params (page, size,
  sort, filter) — regression guard against accidental client-side
  refiltering (`tests/dom/library-server-ops.test.tsx` for the library list).
- Form validation parity: a shared Zod schema rejects the same invalid input
  on both the RHF client form and the Route Handler (single source of
  schema truth, tested from both sides).
- Virtual list: import preview with N rows only renders a bounded window of
  DOM nodes regardless of N (smoke test at a large N).
