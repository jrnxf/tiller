<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" width="181" height="56" alt="tiller">
  </picture>
</p>

<h1 align="center">Agents that work while you don't.</h1>

<p align="center">tiller is a small, self-hosted app that runs your own Claude agents. Anyone can install it, and each install serves one user. You write an agent in one TypeScript file. It runs on a schedule, on a webhook or when you start it, and you watch, steer and approve each run from a browser or your phone.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Bun-1.4.5%2B-171717" alt="Bun 1.4.5 or later">
  <img src="https://img.shields.io/badge/PostgreSQL-17-171717" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Claude_Agent_SDK-0.3-171717" alt="Claude Agent SDK 0.3">
  <img src="https://img.shields.io/badge/runs_on-one_machine-171717" alt="Runs on one machine">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/run-dark.png">
    <img src="docs/images/run-light.png" width="800" alt="A finished run of an agent in the tiller UI: the sidebar lists the agents, and the transcript shows the steps of the run, two tool calls that read notes, and the final plan for the week, with the time, tokens and cost of each step">
  </picture>
</p>

## Who it is for

tiller is for one person who writes TypeScript and wants Claude agents to work on their own machine. Each agent runs on a schedule, on a webhook or when you start it, and asks your phone before a risky step. It is not a hosted service and not a team tool: the console signs in the devices of one owner, and one install serves one user.

## Write an agent

This repository holds the app and no agents. Your agents live in your own project, one file each in `agents/`. An agent names its model, its triggers, its tools, the tools that need your approval, and its budget. The app does the rest.

```ts
import { z } from "zod"

import { defineAgent, defineTool, manual } from "@jrnxf/tiller/define"

export const greet = defineTool({
  name: "hello.greet",
  description: "Greet one person by name.",
  effect: "write",
  input: z.object({ name: z.string().trim().min(1).max(80) }),
  handler: async ({ name }) => `Hello, ${name}!`,
})

export default defineAgent({
  id: "hello",
  description: "Greets a person",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [manual({ input: { label: "Name", required: true } })],
  tools: [greet],
  policy: { "hello.greet": "auto" },
  budget: { usdPerWeek: 0.25, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: ({ input }) => `Greet ${String(input ?? "")}`,
  prompt: ({ input }) => `Greet ${String(input ?? "")} with hello.greet.`,
})
```

A new agent needs no change to the app or the console. It shows in the sidebar at the next start. [Agents](docs/agents.md) explains each field.

## What you get

