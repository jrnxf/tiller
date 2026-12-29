# The view switch and the Tree view

Status: built.

Spec: [the thread family](../spec.md), sections 5.2, 5.3, 5.5, 5.6 and 5.7.

## What

1. The thread route reads `view` from the search: `tree` or `timeline`. Any other value is Chat.
2. The header of a thread with one child or more shows the switch Chat, Tree, Timeline. It is the segmented control of `web/src/components/ui/`. At phone width it is a full-width row under the phone header. Until task 05, "Timeline" is not in the switch.
3. One view model in `chat/client/` gives the family of a thread from the joined list: the parent, the children in start order, the subagents of each, the state of each, the four counts, and the text of the footer. It reads only summaries.
4. One pure function gives the layout of the tree from a width and the counts (section 5.3).
5. The Tree view draws the cards, the subagent lines and one SVG path. It has the summary line, the toggle of the subagents (kept on the device) and the footer.
6. The footer action: "Open thread" goes to the child, or to Chat for the parent. "Show in its chat" goes to Chat of the thread of the subagent, at the `seq` of the item, by the path of a hit of the log search.
7. The keyboard and the names of section 5.6.
8. The key row `thread-view-next` on `v`, the palette commands and the stable ids of section 5.7.
9. A skeleton in the shape of the view while the list has not come.
10. The thread screens spec describes the switch and the Tree view.

## Why

The owner cannot see a run of many child threads at once. The sidebar shows rows, and the chat shows cards in the order of the turns. Neither shows which thread uses which helper, and what waits.

## Files to touch

- `web/src/router.tsx`: `validateSearch` of the thread route.
- `chat/client/family.ts` (new): the view model. `chat/client/index.ts` exports it.
- `web/src/lib/family-layout.ts` (new): the layout function.
- `web/src/components/thread/family-view.tsx` (new): the summary line, the footer, the selection and the keys, for both views.
- `web/src/components/thread/family-tree.tsx` (new): the Tree view.
- `web/src/components/thread/thread-view.tsx` and `thread-phone.tsx`: the switch, and the view in place of the turns and the composer.
- `web/src/lib/keys.ts`, `web/src/components/palette-view.ts`: the key row and the commands.
- `docs/specs/thread-screens/spec.md`.

## Acceptance check

Run each on a local build with the fake source. The fake source has one family (`fixtures/family.ts`): a parent with 2 subagents and 8 children, of which one needs the owner, one failed, two work and four are finished.

- The thread with children shows the switch. A thread with none shows none, and `?view=tree` on it shows Chat.
- Tree shows the parent on top, 2 rows of 4 cards at 1280px, and the subagent lines under each card.
- A new subagent in the fake source shows with no reload.
- A click on a card selects it, and the footer names it. "Open thread" opens the child. "Show in its chat" opens the chat at the Agent call.
- With the keyboard alone: Tab reaches the view, the arrows move, Enter opens.
- Back after a switch to Tree returns to Chat, and the chat opens at the turn that the owner read, as after a switch of threads.
- At 390px: 2 cards in a row, no sideways scroll of the page, the switch under the header.
- Screenshots: 1280px and 390px, dark and light. Each clickable part has a hover state. No line is brighter where two meet.
- A reload on `?view=tree` shows the skeleton, then the tree, with no layout shift.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

| Test | Where | The bug it catches |
|---|---|---|
| For 1 to 20 children and widths from 320px to 1600px, no two cards overlap and each card is inside the width | `web/src/lib/family-layout.test.ts` | In a long run, or on a phone, a card covers another or leaves the view |
| A child with the state `failed` counts as failed, not as finished, and a child with an open card counts as needs you, not as working | `chat/client/family.test.ts` | The summary line says that nothing needs the owner while a child waits for an approval |
| A child with a turn ends at now, and a child with none ends at `lastAt` | `chat/client/family.test.ts` | The card of a finished child counts its time up for good |

No browser test. The switch and the cards are a detail of one screen, and such a test scores under 60.

## Dependencies

- [01](01-subagents-in-the-summary.md), for the subagent lines. Without it the tree shows the cards only.
