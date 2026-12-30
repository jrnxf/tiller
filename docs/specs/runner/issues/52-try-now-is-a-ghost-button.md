# The "Try now" action of a machine fault row is a ghost button

Status: built in PR 1028. Found in the review of PR 816. The owner picked option 1 on 2026-12-26.

Spec: [the runner](../spec.md), section 5.19, the start and stop commands. The card is in [the desktop shell](../../desktop-shell/spec.md), section 5.26.

## What happens

When a remote machine has a fault, the Machines page shows a notice row with the fault and a "Try now" button (`web/src/routes/machines.tsx:537-555`). The button is `variant="ghost"` (`machines.tsx:541-551`). A ghost button has no border and no fill at rest, so it reads as text, not as an action.

## Why

"Try now" is the only action of the row. The owner may not see that it can be pressed.

## What to do

The owner's pick, 2026-12-26: option 1, an outline button. The repo's UI rules ban ghost buttons. The button also gets the stable id `reconnect-machine` (`data-command`).

The options were:

1. An outline button. **Recommended.**
2. Keep the ghost button.

The reasons for the recommendation:

- Comparable products: the Primer Banner of GitHub draws its primary action as a bordered button, and only a secondary action as plain text ([Banner.tsx](https://github.com/primer/react/blob/4dca8fd23d53c4b5686ac9302d999750942f2590/packages/react/src/Banner/Banner.tsx)). VS Code notifications draw the first action as the primary button ([notificationsViewer.ts](https://github.com/microsoft/vscode/blob/4ae3d1ea094af13320e58b80595a1d7bb1bb5283/src/vs/workbench/browser/parts/notifications/notificationsViewer.ts)). "Try now" is the only action of the row, so both point to a bordered button.
- In the repo: weak data. The two notice row actions in `web/src` use one ghost (`machines.tsx:542`) and one outline (`machines.tsx:572`). No repo doc holds a button rule.

## Acceptance check

- With option 1: the "Try now" button has a border at rest, in light and dark.
- `bun preflight` passes.

## Tests

No new test. The change is a button style.

## Dependencies

None.

<!--
Sources of each fact:
- The fault row and its ghost button: read, web/src/routes/machines.tsx:537-555 on origin/main 78884c641.
- The two notice row actions: read, web/src/routes/machines.tsx:542 (ghost) and :572 (outline), and a search of NoticeRow in web/src on origin/main 78884c641.
- Comparable products: a web read of the linked source files on 2026-12-25. Each line was not opened again here.
-->
