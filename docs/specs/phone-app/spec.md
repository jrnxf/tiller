# Spec: the native phone app

Status: in progress. The owner picked each option of section 3 in two review rounds on 2026-12-30. The owner then gave the go for the spec, the look and the build in one run, with corrections after. The tasks are in [issues/](issues/), and each one says its own status.
Date: 2026-12-31.

This spec amends decision [0009](../../decisions/0009-the-phone-app.md) (when the app starts) and settles the open point of the [thread protocol](../thread-protocol/spec.md) spec, section 5.10 (how long a source speaks an old version).

## 1. Objective

The phone is a companion: read, answer, steer, approve. The installed web app does that today, with two limits. An alert says only "Wants to run Bash", so the owner must open the app to answer. And nothing shows on the Lock Screen while threads work.

The goal: an iPhone app that shows the command in the alert, takes the answer there, and shows the state of the threads on the Lock Screen and the Home Screen. It talks straight to each runner. No hosted relay, no account, no telemetry (decision [0013](../../decisions/0013-product-scope.md)).

**Done when:**

- The app pairs with a runner by a scan of its code, and reads, answers and starts threads.
- An approval alert shows the command, and Approve works with the app closed.
- The Live Activity and the widget show the counts of the threads.
- Apple gets no thread title, no command and no machine name.

## 2. Facts

### 2.1 This repository

| Fact | Source |
|---|---|
| A client that is no browser sends its credential as a bearer and names no origin. The door takes it, and `redeem` gives the credential in the body | `runner/server/door.ts` |
| A path is closed at the door until `DOOR_PATHS` has a line for it | `runner/server/door-paths.ts` |
| A push subscription holds Web Push fields only | `pushSubscribeSchema` in `chat/protocol/push.ts` |
| One rule says when an alert goes out | `shared/notify/thread-push.ts` |
| The text of an approval alert is the name of the tool | `shared/notify/push-text.ts` |
| The protocol is at version 2 since 2026-12-22. A new field or event type keeps the number | `chat/protocol/version.ts` |
| `chat/client` uses the browser in few places: IndexedDB, `BroadcastChannel` and `navigator.locks` in `saved/`, and `TextDecoderStream` in `threads/sse.ts` | `chat/client/` |
| One pure function gives the sections of the list | `chat/protocol/sections.ts` |
| Bun 1.4.5 opens an HTTP/2 request to both push servers of Apple. With no key they answer 403 `MissingProviderToken` | Run on 2026-12-31 |

### 2.2 Apple and Expo

Read on 2026-12-30.

