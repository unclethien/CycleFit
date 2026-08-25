# Decision: Build CycleFit from scratch (openGym as UX reference only)

Date: 2026-08-24 · Status: **Accepted by user (2026-08-24) with amended MVP scope** · Source: /ak-brainstorm --advice + kongming counsel

## User decision on MVP scope (overrides counsel's sequencing below where they conflict)

- **MVP includes:** foundation, Excel import, exercise library, workout logger,
  **offline sync**, deterministic engine + cycle review, **AI planner** (OmniRouter +
  FakeGateway, plan review/approval).
- **Post-MVP:** Inspiration Inbox (URL/video pipeline, candidate matching).
- **Offline sync is MVP-critical, not deferrable:** user's gym has no internet, so
  offline-safe logging is a prerequisite for dogfooding at all. It ships WITH the
  logger milestone (contradicts counsel's "build offline late" — that advice assumed
  gym LTE, which doesn't hold here).
- Sequencing insight retained: AI planner consumes the cycle review, which needs
  ≥14 days of real logs. Logger+offline ships first; engine and AI gateway get built
  DURING the 14-day logging window (the calendar gate provides that time for free).

## Verdict

**Go: build from scratch.** Do not fork or extend openGym. Treat it as a field-tested
feature checklist and UX blueprint for the commodity-tracker portion, per spec §4.

## Amendment (2026-08-24, /ak-advise): PWA confirmed over native mobile app

- User considered native app for offline phone storage + sync-on-reconnect. Advised
  PWA covers it: IndexedDB queue (disk, survives close/force-quit/reboot), sync on
  next open, idempotent operation IDs. Installed iOS PWAs exempt from 7-day eviction;
  call `navigator.storage.persist()`. Offline window is hours (one gym session,
  home-wifi sync same day) — smallest possible exposure.
- iPhone primary + no Apple signing costs → native ruled out by user's own constraints.
- Decision: **dogfood PWA for first 14-day cycle at real gym**; revisit (via Capacitor
  wrapper, same codebase) ONLY if concrete failure: lost set, broken timer on screen
  lock, janky logging. No preemptive Capacitor.
- Trust investments: unsynced-count badge on Today, timestamp-based timers, Wake Lock.
- Known limit accepted: no background sync while app closed (iOS PWA); syncs on open.

## Amendment (2026-08-24, /ak-advise): whole-app upfront planning, phased execution

- User decision: plan ENTIRE app upfront in full detail (architecture docs + per-phase
  task plans for all phases), execute phase by phase. Advisor preference (just-in-time
  detail for later phases) noted and overridden by user — recorded as trade-off.
- Mitigations adopted: assumptions section in every phase plan; revision pass over
  affected later-phase plans at each milestone boundary; volatile details (file paths)
  kept out of far-future plans; full data model (incl. ai_runs, inspirations tables)
  designed in DATA_MODEL.md upfront regardless of feature timing.
- Escape hatch: if 2 consecutive revision passes rewrite >50% of a future phase's
  tasks, drop M5+ plans to outline depth.
- Phase sequencing (settled): M0 foundation → M1 Excel import/KB → M2 logger+offline
  sync → M3 engine+cycle review → M4 AI planner (= MVP) → M5+ Inspiration Inbox etc.

## Amendment (2026-08-24, plan red-team + user re-sequencing)

- Red-team (kongming): conditional GO; 19 defects; all fixed in plan/docs same
  day (offline cold-start client-shell for /today+logger, 401-safe drain,
  schema-ownership holes, embeddings-dimension probe, e2e journey list
  materialized as PRODUCT_SPEC §27, etc.).
- **User decision: the FIRST cycle is AI-generated at onboarding** (Phase 3;
  onboarding-only inputs; validated + transactionally approved; deterministic
  template as ENABLE_AI=false/failure fallback; manual builder = edit
  surface). Phase 5 becomes review-driven adaptation reusing Phase 3's
  gateway/schema/gate/approval.
- Contingency re-derived: old 2026-09-14 openGym-stopgap trigger was
  unreachable by the plan's own math. New trigger: first dogfoodable workout
  by **2026-10-15**, else cut to template first cycle (not a date slip).
  openGym remains deep fallback only.
- Workbook license (personal use, Strength to Overcome): keep untracked
  (.gitignore in Phase 1), copy to host manually; details docs/DATA_SOURCES.md.

## Rationale (architecture, not license)

- openGym persists to **JSON files in `./data` — no database at all**, minimal Node
  backend, React 19 + Vite + Zustand. CycleFit's three differentiators (deterministic
  cycle-review engine, allowed-actions AI coach, pgvector-matched Inspiration Inbox)
  all live in exactly the layers openGym doesn't have (relational DB, server domain
  layer, embeddings).
