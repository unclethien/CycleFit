---
title: "CycleFit Whole-App Implementation"
description: "Full-app plan: self-hosted mobile-first PWA workout tracker with deterministic progression engine and AI-assisted 14-day cycles"
status: in-progress
priority: P1
effort: "11-15w"
tags: [cyclefit, pwa, offline, ai, drizzle, pgvector]
blockedBy: []
created: 2026-08-24
---

# CycleFit Whole-App Implementation

## Overview

Greenfield build of CycleFit per docs/PRODUCT_SPEC.md (authority) and the
accepted decisions in `plans/reports/2026-08-24-build-vs-opengym-decision.md`.
Whole-app planned upfront (user decision), executed phase by phase.
**MVP = Phases 1-5.** Phases 6-7 post-MVP.

Architecture authority: docs/ARCHITECTURE.md, docs/DATA_MODEL.md (all-phase
schema fixed now — additive-only after tables carry real data). Research
evidence: `plans/reports/researcher-260824-1805-foundation-stack.md`,
`plans/reports/researcher-260824-1805-pwa-offline.md`.

## Goals

| #   | Goal                                                                                                                                                                                                                       | Priority      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| 1   | Log real workouts offline at a no-internet gym on iPhone (installed PWA), zero lost sets, no duplicates on sync                                                                                                            | P1            |
| 2   | Deterministic engine produces a real cycle review + allowed actions from ≥14 days of the user's own logs                                                                                                                   | P1            |
| 3   | AI planner (via external OmniRouter): generates the FIRST cycle from onboarding (Phase 3) and adapts later cycles from reviews (Phase 5); every draft validated + user-approved; app fully functional with ENABLE_AI=false | P1            |
| 4   | ~3,240-exercise Knowledge Base imported from the Excel workbook with provenance + embeddings                                                                                                                               | P1            |
| 5   | Deployable on TrueNAS SCALE via docker compose from a git clone                                                                                                                                                            | P1            |
| 6   | Inspiration Inbox: video/URL → AI analysis → matched candidate → user-approved KB entry → future plans                                                                                                                     | P2 (post-MVP) |

## Phases

