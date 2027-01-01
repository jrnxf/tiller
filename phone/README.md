# The phone app

The native iPhone app of tiller. It uses Expo and Expo Router. The plan is in `docs/specs/phone-app/`. To put the app on an iPhone, with the push key and TestFlight, read [the iPhone app](../docs/phone-app.md).

## Build

You need Xcode, Node and CocoaPods. With Nix: `nix shell nixpkgs#nodejs nixpkgs#cocoapods`.

```sh
bun install
cd phone
bunx expo prebuild --platform ios
xcodebuild -workspace ios/tiller.xcworkspace -scheme tiller -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ../.derived build
xcrun simctl install booted ../.derived/Build/Products/Debug-iphonesimulator/tiller.app
```

`ios/` and `.derived/` stay out of git. Run `prebuild` and the build again after a change in `app.json`, in `modules/` or in a package with native code. For any other change, Metro is enough.

## Run and pair

1. Start Metro in `phone/`: `bunx expo start --port 8081`.
2. Start a test runner at the root: `bun run build`, then `bun run dev:phone`. It prints a command and a link.
3. Run the command, so the simulator trusts the runner. Then open the link: `xcrun simctl openurl booted '<link>'`.
4. Select Pair. One link works one time. Type `link` in the runner for a new one.

The runner also takes `away`, `back`, `devices`, `forget` and `quit`. Use `--name Studio` for a second machine.

## Alerts

The test runner has a throwaway push key, and `scripts/dev-apple.ts` stands in for Apple. It gives each alert of the runner to the simulator with `xcrun simctl push`. No request goes to Apple. The runner takes `no-key` and `key`, for the note of a machine with no push key.

The simulator never starts the extension that opens an alert. So a Debug build that is in front does that work itself:

1. Give the runner `start Please deploy the site`. The new thread asks for an approval. `wide` asks with the longest command that an alert shows whole.
2. Close the app in the next 5s. `--alert-after 10` gives more time.
3. The alert comes with its text and its buttons.

An alert that comes while the app is not in front stays closed: "A thread needs you", with no button. It is what the owner sees when a text does not open. A Release build has none of this code.

The start of the extension by iOS needs a real iPhone and a real push key.

## The Live Activity and the widget

The simulator takes no push of a Live Activity. With `bun run dev:phone --live`, the test runner sends each one as an alert, and a Debug build does what iOS does with it:

1. Keep the app in front, and give the runner `start Please watch it`. The runner starts an activity after 10s.
2. Give it `start Please deploy the site`. The new counts come 5s after the push, so you can close the app first. `--alert-after 10` gives more time.
3. To see old counts, use `--stale-after 30`. The runner says 15m. iOS marks an activity as old after 2m at the earliest.
4. To see a machine with no work, use `--empty`.
5. To see an activity come back, delete the app while one shows, install it, open it, and allow the alerts. The pairing is still there, and a new activity comes after 10s. An install over the old app does the same. For a restart of the phone, close the app, end the activity with a swipe, and set the time `at` in `Library/Application Support/live-activities.json` of the app to 0. The simulator has the start time of the Mac, so its own restart does not count.

A short banner shows for each push. A Release build has none of this code. A push from Apple needs a real iPhone and a real push key.

The widget works in the simulator with no such help. iOS reads its counts again about each 30m, and the app asks for it when it goes to the background.

## Test

`bun preflight` at the root runs the types, the lint and the unit tests of this folder. It needs no Mac. No automated check starts the app itself.

After a change in `modules/tiller-alerts/ios/AlertBox.swift` or in the box of the runner, run this check on a Mac, in `phone/`. The code of the extension opens the alert that the runner sealed:

```sh
swiftc -swift-version 5 -o ../.derived/alert-check \
  modules/tiller-alerts/ios/AlertBox.swift modules/tiller-alerts/check/main.swift
../.derived/alert-check ../shared/notify/apple-push.fixture.json
```

After a change in `modules/tiller-page/ios/PageRule.swift`, run this check on a Mac, in `phone/`. It proves which address stays in a web page and which one goes to the browser:

```sh
swiftc -swift-version 5 -o ../.derived/page-check \
  modules/tiller-page/ios/PageRule.swift modules/tiller-page/check/main.swift
../.derived/page-check
```

After a change in `modules/tiller-live/ios/Counts.swift`, in `modules/tiller-vault/ios/Door.swift` or in the words of the widget, run this check on a Mac, at the root. Swift reads the payloads of the runner, and asks a test runner for its counts:

