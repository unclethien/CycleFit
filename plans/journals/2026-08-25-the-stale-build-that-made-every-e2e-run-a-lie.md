---
title: The stale build that made every e2e run a lie
date: 2026-08-25
summary: "Slice C1 shipped onboarding, the manual cycle builder and the check-in; two bugs only e2e could find, and one green run that was testing yesterday's code"
---

# The stale build that made every e2e run a lie

## What happened

Slice C of Phase 3 was onboarding plus the manual cycle builder plus the whole AI
first cycle. It got split: C1 is everything AI-free, and 4b keeps its own
timebox. The reason was not size. The planner's input **is** the onboarding
answers and the review screen's edit surface **is** the manual builder, so
building 4b first means building against two contracts that do not exist. The
handoff had asked for a live gateway probe before planning around it; the gateway
answered fine, which removed the risk that justified pulling 4b forward at all.

The probe still earned its keep. `response_format: {type: "json_schema", strict:
true}` is genuinely enforced — I fed it a schema requiring `weekNumber: integer`
and `colour: enum[red,blue]` against the prompt "Reply with the plain sentence:
Hello there. Do not output JSON", and got back `{"weekNumber": 1, "colour":
"red"}`. That is constrained decoding, not a model being agreeable. Two other
findings would have bitten on the first call: omitting `stream` returns SSE
rather than a JSON body, so a naive `res.json()` gateway breaks immediately; and
provider, model, cost and latency come back as response headers, not in the body,
which is where `ai_runs` will have to read them.

## The thing I got wrong

I ran the e2e suite after making changes. Twenty-six passed. I nearly moved on.

`pnpm test:e2e` does not build. It serves whatever is in `.next/standalone`, and
the last thing to build that was `pnpm verify` at the very start of the session —
before a single line of mine existed. Every one of those twenty-six tests was
exercising the previous commit.

What caught it was not suspicion. It was a failure screenshot showing the
sentence "Your first 14-day cycle is generated during onboarding, which arrives
in Phase 3." I had deleted that sentence an hour earlier. The artifact was
telling me what it actually contained and I only noticed because it contradicted
something I remembered typing.

The previous session's handoff warned about exactly this shape — "an unapplied
mutation and a broken verification look identical to success" — and I still
walked into the mirror image of it. A green run you have not seen the edit land
for is not evidence.

## What e2e found once it was real

Two bugs nothing else could have caught.

A user who completed onboarding was sent straight back to it. `/today` gates its
redirect on the onboarding status query; invalidating that key leaves the stale
answer in the cache until the refetch lands, so the screen being pushed to read
"not onboarded" and bounced back. Two screens, each convinced the other was where
the user belonged. Priming the key instead of only invalidating it fixes it.

The redirect itself was racy, and this one showed up as a real failure in the
_existing_ library journey rather than as a hypothesis. `/today` is `force-static`
so the check cannot be a Server Component redirect and always runs after
hydration — which means the ordinary screen is interactive for a moment while it
is about to be navigated away from. Playwright's log read "element was detached
from the DOM, retrying". A real user tapping the library link in that window gets
the same nothing. It now renders a screen with nothing on it to click.

## Mutation testing, and two comments that were lies

Forty-seven mutations, each confirmed applied with `grep -cF` before its result
was believed. Forty died on the first pass. Seven survived.

Five were tests that could not tell right from wrong. The best of them: my
group-position test put the superset first on the day, where "number within the
group" and "number within the day" produce the same answer. It asserted 0 and 1
and would have kept asserting 0 and 1 with the logic replaced by the day's
running order. Moving the ungrouped exercise to the front made the two disagree.

Two survivors were not test gaps at all. They were comments claiming a protection
the code did not provide — that writing a `numeric` through `.toFixed(2)` saves
it from a float round-trip. It does not; node-postgres serializes the number to
an acceptable decimal string either way. The mutation was right and I was wrong,
twice, in prose I had written confidently. The code stayed, the claims did not.

One substitution was refused outright because its anchor was not unique. That is
the harness working — it failed loudly rather than reporting a false "survived",
which is the direction this class of mistake needs to fail in.

## The review gate found the one I could not

The check-in is the first thing in this app ever to write to the offline queue.
Which means it is also the first thing that could leave one behind.

IndexedDB is scoped to the origin, not to whoever is signed in, and the server
takes the user from the session cookie rather than from the operation. Sign-out
is a soft navigation, so the module-level sync engine outlives it. Queue a
check-in offline, sign out, let someone else sign in on the same browser, and
their `/today` mounts the provider, fires a drain, and files your bodyweight
against them.

I built that exposure this session and did not see it. The fix — one Dexie
database per user — makes it impossible to express rather than guarded against,
and leaves the departing user's unsynced work intact instead of deleting it.

Fixing it produced a smaller version of the same lesson. My first attempt closed
the old connection when the user changed, which throws `DatabaseClosedError` out
of any drain still unwinding against it — an unhandled rejection, precisely the
failure mode the previous session had already fixed once in this module. The
close was never necessary. Stopping the engine is what ends the old queue's work.

## Decisions

- `user_profiles.onboarded_at` is an explicit stamp, not a derivation from
  whether the answers happen to be populated. Otherwise clearing a goal in
  settings pushes a long-standing user back through onboarding.
- The offline queue is one database per user; sign-out stops the drain but
  neither closes the connection nor clears the queue.
- Activation decides "only a draft goes live" in the UPDATE statement. A
  pre-read cannot: two activations of one draft both see `draft` under READ
  COMMITTED.
- The exercise picker searches names, not vectors — semantic search is behind a
  flag that is off by default and answers 503 on the ordinary path.
- The bottom navigation is deferred. Three of its four destinations do not exist.

## Next steps

Slice D is the logger, and it is where `src/lib/offline/` finally gets its real
consumer. 4b is the AI first cycle, now with a probed gateway and one contract
conflict to settle: the existing `PlanDraftPayload` uses `dayIndex` 1-14 while
`AI_SAFETY.md` gate 1 and the `workout_days` table both use `day_offset` 0-13.

`/workout/[sessionId]` is still a dynamic route that cannot be precached by URL,
and that question is now on its fourth handoff.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