| #   | Phase                                                                                                            | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [Phase 1: Foundation (M0)](./phase-01-start.md)                                                                  | **Completed 2026-08-24** — auth follow-up child plan [`260913-0340-password-signin-and-install-step`](../260913-0340-password-signin-and-install-step/plan.md) (username + password sign-in ahead of passkeys, post-registration install step) planned 2026-09-13, pending                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | [Phase 2: Excel Import and Exercise Knowledge Base (M1)](./phase-02-excel-import-and-exercise-knowledge-base.md) | **Completed 2026-08-25**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3   | [Phase 3: Workout Logger with Offline Sync (M2)](./phase-03-workout-logger-with-offline-sync.md)                 | In progress — logger and AI first cycle shipped; [AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md) implemented server-to-interface with browser evidence for the manual controls and, against a stubbed model endpoint, for the coach journeys; only the authorized live smoke stays unrun. [Profile and greeting](./profile-and-greeting.md) implemented 2026-09-08 — time-of-day greeting, rename through `PUT /api/settings/account`, goal/experience/timezone in Settings, device timezone captured at onboarding; unit, DOM, route and browser suites green (rename → Today greets by the new name runs in `e2e/planning.spec.ts`; 52 journeys against the standalone build). Previous-performance prefill proven in a browser the same day (`e2e/previous-performance.spec.ts`), and the finish sheet now follows the live session instead of the state captured at the tap (`b133f36`). [Knowledge review/publication/grounding](./workout-planner-knowledge.md), phone checks and dogfooding remain open. [Coach bubble and panel](../260907-1605-ai-coach-and-plan-controls/phase-05-coach-bubble-and-panel.md) shipped 2026-09-08: the conversation lives in a floating panel mounted once in the app layout, so a proposal survives navigation and is approved from any screen; 53 browser journeys against the stubbed model |
| 4   | [Phase 4: Deterministic Engine and Cycle Review (M3)](./phase-04-deterministic-engine-and-cycle-review.md)       | Implemented, real-data gate open — the progression engine shipped 2026-09-05 as Phase 4 of `plans/260903-0934-opengym-look-on-cyclefit/` (`b0d8d53`, `a8769ae`; a port of openGym's progression module); cycle review, records, allowed actions and the deterministic next cycle shipped 2026-09-08 through [Cycle review and deterministic next cycle](../260908-1639-cycle-review-and-deterministic-next-cycle/plan.md) (`4d2acd4` … `db3c74c`; 55 browser journeys, old cycle completes and the next activates with AI off); only the real-data review after fourteen days of logs stays open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5   | [Phase 5: AI Planner (M4 — MVP complete)](./phase-05-ai-planner.md)                                              | Implemented, real-data gate open — child plan [`260908-1827-review-driven-ai-next-cycle`](../260908-1827-review-driven-ai-next-cycle/plan.md) shipped 2026-09-08 (`e09da67`…`cd85fb3`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 6   | [Phase 6: Inspiration Inbox (M5)](./phase-06-inspiration-inbox.md)                                               | Implemented 2026-09-09 — child plan [`260908-2226-inspiration-inbox`](../260908-2226-inspiration-inbox/plan.md) shipped (`c0561c4`, `10be360`); live vision role probed 2026-09-09 (`agy/gemini-3.8-flash-medium`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 7   | [Phase 7: Workout Refresh and Enhancements (M6)](./phase-07-workout-refresh-and-enhancements.md)                 | Implemented 2026-09-09, device and dogfood gates open — child plan [`260909-0947-workout-refresh-and-enhancements`](../260909-0947-workout-refresh-and-enhancements/plan.md) shipped (`a43146a`, `bd3d862`, `519946a`): refresh, Strong CSV, analytics, push, four strategies; 68 browser journeys against the standalone build; installed-iPhone push and a fresh-cycle dogfood remain unverified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Dependencies: strictly sequential 1→2→3→4→5; 6 depends on 2+5; 7 depends on 6.
Real-world gate: Phase 4 review needs ≥14 days of logs — build Phase 4 code
DURING the dogfooding window that starts the moment Phase 3 ships.

**Current execution decision (2026-09-07):** continue Phase 3 with
[AI Coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md):
named coach conversation/profile preferences, untouched-plan reset and online
same-week rest-day rotation. This supersedes the post-dogfood rescheduling deferral
for this bounded control only. The new plan is pending, not implemented.
Knowledge work remains in slice 4c with qualified review and grounding gates open.
Whole-app Phase 4 still owns cycle review; Phase 5 owns review-driven adaptation;
Phases 6–7 remain post-MVP. Keep the original dogfood deadline and deferred device gates.

Readiness amendment (2026-09-07): the user accepted explicit legacy offline-start
recovery, bounded deterministic edit permissions using existing prescriptions, and
separate enforced chat budgets/cancellation. Child estimate is now 10–16 engineering
days (previously 8–12); no date extension or implementation completion is implied.

Coach and plan-controls progress (2026-09-08): the child plan's four packages are
implemented — coach preferences and persistence, the reset and same-week rest-day
rotation on the server behind a recorded-request and cycle-lock protocol, the coach
turn with its deterministic edit-permission layer, and the conversation, proposal
review and named entry points. Ten browser journeys now run against the production
standalone bundle with `ENABLE_AI=false`; the bundle passed `pnpm verify`
(1842 unit/component tests). The
[security and data-integrity review](../reports/security-260908-0927-coach-plan-authority.md)
found no critical or high issue: a model reply can only name a server-computed
offer, apply recomputes the change under the same `training_cycles` row lock that
session start takes, and a late offline workout is recovered through an
HMAC-bound token that cannot deliver it twice. It filed five findings — worst was a
one-click discard of queued logged sets with no confirmation — and all five plus
the two defense-in-depth notes are fixed with tests in `a3d23fe`: discarding a
queued operation now takes a confirming tap that names what is lost, deleting a
conversation withdraws any proposal it left open, the prompt fence strips the
variants a model still reads as a tag, the recovery route limits before it
authenticates, a stale request retires its edit draft, and two statements now
name the owner and the day they write. Two of the three provider-free
acceptance items are now closed as well: a chat deadline no longer borrows the
planner's budget (proven by running the coach's whole 45 seconds off the clock
in `tests/unit/omnirouter-gateway.test.ts`), and an exercise the engine cannot
raise yet now tells the coach why in the server's own words — reasons
`computeEditOffers` had always computed and nothing had ever read. Browser
evidence for the model-dependent rows now has a harness rather than a plan: an
OmniRouter-compatible stub server the app reaches through
`AI_GATEWAY_BASE_URL`, so the real gateway runs with no provider call and no
test-only code in the shipped bundle. Seven coach journeys and a pre-upgrade
recovery journey run against it, and the whole browser suite is green at 51
tests against the production standalone artifact: a question that changes
nothing, a reply naming an option the server never minted (the turn fails and
records no proposal), a plan with nothing logged that gets the server's own
reason rather than a guess, a proposal applied only on approval and the same
one rejected, a provider outage beside a working rest-day control, a deleted
thread that withdraws what it proposed, and a start queued without provenance
that still reaches recovery without duplicating the moved workout. All seven of the child plan's acceptance
boxes are now checked. Still unproven: structural group/order/frequency edits,
and any phone, passkey, airplane-mode, deployment or live-model check. Knowledge review, publication and grounding remain separate open Phase 3
gates that this slice does not touch.

