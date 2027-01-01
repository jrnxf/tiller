<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" width="181" height="56" alt="tiller">
  </picture>
</p>

<h1 align="center">Agents that work while you don't.</h1>

<p align="center">tiller is a small, self-hosted app for threads with coding agents. The agents run on your own Mac, with the sign-ins that your Mac holds. You read, steer and approve them from the Mac app or your phone, and automations start on time. You need no server and no account.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Bun-1.4.5%2B-171717" alt="Bun 1.4.5 or later">
  <img src="https://img.shields.io/badge/serves-one_user-171717" alt="Serves one user">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/thread-dark.png">
    <img src="docs/images/thread-light.png" width="800" alt="A thread in the tiller UI: the sidebar lists the threads of a repository, the agent runs a test in the open thread, and the panel on the right shows its branch, its model and its changes">
  </picture>
</p>

## Who it is for

tiller is for one person who works with coding agents on their own machines. It is not a hosted service and not a team tool: each install serves one user, with no account and no telemetry.

## What you get

- **Threads with the agent that you already use.** tiller drives Claude Code, Codex and agents that speak the Agent Client Protocol, each with its own command line and sign-in.
- **Each thread on your phone.** Your phone opens tiller from your own machine. You read a thread, send a message and answer an approval there. Web Push tells you when a thread needs you.
- **Automations and reminders.** Say "every weekday at 9, write my standup" or "remind me to check the deploy tomorrow at 9". It starts at its time or on a GitHub event ([how to make one](docs/automations.md)).
- **Pull requests in the thread.** The agent opens and follows a pull request with the GitHub CLI of your machine. You set up no GitHub App and no webhook.
- **Other machines.** The Mac app adds a Linux machine or another Mac over SSH, and runs threads there.

## The parts

| Part | What it does | Where it runs |
|---|---|---|
| The Mac app | The window for your threads. It installs and starts the runner | Your Mac |
| The runner | Owns the threads, runs the agents, keeps the clock of the automations, sends the pushes and serves the page of the phone | Your Mac, and each machine that you add |

The runner goes on when you quit the app. It works while its machine is awake. When the machine sleeps, your phone still shows the threads that it saved, and a message waits on the phone until the machine answers.

## Start

You need a Mac, [Bun](https://bun.sh) 1.4.5 or later, Git 2.45 or later, and the command line of at least one agent, signed in. For pull requests and GitHub events, sign in to the GitHub CLI with `gh auth login`.

### 1. Build and install the Mac app

Run these commands. The build takes about 2m.

```sh
git clone https://github.com/jrnxf/tiller
cd tiller
bun install --frozen-lockfile
bun run desktop:package --sign adhoc
ditto build/desktop/tiller-darwin-arm64/tiller.app /Applications/tiller.app
```

Open tiller and start a thread. On an Intel Mac, the folder of the build ends in `x64`. [The Mac app](docs/desktop.md) has each step, with what macOS asks at the first open.

### 2. Install Tailscale on the Mac and on the phone

The phone needs an HTTPS address that reaches your Mac. [Tailscale](https://tailscale.com/download) gives one inside your private network, and nothing is open to the internet. Sign in to the same network on both devices, and turn on [HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) for it.

To use your own HTTPS server in place of Tailscale, see [Your own HTTPS address](#your-own-https-address).

### 3. Turn on the phone access

1. In tiller, open Settings, then Phone.
2. Turn on "Phone access". tiller asks Tailscale to forward one HTTPS address to your Mac, and changes nothing else that Tailscale serves. Then the app shows a code to scan.

The first time, Tailscale can ask you to turn on Serve for your network. The app then shows a button that opens the page for it. To end the forward, turn off the switch under "Tailscale".

### 4. Scan the code on the phone

1. Scan the code with the camera of the phone. The page opens and is paired.
2. Add the page to the Home Screen, and open it from there.
3. An iPhone gives the Home Screen app a sign-in of its own. If it asks for a code, choose "Pair a phone" on the Mac and type the new code.
4. In Settings, then Notifications, turn on "Push notifications".

A code works one time and ends after 10m. To end the access of a phone, remove it in the same place.

### The iPhone app

An iPhone can have a native app in place of the page. It adds Approve and Deny on an alert, a Live Activity and a widget. You build it yourself, with an Apple developer account: [the iPhone app](docs/phone-app.md) has the steps. It is new, and no one ran it on a real iPhone yet.

## Your own HTTPS address

The runner listens only on its own machine, at `http://127.0.0.1:7717`. Any HTTPS server that sends its requests there works, such as Caddy or nginx, when the phone trusts its certificate. Type its address in Settings, Phone, "Public address". Under "Access", the app says whether the address reaches this Mac.

Keep that address inside a private network. A paired phone can send a message to an agent, and the agent runs commands as you.

## Add a second machine

The Mac app adds a Linux machine or a Mac with Apple silicon that you reach over SSH with a key. The machine needs the command line of an agent, signed in. A Linux machine needs glibc.

1. In tiller, open Settings, then Machines, and choose "Add over SSH".
2. Type its `user@host`. The app installs the runner of its own version there, from the [GitHub release](https://github.com/jrnxf/tiller/releases), and starts it.

Its threads then show in the app. To start one in a folder of that machine, open Settings, then Repositories, and choose "Add…" under "Folders on" its name. Type the full path and trust it. New thread then offers it. An automation on it starts also while your Mac sleeps, so a machine that is always on is a good place for one.

To open that machine on your phone too, give it an HTTPS address of its own. With Tailscale on that machine, these commands do it. The binary is in `~/.tiller/runner/versions/<version>/`.

```sh
./tiller-runner phone on
./tiller-runner pair
```

`phone on` lets Tailscale forward an address to the machine, and then checks it. On Linux, Tailscale can refuse the change. The command then prints the line to run with `sudo`. Run it, then run `phone on` again. For an address of your own HTTPS server, run `./tiller-runner phone on --origin https://build.example.com`. `pair` prints a link. On the phone, open Settings, then Machines, and paste the link.

## Documentation

- [Automations](docs/automations.md): make one, when a run starts, the limits, and GitHub events
- [The Mac app](docs/desktop.md): build the package, install it, the first open, the runner, the logs, stop and remove
- [The iPhone app](docs/phone-app.md): build it, pair it, the push key of Apple, TestFlight
- [Criteria](docs/criteria.md): what the app promises, and the test that proves it
- [Release check](docs/release.md): the steps before each release of the app
- [Decisions](docs/decisions/) and [specs](docs/specs/): why each part is as it is. A spec of a part that is gone says so at its top

## Development of the app

```sh
bun install
bun run check          # lint, format, typecheck, unit tests, the pack check and Playwright
bun run test:desktop   # the hidden Electron check of the Mac app
```

To see the web UI during work on it, run `bun run dev` and open the address that it prints. An edit shows at once. It starts a throwaway runner with sample threads and automations, and an agent that answers from a script, so it needs no sign-in and costs nothing. It prints the words that make the agent fix a file, ask for an approval or fail. Ctrl+C stops the runner and removes its folder.

The runner is a Bun program that keeps its threads in SQLite. The UI is React with TanStack Router, TanStack Query and Base UI, and the Mac app is a thin Electron shell around it. The iPhone app is in `phone/`, with Expo ([how to build it](phone/README.md)).

*One wheel turning,
balance held by a thin thread—
I ride, wobble, laugh.*