| Fact | Source |
|---|---|
| A Notification Service Extension can decrypt an alert before it shows. It has about 30s. When it fails, iOS shows the text that came | [Apple](https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications) |
| An alert or a Live Activity update holds at most 4 KB | Apple |
| A Live Activity is active for at most 8h. Its view has no network | [Apple](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications) |
| A push can start a Live Activity from iOS 17.2 | Apple |
| iOS gives a widget about 40 to 70 refreshes a day | Apple |
| A push key can be limited to one app, and each such key is for one environment (Sandbox or Production) | [Apple](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) |
| A free Apple account gives no push, and its builds stop after 7 days | [Apple](https://developer.apple.com/support/compare-memberships/) |
| The Expo push service has no Live Activity | [Expo](https://docs.expo.dev/push-notifications/sending-notifications/) |
| In `expo-notifications`, the background task runs for a tap on an alert button on Android only | [Expo](https://docs.expo.dev/versions/latest/sdk/notifications/) |

### 2.3 The four open points

The [proof](issues/01-the-proof.md) ran before a screen was built. Section 2.4 has its results.

1. The extension opens an encrypted alert in an Expo app.
2. A button of an alert sends its answer with the app closed.
3. The thread client reads a live stream in Expo.
4. A web page of the runner opens signed in, inside the app.

### 2.4 Results of the proof

Run on 2026-12-31 in an iPhone simulator with iOS 27.2, on Expo SDK 58.1.5, against a test runner and with no Apple push key.

| Check | Result | Evidence |
|---|---|---|
| 1. The encrypted alert opens | The code passes. The start of the extension by iOS is not proven | The function of the extension ran in the app: the alert showed the title, the command, Approve and Deny. With a wrong key it showed "A thread needs you" and no button. A push of the simulator never starts an extension |
| 2. An answer with the app closed | Pass, for Approve and Deny | The runner recorded `approved` and `denied` while the app had no process |
| 3. A live stream in Expo | Pass | The list and the log of a thread showed new events after the open. Hermes needs stand-ins for `toSorted`, `crypto.randomUUID` and `MessageChannel` |
| 4. A web page signed in, inside the app | Pass | The credential goes into the cookie store of the web view |

Not proven until the owner adds an Apple push key and uses a real iPhone:

- iOS starts the extension for a push.
- The buttons of an alert on a locked phone, with Face ID.
- A refresh of the widget from the extension. The same call from the answer of a closed app works.
- An update of a Live Activity by a push. An update from the app works in the simulator.

Two rules come from the proof. The phone adds the buttons, so the push itself names only the category `thread`, which has no buttons. With it, an alert that stays closed says "A thread needs you" when iOS hides the previews. The key of an alert is base64url, because a `+` in a link becomes a space.

## 3. Decisions of the owner

| Decision | Options that lost | Why |
|---|---|---|
| **The runner sends each push straight to Apple, with the owner's own key** | The Expo service. The Expo service for alerts and an own key for the Live Activity. A relay of tiller | One route carries alerts, the Live Activity and the widget. No outside service sees it. A relay breaks decision 0013 |
| **The text of an alert is encrypted** by the runner and opened on the phone | Plain text | Apple cannot read it |
| **An alert shows the command, with Approve and Deny.** A command that does not fit gives "Open" only | The name of the tool. No detail | An approval is safe only when the whole command shows |
| **The first release is TestFlight.** The App Store is later | The App Store at once. A free account | The owner is the only user. No public review |
| **iPhone first.** The code stays ready for Android | Both at once | The owner has an iPhone |
| **Four screens**: Home, Thread, New thread, Machines | All screens of the web app. Alerts only | They cover read, answer, steer, approve |
| **The content of tiller inside the bars, sheets and menus of iOS** | Standard iOS everywhere. The same look as the web app | Native behavior is the reason for the app. No measurement exists |
| **Answer from the alert, a Live Activity and a widget** | "Share to tiller" | The owner picked these three |
| **One Live Activity with counts only** | One for each thread. Only a picked thread | Apple can read this text, so it holds no title and no command |
| **Scan one code for each machine** | One home machine that adds the rest | Pairing works this way today, and no hub exists |
| **The web app on the phone stays, with fixes only** | Keep both equal. Remove it | It is the fallback (decision 0008), and it serves Android |
| **An old app says "Update the app".** A runner speaks one version | Two versions for 90 days | The owner is the only user. The 90 days start with the App Store |

## 4. Rules

1. **An approval never waits.** With no connection it fails, and the app says so. Messages and new threads wait in the outbox, as in the web app.
2. **No Approve button without the whole command.** The extension adds the buttons after it opened the text. An alert that it cannot open says "A thread needs you" and has no button.
3. **Apple sees no thread text.** It sees the token, the times, the sizes and the counts.
4. **The log of the runner holds no key, no token and no thread text.** This is the rule of Web Push today.
5. **No second rule for the same thing.** The app takes the sections, the state of a thread, the words of an alert and the outbox rules from `chat/` and `shared/`.
6. **The app has no terminal** (decision 0009).
7. **Each command and panel has a stable id**, in the form of `web/src/lib/keys.ts`.

## 5. Design

### 5.1 Where the code lives

The app is the folder `phone/`, a workspace of this repository as `desktop/` is. It uses Expo SDK 58 with Expo Router. It imports `chat/protocol`, `chat/client` and `shared/`. No code outside `phone/` imports from it.

The native parts are Swift: the notification extension, the answer to an alert, and the Live Activity with the widget. The generated `ios/` folder is not in git.

### 5.2 Pairing and machines

- The app scans the code that the runner shows today, redeems it, and keeps the credential in the Keychain.
- A link works too: the owner pastes the https link, or opens `tiller://pair?at=<host>&code=<code>`. The app names the address and asks first. A tapped https link opens the browser, because iOS ties a web link to an app only for a fixed domain.
- The machines are the sources of one thread list, so Home needs no second merge.
- The Keychain item opens after the first unlock of the phone, because the answer to an alert reads it on a locked phone. It never leaves this device.
- Machines lists each runner with its name, its state, its alerts switch and Remove. Remove calls `DELETE /v1/devices/current` first.
- A 401 clears the saved copy and the outbox of that machine, as in the web app.

### 5.3 The three thread screens

The input is the [thread screens](../thread-screens/spec.md) spec, section 5.12, and the sections of the [thread sections](../thread-sections/spec.md) spec.

- **Home**: the threads of all machines in one list. Threads that need the owner come first, then Working, Snoozed and Settled. A long press opens the menu of a row.
- **Thread**: the messages, the steps, the approval and question cards, and the composer with its draft. A final answer looks different from the steps. A diagram and a rendered page show in a web view.
- **New thread**: a sheet with the machine, the project, the agent, the model and the message.

Review, automations, usage and the board open as web pages of the runner. Automations, the board and usage are in the menu of Home, for each machine. Review is in the menu of its thread, because the web app has a review for one thread only.

### 5.4 The saved copy and the outbox

The same rules as the web app: the opened threads and the newest 50, at most 50 MiB. The store is SQLite in place of IndexedDB, behind the types that `chat/client/saved` has now.

### 5.5 Alerts

```
runner --(encrypted alert)--> Apple --> phone: extension opens it --> alert with the command
phone: Approve --(approval.answer over HTTPS)--> runner
```

- At the subscribe, the app sends its Apple token and a random 32-byte key of its own through the door. The runner keeps both beside the Web Push subscriptions.
- iOS shows its question about alerts after the first pairing. After a new install, the Keychain still has the machines, and iOS can forget the answer. The app then asks again on Home, if a machine has its alerts on. It never asks over a pairing screen.
- The runner encrypts with AES-256-GCM. The send id is the bound data, so a text cannot move to another send.
- The words come from one function in `shared/notify`. Line 1 is the title of the thread. Line 2 is the kind and the place: "Approval · games on Mac". Then comes the command or the question.
- One rule says when a request fits, for the alert and for the card on Home. It is a shell command of Claude Code or Codex, on one line, with at most 140 characters, no hidden character and only letters of a known width and direction, and nothing else to know about it. Each other request gets "Open" only, and the alert says why. iOS shows all 140 characters in the opened alert, also at the largest normal text size. At the accessibility text sizes it cuts them, so an alert has no Approve and no Deny there: the owner answers in the app. The same is true when iOS never shows previews, and for a command with a percent sign, which iOS can take out of the text.
- Approve and Deny ask for an unlock on a locked phone. An unlocked phone asks for no Face ID: iOS has no such option for a button.
- The answer goes out from Swift, because the JavaScript part may not run with the app closed. A failed answer gives a new alert: "The answer did not arrive. Open the thread."
- A question alert opens the thread.
- Apple's answer 410 or `BadDeviceToken` removes the subscription.

**The key of Apple.** The owner adds the file, the key id and the team id in Settings of the Mac app. Settings reach the runner of the Mac only, so each other machine takes the key with `tiller-runner apple-key add`, on stdin. Only the socket takes it, never the door. The runner never gives it back.

### 5.6 The Live Activity and the widget

- The counts are "3 working · 1 needs you". A tap opens the thread that needs the owner, else Home.
- The runner starts the activity when a thread works for 10s, updates it at a change of a count, and ends it when both counts are 0 for 5m. A thread that only needs the owner starts none. These times are guesses, with no measurement.
- In those 5m the counts of 0 go out as an update, and the phone shows "Nothing runs". A next turn then updates the same activity. An end after each turn would make each turn a new start, and Apple limits the starts (it gives no number).
- The counts come from `phoneCountsOf` in `chat/client/threads/phone-counts.ts`: the sections of Home.
- **The tokens.** The app sends the token that starts an activity, and then the token of each activity. The attributes hold the id of the runner and of the activity. The end removes the token of the activity. An answer 410 or `BadDeviceToken` removes only the token that it is about.
- **One activity.** The answer of `/v1/push` names the open activity of this runner. The app ends each other one of the same runner. It asks after the activity came, so an old answer never ends a new one. The app also ends an activity itself when its machine is off and the owner turns the alerts off or removes the machine.
- Apple keeps a start for a phone with no connection as long as the activity can live, because no second start follows. It keeps a count for 15m.
- The same counts go out again each 5m. After 15m with no push, iOS marks the activity as stale.
- Apple ends an activity after 8h. The runner ends it 10m before, and starts a new one if a thread still works.
- The Alerts switch of a machine off, or a removed phone, ends the activity.
- **The phone access off** ends each activity and starts none. The door closes at once, and the ends go out after it, with the normal retries. On again, one starts for the work that runs.
- **The push key removed** ends each activity first, because no end can go out with no key. The removal waits 3s at the most, so a dead Apple does not hold it.
- When the owner swipes the activity away, no new one starts until both counts were 0 for 5m, or the 8h passed.
- **An activity that vanished.** A new install or an update of the app, or a restart of the phone, can take the activity away with no word. The phone then says `lost` with its id in `PUT /v1/push/live`. The runner forgets that activity, and starts another one for the work that runs. It takes the word only for the open activity of the phone that asks.
- **A swipe or a loss.** The phone keeps the ids of its activities and the time when it last saw each one, in a file that goes with the app. An absence is a swipe when the phone recorded one, or when this build of the app saw the activity after the last start of the phone. Else the activity is lost.
- The phone waits 10s before it says so, because a start can be on its way. Apple gives no number for that time, so 10s is a guess. A wait that is too short costs one start more: the late activity is not the open one, so the app ends it.
- A phone on which no activity comes says `lost` one time for each start of the phone, and not again before an activity came.
- The exact payloads are in `shared/notify/live-push.fixture.json`. The Swift code decodes the same file.
- **Several machines.** No hub exists, so no runner knows the counts of another. Each machine that works has its own activity. The widget asks each machine with `GET /v1/counts` and shows the sum. It names a machine that does not answer, and shows the time of the read. The answer has the form of the content state, so Swift decodes both with one type.
- A new count goes out with priority 5. A thread that begins to need the owner goes out with priority 10, and so do the start and the end. The changes inside 15s go out as one.

### 5.7 The version

A runner speaks one protocol version. An app with another version shows "Update the app" or "Update the runner", with the words of `readRequestVersion`. When the app goes to the App Store, a runner speaks the version before its own for 90 days.

## 6. Checks

- Pure code gets `bun test`, under the bar of [testing](../../testing.md).
- The app runs in the iPhone simulator against a test runner. No check runs on a phone of the owner.
- The Apple sender runs against a local HTTP/2 server.
- A build of the app needs a Mac. No CI job does it, because a macOS minute costs about 10 times a Linux minute. The typecheck, the lint and the unit tests of `phone/` run on Linux.

## 7. Waves

| Order | Task | What the owner gets | Needs |
|---|---|---|---|
| 1 | [The proof](issues/01-the-proof.md) | An answer to the four open points | - |
| 2 | [The mocks](issues/02-the-mocks.md) | The look of each screen, with one pick | - |
| 3 | [The app and pairing](issues/03-the-app-and-pairing.md) | An app that pairs, and Machines | 1, 2 |
| 4 | [Home](issues/04-home.md) | The threads of all machines | 3 |
| 5 | [Thread](issues/05-thread.md) | Read, answer, steer, approve | 4 |
| 6 | [New thread](issues/06-new-thread.md) | Start work from the phone | 4 |
| 7 | [The saved copy and the outbox](issues/07-the-saved-copy-and-the-outbox.md) | Threads and messages with no connection | 5, 6 |
| 7 | [The runner sends to Apple](issues/08-the-runner-sends-to-apple.md) | The sender, and the key in Settings | 1 |
| 8 | [Alerts and answers](issues/09-alerts-and-answers.md) | The command in the alert, with Approve | 3, 8 |
| 9 | [The Live Activity and the widget](issues/10-the-live-activity-and-the-widget.md) | The counts on the Lock Screen and the Home Screen | 8, 9 |
| 9 | [The web pages](issues/11-the-web-pages.md) | Review, automations, usage and the board | 5 |
| 10 | [TestFlight and the records](issues/12-testflight-and-the-records.md) | The app on the phone | All |

## 8. Out of scope

Android, the App Store, iPad, "Share to tiller", a terminal, a watch app, and a relay for users with no Apple key. A public release needs an answer for the last one, because each such user would need an own Apple key.

## 9. Not verified

- How much better a native list feels than a web list. No measurement exists.
- A real push from Apple, a real iPhone and TestFlight, until the owner adds the key.
