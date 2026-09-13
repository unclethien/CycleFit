# Source review — 2026-09-13

The accepted scope now includes **focused workout mode with an overview option**. This is an intentional adoption from openGym, alongside six confirmed flow repairs. Supersets/circuits remain grouped, and navigation must preserve unfinished inputs, timers and queued operations.

This report is read-only. Evidence comes from CycleFit `57c76e8`, pinned openGym `c42ba6b98e3776af5981f20c05ba392238799670`, the design-system document, NOTICE, completed port plan and current outcome contract. No files changed, tests/builds run, database actions or browser verification performed. “Defect” describes current behavior; introduction commits were not investigated.

**Six confirmed repairs**

**1. P1 — Support password accounts during reauthentication**

CycleFit creates password accounts and presents passkeys as optional in [register-form:118](../../../src/features/auth/register-form.tsx:118). However, queued-change recovery exclusively calls `ceremony.authenticate()` at [reauthentication-prompt:40](../../../src/features/offline/reauthentication-prompt.tsx:40), with only passkey controls at [line 96](../../../src/features/offline/reauthentication-prompt.tsx:96). Password-only users lack an action in this recovery prompt.

Upstream’s [Login.jsx:76](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Login.jsx#L76) is passkey-first; copying that assumption does not fit CycleFit’s account model.

- **Desired:** offer password authentication and optional passkeys, then verify the authenticated identity against the original queue owner.
- **Targets:** `reauthentication-prompt.tsx`, shared authentication UI where useful. Retain the comparison and resume boundary at [line 60](../../../src/features/offline/reauthentication-prompt.tsx:60).
- **Test owner:** auth/offline. Cover password-only recovery, wrong account, failed authentication and cancellation. No scenario may delete, reassign or drain another account’s queue.
- **Classification:** supported-workflow defect, requiring security-focused review.

**2. P1 — Activate the draft the user actually reviewed**

Saving form state occurs independently at [cycle-editor:261](../../../src/features/cycles/cycle-editor.tsx:261). Activation posts only the cycle ID at [line 285](../../../src/features/cycles/cycle-editor.tsx:285); its button checks only activation pending state at [line 507](../../../src/features/cycles/cycle-editor.tsx:507). The endpoint activates the stored cycle at [activate/route:35](../../../src/app/api/cycles/[cycleId]/activate/route.ts:35).

Consequently, editing an existing draft and immediately starting it can activate the previous saved version. Upstream directly updates its store through [RoutineEdit.jsx:26](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/RoutineEdit.jsx#L26), so its editor does not have this unsaved-form split.

- **Desired:** keep explicit Save then Start; require a successfully saved, unchanged draft, explain unsaved state, reset the saved baseline after success and prevent overlapping mutations.
- **Targets:** `cycle-editor.tsx`; preserve the separate activation endpoint and immutable active-cycle model.
- **Test owner:** cycles. Modify dates, targets and groups; activation must never silently use older values. Failed saves retain edits and cannot advance to activation. Include dirty-navigation protection.
- **Classification:** displayed/saved-state correctness defect.

**3. P2 — Make the Start destination actionable**

The centre tab says Start and links to `/workout` at [bottom-nav:137](../../../src/features/navigation/bottom-nav.tsx:137). Without an active session, [workout-screen:404](../../../src/features/workouts/workout-screen.tsx:404) shows “No workout in progress” and “Back to today,” even with a planned workout available.

Upstream starts the scheduled routine through [TabBar.jsx:18](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/components/TabBar.jsx#L18), otherwise displaying a usable chooser at [Workout.jsx:25](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Workout.jsx#L25).

- **Desired:** idle `/workout` presents today’s planned session and primary Start action, with explicit rest/completed/no-plan states.
- **Targets:** `workout-screen.tsx`, `workout-card.tsx`; reuse the durable [start path:142](../../../src/features/today/workout-card.tsx:142) and `start-workout.ts`.
- **Test owner:** workout/offline. Start and Resume, cached offline entry, storage failure, duplicate taps and recovery availability.
- **Classification:** primary-action dead end. Freestyle remains outside this repair.

**4. P2 — Preserve Coach state across panel expansion**

Draft, sending, failure and proposal state belong to each conversation instance at [coach-conversation:95](../../../src/features/coach/coach-conversation.tsx:95). The panel’s [expand link:169](../../../src/features/coach/coach-dock.tsx:169) navigates to a route mounting another instance at [coach-screen:37](../../../src/features/coach/coach-screen.tsx:37). The hidden panel retains its state, but the full-screen host does not receive it.

**No upstream Coach counterpart exists.**

- **Desired:** expansion changes presentation while preserving the same draft, selected conversation, request and unresolved proposal.
- **Targets:** `coach-conversation.tsx`, `coach-dock.tsx`, `coach-screen.tsx`, potentially `coach-panel-store.ts`.
- **Test owner:** Coach. Expand with unsent text, during a response and with a pending proposal; return between hosts without duplicated requests or missing review.
- **Boundary:** retain explicit approval and fresh queue checks at [coach-proposal-review:95](../../../src/features/coach/coach-proposal-review.tsx:95).
- **Classification:** presentation-continuity defect.

**5. P2 — Restore Settings paths to setup and install help**

Onboarding promises later editing in Settings at [onboarding-form:226](../../../src/features/onboarding/onboarding-form.tsx:226). Settings links to onboarding only when `availableDays == null` at [preferences-screen:464](../../../src/features/settings/preferences-screen.tsx:464). Normally onboarded users lose the link, while session length, variety and restrictions remain in [onboarding-form:335](../../../src/features/onboarding/onboarding-form.tsx:335).

Installation guidance supports reopening at [install-guidance:71](../../../src/features/pwa/install-guidance.tsx:71), but has no Settings caller. Upstream retains install help at [Settings.jsx:190](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Settings.jsx#L190); it has no equivalent CycleFit onboarding flow.

- **Desired:** always expose training setup and install help, reusing existing routes/components.
- **Targets:** `preferences-screen.tsx`; existing onboarding and installation surfaces.
- **Test owner:** Settings/onboarding/PWA. Fully onboarded users can revise all setup fields; dismissed install help remains reachable; reopening setup preserves answers and does not generate another cycle when one exists.
- **Classification:** discoverability defect.

**6. P2 — Enable native password-form submission**

Login and registration place fields directly beneath `<main>` at [login-form:64](../../../src/features/auth/login-form.tsx:64) and [register-form:113](../../../src/features/auth/register-form.tsx:113). Their primary actions use click handlers, while [Button:31](../../../src/components/controls/button.tsx:31) defaults to `type="button"`. Enter from an input has no form submission path.

Upstream also uses click-driven controls at [Login.jsx:30](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Login.jsx#L30); this is an accessibility repair to CycleFit’s password adaptation, not missing upstream parity.

- **Desired:** native forms and submit buttons; retain validation, invite tokens, autocomplete and password reveal.
- **Targets:** `login-form.tsx`, `register-form.tsx`.
- **Test owner:** auth UI. Enter submits once; reveal/passkey controls do not submit; invalid input remains editable and pending requests cannot duplicate.
- **Classification:** keyboard-interaction defect.

**Accepted adoption: focused workout plus overview**

Upstream displays the current exercise or superset at [Workout.jsx:262](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Workout.jsx#L262), with Prev/Next at [line 279](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Workout.jsx#L279). CycleFit currently maps every block at [workout-screen:599](../../../src/features/workouts/workout-screen.tsx:599).

This is now **in scope**, not an unresolved preference:

- Focus mode presents one exercise or complete superset/circuit group.
- Overview remains available for inspecting the session and selecting a group.
- Navigation preserves unfinished row values, validation state, running/stopped timers and existing operation IDs.
- Changing presentation must not complete a set, restart a timer, enqueue an edit or create duplicate operations.
- Returning to an exercise must display its unfinished inputs accurately. Do not assume hiding/unmounting cards is harmless.
- Keep explicit finish/abandon controls, pain/substitution actions, progression explanations and offline recovery.

**Targets:** `workout-screen.tsx`, `exercise-card.tsx`, `set-row.tsx`, `timer-bar.tsx`, and timer components only as required. CycleFit currently owns running work-timer state in [workout-screen:157](../../../src/features/workouts/workout-screen.tsx:157); presentation changes must preserve that ownership.

**Test owner:** workout/offline. Exercise→overview→exercise with unfinished fields; grouped supersets; mode changes during rest/work timing; back navigation; pending writes; narrow-screen focus visibility. Keep existing cold-start guarantees without inventing new persistence guarantees for never-submitted inputs.

**All-screen disposition**

“Keep” means no blocking issue found in inspected source, not a visual pass.

| Screen/state                                | Disposition and comparison                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today                                       | **Keep hierarchy.** Resume outranks plan; rest/no-plan/completed states are explicit. Check-in, cycles and Coach are intentional additions. [CycleFit:53](../../../src/features/today/workout-card.tsx:53) / [Home:45](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Home.jsx#L45).                                                                             |
| Plan list                                   | **Intentional difference.** Status-grouped fourteen-day cycles replace weekly routines. [CycleFit:105](../../../src/features/cycles/cycle-list.tsx:105) / [Plan:26](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Plan.jsx#L26).                                                                                                                                |
| Plan editor/configuration sheets            | **Improve activation safety.** Keep explicit saves, groups and locked active cycles. [CycleFit:393](../../../src/features/cycles/cycle-editor.tsx:393) / [RoutineEdit:40](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/RoutineEdit.jsx#L40).                                                                                                                   |
| Coach route/panel/proposals                 | **Improve continuity; retain approval model.** [Conversation:230](../../../src/features/coach/coach-conversation.tsx:230). No upstream counterpart.                                                                                                                                                                                                                                                                         |
| Workout idle                                | **Improve Start action.** Sources in finding 3.                                                                                                                                                                                                                                                                                                                                                                             |
| Workout active/timers/endings               | **Adopt focus + overview.** Preserve current logging, timer, group and recovery semantics. Sources above.                                                                                                                                                                                                                                                                                                                   |
| Stats Overview/Body/Exercises               | **Keep segmentation.** Activity/records, region drilldown/volume and exercise curves exist. Different windows/metrics are intentional adaptations. [CycleFit:97](../../../src/features/stats/stats-screen.tsx:97) / [Stats:197](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Stats.jsx#L197).                                                                  |
| History list/detail                         | **Keep.** Unsynced notice, performed counts and return to History are coherent. Immutable sessions and visible unlogged sets are intentional. [List:35](../../../src/features/stats/history-segment.tsx:35), [detail:68](../../../src/features/history/session-detail.tsx:68) / [History:10](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/History.jsx#L10).    |
| Library/search/filters/detail/new           | **Keep core.** Server facets, Meaning search, attributed media, routed details and custom exercises are real adaptations. [List:217](../../../src/features/exercises/library-screen.tsx:217), [new:115](../../../src/features/exercises/custom-exercise-form.tsx:115) / [Library:37](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Library.jsx#L37).            |
| Settings/Security                           | **Improve reentry; preserve security model.** [Security:181](../../../src/features/settings/security-screen.tsx:181) / [Settings:75](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Settings.jsx#L75).                                                                                                                                                           |
| Login/Register                              | **Intentional auth difference; fix submission.** Password first, optional passkeys and invites remain. Sources in finding 6.                                                                                                                                                                                                                                                                                                |
| Onboarding                                  | **Keep coverage; restore reentry.** Explained choices, equipment presets, saved answers and planning-failure fallback exist. [CycleFit:263](../../../src/features/onboarding/onboarding-form.tsx:263). Upstream supplies grouped-control grammar at [Settings:101](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Settings.jsx#L101), not equivalent onboarding. |
| Offline fallback                            | **Keep behavior.** Static fallback directs to cached Today. [CycleFit:15](../../../src/app/~offline/page.tsx:15). No direct upstream counterpart; layout utilities alone are not defects.                                                                                                                                                                                                                                   |
| Failed-operation/original-schedule recovery | **Keep safeguards.** Available without an active session; preserves IDs and requires confirmation. [Recovery:151](../../../src/features/workouts/workout-recovery.tsx:151). No direct upstream counterpart.                                                                                                                                                                                                                 |
| Reauthentication                            | **Improve urgently.** Preserve queue ownership; support password recovery.                                                                                                                                                                                                                                                                                                                                                  |
| Install walkthrough/reminder                | **Keep platform behavior; restore reentry.** [CycleFit:63](../../../src/features/pwa/install-walkthrough.tsx:63) / [upstream tip:190](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Settings.jsx#L190).                                                                                                                                                         |
| Cycle review/Inspiration/history import     | **Retain intentional extensions.** [Review:161](../../../src/features/reviews/review-screen.tsx:161), [Inspiration:725](../../../src/features/inspiration/review-screen.tsx:725), [import:271](../../../src/features/history/import-screen.tsx:271). Interaction inventory only, not complete domain audits.                                                                                                                |

**Separate candidates**

Exercise reordering and Library-to-draft insertion remain optional: upstream provides [reordering:74](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/RoutineEdit.jsx#L74) and [Library insertion:48](https://github.com/DuarteSantos8/openGym/blob/c42ba6b98e3776af5981f20c05ba392238799670/frontend/src/views/Library.jsx#L48). Any adoption must respect editable-draft boundaries. Freestyle/rest-day workouts also require a separate product decision.

Small correctness follow-ups include inaccurate passkey/unit copy in [Settings:147](../../../src/features/settings/preferences-screen.tsx:147) and [line 424](../../../src/features/settings/preferences-screen.tsx:424), filtered Library return context at [detail:98](../../../src/features/exercises/exercise-detail.tsx:98), and explicit retry states for unavailable registration mode, Coach history and Today onboarding status.

**Four-phase sequence**

1. **Baseline and contract:** capture current mapped states at 375px/desktop, light/dark. Record focus-mode acceptance and state-preservation invariants. Historical screenshots, including the long 390px onboarding image, are context only.
2. **Authentication/recovery/reentry:** implement findings 1, 5–6 with one shared-auth owner; security-review identity handling.
3. **Training flow:** implement findings 2–3 and accepted focus/overview adoption. Keep workout files under one owner to avoid conflicting state-lifecycle changes.
4. **Coach and integrated acceptance:** implement finding 4; complete focused tests, required broader checks and fresh before/after comparisons across the full inventory.

Fresh visual comparison is mandatory: keyboard navigation, touch targets, overflow, overlays and reduced motion, alongside phone/desktop and both themes. The completed port plan still records missing comparison evidence at [line 236](../../../plans/260903-0934-opengym-look-on-cyclefit/plan.md:236). Historical suite counts do not establish current acceptance.

Status: DONE_WITH_CONCERNS  
Summary: Six repairs and accepted focused-workout adoption have source evidence, ownership and acceptance criteria; all screens have dispositions.  
Concerns: Current rendered conformance remains unverified. No product answer blocks the accepted scope.
