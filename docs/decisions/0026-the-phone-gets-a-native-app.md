# 0026: the phone gets a native app, and the runner sends to Apple itself

Status: decided by the owner on 2026-12-30, in the review of the [phone app spec](../specs/phone-app/spec.md). The app is in review. No build is on a real iPhone yet.

This record amends decision [0009](0009-the-phone-app.md): its "later" is now.

## Question

The phone shows tiller as a web app on the Home Screen. The owner wants to see what needs them and to answer it from the Lock Screen. Does the phone get a native app, and who sends its alerts?

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **An Expo app for iPhone, in `phone/`.** It reads the threads with `chat/client` | A Swift app. The web app in a native shell | The rules of a thread exist one time, in TypeScript. A shell is still a web page |
| 2 | **Each runner sends its pushes straight to Apple, with the key of the owner** | The Expo service. A relay of tiller | No outside service sees a push. A relay breaks decision [0013](0013-product-scope.md) |
| 3 | **The text of an alert is encrypted for the phone** | Plain text | Apple carries the alert and cannot read it. The counts of the Live Activity are the one part that Apple can read |
| 4 | **An alert has Approve only when the whole command shows** | Approve on each alert | An approval is safe only when the owner reads all of it. One rule decides this for the alert and for Home: `shared/notify/approval-fit.ts` |
| 5 | **An approval never waits in the outbox** | The outbox takes it, as a message | A late approval can reach a different moment of the thread. It fails, and says so |
| 6 | **The web app on the phone stays, with fixes only** | Keep both equal. Remove it | It is the fallback, and it serves Android |

## Consequences

- The owner needs the Apple Developer Program (99 USD a year). A TestFlight build works for 90 days.
- The key is on each machine that sends. Its place and its care are in section 5.5 of the spec.
- The Swift part is small: open an alert, answer it, show the Live Activity and the widget.
- No CI job builds the app. Its types, lint and unit tests run on Linux with the rest.

## What is not verified

- Everything that needs a real iPhone or a real key: section 2.4 of the spec has the list.

## What can reverse it

Apple refuses the route, or the app costs more care than the owner gets from it. The web app still works then.
