# 0009: The phone is the installed web app now, and an Expo app later

Status: the owner picked the option on 2026-12-19, in a review of four options. The owner approved the record for the repository on 2026-12-20.

Amended on 2026-12-28. The phone app is still the installed web app. It now keeps a saved copy of threads and an outbox on the device (decision [0024](0024-tiller-needs-no-server.md)).

Amended on 2026-12-31. The Expo app starts now, for iPhone. The web app stays as the fallback, with fixes only (decision [0026](0026-the-phone-gets-a-native-app.md)).

## Question

When does the phone get a native app, and in which technology?

## The data

Counted on 2026-12-19.

| Fact | Number |
|---|---|
| The phone app of T3 Code at `v0.1.17` | 200,000 lines of TypeScript, plus 70,124 lines of Swift and Kotlin |
| The Apple Developer Program | 99 USD a year |
| A TestFlight build works for | 90 days |

The phone is a companion for the owner: read, answer, steer, approve.

Other facts:

- The agents web app installs to the Home Screen today. It has a manifest, a service worker and Web Push. iOS gives Web Push to a web app on the Home Screen since iOS 16.4 (webkit.org).
- React Native has `WebSocket` built in, and the `fetch` of Expo can read a response as a stream (docs.expo.dev, reactnative.dev).

## Decision

**The installed web app now. An Expo app later, on the finished core.**

- The web app on the Home Screen is the phone app while the runner, the hub copy and the desktop shell are built.
- The chat UI is designed for the phone first, inside the web UI.
- The Expo app starts when the protocol has a version number and its events stop changing. A build from a store must still talk to a newer hub.
- The phone app has no terminal. Chat is the main way to talk on each device.

## The options

| Option | Why it lost, or won |
|---|---|
| The installed web app now, an Expo app later | Picked. The phone is a companion, and a web app with push covers it today |
| An Expo app from the start | The protocol must stay stable while the hub still changes each day. The cost of the app comes before the Mac path works |
| The web UI in a native shell, such as Capacitor | The same yearly cost and the same 90 days as a native app, for a screen that is still a web page. A third kind of app to keep |
| A Swift app, later | Swift cannot run the TypeScript core. The protocol and the state of a thread then exist two times, and each change lands two times. iPhone only |

## Consequences

- Until the Expo app exists, the phone shows the web UI in WebKit. No browser test covers WebKit today.
- The screens of the Expo app are new work. The protocol, the state of a thread and the design carry over.

## What is not verified

- Whether a web app on the Home Screen can show a Live Activity or a widget.
- How much better a native list feels than a web list. No measurement.

## What can reverse it

Phone use that grows to the main path, before the Mac path is done. The Expo app then starts next to the Mac runner.
