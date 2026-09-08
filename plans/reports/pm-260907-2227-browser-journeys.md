# Acceptance-matrix browser journeys — 2026-09-07

Status: DONE_WITH_CONCERNS

## Outcome

The plan controls, the coach preferences and the late-offline recovery have now
been driven through a real browser against the production artifact. Ten new
journeys run in `pnpm start:standalone` on `:3100` — the standalone bundle
`pnpm verify` produced, not a dev server — with `ENABLE_AI=false` and
`ENABLE_EMBEDDINGS=false` pinned by the Playwright web server. The full suite is
**42 passed in 49.6s**, so the pre-existing auth, library, offline-workout,
planning, PWA and workout API specs stayed green alongside them.

Four acceptance-matrix rows are now covered end to end, four in part and four
not at all. Every gap is the same gap: it needs a model turn, and this process
cannot produce one without a real provider call. Nothing has been run on a
phone, no deployment happened, and the authorized live smoke test has not been
run.

## What the journeys prove

**`e2e/plan-controls.spec.ts` (7 journeys).**

- Taking rest today brings the nearest later rest day in the same plan week
  forward: day 0 becomes "Rest day", the two named workouts appear on the two
  following days in their original order, and `starts-on-input` is unchanged.
- A move that would land a workout on a weekday the user does not train keeps
  the confirmation disabled until the exception is acknowledged explicitly.
- A plan week with every day booked explains that there is no later rest day to
  bring forward instead of moving anything.
- Reset holds the replacement at the draft: the confirmation says the current
  plan stays in place until approval, the summary names the deterministic
  source, a second page still shows the old cycle `Active` and the replacement
  `Draft`, and approving swaps them.
- A started workout closes both controls and says why. A forged
  `POST /api/cycles/{cycleId}/changes/apply` carrying a request id the server
  never recorded is refused, and refused without a 5xx.
- Two tabs previewing the same move both get a preview; the first confirmation
  applies it and the second is told the plan changed. The plan moved once.
- An instance with no model behind it says so on the coach screen — the
  composer is present but disabled and the status line explains why — while the
  rest-day control and starting a workout still work.

**`e2e/coach-preferences.spec.ts` (2 journeys).** The coach is renamed and
re-toned through the real controls, the choice survives a reload, and
`/api/onboarding/status` — the read every screen takes the name from — returns
it. A blank name is refused at the field and leaves the saved name intact.

**`e2e/workout-recovery.spec.ts` (1 journey).** A workout started on a
disconnected device against a plan a second device then moved: the badge reports
the failed sync, the sheet offers the original schedule rather than a dismiss,
and the confirmed recovery puts the session in history **exactly once**.

## The one fix the run needed

`planning.spec.ts` failed on its second registration with "Too many requests".
That was not a product defect and not a regression in the new code. The auth
limiter allows 20 ceremonies a minute per client address, `TRUSTED_PROXY_HOPS`
defaults to 1, and a browser talking straight to localhost sends no
`X-Forwarded-For` — so every spec file shared the single "unknown" bucket and
spent one allowance between them. Ten more registering journeys pushed the suite
over the ceiling, and the cost landed on whichever spec ran next.

`e2e/support/client-address.ts` gives each spec file its own address from the
RFC 5737 documentation range, which is the shape a deployment behind an
appending proxy already has: two people registering from two networks do not
spend each other's budget. A direct probe of the running server confirmed the
bucketing before the change was trusted — 20 requests from one forwarded address
accepted, the 21st `429`, a different address unaffected. No coverage was lost:
the limiter's own behaviour is a unit-tested contract and no journey asserts on
it.

## Coverage and gaps

| Journey                                   | Browser evidence                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Existing manual plan → Ask Kai → question | None — needs a model                                                                                 |
| Change personality/name                   | Saved, reloaded, readable by the shared status read; the name on a visible entry point needs a model |
| No workout history                        | None — needs a model                                                                                 |
| Ask to change future plan                 | None — needs a model                                                                                 |
| Started workout → reset/affected edit     | Covered, including the forged apply                                                                  |
| Reset → provider failure/cancel           | Cancel and approval covered; the provider failure needs a model                                      |
| Skip → nearest same-week rest             | Covered                                                                                              |
| Skip → no rest/unavailable day            | Covered, both branches                                                                               |
| Two tabs/devices and stale proposal       | Covered for the manual control; a stale coach proposal needs a model                                 |
| Late offline start/sets after plan change | Covered, and the recovered session lands exactly once                                                |
| AI off/provider down/offline              | AI-off covered; provider-down proven by DOM and route tests only                                     |
| Delete thread                             | None — deleting needs a thread, which needs a model                                                  |

## Concerns

- **The conversation rows cannot run in this process.** `getAiGateway()` picks
  OmniRouter whenever `ENABLE_AI` is on, and the deterministic fake is bindable
  in-process only (`setAiGatewayForTests`). Covering the five model-dependent
  rows in a browser needs either a real provider call — not authorized here — or
  a new env-selected deterministic-gateway boot seam. That is a product-surface
  decision, so it is left to the owner rather than added unilaterally.
- **The legacy queue shape is still integration-tested only.** The browser
  journey starts a workout on the current build; an operation recorded before
  provenance existed is covered by integration tests, not a browser.
- **Headless Chromium is not a phone.** The offline journeys drive
  `context.setOffline`, a virtual authenticator and a second browser context.
  Real passkeys, iOS Safari and airplane mode remain unverified.

## Verification

| Gate                | Result                                                           |
| ------------------- | ---------------------------------------------------------------- |
| Full browser suite  | 42 passed (49.6s), 10 new                                        |
| Production bundle   | `pnpm verify` passed, including `next build` and `serwist build` |
| Typecheck           | Clean                                                            |
| Lint                | Clean                                                            |
| Formatting          | `prettier --check` clean over e2e and the Playwright config      |
| Phone / real device | Not performed                                                    |
| Live smoke test     | Not run                                                          |
| Deployment          | None                                                             |

Status: DONE_WITH_CONCERNS
Summary: ten production-browser journeys cover the plan controls, the coach
preferences and the late-offline recovery; the suite is green at 42 tests after
giving each spec file its own client address for the auth limiter.
Concerns: the five model-dependent acceptance rows still have no browser
evidence, the legacy queue shape is integration-tested only, and no phone,
deployment or live-model verification has happened.
