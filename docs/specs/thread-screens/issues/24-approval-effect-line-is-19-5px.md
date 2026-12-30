# The effect line of an approval card is 19.5px high, not 20px

Status: built in PR 966. Measured at 18.57px before, not 19.5px: `leading-5` makes it 20px.

Spec: [the screens of a thread](../spec.md), section 5.4, approval and question cards.

## What happens

`CardText` sets `text-[13.5px]/5`: a 13.5px font on a 20px line (`web/src/components/thread/thread-cards.tsx:70-84`). The effect line of an approval card passes `text-ui` in its class (`thread-cards.tsx:350`). `cn` merges the two font sizes, so `text-ui` takes the place of `text-[13.5px]/5`, and its `/5` line height goes with it.

`--text-ui` is 13px with no line height of its own (`web/src/index.css:54`). So the line likely takes the 1.5 line height of the page: 19.5px, not 20px. This is from a read of the code. The height is not measured.

## Why

The effect line does not sit on the 4px grid of the card. Each line of a long effect adds 0.5px of drift against the other rows.

## What to do

1. Measure the line height of the effect line in the browser.
2. If it is 19.5px, add `leading-5` to the effect line, or give `--text-ui` a line height in the theme.

## Acceptance check

- The effect line of an approval card is 20px high per line.
- `bun preflight` passes.

## Tests

No new test. The repo rule says a test does not assert a pixel size.

## Dependencies

None.

<!--
Sources of each fact:
- CardText and its class: read, web/src/components/thread/thread-cards.tsx:70-84 on origin/main 78884c641.
- The effect line passes text-ui: read, web/src/components/thread/thread-cards.tsx:349-352 on origin/main 78884c641.
- --text-ui has no line height: read, web/src/index.css:52-54 and a search of web/src for text-ui--line-height on origin/main 78884c641.
- The 19.5px height: read, not measured.
-->
