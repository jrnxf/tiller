# The hover card and the menus

Status: built in PR 398.
The desktop shell spec (section 5.15) replaced the hover card with the band of the full list, and kept the menus on the row (PR 486). The thin sidebar later got a popover with the facts of the thread, with the timing below (desktop shell spec, section 5.7).

Wave 3. Spec: [the Needs you sidebar](../spec.md), 4.5, decisions 3 and 10 to 13, and risk 3.

The rules below come from the demo that the owner approved in the hover card review. Build them as written.

## What

### The card

1. One Base UI preview card for the whole sidebar, with a handle. Not one card for each row.
2. **Open.** The pointer rests on a row for 450ms. Then the card opens beside that row, in place, with no move.
3. **Follow.** While the card is open, a pointer that enters another row moves the card to that row at once, with no wait. The card glides to its new place.
4. **No card from the ⋯ button.** A pointer on the ⋯ button of a row starts no wait.
5. **Close.** The pointer leaves the sidebar, or leaves the card. After 150ms the card closes, unless a menu is open. A pointer that enters the card in those 150ms keeps it open.
6. **Place.** The top of the card lines up with the top of its row, 6px higher. The card never goes past the foot of the sidebar: it moves up to fit.
7. **Keyboard.** Space on a focused row opens its card at once, or closes it.
8. **Escape** closes the card when no menu is open.
9. The row with the open card shows the hover state.
10. A device with no hover gets no card. The narrow sheet gets no card.

### What the card shows

Info only. No button, no field and no link in it.

1. The state word and its age, in the color of the row: Answer in the attention color, Failed in the destructive color, the others muted.
2. The title.
3. The agent's words, clamped to 4 lines, under "<agent> asks" for Answer and "<agent> says" for the others:
   - Answer: the question in full, from `approvals.question`.
   - Offer and Failed: the last message of the run. The sidebar read adds it for these rows.
4. One meta line in grey: the mark and the repository, the branch, the agent, the model and the cost. A row with no repository shows how its run started ("On schedule") in the place of the repository and the branch.

### The menus

1. A new `web/src/components/ui/context-menu.tsx` on Base UI.
2. One action list. The ⋯ menu and the right-click menu read it, so they always hold the same items.
3. The items, in order:
   - The main action, then a separator. Answer: "Answer in the thread", which opens the thread. Offer: the agent's own button label, such as "Fix it", which opens the start form with the task filled in (decision 3). Failed has no main action.
   - Generate a new title (`T`) and Rename (`R`), once issue 05 lands.
   - Snooze until tomorrow (`S`).
   - Copy link (`C`).
   - Open pull request (`P`), only when the row has one.
   - Dismiss (`D`), not on an Answer row.
   - The main action has the key `A` for Answer and `F` for an offer.
4. Each item shows its key at the right.
5. **Keys only while a menu is open.** A key runs its item only then. Never on the card, never on a focused row. Arrow Up and Arrow Down move the highlight and wrap. Enter runs the highlighted item. Escape closes the menu. A key with `⌘`, `Ctrl` or `Alt`, or a key in a field, does nothing. While a menu is open, the one-key shortcuts of the app (`N`, `G` then `D`) do not fire.
6. The first item is highlighted when a menu opens. The pointer moves the highlight.
7. A click on ⋯ opens its menu, and a second click closes it. A click outside closes it.
8. Opening a menu closes the card and stops its wait. While a menu is open, no card opens.
9. The row with an open menu shows the hover state.

### A row that leaves

1. Snooze and Dismiss do their write at once.
2. The row stays in its place, marked: its state word turns muted and reads "Snoozed 15h" or "Dismissed". An open card shows the new state.
3. The row goes when the pointer leaves the list, or when a click outside closes the menu with the pointer off the sidebar.
4. So the list never moves under the pointer, and no card opens on a row that slid up. This replaces `useKeptFailedRow` for these rows.

### Clean up

Move the plain Snooze item of issue 03 into the action list.

## What the build changed

- The files are `sidebar-card.tsx` (the card, its rules and the row link) and `sidebar-actions.tsx` (the action list, both menus and the row frame). `sidebar-panels.tsx` keeps the rows and the panel.
- The last words come only with the sidebar read (a `words` option of `listThreads`), inside its one snapshot. The feed does not carry them. They are the text of the last step of the main model, else the failure message, else the result sentence. A run that ends in a structured result has no text step, so an offer shows its result sentence.
- Every thread row has the card and both menus. Snoozed rows have Wake now (`W`), Copy link and Open pull request. Working and Settled rows have Copy link and Open pull request.
- The menu has one Snooze item, "Snooze until tomorrow" (9:00), as in the demo. The "For 1h" and "Until Monday" choices of issue 03 are gone from the menu. The route still takes any time up to 31d, so they can come back.
- Generate a new title and Rename are left out, not disabled, until issue 05. A disabled item with a dead key is noise, and issue 05 adds both with their routes.
- A failed row has no main action, so its menu starts at Snooze.
- A pointer on a group header or a gap stops the wait of the card. In the demo a rest there opened the row above.
- A menu that closes with the pointer off the list lets the marked rows go at once. The demo waited for the next pointer leave.
- The ⋯ button hides with opacity, not `display: none`. With `display: none`, Tab from the row link lost focus to the page, because the row had no focus for a moment and the button hid.
- The ⋯ menu is not modal, as in the demo, so the page under it stays live.
- The snooze and dismiss writes live at the panel, so their error handler still runs after the menu closes. A failed write puts the row back and shows a toast.

## Why

The card shows what the row cannot hold, and nothing in it can be clicked by chance. The actions live in one place, with keys for speed. A list that stays still under the pointer opens no card by chance.

## Files

- `web/src/components/ui/context-menu.tsx`: new.
- `web/src/components/sidebar-panels.tsx`, or a new `sidebar-card.tsx` and `sidebar-actions.ts` if the file passes about 400 lines.
- `platform/db/threads.ts`: the last message of an Offer or a Failed row.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Rest on a row. The card opens after 450ms, beside the row. Move down the list. The card follows with no wait.
2. Leave the list. The card closes after 150ms. Move into the card. It stays.
3. Open the ⋯ menu and the right-click menu of one row. They hold the same items.
4. With a menu open, press each key. Each action works end to end against the database. With no menu open, the same keys do nothing.
5. Snooze the first row. It stays, marked. Move the pointer down a little. No row moves, and the card shows the next row only when the pointer reaches it. Leave the list. The row goes.
6. Record the pointer at full speed and a high frame rate as it moves down the list. Look for a flicker of the card in the frames.
7. Emulate a touch device. No card opens. Open the narrow sheet. No card opens.
8. Light and dark, desktop width.
9. `bun preflight` passes.

## Tests

None. The card and the menus score 40 by [the test bar](../../../testing.md): a detail of one screen. Each action writes through a route that the database tests of issues 01 and 03 cover.

## Dependencies

Issue 03, for Snooze and Dismiss. Issue 05 adds its two items to the action list later.

## Time

About 1h30m.
