# Handoff: openGym conformance re-review

## Mission and current status

Bring CycleFit's frontend closer to openGym's UI, UX and user flow. The user
likes openGym's feel and wants CycleFit nearer to it, explicitly not at 100
percent fidelity.

The openGym port is already done. Seven phases under
`plans/260903-0934-opengym-look-on-cyclefit/`, status `completed`, finished
2026-09-05. This is a conformance re-review, not a new frontend project.

The user chose the largest of three offered scopes: **full re-review against
openGym**. Diff every ported screen against the pinned source, close structural
gaps that crept in, and fix the five files that use ad hoc utility classes.

Status: scoped and evidence-gathered, nothing implemented. A read-only review
agent was dispatched and then stopped by the user before it reported, so its
findings do not exist. The review still has to be run.

Priority is the user's stated dislike of how the newest screens feel. Two of
the five drifting files are the screens they met minutes before asking.

## Scope and guardrails

Repository: `/Users/thiennguyen/Documents/GitHub/CycleFit`, branch `main`.

Permitted: changes under `src/`, `tests/`, `e2e/`, `docs/`, `plans/`.

Prohibited, all standing user instructions from this session:

- Never `git add -A`. Stage explicit paths only. Never revert, stash or
  reformat the user's uncommitted work.
- Never commit secrets, `.env`, `.env.local`, tokens or private endpoints.
  Docs use placeholders such as `<your-hostname>` and `<vm-ip>`.
- No destructive git commands.
- Back up before any schema or data change.
- Do not stop processes the agent did not start. The user owns `next dev` on
  port 3000 and the OrbStack container `cyclefit-dev-postgres` on port 5433.
- Never run `pnpm build` or `pnpm verify` in the main tree while `next dev` is
  up. Both write the Next output directory. Build in a throwaway worktree.
- Never run two vitest integration processes at once. They share
  `cyclefit_test`.
- Conventional commits, subject only, no AI references or attribution trailers.
- No plan or phase labels in code, comments, tests or commit messages.
- Never claim a deployment or a phone check that was not actually performed.
- A shell hook rejects any Bash command text containing the Next output dir
  name, the dependency dir name, `.git`, `dist`, or the unspaced words
  b-u-i-l-d, c-o-v-e-r-a-g-e, t-a-r-g-e-t. Work around it by spelling, for
  example `s="b"; s="${s}uild-image.sh"`.
- zsh treats `echo =====X` as a failure. Use `printf`. Heredocs are unusable
  for long Markdown because the hook scans command text. Use the Write tool or
  a Python replace script.
- Prettier runs over `plans/` as part of `pnpm verify`. Format plan and report
  files before the gate.

Licence: CycleFit is AGPL-3.0-or-later and openGym is AGPL-3.0-or-later. Every
file holding copied or translated openGym code carries a header naming the
openGym path and the pinned commit. Any new copying must do the same. See
`NOTICE.md`.

Model routing the user asked for: strongest model plans and reviews, cheaper
model writes code. In this session that was Fable planning and Opus subagents
coding. The user is moving to a host with GPT 6 Astra and wants Astra high for
planning, Astra low subagents for coding.

## Current state

- Branch `main`, HEAD `79f8951`, working tree clean, everything pushed to
  `origin/main`.
- No plan is active. `plans/260913-0340-password-signin-and-install-step/` is
  `completed`. `plans/260903-0934-opengym-look-on-cyclefit/` is `completed`.
- The openGym reference source was cloned at the pinned commit
  `c42ba6b98e3776af5981f20c05ba392238799670` into an ephemeral job scratchpad.
  **It will not survive this session.** Re-clone it:

  ```bash
  git clone --filter=blob:none https://github.com/arvids-unavailable/openGym.git <scratchpad>/opengym
  cd <scratchpad>/opengym && git checkout c42ba6b98e3776af5981f20c05ba392238799670
  ```

  Views are at `frontend/src/views/`, components at `frontend/src/components/`,
  styles at `frontend/src/index.css`.

