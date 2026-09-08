---
title: Acceptance-matrix browser journeys
date: 2026-09-08
summary: Ten production-browser journeys cover the plan controls, coach preferences and late-offline recovery; the suite is green at 42 after each spec got its own client address for the auth limiter.
---

# Acceptance-matrix browser journeys

## What happened

Drove the plan controls, the coach preferences and the late-offline recovery through a real browser against the production artifact — the standalone bundle `pnpm verify` produced, served by `pnpm start:standalone` on `:3100`, with `ENABLE_AI` and `ENABLE_EMBEDDINGS` off. No dev server stood in for it. Ten new journeys across three spec files; the whole suite is 42 passed in 49.6s, so the pre-existing auth, library, offline-workout, planning, PWA and workout API specs stayed green.

The plan-control journeys are the interesting ones. The rotation is asserted by exact day order and an unchanged start date, not by "something moved". A move onto an untrained weekday keeps the confirmation disabled until the exception is acknowledged. A fully-booked plan week explains that there is no later rest day rather than moving anything. Reset holds the replacement at the draft, and a second page proves the old cycle is still `Active` while the replacement is still `Draft`. A started workout closes both controls, and a forged apply carrying a request id the server never recorded is refused without a 5xx. Two tabs both preview the same move; the second confirmation is told the plan changed, and the plan moved once. And on an instance with no model behind it, the coach says so while logging and planning still work.

## What I learned

Three UI facts only a browser would have told me. Manual and blank plans mark every one of the 14 days as a workout, so a two-workout cycle has to toggle rest on the remaining twelve or the rotation has nothing to bring forward. The confirmation line after a rotation lives inside the workout card that the refreshed snapshot replaces, so the durable assertion is the rest card appearing, not the message staying. And the replacement summary is only returned when the reset actually plans a new cycle — a leftover onboarding draft is reused instead, so that draft has to be discarded first or the assertion has nothing to read.

The one failure was not a product defect. `planning.spec.ts` met "Too many requests" on its second registration, because the auth limiter allows 20 ceremonies a minute per client address, `TRUSTED_PROXY_HOPS` defaults to 1, and a browser talking straight to localhost sends no `X-Forwarded-For` — so every spec file shared the single "unknown" bucket. Ten more registering journeys pushed the suite over the ceiling and the cost landed on whichever spec ran next. Giving each spec file its own documentation-range address restores the production shape, where two people registering from two networks do not spend each other's budget. I probed the running server before trusting that: 20 requests from one forwarded address accepted, the 21st `429`, a different address unaffected.

## What is still not proven

The five model-dependent acceptance rows — ask a question, the visible cross-screen coach name, the no-history answer, a validated plan-change diff, a provider failure and thread deletion — have no browser evidence, and cannot get any in this process. `getAiGateway()` picks OmniRouter whenever `ENABLE_AI` is on and the deterministic fake is bindable in-process only, so covering them means either a real provider call or a new env-selected gateway boot seam. The second is a product-surface decision, so I left it to the owner rather than adding it on my own judgement.

Also unproven: the legacy pre-upgrade queue shape is still integration-tested rather than browser-tested, and headless Chromium is not a phone — real passkeys, iOS Safari and airplane mode remain untested. No deployment, no live smoke test.