- "Extending" openGym = replacing persistence + backend + frontend state = a rewrite
  wearing a fork costume; the only reusable asset would be UI code, the cheapest part
  to rebuild.
- AGPL is a **weak argument** for a private household deployment — do not use it as
  the rationale. Keep zero-source-contact anyway as hygiene (future permissive-license
  publication / portfolio derivation questions). wger is also AGPL-3.0, so it offers
  no licensing advantage; its Django data model won't carry CycleFit's modality
  discriminators or idempotency contract — re-rejected.

## Evidence

- Repo: greenfield (one commit containing only `.gitattributes`; the Excel
  workbook is present on disk but untracked — keep it untracked, see workbook
  license note in docs/DATA_SOURCES.md).
- openGym: 4k+ stars, active, AGPL v3; rest timers, PR detection, linear/Greyskull/
  double progression, supersets, passkeys, PWA offline, importers (FitNotes, Strong,
  Hevy, Apple Health), 1,324-exercise static dataset. No AI, no DB, no adaptive cycles.
- Excel workbook (`Functional Fitness Exercise Database v2.9`): sheet `Exercises`,
  header at row 16, **~3,240 exercise rows × 31 columns** mapping nearly 1:1 onto the
  spec taxonomy (§20–24). Importer caveats: 15 preamble rows, duplicated column names,
  `Unsorted*` sentinels, demo URLs stored as hyperlink relationships (not cell text).

## Biggest risk in the from-scratch path

**Offline-first sync machinery eating the schedule before any differentiator exists.**
Passkeys/PWA-shell/CRUD are each days; offline-first done "properly" is unbounded.
Secondary risk: the 113-section spec acts as permission to procrastinate on the novel
part (the engine) via legible commodity work.

## Scope discipline (imposed on the spec's MVP)

- MVP redefined as one vertical slice: **"I logged real workouts for 14+ days in
  CycleFit and it produced one deterministic cycle review with real metric values I
  acted on."** Tag every spec section with the milestone it serves or `post-M7`.
- Design for offline in M2 (client UUIDv7 + `occurred_at` + `operationId`, idempotent
  Route Handlers — Server Action IDs are per-build so replay needs Route Handlers);
  **build** offline (service worker, IndexedDB queue) only after the engine has
  consumed real data. Online-only gym logging is fine for dogfooding.
- Engine starts with 5–6 metrics, not ~20: volume per muscle group, e1RM trend,
  adherence, session RPE, stall detection. Rest are additive rows later.
- Strength-only first; other modalities are columns, not migrations, in the
  wide-nullable-table-with-modality-discriminator schema.
- Inspiration Inbox is post-engine, full stop (cheap 70% version if desired: URL +
  manual title → embedding match → approval; video analysis is v2).
- AI coach last; deterministic layer fully validatable with FakeGateway before any
  OmniRouter integration.
- One milestone in flight; each ends in something used in a real gym session that
  week; >50% timebox overrun → cut scope inside the milestone.

## Contingency trigger

Thin logger not dogfoodable by **~2026-09-14** → deploy openGym unmodified as a
stopgap data collector (reading its `./data` JSON is data, not code — no source
contact) and import that JSON later. Never let the engine wait on the tracker for
raw material — the 14-day cycle engine is calendar-gated.

## Honest ROI note

On pure fitness ROI for n=1, the build is not justified — openGym gives ~80% of the
training value today. On the craft/portfolio ledger it is: the deterministic
cycle-review engine is the one differentiator with genuine recurring value and no
market substitute; the AI coach is an architecture experiment; the Inspiration Inbox
is a luxury that may never ship, guilt-free.

## Success metrics

- Real workout logged in CycleFit by end of week 2 (or stopgap running).
- First deterministic cycle review from ≥14 days of real data by ~week 6–8, acted on.
- Still logging every session at week 10.
- Zero days on Inspiration Inbox or OmniRouter before the first cycle review ships.