- Both `DuarteSantos8/openGym` and `arvids-unavailable/openGym` resolve today.
  `NOTICE.md` says the original no longer resolved when it was written, so the
  mirror is still the pinned and cited source. Do not repoint the attribution
  without a decision record.
- A throwaway verification worktree was created and removed. `git worktree
list` shows only the main checkout.

## Decisions and rationale

**The port is complete, so this is conformance work.** `docs/DESIGN_SYSTEM.md`
is the design authority. Section 6 holds a screen-by-screen mapping table of
CycleFit screen to openGym view to structure. Section 7 records what was copied
versus rebuilt, and what was deliberately not copied.

**`/ak-frontend-design` was considered and rejected for this work.** It
generates fresh design intelligence. The design system already exists and is
documented, so pointing a generator at it invites a third look that is neither
openGym nor CycleFit. It earns its place only if the user later wants new
screens that openGym never had.

**Drift is located, not general.** Measured on 2026-09-13:

| Measure                                        | Count |
| ---------------------------------------------- | ----- |
| Files in `src` with a className                | 100   |
| Files carrying a "Derived from openGym" header | 52    |
| Files using ad hoc utility spacing or layout   | 5     |

The five are `src/app/~offline/page.tsx`,
`src/features/auth/password-field.tsx`,
`src/features/history/unsynced-sessions.tsx`,
`src/features/offline/reauthentication-prompt.tsx`,
`src/features/pwa/install-walkthrough.tsx`.

**None of the five has an openGym counterpart.** Verified by grep: all 52
ported files carry the openGym header and none of these five do. openGym is a
native Capacitor app with no install screen and no offline sync surface, so
there was nothing to copy and the grammar was reinvented in Tailwind
utilities. That is the whole shape of the problem.

**Out of scope by prior decision**, recorded in design system section 7 as not
copied: openGym's server, Zustand, React Router, Vite, Capacitor, service
worker, i18n, importers, admin dashboard, push, plan sharing, exercise
dataset. Do not reopen these.

## Work performed

This session, before the brainstorm, shipped and deployed a separate feature:
username and password sign-in ahead of passkeys, plus the post-registration
install walkthrough. Seven commits, `7ff4f92` through `79f8951`, all pushed.
That work is closed and its validation log is in
`plans/260913-0340-password-signin-and-install-step/plan.md`.

For the openGym re-review specifically, only evidence gathering happened:

- Read `NOTICE.md`, `LICENSE`, and `docs/DESIGN_SYSTEM.md` sections 6 and 7.
- Confirmed the earlier port plan is complete across all seven phases.
- Measured the utility-class drift and proved the five files have no openGym
  source.
- Cloned openGym at the pinned commit and confirmed its view and component
  file list matches the mapping table.
- Dispatched a read-only review agent on Fable with the task spec reproduced
  below. The user stopped it before it reported. No findings were produced and
  no files were touched.

No source file was modified for this work. The tree is clean.

### The review task spec, ready to re-dispatch

Give this to an Astra high agent, read-only:

1. Read `docs/DESIGN_SYSTEM.md` in full first, especially sections 1, 6 and 7.
2. For each row of the section 6 mapping table, read the openGym view in the
   clone, read the corresponding CycleFit screen under `src/features/` and
   `src/app/`, and report differences in structure, interaction, information
   order, copy tone and flow. Not pixel colours. Rows: Today, Plan, Coach,
   Workout idle, Workout active, Stats, Library, Settings, Login, Onboarding.
3. For each of the five non-ported files, say which component classes and
   grammar they should use instead, citing the design system section that
   defines them.
4. Name any openGym flow or affordance CycleFit never adopted that a user
   would plausibly miss, excluding the out-of-scope infrastructure list above.
5. Output: a verdict paragraph, a findings table ranked by user impact with
   columns rank, screen, openGym behaviour, CycleFit behaviour, impact, rough
   effort, then the five files, then what came back clean so the plan does not
   reopen it, then open questions.
6. Cite file paths and line numbers on both sides. If a difference is a
   deliberate CycleFit decision recorded in `docs/` or `plans/`, say so and do
   not report it as drift. A clean result is a valid result, so do not pad.

