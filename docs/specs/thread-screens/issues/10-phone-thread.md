# The phone thread screen

Status: built in PR 479.

Real threads need sign-in and the hub copy. Starting a thread also needs the runner's repository list and trust marks.

Wave 5. Spec: [the screens of a thread](../spec.md), section 5.12. This issue is input to the later spec of the phone app (decision 0014, item 1).

## What

1. The thread screen at phone width: a header with back, the title, the repository label of issue 01, the place and the live state, and a more menu. The title comes from the title function of issue 01.
2. The conversation of issue 01, opened at its end. A finished turn folds into "Worked 3m 40s · 9 steps". A running turn shows its live step. Cards answer in place, as in issue 03.
3. The composer: a one-line field, the plus button, the mode and the model of issue 02, and the send button. A tap on the mode or the model opens its list in a sheet. The plus button opens the file picker, and shows only when `can.attachments` is set.
4. The more menu opens a sheet with the pull requests and the details of the thread panel of issue 05.
5. The new thread screen: back, "New thread", where it runs, the repository chips, and the composer with "What should the agent do?". It uses the chips, the lists and the `thread.create` draft of issue 06: one chip for each folder of the menu of issue 06, with the same labels. A thread that "Choose a folder" started on the Mac adds its folder, so the phone can start a thread there next. The phone lists a folder that the owner has not trusted with "Trust it on the Mac first", and does not start a thread there (question 7.4, settled on 2026-12-20). The phone has no folder dialog. When the runner lists no thread yet, the list holds no folder, and the screen shows "No repository yet. Start the first thread on the Mac." in the place of the chips, and send is off (spec section 5.12). When issue 09 has landed, wire its compose button of the home list to this screen. Else issue 09 wires it when it lands (its item 6). The runner keeps no trust mark yet (spec section 5.14), so this item and its check run on fakes until the gap of the trust mark closes. In tests, the trust marks come from the store port of issue 06 (its item 9) with a fake. The fake source of issue 01 serves the folders.
6. The scroll position and the draft of each thread stay when the owner returns to the list and opens it again (decision 0013). Decision 0013 also lists a message that the owner sent while the app goes to the background. Issue 07 item 5 covers it: the ids of the commands that this device sent stay in local storage, so the pending message and its delivery line come back when the app does.

## Why

The thread screen is the same conversation at phone width, with the panel in a sheet. Decision 0013 lists the scroll position and the draft on the test list of the phone.

## Acceptance check

- At 390px wide, a thread shows its folds, its live step and its composer, with no panel.
- The sheet of the mode changes the mode with `option.set`.
- With `can.attachments` off, the field shows the mode and the model, and no plus button.
- A draft typed in a thread is still there after back and open.
- A thread that the owner scrolled up opens again with the same message at the top.
- When issue 09 has landed, the compose button of the home list opens the new thread screen.
- With no thread in the fake source, the new thread screen shows "No repository yet. Start the first thread on the Mac." and sends nothing.
- `bun preflight` passes.

## Tests

1. "the draft stays after the owner opens another thread" (a unit test of the draft store)
2. "a sent draft stays gone when another tab writes" (a unit test of the draft store)
3. "a thread opens at the message the owner left at the top" (a browser test, decision 0013)

## Dependencies

Issues 01, 02, 03 and 06. Issue 05 for the more menu. Issue 09 is not a dependency: the issue that lands second wires the compose button.

Blocked by, for item 5 on the real runner: the gap of the trust mark (spec section 5.14). Until it closes, item 5 runs on the fake source of issue 01 for the folders, and on the fake store of issue 06 for the trust marks.