```sh
bun run build
bun scripts/check-live.ts
```

## Rules

- No code outside `phone/` imports from it. Lint checks this.
- `phone/` has its own React, because React Native takes one exact version. Dependabot does not move the native packages: move them together with `bunx expo install --fix`, after a new Expo SDK.
- Hermes has no `crypto`, `MessageChannel` or `toSorted`. `src/polyfills.ts` adds what the shared code needs.
- Send each request to a machine through `src/machines/`. Lint refuses the global `fetch`, and `expo/fetch` in any other file.
- `modules/tiller-network` gives the app a cache with no disk. Without it, an attachment stays on the phone after the owner removes its machine.
- `targets/notify/` is the extension that opens an alert. Its `Vault.swift` and `AlertBox.swift` are links to the files in `modules/`, so the app and the extension run the same code. Edit the files in `modules/`.
- `targets/widget/` is the widget and the Live Activity. Its `Vault.swift`, `Door.swift`, `Counts.swift` and fonts are links too. Its colors are a copy of `src/ui/tokens.ts` in `Tone.swift`, and a unit test compares them.
- Swift sends each request to a machine through `modules/tiller-vault/ios/Door.swift`. It keeps the rules of `shared/machine/machine-fetch.ts`.
- The runner starts, updates and ends a Live Activity. `modules/tiller-live` gives the runner the token of each one, and ends the ones that the runner does not hold. It is Swift, because Apple starts one while the app is closed.
- `src/machines/lost-activity.ts` says if an activity that is not here was swiped away or is lost. A swipe must never bring a new one. `modules/tiller-live/ios/Traces.swift` keeps what it needs, in a file that goes with the app. Do not move it to the Keychain: that one stays after the app is deleted.
- Swift sends the answer of an alert (`modules/tiller-alerts`), because the JavaScript may not run then. `src/alerts/` only opens the thread and tells the cards.
- The app reads its Apple environment from its own signature (`src/machines/phone-alerts.ts`). Never guess it: a token works in one environment only.
- An agent wrote the text of a thread, so do not trust it. Open its links with `src/thread/links.ts` only. A web view that shows its content gets no network, no credential and no `onMessage`.
- A web page of a machine opens with `modules/tiller-page` only. Swift puts the credential in the cookie store of that one machine, so no JavaScript has it. Give the page no script and no message handler. `src/machines/store.ts` clears that store when the credential ends.
- A web page fills the screen, and the web app keeps its content off the edges with `env(safe-area-inset-*)`. That works only with `viewport-fit=cover`, which `web/src/lib/shell.ts` sets inside this app. The page ends at the keyboard in one step: WebKit drops a page whose frame moves with the keyboard.
- The web app hides its own title and Back when the user agent holds the word of `shared/page/phone-app.ts`. When a page gets an address that the app has a screen for, `src/page/pages.ts` says which one.
- `metro.config.js` copies Mermaid to `src/thread/generated/`. Git ignores that folder.
- The saved copy and the outbox have one database file each, so a clear of the copy never loses a message. `src/machines/device.ts` opens both for the whole app, and `src/machines/copies.ts` gives each machine its part. A damaged file is deleted, and for the outbox the app says so.
- `modules/tiller-files` gives the folder of both files. It is protected until the first unlock and stays out of the iCloud backup. It also deletes a file with its `-wal` and `-shm`, which `expo-sqlite` does not do for a damaged file.
- A message and a new thread go through the outbox of their machine. An approval, an answer to a question and a stop never do: with no connection they fail, and the app says so.
- Judge a scroll in a Release build only. More than half of the work of a Debug build is React's own checks.
- Two screens on one route share the header. Clear each option that the other one sets, and do not hide the header: a hidden one keeps the search field.
- A sheet needs one box with `collapsable={false}` around a list that scrolls. Without it, iOS puts the list at the wrong place.
- A sheet calls `useSheet` of `src/ui/sheet.ts`. A link from outside then closes the sheet first. Without it, the screen of the link has no way back.
- Take colors, sizes and motion from `src/ui/theme.ts`. Give each command an id in `src/commands.ts`.
- Read the time of a start in a Release build only, and start it from the Home screen. A white launch screen in the simulator can be an old picture that iOS kept: install the app under another bundle id to see the real one.