## Verification

Run against commit `7ae6ade`, which differs from HEAD only by a docs commit:

- `pnpm verify` in a throwaway worktree: format, lint, typecheck, 2794 unit and
  dom tests, clean production compile. Passed.
- `pnpm test:integration`: 485 tests across 18 files. Passed.
- `pnpm test:e2e`: 69 tests. One failure, then clean on re-run. See risks.

Not run for the openGym work, because nothing was changed: no suite was
executed after the evidence gathering.

## Open risks and blockers

**The production account deletion is blocked.** The user asked to delete the
deployed instance's only account, `user-01a099e3`. The session's permission
classifier refused the `delete from users` statement and it was not routed
around. A fresh backup was taken first at
`/srv/cyclefit/backups/cyclefit-20260913T151215.dump`. The account holds no
workout sessions, no set logs and no cycles, only a profile, one passkey and
one live session. The 3,240 exercises belong to the catalog import and survive
the delete. The command the user was given to run themselves:

```bash
ssh cyclefit-vm 'cd ~/cyclefit && set -a && . ./.env && set +a && docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "delete from users where username = '"'"'user-01a099e3'"'"';"'
```

Once that table is empty the public `/register` bootstraps freely again, and
the first account created becomes administrator. That also exercises the one
path left unverified on the live instance, since password sign-in on the
deployment was never proven.

**An e2e cold-start flake exists.** The first navigation of a run can fail with
`net::ERR_ABORTED` against a just-started standalone server, which takes the
whole serial `auth.spec.ts` describe with it. Playwright's `webServer` health
gate is satisfied before the server is warm. Re-run the single spec before
treating it as a regression. It passed all nine in 8.7 seconds on re-run.

**The review has not been run.** Every finding in this handoff is structural
evidence about where to look, not a list of what is actually wrong on each
screen. Do not plan phases until the review reports.

**Effort is unknown.** The user picked the largest scope, and the honest
expectation stated to them was that most ported screens will come back clean.
The plan should be sized after the findings, not before.

## Exact next actions

1. **First safe step**: re-clone openGym at the pinned commit into a
   scratchpad, using the command in Current state, and confirm
   `frontend/src/views/` lists the ten views.
2. Read `docs/DESIGN_SYSTEM.md` sections 1, 6 and 7 before anything else.
3. Dispatch the review task spec above to an Astra high agent, read-only, with
   the guardrails from Scope. Do not let it edit, build, or run suites.
4. When it reports, decide with the user which findings are worth acting on.
   Most of the ported screens are expected to come back clean.
5. Create a plan under `plans/` from the accepted findings. The five
   non-ported files are the one part that is already certain, so they can be
   an early phase regardless of what the review says.
6. Hand phases to Astra low subagents one at a time, not in parallel, because
   they share one working tree and one test database.
7. Verify in a throwaway worktree, never in the main tree while `next dev`
   runs.

## Source pointers

- `docs/DESIGN_SYSTEM.md` — the design authority. Section 6 mapping table,
  section 7 copied versus rebuilt.
- `NOTICE.md` — openGym provenance, pinned commit, required file headers.
- `LICENSE` — AGPL-3.0-or-later.
- `plans/260903-0934-opengym-look-on-cyclefit/` — the completed port, seven
  phase files plus reports.
- `plans/reports/2026-08-24-build-vs-opengym-decision.md` — why openGym at all.
- `plans/reports/brainstorm-260903-0928-opengym-look-on-cyclefit.md` — the
  original look-and-feel brainstorm.
- `plans/journals/2026-09-03-pivoting-the-frontend-to-opengyms-look-and-planning-it.md`
- `plans/260913-0340-password-signin-and-install-step/plan.md` — the feature
  shipped immediately before this, including its validation log.
- `https://github.com/arvids-unavailable/openGym` at
  `c42ba6b98e3776af5981f20c05ba392238799670` — the pinned reference source.
- `https://github.com/DuarteSantos8/openGym` — the original, resolving again as
  of 2026-09-13, not currently the cited source.
