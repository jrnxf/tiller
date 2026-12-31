# The review in a drawer

Status: Built on 2026-12-31 (PR #NNNN).

Wave 6. Spec: [the review screen](../spec.md), sections 3.1, 3.2, 3.8 and 3.10, and decision 1. Depends on: issues 04 to 08.

## What

The owner asked to see the diffs in a drawer, with a button at its top that grows it to the whole width of the app, over the thread sidebar and the chat.

1. On a wide window, the review opens as a drawer at the right side, beside the chat. It replaces the full screen. The phone does not change.
2. A button at the top of the drawer grows it over the whole app. The sidebar and the chat move out of view at the left. The same button takes it back.
3. A drag of the edge changes the width, and the browser keeps it.
4. The address stays: Back, Forward and a link to a file work as before.

## What the build settled

Each pick can be undone.

### Place and width

| Pick | What lost | Reason |
|---|---|---|
| 720px at the start, 480px at least, and the chat keeps 400px | A share of the window | The widths of the trial that the owner used |
| The room is the measured width beside the sidebar. With 880px or more, the drawer stands beside the chat | The window less 120px, as in the trial. It covered most of the chat with no way to reach it | 880px is the least chat and the least drawer |
| With less room, the review opens over the whole app, has no expand button, and Escape closes it. With the sidebar at 256px that is a window under 1136px. With the sidebar hidden it is a window under 880px | To hide the sidebar for the owner. A drawer under 480px | A sidebar that goes by itself is a surprise. Under 480px a line of code wraps in most rows |
| The rail, the split view and the wrap follow the width of the drawer. At 720px the rail is closed and the rows are unified | The width of the window | The rules of the spec are about the room for the code |
| The thread panel gives its place to the drawer, stays mounted, and comes back at close | Three columns beside the sidebar | At 1440px the chat would have under 200px |
| While the drawer is open, a drag of the sidebar stops at the width that leaves 880px | The drawer jumps over the app in the middle of the drag | A drag must not change the view |
| Under 512px, the bar of the thread hides the pill with the place ("This Mac"), unless it tells of a setup | A title of one letter | At 400px the title was "M." |

### Over the whole app

| Pick | What lost | Reason |
|---|---|---|
| The address does not say that the drawer covers the app, and the browser does not keep it. Only the width is kept | A field in the address | The large view is for one look. Back from it would need a second press for the same review |
| The app out of view is `inert` | A dialog with a focus trap | No Tab, press or screen reader reaches the parts out of view, and the review keeps its own popovers |
| Beside the chat, the review is a region and not a dialog | A modal drawer | The owner reads the diff and writes in the chat at one time |
| A command that shows a part of the app (the sidebar, "Needs you", the terminal) takes the review back to its side first. Where it has no room there, the review closes | The command does nothing | The owner sees what the command did |
| In the desktop shell, the head of the review leaves 88px for the window buttons when it covers the app. Its bar drags the window in both places | A bar of its own for the window | The bar of the thread does the same |

### Keys, focus and the message

| Pick | What lost | Reason |
|---|---|---|
| `mod+shift+e`, id `review-expand`, also from the message field | A letter, which cannot work in a field. `mod+\` and `mod+.` | It stands beside `mod+shift+d`, which opens the review |
| Beside the chat, a key goes to the part with the last press or focus | Letters always go to the review, or always to the message | A letter goes to one place, and typed words stay |
| Escape in the chat does not touch the drawer | Escape closes it from each place | The owner presses Escape in the chat to stop the agent |
| Beside the chat the review has no dock. Over the app it has one, with the same composer | A dock in both. A second composer | A message has one field at each time. Words, files and notes go with it |
| When the owner writes in the chat and grows the review, the dock opens with the caret in the same words | The dock stays folded | The next letter goes to the message |
| When a review opens over the app from the message field, the focus goes to the diffs | The dock opens over the code | The owner asked for the diffs |

### Motion and place

| Pick | What lost | Reason |
|---|---|---|
| Only `translate` moves, 340ms, `cubic-bezier(0.32, 0.72, 0, 1)`, after a press of the pointer. The drawer and the app go the same distance | A width that animates | A width lays out 10,000 rows in each frame |
| The files take their new width once, at the press | At the end of the move | The last frame of the move is then the final page |
| A move ends with `transitionend`, and after 900ms at the latest | A timer from the press | With a large diff the first frame comes up to 0.3s after the press, and a timer cut the move |
| A press in the middle turns the move back. A key in the middle of a close brings the review back. Back in the middle of a close does not go back twice | To wait for the end | No press is lost |
| The line at the top, or the line of the open note, stays at its place through each change of the width, the wrap and the layout, until the owner scrolls | The same share of the file, as before | A share moved the text by some lines, and the way back did not end at the start |
| The paragraph at the top of the chat stays at its place too when the drawer opens and closes | The scroll anchor of the browser only | WebKit went to the end of the chat at close |

## The numbers

Production build with the fake data, headless Chromium with no GPU, 1440×900, on a machine with other work (load 3 to 5). Three presses each way. The last column has nine presses each way.

| | 10,000 lines, one column | With wrap | Drawer unified, over the app split | 200 files (211 changed) |
|---|---|---|---|---|
| From the press to the first move | 154 to 223ms | 153 to 197ms | 191 to 246ms | 198 to 490ms |
| Frames in the 340ms of the move | 20 to 21 | 20 to 21 | 20 to 21 | 14 to 21 |
| The longest gap between two frames | 33 to 59ms | 30 to 74ms | 30 to 94ms | 21 to 102ms |
| Frames over 34ms | 0 to 1 | 0 to 1 | 0 to 1 | 0 to 1 |

- With a diff of a normal size, the first frame of the move comes 77 to 142ms after the press.
- The wait before the move is the layout of the new width. In a trace of the 10,000 lines, the styles take 64 to 97ms and the layout takes 6 to 30ms.
- A drag of the edge with the 10,000 lines gives each new width to the page. The slow frames take about 125ms (95th percentile), and the longest one 242ms.
- The line at the top of the 10,000 lines keeps its place to the pixel through six steps of expand and collapse, with and without wrap, in Chromium and in WebKit on Linux. In a drag of the edge by 200px and back it is at most 0.5px away in Chromium. In WebKit one step in some runs is 13px away, and the next one is right.
- An open note keeps its words, its caret and its place.

## Why

The owner reads the diff and the answer of the agent side by side, and has the whole app for a split diff with one press.

## Acceptance check

- At 1440px the review opens beside the chat. The button and `mod+shift+e` grow it and take it back. Escape does it in two steps.
- At 1100px with the sidebar it opens over the app. At 390px nothing changed.
- Letters go to one part, and typed words stay through each step.
- With reduced motion, and with a key, nothing slides.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

One browser test changed, none is new. `e2e/review-notes.spec.ts` catches "the words that I write to the agent are lost when I make the review larger, or a message has two fields" (score 74). The motion, the widths and the line at the top were measured by hand.

## Files

- `web/src/lib/review-drawer.ts`: the state of the drawer, its width, its moves, and which part takes a key.
- `web/src/components/review/drawer.tsx`: the drawer, its two buttons and its edge.
- `web/src/components/review/keep-chat.tsx`: the place in the chat.
- `web/src/components/review/use-review-scroll.ts`: the line that stays (`holdShape`).
- `web/src/components/shell.tsx`: the room, the host of the drawer, and the commands.
- `web/src/index.css`: the motion and the drag areas.
