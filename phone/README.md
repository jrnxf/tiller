# The phone app

The native iPhone app of tiller. It uses Expo and Expo Router. The plan is in `docs/specs/phone-app/`.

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

## Test

`bun preflight` at the root runs the types, the lint and the unit tests of this folder. It needs no Mac. No automated check starts the app itself.

## Rules

- No code outside `phone/` imports from it. Lint checks this.
- `phone/` has its own React, because React Native takes one exact version.
- Hermes has no `crypto`, `MessageChannel` or `toSorted`. `src/polyfills.ts` adds what the shared code needs.
- Send each request to a machine through `src/machines/`. Lint refuses the global `fetch`, and `expo/fetch` in any other file.
- `modules/tiller-network` gives the app a cache with no disk. Without it, an attachment stays on the phone after the owner removes its machine.
- An agent wrote the text of a thread, so do not trust it. Open its links with `src/thread/links.ts` only. A web view that shows its content gets no network, no credential and no `onMessage`.
- `metro.config.js` copies Mermaid to `src/thread/generated/`. Git ignores that folder.
- The saved copy and the outbox have one database file each, so a clear of the copy never loses a message. `src/machines/device.ts` opens both for the whole app, and `src/machines/copies.ts` gives each machine its part. A damaged file is deleted, and for the outbox the app says so.
- `modules/tiller-files` gives the folder of both files. It is protected until the first unlock and stays out of the iCloud backup. It also deletes a file with its `-wal` and `-shm`, which `expo-sqlite` does not do for a damaged file.
- A message and a new thread go through the outbox of their machine. An approval, an answer to a question and a stop never do: with no connection they fail, and the app says so.
- Judge a scroll in a Release build only. More than half of the work of a Debug build is React's own checks.
- Two screens on one route share the header. Clear each option that the other one sets, and do not hide the header: a hidden one keeps the search field.
- A sheet needs one box with `collapsable={false}` around a list that scrolls. Without it, iOS puts the list at the wrong place.
- A sheet calls `useSheet` of `src/ui/sheet.ts`. A link from outside then closes the sheet first. Without it, the screen of the link has no way back.
- Take colors, sizes and motion from `src/ui/theme.ts`. Give each command an id in `src/commands.ts`.