**Prior execution decision (2026-09-05):** continue Phase 3 with
[slice 4c](./workout-planner-knowledge.md), not a replacement plan. Open WebUI
is the research workspace (LAN-primary, HTTPS-fallback); CycleFit owns reviewed
knowledge and still calls OmniRouter for workout generation. Hardware testing
is deferred by user, not waived. Phase 4 consumes the extended prescription
contracts; Phase 5 reuses the knowledge/policy layer for review-driven adaptation.
The original dogfood date remains unchanged; surface any forecast conflict
rather than silently extending it. Added scope is estimated after research and
policy review, not hidden inside the old 4b timebox.

Research progress (2026-09-06): slice 4c step A now has a draft
[evidence matrix](./research/training-evidence-matrix.md) and
[review rubric](./research/knowledge-review-rubric.md). Full-text appraisal,
qualified policy review remain pending. The selected local Qwen
[baseline pilot](./reports/test-260906-1224-qwen-extraction-pilot.md) completed
33 exploratory outputs, with 15 structural passes and 18 failures; E09 is gated.
The [schema-constrained comparison](../reports/test-260906-1229-qwen-schema-comparison.md)
improved full mechanical passes to 30/33, but semantic errors and three
cross-field failures still prevent acceptance.
No knowledge publication, app runtime integration or phase completion is implied.

Frequency progress (2026-09-06): the separately authorized
[schedule-preference slice](./workout-frequency.md) is implemented in the
worktree and verified. The [structured-prescription checkpoint](./structured-prescriptions.md)
now implements groups, individual targets, roles and tempo through the offline
logger and passes local regression verification. Both belong to Phase 3 slice 4c; reviewed
knowledge, workload policies and the combined acceptance gates remain open.

Knowledge infrastructure progress (2026-09-06): [storage/retrieval](./knowledge-infrastructure.md)
is implemented and verified locally. Candidate writers cannot approve content;
no corpus is published or connected to generation. Qualified review, publication
tooling and grounding remained separate unfinished gates at that checkpoint.

Publication tooling progress (2026-09-07): C3's maintenance command is implemented
with database-enforced read-only preview, explicit reviewed publication, atomic
replacement and replay protection. See the
[operator guide](../../docs/training-knowledge-publication.md) and
[verification report](../reports/test-260907-1530-knowledge-publication.md).
No real corpus was published or connected to generation. Qualified review,
baseline policies and runtime grounding remain open; Phase 3 is still in progress.

Open WebUI import check (2026-09-07): the recorded
[pilot](./reports/test-260906-1224-qwen-extraction-pilot.md) sent bounded source
summaries in inference requests, not persistent file/knowledge uploads. No import
by the assistant is recorded. Exercise catalog import was into CycleFit's database,
not WebUI. Manual uploads by the user have not been checked remotely.

Deployment progress (2026-09-13): goal 5 is met. CycleFit runs from a git clone
on the Ubuntu 26.04 LTS VM the user created on TrueNAS SCALE (4 vCPU, 8 GiB,
single 80 GB disk; Docker Engine 29 + Compose plugin), with `/srv/cyclefit/`
bind mounts for Postgres, media and backups, AI on, embeddings and push off, and
a Cloudflare Tunnel in front (`TRUSTED_PROXY_HOPS=1`, no inbound port). Evidence:
`docker compose config` valid, both services healthy, `/api/health` returns
`{"status":"ok"}` locally and over HTTPS through the tunnel, 3240 exercises
imported from the workbook (3242 seen, 2 skipped, 0 failed), `docker compose
down` (no `-v`) then `up -d` left the catalog and the import run intact, and
`scripts/backup.sh` produced a pg_restore-verified dump plus a media archive.
The deploy exposed two defects, both fixed: the runbook's import command named a
workbook that is gitignored and absent from the image (now a bind-mounted
one-off run), and the runtime image lacked the source modules and `zod` the
importer's schema imports reach — `next.config.ts` tracing now covers them,
pinned by `tests/unit/runtime-image-tracing.test.ts` (`2ff424e`). Still open:
passkey registration and login have not been exercised on the deployed instance
because the user decided to add username/password sign-in before onboarding, no
real workout is logged there yet, and the install ISO is still attached to the
VM. The continuation handoff was removed — the deployment it covered is done.
Runbook: [`docs/TRUENAS_DEPLOYMENT.md`](../../docs/TRUENAS_DEPLOYMENT.md), which
now carries the VM variant, the Cloudflare Tunnel variant and both fixes.

