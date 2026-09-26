---
version: 1
slug: "src-app-onboarding-page-tsx"
primary_target: "src/app/onboarding/page.tsx"
related_targets: ["src/features/onboarding/onboarding-form.tsx"]
---

## Scope

Onboarding, `/onboarding` (`OnboardingForm`): the four steps About you, Your week, Equipment and Start over one form and one save, then the plan-writing wait. Mode: Operate. Read once, seated or on the gym floor, online.

## Audience and task

A new account (or a returning one editing its training setup) answering enough for a first cycle to be planned: units and measurements, goal and experience, effort scale, days, frequency and session length, equipment and restrictions, start date and variety. Then waiting while the first week is written.

Constraints:

- Every test id, role and accessible name kept: `onboarding-form`, `onboarding-step` (text `Step N of 4 · <title>`), `onboarding-back`, `onboarding-next`, `save-onboarding`, `submit-error`, `planning-error` (with its `/plan/new` link), `plan-waiting`, and every step's field ids.
- One `useForm`, one schema, one `PUT` from the last step; the step-owned field lists, the Enter handling, the keyed buttons and the waiting logic are unchanged.
- Existing copy stays. New words are the read-back: the box head `Your answers`, one summary line per finished step, and `Edit`.
- 44px targets; 4.5:1 text contrast in both themes and every accent.

## Direction contract

THESIS: setup as a pull request. Three plain steps are the commits; the last step is the merge box, where every answer is read back as a passing check with an Edit link, and Generate my plan is the merge button.

OWN-WORLD: the contribution-log world as recorded in `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey heads, Mona Sans, the four-level ramp for work done, blue for now, red only for errors.

STRUCTURE (locked 2026-09-26, surface round key ad6fdb5d, card `merge-finale`, code-led):

- **Header:** the page header, `Set up CycleFit` (or `Your training setup` for a returning account) with the existing sub line and its Settings link.
- **Progress:** four squares, done in the ramp, the current one ringed in now-blue, the rest empty, beside the existing `Step N of 4 · <title>` line.
- **Steps 1 to 3:** the step's boxes, then Back and Continue under them (Continue alone, full width, on step one).
- **Step 4:** the start date and variety boxes, then the merge box: head `Your answers`; one row per finished step, a done square, the step title, a one-line summary of its answers, and `Edit`, which returns to that step; any save or planning error as a line in the box; Back and Generate my plan as the box's actions.
- **Waiting:** the plan-waiting screen replaces the steps: seven graph days filling in turn over two placeholder rows each, the heading and the honest copy.

FIRST VIEWPORT: at 375px on step one: header, the progress squares and step line, the Measurements box.

FINISH: unreviewed and undocumented is unfinished; the work ends with the finish review, the verdict and DESIGN.md.

## Signature interaction and motion

Edit on a read-back row jumps straight to that step. The waiting days fill in turn; nothing moves under reduced motion.

## Reference artifacts

- Decision record: `out/onboarding-round/payload.json` in the worktree, answer `merge-finale` (taken through the structured question after the page went unanswered), code-led.
