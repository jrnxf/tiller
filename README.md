<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" width="181" height="56" alt="tiller">
  </picture>
</p>

<h1 align="center">Agents that work while you don't.</h1>

<p align="center">tiller is a small, self-hosted app for threads with coding agents. The agents run on your own Mac, with the sign-ins that your Mac holds. A hub on your own server lets you read, steer and approve them from a browser or your phone, and starts automations on time.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Bun-1.4.5%2B-171717" alt="Bun 1.4.5 or later">
  <img src="https://img.shields.io/badge/PostgreSQL-17-171717" alt="PostgreSQL 17">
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
- **Each thread on your phone.** With a hub, you read a thread, send a message and answer an approval from any signed-in browser. Web Push tells you when a thread needs you.
- **Automations and reminders.** Say "every weekday at 9, write my standup" or "remind me to check the deploy tomorrow at 9". It starts at its time or on a GitHub event ([how to make one](docs/automations.md)).
- **Pull requests in the thread.** The agent opens and follows a pull request with the GitHub CLI of your machine. You set up no GitHub App and no webhook.
- **Other machines.** The Mac app adds a Linux machine or another Mac over SSH, and runs threads there.

## The parts

| Part | What it does | Where it runs |
|---|---|---|
| The Mac app | The window for your threads. It installs and starts the runner | Your Mac |
| The runner | Owns the threads and runs the agents. It goes on when you quit the app | Your Mac, or a machine that you add over SSH |
| The hub | Keeps a copy of the threads for the browser and the phone, sends the pushes, and keeps the clock of the automations | A Linux server that is always on |

The Mac app works with no hub. You need a hub for the phone, the browser and the automations.

## Install

### 1. The Mac app

Build it from a checkout of this repository, then copy it to Applications. [The Mac app](docs/desktop.md) has each step.

```sh
git clone https://github.com/jrnxf/tiller
cd tiller
bun install --frozen-lockfile
bun run desktop:package --sign adhoc
```

You need [Bun](https://bun.sh) 1.4.5 or later, Git 2.45 or later, and the command line of at least one agent, signed in. For pull requests and GitHub events, sign in to the GitHub CLI with `gh auth login`.

### 2. The hub

Follow [Run the hub on your own server](docs/host.md). It goes from an empty Linux machine to a running service: PostgreSQL 17, the app from a [GitHub release](https://github.com/jrnxf/tiller/releases), a systemd unit, a check and the first pairing. The app is not on npm.

### Let your coding agent do it

To let a coding agent set up the hub, paste this prompt into it on the server:

```text
Set up the hub of "tiller" on this machine: https://github.com/jrnxf/tiller

Read docs/host.md of that repository first, then follow its "Install" section step by step. Take every command from that page. Do not guess one.

Rules:
- Ask me before you install a system package or run `sudo`.
- Install the app from the `.tgz` file of the latest GitHub release, as the page shows. The app is not on npm.
- Never run `bunx tiller` or `bun x tiller`, which is a different package.
- Never print, log or commit a secret, and never ask me for one in chat. Stop and let me put the database password in the env file myself. Do not read that file after that.
- Keep `LISTEN_HOST` at `127.0.0.1`. The sign-in is a second wall, not a reason to open the port.
- If a step fails, stop and show me the error. Do not work around it.

You are done when `GET /v1/info` answers on `PUBLIC_ORIGIN`. Then tell me to run `tiller pair` as the page shows, and to open its link.
```

### Try the hub with no setup

`tiller dev` serves the hub on a throwaway database. It needs the PostgreSQL 17 programs (`initdb`, `pg_ctl`) on `PATH`. Open the sign-in link that it prints. No machine is paired with it, so its thread list is empty.

```sh
bun add --global https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz
tiller dev
```

## Commands of the hub

Run each command on the host with the env file of the service, as [the host page](docs/host.md) shows. Do not run `bunx tiller`: it fetches the npm package `tiller`, a MongoDB library that is not this app, and runs it with your secrets.

| Command | What it does |
|---|---|
| `tiller start` | Applies the migrations, then runs the service and serves the web UI |
| `tiller migrate` | Applies the database migrations |
| `tiller pair [--runner]` | Makes a one-time pairing for a new device, or for a runner with `--runner` |
| `tiller devices list\|remove` | Lists the paired devices and runners, or removes one by its id |
| `tiller reminders add\|list\|move\|cancel` | Sets, lists, moves and cancels the reminders of the command line |
| `tiller reset [--all] [--yes]` | Deletes the machine samples and the run history of older versions, or every table with `--all` |
| `tiller dev` | Serves the hub on a throwaway database. It needs no key |

### Reminders from the command line

A reminder of the command line sends a line to your phone at a time. The hub needs the [push keys](docs/host.md#settings) for it. It is not a reminder of the [Automations](docs/automations.md) page, and the app does not list it.

```sh
tiller reminders add --at 2h --text "Check the deploy" --link https://example.com/deploys
tiller reminders list
tiller reminders move <reminder id> --at 1d
tiller reminders cancel <reminder id>
```

- `--at` takes a duration from now (`20m`, `2d`, `1d6h`) or a date and a time. A time with no offset is in the time zone of the machine that runs the command, and the command sends the time in UTC. A duration counts from the clock of the service.
- `--link` is the page that opens when you tap the push.
- `list` prints the pending reminders, then the ones that ended in the last 7 days. `--json` prints one JSON value per line.
- `--url <origin>` or `TILLER_URL` names the service. With neither, the command calls the service at `LISTEN_HOST` and `LISTEN_PORT`.
- Each command sends the runs token, from the host too ([the runs token](docs/host.md#the-runs-token-and-trusted-peers)).
- `--agent` is refused: this version runs no agents in code.

## Documentation

- [Automations](docs/automations.md): make one, when a run starts, the limits, and GitHub events
- [The Mac app](docs/desktop.md): build the package, install it, the first open, the runner, the logs, stop and remove
- [Run the hub on your own server](docs/host.md): what the machine must provide, the install, the update, the backups and the logs
- [Criteria](docs/criteria.md): what the app promises, and the test that proves it
- [Release check](docs/release.md): the steps before each release of the app
- [Decisions](docs/decisions/) and [specs](docs/specs/): why each part is as it is. A spec of a part that is gone says so at its top

## Development of the app

```sh
bun install
bun run check          # lint, format, typecheck, unit tests, the pack check and Playwright
bun run test:desktop   # the hidden Electron check of the Mac app
```

To see the web UI during work on it, run `bun run build`, then `bun platform/cli.ts dev`, and open the sign-in link that it prints. For an edit that shows at once, run `bun run dev` next to it and open its address with the path `/dev/sign-in`. A dev build has a fake source of threads, so each screen has content.

The hub is one Bun process next to Postgres. graphile-worker is its queue and its clock. The runner is a Bun program that keeps its threads in SQLite. The UI is React with TanStack Router, TanStack Query and Base UI, and the Mac app is a thin Electron shell around it.

*One wheel turning,
balance held by a thin thread—
I ride, wobble, laugh.*
