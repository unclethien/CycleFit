# Wave B2: coach-panel browser journeys and docs

Phase: `plans/260907-1605-ai-coach-and-plan-controls/phase-05-coach-bubble-and-panel.md`
Scope: specs and docs only, written against the phase's test-id contract. No
`src/`, `tests/` or plan files touched.

## Files changed

| File                             | Change                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `e2e/coach-conversation.spec.ts` | `askFromPlan` waits for the panel instead of a URL; one new journey; header list |
| `e2e/plan-controls.spec.ts`      | AI-off journey also asserts no `coach-bubble` on `/today` and `/plan`            |
| `docs/PRODUCT_SPEC.md`           | §13 navigation bullet rewritten; §27 journey 31 + phase assignment               |
| `docs/DESIGN_SYSTEM.md`          | §4 paragraph after rule V3 on the non-modal panel layer                          |

`docs/ARCHITECTURE.md` needed no change: it never names per-screen sync
providers (`grep` for `SyncEngineProvider` finds nothing there; the only doc
mention is `DESIGN_SYSTEM.md` §5, which belongs to wave A's nav comment, not to
this wave).

## Spec changes in detail

### `askFromPlan`

```
goto /plan → click plan-coach-entry → expect coach-panel visible → fill coach-input → click coach-send
```

The `toHaveURL(/\/coach/)` expectation is gone — it is the only URL assertion
the entry behaviour invalidated, and the panel becoming visible is the new
readiness signal. Every other journey in the file reaches the conversation
through this helper, so their own assertions are unchanged and still valid: they
address `coach-input`, `coach-reply`, `coach-proposal`, `coach-failure`,
`coach-delete`, `coach-empty` and the approve/reject controls, all of which the
panel hosts under the same ids.

### New journey: "a proposal stays reviewable while the user checks the plan and moves screens"

Placed between the existing approve and reject journeys. Steps, in order:

1. `register("Comparing")`, `onboard`, `buildAndActivate` → manual 14-day plan
   with day 0 and day 2 carrying the same exercise, activated.
2. `logAndFinishToday` → three completed working sets, so the engine can offer a
   target option at all.
3. Record `activated = planState(cycleId).revision`.
4. `useScenario({ kind: "propose_option", ... })` — the same script the existing
   approve journey uses; the stub reads the option id back out of the prompt.
5. `goto /plan/<cycleId>`, click `cycle-coach-entry`, expect `coach-panel`
   visible, ask "Can I go up next time?" through `coach-input` / `coach-send`.
6. Expect `coach-proposal` visible **inside** `coach-panel`
   (`panel.getByTestId("coach-proposal")`). `planState`: revision still
   `activated`, requests `[{ status: "pending", kind: "edit" }]`.
7. Click `coach-panel-minimize`. Expect the panel hidden, the URL still
   `/plan/<cycleId>` (regex anchored at `$`), `day-card-2` visible, and
   `coach-bubble`'s `aria-label` matching `/1 change waiting/`.
8. Click `nav-today`. Expect URL `/today` and `today-greeting` visible
   (unconditional for a signed-in, onboarded user — `today-workout-completed`
   would be wrong here, it is the recovered-workout state).
9. Click `coach-bubble`. Expect the panel visible and the _same_ proposal still
   rendered; `planState` requests still the single pending `edit`, which is what
   says reopening did not re-ask the model.
10. Click `coach-proposal-approve`. Expect "Plan updated", `coach-proposal-review`
    count 0 and the URL still `/today` — the same confirmations the existing
    approve journey makes, made from the screen the user had moved to.
11. `planState`: revision `activated + 1`, requests
    `[{ status: "applied", kind: "edit" }]`.

The applied option lands on the next session (day 2), not on today, so there is
nothing about Today's own card for it to change; what Today shows is the
approval confirmation and the withdrawn review controls, exactly as the existing
approve journey asserts them.

No new client address was needed: the journey lives in the existing
`coach-conversation` spec file, which already owns `192.0.2.8`. It runs in the
`chromium-ai` project against port 3101, serially, with its own registered user
via the per-test identity reset.

### `plan-controls.spec.ts`

Two added assertions in the AI-off journey: `coach-bubble` has count 0 on
`/today` (next to the existing `today-coach-entry` check) and on `/plan`. The
`/coach` route assertions — disclosure, `coach-unavailable`, disabled composer,
`coach-status` — are untouched.

## Commands run

| Command                                                                     | Result                                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pnpm exec prettier --check` on all four changed files                      | pass                                                                                                                |
| `pnpm exec eslint e2e/coach-conversation.spec.ts e2e/plan-controls.spec.ts` | pass, no output                                                                                                     |
| `pnpm typecheck` (`tsc --noEmit`, and `tsconfig.json` does include `e2e/`)  | two errors, both in `src/app/(app)/plan/[cycleId]/page.tsx` (`Cannot find name 'SyncEngineProvider'`), none in mine |

The two type errors are wave A's file mid-edit in the shared tree (the import is
gone while two usages remain). Nothing in `e2e/` reported an error.

## Not run

**The new journey has not been executed.** No Playwright run, no `pnpm verify`,
no `pnpm build`, no vitest integration project — the panel, bubble and their
test ids do not exist in the tree yet (wave B1), and only one browser run at a
time is allowed against the worktree build. The specs are written to the
contract in the phase file; first execution is the reviewer's.

## Contract the specs depend on

If wave B1 diverges from any of these, the new journey fails:

- `coach-bubble` is a button whose `aria-label` contains "1 change waiting"
  while a proposal is pending.
- `coach-panel` is hidden (not unmounted) while minimized, so
  `expect(panel).toBeHidden()` holds and the conversation state survives.
- `coach-panel-minimize` minimizes without navigating.
- `cycle-coach-entry` and `plan-coach-entry` open the panel and leave the URL
  alone.
- `coach-proposal`, `coach-proposal-approve`, `coach-proposal-review`,
  `coach-input`, `coach-send` keep their ids inside the panel.