## Revision-pass protocol (user decision 2026-08-24)

1. When a phase completes: re-read the **Assumptions** section of every
   later phase file; diff against what actually shipped.
2. Update invalidated assumptions/tasks in later phase files BEFORE starting
   the next phase. Record notable changes in the phase file under
   `## Revision Log`.
3. Completed phase files are immutable records — never retro-edit.
4. **Escape hatch:** if 2 consecutive revision passes rewrite >50% of a future
   phase's tasks, drop Phases 6-7 to outline depth (decision report records
   this pre-approval).

## Contingency (amended 2026-08-24 after red-team + user decision)

User decision: the FIRST cycle is **AI-generated at onboarding** (Phase 3) —
no manual first cycle, no openGym stopgap as the planned path. Trigger: first
dogfoodable workout (AI-generated cycle, offline logging) by **2026-10-15**;
if AI-first-cycle work threatens that date, cut to the deterministic template
first cycle (built anyway as the ENABLE_AI=false fallback) and keep the date.
openGym stopgap remains only as a deep fallback if Phase 3 itself slips badly.
Never let Phase 4 wait on raw material.

## Success Criteria

- [ ] Real workout logged in CycleFit at the gym (airplane-mode verified) — target: by end of Phase 3
- [ ] 0 lost sets, 0 duplicates across first dogfood cycle (op-ledger audit)
- [ ] First deterministic cycle review from ≥14 days of real data, acted on
- [ ] AI plan draft validated, reviewed, transactionally approved; invalid drafts cannot activate; FakeGateway covers all CI paths
- [ ] `pnpm verify` green; e2e suite covers the PRODUCT_SPEC.md §27 journey list (incl. offline cold-start)
- [x] TrueNAS compose deploy: persistence survives `down` (no `-v`) + `up` — done 2026-09-13 on the TrueNAS VM (commit 2ff424e; see Deployment progress)
- [ ] Zero breaking migrations to Phase 2-3 tables during Phases 4-5

## Red Team Review

Adversarial review 2026-08-24 (kongming, full doc+plan sweep): conditional GO;
19 defects, all resolved same day. Highlights: offline cold-start client-shell
for /today+logger (was RSC-contradicted), 401-safe drain + discard escape
hatch, 4 schema-ownership holes closed, embeddings-dimension probe moved to
Phase 2, e2e journeys materialized (PRODUCT_SPEC §27), contingency re-derived.
Evidence: task transcript + decision-report amendment.

## Validation Log

### Session 1 — 2026-08-24

Verification: greenfield repo (no code paths to check); external claims
verified live by 2 researchers; workbook verified by direct inspection;
cross-file sweep clean (3 stale refs fixed). Claims checked: cross-doc
consistency full pass. Failed: 0.

Decisions (user, via interview):

1. **Registration**: invite-only after first user → user_invites table,
   admin invite links (Phase 1).
2. **Exposure**: PUBLIC domain (e.g. Cloudflare Tunnel) → rate limiting +
   request-size caps IN MVP (Phase 1); PASSKEY_RP_ID = public domain.
3. **First-cycle draft editing**: inline target edits in Phase 3 (not just
   approve/regenerate); Phase 5 extends the same flow.
4. **Template first cycle**: shape auto-picked by available days
   (2-3 full-body / 4 upper-lower / 5-6 PPL+).

Earlier same-session user re-sequencing (recorded in decision report):
FIRST cycle is AI-generated at onboarding (Phase 3); contingency re-derived
to 2026-10-15 with template-cut (not date-slip) response.

### Whole-Plan Consistency Sweep

Post-propagation grep sweep over plan + docs for superseded terms
(old contingency date, old enum names, manual-first-cycle wording, stale
§-refs, prompt names): clean. `ak plan validate`: OK. Unresolved
contradictions: none.

<!-- slug: cyclefit-whole-app-implementation -->
