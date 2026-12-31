# The iPhone app

The native app for tiller on an iPhone. It shows the threads of each of your machines, and an alert, a Live Activity and a widget say when a thread needs you. You build it yourself: it is not in the App Store. [phone/README.md](../phone/README.md) is for work on the code.

No one ran these steps from the start to the end yet. The names of the parts at Apple can differ.

## Contents

- [What you need](#what-you-need)
- [Put the app on your iPhone](#put-the-app-on-your-iphone)
- [Pair a machine](#pair-a-machine)
- [Make the push key](#make-the-push-key)
- [Give the key to each machine](#give-the-key-to-each-machine)
- [Send the app to TestFlight](#send-the-app-to-testflight)

## What you need

- A Mac with Xcode, signed in to your Apple account (Settings, then Accounts).
- A membership of the [Apple Developer Program](https://developer.apple.com/programs/) (99 USD a year). An app with alerts needs it.
- Your team id. It has 10 letters and digits, and the [membership page](https://developer.apple.com/account#MembershipDetailsCard) shows it.
- Node and CocoaPods. With Nix: `nix shell nixpkgs#nodejs nixpkgs#cocoapods`.
- An HTTPS address for each machine. [The README](../README.md#start) has the steps.

The id of the app is `co.jrnxf.tiller.phone`, and one Apple team owns an id. With another team, change each `co.jrnxf.tiller.phone` in `phone/` to an id of your own first.

## Put the app on your iPhone

This way needs no TestFlight, and it is the fastest first test. Connect the iPhone with a cable, and turn on Developer Mode in its Settings, under Privacy & Security.

```sh
bun install
cd phone
bunx expo prebuild --platform ios
xcodebuild -workspace ios/tiller.xcworkspace -scheme tiller -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath ../.derived \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> build
xcrun devicectl list devices
xcrun devicectl device install app --device <device id> \
  ../.derived/Build/Products/Release-iphoneos/tiller.app
```

`-allowProvisioningUpdates` lets Xcode make the ids and the profiles at Apple. When Xcode says that your team has no device, open `ios/tiller.xcworkspace`, select your iPhone and your team, and press Run one time.

## Pair a machine

1. On the Mac, open Settings, then Phone, and turn on "Phone access". The app shows a code. When the access is on already, choose "Pair a phone".
2. Open the app on the iPhone, and scan the code.
3. For a machine with no screen, turn on its phone access first, with the commands in [the README](../README.md#add-a-second-machine). `./tiller-runner pair` then prints a code to scan.

## Make the push key

Apple shows the file of a key one time. Keep it in your password manager.

1. Open [Keys](https://developer.apple.com/account/resources/authkeys/list) in your developer account, and add a key.
2. Give it a name, select "Apple Push Notifications service (APNs)", and continue. Then select Configure beside it.
3. Set the environment to "Sandbox & Production". An app from Xcode uses Sandbox, and an app from TestFlight uses Production.
4. Set the key restriction to "Team Scoped". The Live Activity has a topic of its own, and this key covers both.
5. Review the key, confirm, and download `AuthKey_<key id>.p8`.

## Give the key to each machine

Each machine sends its own alerts, so each one needs the key.

**The Mac:** open Settings, then Phone. In "iPhone app", choose "Add key…", choose the file, and type the team id. The key id comes from the name of the file. After a phone has its alerts on, "Send a test alert" checks the key.

**A machine that you reach over SSH:** run this on the Mac. The key goes through SSH, and no line prints it.

```sh
ssh <user@host> '~/.tiller/runner/versions/<version>/tiller-runner apple-key add <key id> <team id>' \
  < AuthKey_<key id>.p8
```

`apple-key test` sends a test alert, `apple-key status` says whether Apple refused the key, and `apple-key remove` deletes it from that machine. To end a key everywhere, revoke it at Apple.

On the iPhone, turn on the alerts of each machine under Machines.

## Send the app to TestFlight

A build from TestFlight works for 90 days. Send a new one before that.

1. Build the archive. Xcode makes the ids of the app at Apple here:

   ```sh
   cd phone
   bunx expo prebuild --platform ios
   xcodebuild -workspace ios/tiller.xcworkspace -scheme tiller -configuration Release \
     -destination 'generic/platform=iOS' -archivePath ../.derived/tiller.xcarchive \
     -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> archive
   ```

2. The first time, make the app in [App Store Connect](https://appstoreconnect.apple.com/apps): New App, iOS, the bundle id `co.jrnxf.tiller.phone`. The name must be free in the whole App Store, so `tiller` can be taken. The name on the Home Screen stays `tiller`.
3. Open the archive with `open ../.derived/tiller.xcarchive`. In the Organizer of Xcode, select Distribute App, then TestFlight Internal Only. Xcode gives each upload a new build number.
4. In App Store Connect, open TestFlight, and make an internal group with "Enable automatic distribution" on, so each build reaches it. Add yourself as a tester. A build for internal testers needs no review of Apple.
5. Install the TestFlight app on the iPhone, and install tiller from it.

Then check the parts that only a real iPhone can show. Section 2.4 of the [spec](specs/phone-app/spec.md) has the list.
