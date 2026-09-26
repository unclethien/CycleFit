---
version: 1
slug: "src-app-app-coach-page-tsx"
primary_target: "src/app/(app)/coach/page.tsx"
related_targets: []
---

## Scope

The coach: the floating panel (`#coach-panel` as a dialog, opened from the bubble or an entry card on Today, Plan and the cycle page) and the same frame given the whole screen on `/coach`. The transcript, its notes, the proposal review, the failure and delete boxes, the starters and the composer. Mode: Operate. An extension of the contribution-log world, no concept round (user decision 2026-09-25).

## Audience and task

The owner and invitees, seated and online, asking about their plan and log. Read the disclosure once, ask a question or pick a starter, read the reply, review a proposed change and apply or decline it, retry a failed turn, delete the conversation.

Constraints:

- Every test id, role and accessible name is kept, and the ids `#coach-panel` and `#coach-bubble` stay.
- The panel's geometry is unchanged: bottom `max(calc(var(--bottom-nav-height) + var(--sab)), var(--kb, 0px))`, the height cap, the transcript giving way before the footer, and the composer on screen under a long transcript and a keyboard (`e2e/coach-conversation.spec.ts`).
- The panel's presentation is read from data attributes (`data-presentation`, `data-state`), not classes. The transcript scroller is `coach-transcript` and the footer is `coach-footer`.
- Replies are plain text by contract, never markdown or HTML.
- 44px targets; 4.5:1 text contrast; reduced motion honoured.

## Direction contract

THESIS: the conversation is an issue thread. Each turn is a comment on a timeline, and what the coach proposes arrives the way a pull request's merge box does: a change you read, then apply or decline.

OWN-WORLD: inherited from `src-app-app-workout-page-tsx.md`: neutral grounds, 1px bordered boxes with grey heads, pill labels, Mona Sans; green for work and the one primary action, blue for now, red only for errors.

STRUCTURE (user choice 2026-09-25, "Comment thread"):

- **Frame:** a solid ground (the panel today is see-through over the screen behind it). As a panel: a grey header row with the coach's name and the expand and minimize buttons, above the tab bar, and a floating bordered box from 768px. On `/coach`: the page header (name, the one-line sub) with the Today button.
- **Disclosure:** a muted note with its info icon at the head of the thread, not a card.
- **Thread:** full-width comment boxes on a thin vertical timeline line. Each box has a grey head naming the speaker ("You", or the coach's name) and the text below it.
  - Pending, cancelled and timed-out turns, and "is thinking…", are timeline events: a small node on the line and a muted sentence, no box.
  - The empty-thread line is also a muted event.
- **Proposal:** a box with the merge box's green border and a status line (the coach's name suggests a change), its preview rows, the acknowledgement, and then the actions: `Apply this change` primary and the decline beside it.
- **Failure:** a box with a red-ringed head; `Try again` inside it.
- **Starters:** a bordered list of full-width rows, one per sentence.
- **Footer:** the composer on the frame's surface under a top rule. Its label, the text box, `Ask` primary, and `Delete conversation` as a ghost button. The delete confirmation is a bordered box with a danger `Delete` and `Keep it`.

FIRST VIEWPORT: the panel at 375px over Today: header row, the disclosure note, the first comments, and the composer with its Ask button, all inside the frame above the tab bar.

FINISH: the finish review against this contract; `coach-conversation.spec.ts` "keeps the composer on screen…" green.

## Signature interaction and motion

None added. The panel keeps its slide up; instant under reduced motion.

## Reference artifacts

- Before captures: `out/before-coach/` in the worktree.
- Old rules being replaced: `src/app/globals.css` coach bubble/panel block and the coach conversation block.