- **Three triggers.** A cron schedule that catches up on a slot it missed, a signed webhook, and a start by hand with optional input.
- **Webhooks with no open port.** A relay, a Cloudflare Worker, takes each delivery from the internet and puts it in a queue. Your machine pulls the queue.
- **CI triage.** When a check fails on GitHub, the `ci-triage` agent reads the log and the change. Then it tells you the likely cause on your phone. This agent in code needs a webhook relay ([setup](docs/host.md#github-events)).
- **Automations and reminders.** Say "every weekday at 9, write my standup" or "remind me to check the deploy tomorrow at 9". It starts at its time or on a GitHub event, and an automation leaves its result in a thread ([how to make one](docs/automations.md)).
- **Four controls.** Cancel a run, steer it with a message, approve or deny a tool call, and retry from the step that failed.
- **A live transcript.** Each step streams over SSE, with its time, tokens and cost. A run survives a restart of the service.
- **Budgets that protect your plan.** Each agent has a weekly or monthly limit. The platform also keeps a ceiling on the Claude plan limits, so your own work always has room.
- **Phone approvals.** Web Push sends an approval to your phone. Install the UI on the Home Screen, tap the notification, and answer.

## Install

### Let your coding agent do it

To let your coding agent do the install, paste this prompt into Claude Code, Codex or a similar tool. The steps below are the same install by hand.

```text
Install "tiller" for me. It is a self-hosted app that runs my own Claude agents: https://github.com/jrnxf/tiller

Read the README of that repository first, then follow its "Install" section step by step. Take every command from the README. Do not guess one.

Rules:
- Use Bun 1.4.5 or later and PostgreSQL 17. Check what I have first.
- Ask me before you install a system package (Bun, PostgreSQL) or run `sudo`.
- Install the app with `bun add --global` from the `.tgz` file of the latest GitHub release of that repository, as the README shows. The app is not on npm.
- Start my project from `examples/starter`. Ask me where to put it.
- Run the app only as `tiller`. Never run `bunx tiller`, which is a different package.
- Never print, log or commit a secret. Never ask me for one in chat.
- Copy `.env.example` to `.env` and set the values that are not secret. Then stop and ask me to add the database password and my Claude credential (`ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`) to `.env` myself. Do not read `.env` after that.
- Let me run the commands that ask for the database password.
- Keep `LISTEN_HOST` at `127.0.0.1`. The sign-in is a second wall, not a reason to open the port.
- If a step fails, stop and show me the error. Do not work around it.
- If I want it to run all the time on a server, follow `docs/host.md`. Do not write your own systemd setup.

You are done when all four are true:
1. `bun run check` prints `hello`.
2. `tiller migrate` succeeds.
3. `bun run start` runs.
4. `GET /v1/info` answers on `PUBLIC_ORIGIN`. It needs no credential. Every `/api/` route needs one since the sign-in.

Then tell me to open `PUBLIC_ORIGIN` in a browser, open `hello`, give a name and start a run.
```

### What you need

| Item | Requirement |
|---|---|
| Bun | 1.4.5 or later |
| Git | 2.45 or later on the Mac of the desktop app: its runner refuses each git call of an older git with a text that names the version |
| PostgreSQL | 17, with a database and a role for the app |
| A Claude credential | `ANTHROPIC_API_KEY` for agents in the `api` pool, or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` of the Claude Code CLI for the `plan` pool. See [Two payment pools](#two-payment-pools) |
| Rootless Podman | Linux only, and only for agents with a workspace, which run their commands in a sandbox. See [The sandbox](docs/host.md#the-sandbox) |

### 1. Make your project

Your agents live in a project of your own. Start it from [examples/starter](examples/starter), which has one agent, its test and a CI workflow. [examples/daily-digest](examples/daily-digest) is a fuller project with its own tools, a mail and tests.

Install the app from the `.tgz` file of a [GitHub release](https://github.com/jrnxf/tiller/releases), then copy the starter. The app is not on npm. Put the version of the latest release in both places of the URL. The command `tiller` is then in `~/.bun/bin`, which must be on your `PATH`.

```sh
bun add --global https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz
git clone https://github.com/jrnxf/tiller
cp -r tiller/examples/starter my-agents
cd my-agents
bun install
```

Your project does not name the app or its version: the app gives `@jrnxf/tiller/*` and `zod` to your agents when it loads them. To update, run `bun add --global` again with the URL of the new release.

The scripts of the starter set `TILLER_AGENTS=./agents`. With no `TILLER_AGENTS`, the app reads `~/.config/tiller/agents`, or `$XDG_CONFIG_HOME/tiller/agents` when that variable is set. That path can be a link to the `agents/` folder of your project. [The agents folder](docs/agents.md#the-agents-folder) has the rules.

Check the project. The last command prints `hello`, the id of each agent it found.

```sh
bun run typecheck
bun run test
bun run check
```

### 2. Make the database

Create a role and a database in PostgreSQL 17. Give the role a password.

```sh
sudo -u postgres createuser agents --pwprompt
sudo -u postgres createdb agents --owner agents
```

On macOS with Homebrew, run the same two commands with no `sudo -u postgres`.

### 3. Set the environment

Copy `.env.example` to `.env` in your project. Bun reads `.env` from the current folder at each start. Git ignores the file, so your secrets stay out of the repository.

| Variable | Required | Default | What it is |
|---|---|---|---|
| `DATABASE_URL` | Yes | | The database, for example `postgres://agents:PASSWORD@127.0.0.1:5432/agents` |
| `PUBLIC_ORIGIN` | Yes | | The origin where your browser opens the console, for example `http://127.0.0.1:3000`. No path. Any host other than `127.0.0.1`, `[::1]` or `localhost` needs `https`. A browser sign-in on loopback `http` works in Chromium. Safari drops the sign-in cookie there, so use `https` for Safari |
| `ANTHROPIC_API_KEY` | For the `api` pool | | Your Anthropic API key |
| `CLAUDE_CODE_OAUTH_TOKEN` | For the `plan` pool | | A token from `claude setup-token` |
| `LISTEN_HOST` | No | `127.0.0.1` | The address that the service listens on |
| `LISTEN_PORT` | No | `3000` | The port that the service listens on |
| `DATA_DIR` | No | `./data` | The folder for the files of the Claude CLI, the working folder of each agent and the sockets of the egress proxy |

A run fails at its start if its pool has no credential. The starter agent uses the `api` pool. [Run it on your own server](docs/host.md) lists the other variables: budgets, mail, phone notifications, webhooks and the sandbox.

### 4. Migrate, check and start

```sh
bun run migrate   # applies the database migrations
bun run check     # loads each agent and prints its id
bun run start     # also applies new migrations, then serves the console
```

Open `PUBLIC_ORIGIN` in a browser. The sidebar lists `hello`. Open it, give a name and start a run.

The console has a sign-in: each device pairs once, and the first pairing comes from `tiller pair` on the host. The sign-in is a second wall, so keep `LISTEN_HOST` at `127.0.0.1`, or put an authenticating proxy in front of it. [Access to the console](docs/host.md#access-to-the-console) explains both.

To try the console with no key, run `tiller dev`. It plays recorded runs of sample agents on a throwaway database. Open the sign-in link that it prints (`/dev/sign-in`): it signs the browser in to that service. It needs the PostgreSQL 17 programs (`initdb`, `pg_ctl`) on `PATH`. To use `tiller runs` against it, set `RUNS_API_TOKEN` in the environment of `tiller dev` too.

To run it all the time on a Linux server, with systemd, updates and backups, follow [Run it on your own server](docs/host.md).

## Commands

Run each command in the folder of your project, so Bun reads its `.env`. `start`, `check`, `test`, `types`, `store` and `sandbox ensure` read the agents folder: `TILLER_AGENTS`, else `~/.config/tiller/agents`. Do not run `bunx tiller`: it fetches the npm package `tiller`, a MongoDB library that is not this app, and runs it with your secrets.

| Command | What it does |
|---|---|
| `tiller start` | Applies the migrations, then runs the service and serves the console |
| `tiller check` | Loads each agent and prints its id. Use it in CI |
| `tiller test [flags]` | Runs the tests of your agents with `bun test`. Flags go to `bun test` |
| `tiller types` | Writes a `tsconfig.json` in the agents folder, so an editor and `tsc` find the types of the app. Run it again after an update |
| `tiller migrate` | Applies the database migrations |
| `tiller store list\|get\|set` | Reads or writes the store of an agent |
| `tiller runs start\|list\|show\|watch\|cancel\|steer\|retry\|follow-up` | Starts, reads and controls the runs of the service that runs now. See [Runs from the command line](#runs-from-the-command-line) |
| `tiller reminders add\|list\|move\|cancel` | Sets, lists, moves and cancels reminders on the service that runs now. See [Reminders from the command line](#reminders-from-the-command-line) |
| `tiller reset [--all] [--yes]` | Deletes the run history, or every table with `--all` |
| `tiller sandbox ensure` | Builds the Podman image for agents with a workspace and pulls the egress proxy image, only when they are stale. Run it after each install |
| `tiller sandbox build` | Builds the Podman image for agents with a workspace, always |
| `tiller dev` | Plays recorded runs with the fake service. It needs no key. For `tiller runs`, set `RUNS_API_TOKEN` in its environment too |

[Run it on your own server](docs/host.md) lists each environment variable and the full install on a Linux machine with systemd.

### Runs from the command line

The `runs` commands call the HTTP API of the service, so the service must run. They need no database access and no agents folder. A script or a coding agent can use them to hand work to an agent and read the answer.

```sh
tiller runs start hello Ada --wait
tiller runs list --state failed
tiller runs show <run id>
tiller runs steer <run id> "Use the short form."
tiller runs retry <run id> --from start
```

- `start`, `retry` and `follow-up` print the new run. With `--wait` they follow it to its end, as `watch` does.
- `watch` and `--wait` exit with 0 when the run succeeds, and with 1 when it fails or is cancelled. They exit with 2 when the run waits for your approval: answer it in the console, then run `watch` again. With `--timeout <seconds>` they exit with 3 when that time passes, and the run goes on. A queued run that a budget holds does not end by itself, and neither does a run that waits for a free slot after your answer, so a script must set `--timeout`.
- `show` prints the run and its transcript so far. A long tool result is cut. `--json` has all of it.
- Each command takes `--json`, which prints one JSON value per line, and `--url <origin>`. With no `--url`, the command calls the origin in `TILLER_URL`. With neither, it calls the service at `LISTEN_HOST` and `LISTEN_PORT`, by default `http://127.0.0.1:3000`.
- On another machine, give `--url` or `TILLER_URL` the address of the console, such as `https://tiller.example.com`. The service takes a state-changing request only from its own origin, and the command sends that origin, so the address must be the `PUBLIC_ORIGIN` of the service.
- The `runs` commands import no npm package. Another machine can run them from a copy of `package.json`, `tsconfig.json`, `platform/` and `chat/` with `bun --no-install platform/cli.ts runs ...`, with no `bun install`. A test keeps it so.
- Each command sends the runs token as a bearer token, from the host too. Since the sign-in, loopback no longer proves the owner. On the host, set `RUNS_API_TOKEN` in the env file of the service and run the command with that file: `bun --env-file=/srv/agents/agents.env /srv/agents/tiller/node_modules/.bin/tiller runs list`. On another machine, put the token in a file and name it in `TILLER_RUNS_TOKEN_FILE`. The file comes before `RUNS_API_TOKEN`. With no token, the command calls nothing. It prints `Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in.` and exits with 1. `tiller reminders` and `tiller tickets propose` send the same token. `tiller tickets list` sends `TICKETS_API_TOKEN`. [The runs token and trusted peers](docs/host.md#the-runs-token-and-trusted-peers) has the full rules.
- `tiller dev` needs `RUNS_API_TOKEN` in its own environment too, for example `export RUNS_API_TOKEN=$(openssl rand -hex 32)` before `tiller dev`. The commands that you run in that shell send the same value. With no token in `tiller dev`, `tiller runs list` against it answers only `Not found.`
- [`skills/tiller-runs`](skills/tiller-runs/SKILL.md) is a skill that tells a coding agent how to hand work to an agent with these commands.

### Reminders from the command line

The `reminders` commands call the service as the `runs` commands do, with the same `--url`, `--json`, `TILLER_URL` and runs token. A push sends a line to your phone at a time. A wake starts a run of an agent at a time, so that agent needs a `reminder()` trigger ([Triggers](docs/agents.md#triggers)).

```sh
tiller reminders add --at 2h --text "Check the deploy" --link https://example.com/deploys
tiller reminders add --at 2026-12-20T09:00 --text "Check PR #12" --agent pr-agent --input '{"pr":12}' --note "The deploy check of PR #12."
tiller reminders list
tiller reminders move <reminder id> --at 1d
tiller reminders cancel <reminder id>
```

- `--at` takes a duration from now (`20m`, `2d`, `1d6h`) or a date and a time. A time with no offset is in the time zone of the machine that runs the command, and the command sends the time in UTC. A duration counts from the clock of the service.
- `--link` is the page that opens when you tap a push. It is not `--url`, which names the service.
- `--repository <owner/name>` names the repository of the run of a wake. An agent with a workspace and no fixed repository needs it. An agent with a fixed repository takes none, or that same one.
- `list` prints the pending reminders, then the ones that ended in the last 7 days.
- A move or a cancel of a reminder that already fired or was cancelled exits with 1.

## Two payment pools

Each agent uses one pool, and the service gives its process exactly one credential.

| Pool | Credential | Use it for |
|---|---|---|
| `plan` | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` | Work that fits in your Claude plan limits |
| `api` | `ANTHROPIC_API_KEY` | Unattended work that must not use the plan, such as a scheduled or a webhook agent |

## Documentation

- [Agents](docs/agents.md): how to write an agent, a tool and its tests
- [Automations](docs/automations.md): make one, when a run starts, the limits, and GitHub events
- [Run it on your own server](docs/host.md): what the machine must provide, the install, the update, the backups and the logs
- [The Mac app](docs/desktop.md): build the package, install it, the first open, the runner, the logs, stop and remove
- [Spec](SPEC.md): the source of truth for every behaviour
- [Event watcher spec](docs/specs/m2-event-watcher.md): the relay, the read tools and the agent
- [Host](docs/host.md): what the machine must provide, the install, the update, the logs and the webhook setup for agents in code
- [Criteria](docs/criteria.md): each success criterion and the test that proves it
- [Release check](docs/release.md): the steps before each release of the app
- [Decisions](docs/decisions/0001-plan-decisions.md): the choices made while the plan was written

## Development of the app

```sh
bun install
bun run check       # typecheck, lint, format, unit tests, Playwright and the pack check
bun run test:live   # calls the real model and costs tokens
```

This repository has no `agents/` folder. Run the service from a project such as `examples/starter`. To see the console during work on the app, run `bun run build`, then `bun platform/cli.ts dev`, and open the sign-in link that it prints.

To work on the console against a service that runs, such as your own, run `TILLER_API=https://tiller.example.com bun run dev` and open `http://agents.localhost:5173`. Vite reloads each UI edit, and `/api` goes to that service. Each click is real there: a run you start costs tokens. The service must trust the machine (see `TRUSTED_PEERS` in [docs/host.md](docs/host.md)). Each `/api` request needs a credential of that service as a cookie, and only its pairing page gives one (sign-in issue 05 in `docs/specs/sign-in/`). Until that page ships, this mode gets 401. A UI change that needs a new route or field works only after that service runs it.

The service is one Bun process next to Postgres. The Claude Agent SDK is the only agent loop, graphile-worker is the queue and the cron, and the UI is React with TanStack Router, TanStack Query and Base UI.

*One wheel turning,
balance held by a thin thread—
I ride, wobble, laugh.*
