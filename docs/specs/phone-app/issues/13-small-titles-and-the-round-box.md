# Small titles and the round message box

Status: done on 2026-12-31. No one checked it on a real iPhone yet.

After wave 4. Spec: [the native phone app](../spec.md).

## What

1. Show each title at 17/22 semibold in the bar, at rest and after a scroll. No screen has a large title.
2. A screen with no title in its bar (first run, the scanner, the camera that is off) has a 22/28 title.
3. Give the message box of a thread and of a new thread the round shape: 16 from the sides, radius 24, 84 high with one line of text.

## Why

The owner found the large titles too big, and the old box did not fit the screen.

## Choices

- The native bar puts the first row at 116. The mock has 114. The system wins.
- The mock has a plus button in the box. The app has no attachments, so the button is not there. Lost: a place for them later.
- "Paste the link" is the title of the bar, also under the question that confirms a link.
- On Home, a row that scrolls under the bar goes behind a hard edge. The soft edge of iOS let the text of a row run through the title.
- Each button of the box keeps a 44 touch area, though the row looks lower.

## Acceptance check

- Each screen matches its mock in light and dark.
- The box follows the keyboard when it opens, when it closes and when a swipe closes it.
- The box grows to six lines and gets small again after a send.

## Tests

- None. The look is checked in the simulator.

## Dependencies

Tasks 3 to 6.
