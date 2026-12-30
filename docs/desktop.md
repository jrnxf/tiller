# The Mac app

The Mac app is a window for the threads of your own Mac. It holds the web UI and a small program, the runner. The runner owns the threads and runs the agents. The app starts the runner and keeps it running.

The app, its bundle id, its link scheme, the launch agent and its data folders use the name tiller (`docs/specs/tiller-identifiers/`). A rename changes `desktop/identity.ts`, `LINK_SCHEME` in `chat/protocol/link-scheme.ts` and the label list of `runner/launchd/plist.ts`.

| Name today | Where it shows |
|---|---|
| `tiller` | The `.app` folder, the menu and the Dock |
| `tiller` | The data folder of the window, in `~/Library/Application Support` |
| `co.jrnxf.tiller` | The bundle id |
| `tiller://` | The link scheme |
| `co.jrnxf.tiller.runner` | The label of the launch agent |

The app builds and runs on a Mac only. This page has no steps for Windows or Linux.

## Build the package

You need [Bun](https://bun.sh) and a checkout of this repository. Run these commands in the checkout.

```sh
bun install --frozen-lockfile
bun run desktop:package --sign adhoc
```

The build takes about 100s on a cold cache. It also downloads the Electron binary on the first run (about 100 MB). The app lands in `build/desktop/tiller-darwin-arm64/tiller.app`. On an Intel Mac the folder ends in `x64`. The command prints the exact path.

The `--sign adhoc` flag adds a free ad-hoc signature. It is not a Developer ID signature, and Apple does not notarize it. Use it for an app that you install. The signature stops at your Mac: a copy on another Mac gets the warning of the next section.

To check only that the window builds, leave the runner out:

```sh
bun run desktop:package --no-runner
```

This build takes about 8s. It has no runner binary, so the app cannot start a runner. Do not install it.

Check the signature of a full build:

```sh
codesign --verify --deep --strict build/desktop/tiller-darwin-arm64/tiller.app
```

No output and exit code 0 mean that the signature holds.

## Install it

Quit the app if it is open. Then copy the package. `ditto` keeps the signature intact.

```sh
ditto build/desktop/tiller-darwin-arm64/tiller.app /Applications/tiller.app
```

The app has no installer. To update it, build again and copy it again. The next start of the app also updates the runner, but only after no turn runs.

## The first open

You build the package on your own Mac, so it has no download mark. macOS may still ask once before it opens an ad-hoc signed app, and again after a rebuild with a new signature. If it asks:

1. Open Finder and go to Applications.
2. Right-click tiller and choose Open.
3. Choose Open in the dialog.

If you move the app to another Mac with a download, AirDrop or a chat message, macOS blocks it with a warning. The same steps open it. Or run `xattr -dr com.apple.quarantine /Applications/tiller.app` once.

At the first start the app installs the runner (next section). Then it shows the window.

## The runner

The runner is its own program. It is not part of the app process. Quit the app and the runner keeps its turns running.

A launch agent starts the runner. At the first start, the app does these steps:

1. It copies the runner binary from the package to `~/Library/Application Support/tiller/runner/bin/tiller-runner`.
2. It writes `~/Library/LaunchAgents/co.jrnxf.tiller.runner.plist`.
3. It loads that file with `launchctl bootstrap`.

The runner then starts at login and after a crash. It does not start after a clean stop. The threads and the socket of the runner live in `~/Library/Application Support/tiller/runner`.

Only a package does these steps. A dev build (`bun run desktop`) and a package built with `--no-runner` do not touch the launch agent.

At each start the app looks for a newer runner in the package. It waits until no turn runs, then it replaces the binary and restarts the runner. A restart of the app alone never cuts a turn.

To see the state of the runner from the Terminal:

```sh
launchctl print gui/$(id -u)/co.jrnxf.tiller.runner
```

The command prints an error when the job is not loaded.

## The logs

The runner writes two files in `~/Library/Logs/tiller`:

| File | What it holds |
|---|---|
| `runner.log` | One line for each event of the runner, with the time in front. At 10 MB it moves to `runner.log.1` and a new file starts. The runner also does this at each start |
| `runner.stderr.log` | What the runner writes to stderr, for example a crash |

To open the folder from the app, go to Settings, find Runner log and choose Show in Finder. From the Terminal:

```sh
tail -f ~/Library/Logs/tiller/runner.log
```

## Stop the runner

Go to Settings and choose Stop the runner. The runner stops and stays down at login. Choose Start the runner to bring it back.

Settings shows the state of the runner next to the button. Stop and start take a few seconds, and the button waits until they end.

To stop it from the Terminal, when the window does not open:

```sh
launchctl disable gui/$(id -u)/co.jrnxf.tiller.runner
launchctl bootout gui/$(id -u)/co.jrnxf.tiller.runner
```

## Remove the runner

Go to Settings and choose Remove…. Confirm in the dialog. The runner stops. The app deletes the plist and the binary, and the runner does not start at login. The threads stay on your Mac.

The app remembers the removal. At the next start it does not install the runner again. Choose Install the runner in Settings to bring it back.

## Remove the app

1. In Settings, turn off Open the app at login if you turned it on. An ad-hoc signed app may fail to change this item without an error, so also look in System Settings, under General and Login Items.
2. Remove the runner, as in the last section.
3. Quit the app.
4. Move `/Applications/tiller.app` to the Trash.

These steps leave your threads and logs in place. To delete them too, run the next command. It deletes every thread of this Mac and cannot be undone.

```sh
rm -rf ~/Library/Application\ Support/tiller ~/Library/Logs/tiller
```

The app keeps its own settings in the same folder as the runner data.

## Check the app without a window

```sh
bun run test:desktop
```

This builds the web UI and the shell. Then it runs the hidden Electron check against a fake runner. No window shows, and the check never touches your launch agent. Run it after each change in `desktop/` or in the web UI that the shell loads. CI runs the same check in the `desktop` job.

With `TILLER_DESKTOP_APP` set to a package, each hidden app has the process name `tiller` and the bundle id of the installed app. So `killall tiller` or `pkill tiller` also ends a check that runs. During such a check, quit the installed app by its process ID.

## What is not done yet

- The package has no Developer ID signature and no notarization.
- The app has no update feed. A new build means a new copy.
