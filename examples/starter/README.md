# tiller starter

A small project that runs one agent on [tiller](https://github.com/jrnxf/tiller). Copy this folder to start your own.

## What is here

- `agents/hello/agent.ts`: an agent with one tool. It greets a person and counts the greetings in its store.
- `agents/hello.test.ts`: a test of that tool, with the helpers of `@jrnxf/tiller/testing`.
- `.github/workflows/ci.yml`: CI that runs the type check, the tests and `tiller check`.

## Start

1. Install the app: `bun add --global https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz`, with the version of the newest [GitHub release](https://github.com/jrnxf/tiller/releases) in both places. The app is not on npm. To update, run the same command with the new version.
2. Install the packages of this project: `bun install`. It holds only the TypeScript compiler. The app gives `@jrnxf/tiller/*` and `zod` to the agents. Commit the `bun.lock` that it writes.
3. Check the agents: `bun run typecheck`, `bun run test` and `bun run check`. The last one prints `hello`.
4. Copy `.env.example` to `.env`, and set a PostgreSQL 17 database and a plan token from `claude setup-token`.
5. Start the service: `bun run start`. It applies the migrations, then serves the console at `PUBLIC_ORIGIN`.
6. In the console, open `hello`, give a name and start a run.

To try the console with no key, run `tiller dev`. It plays recorded runs of sample agents on a throwaway database. It needs the PostgreSQL 17 programs (`initdb`, `pg_ctl`) on `PATH`, or their folder in `PG_BIN`. To use `tiller runs` against it, set `RUNS_API_TOKEN` in the environment of `tiller dev` too.

The scripts of `package.json` set `TILLER_AGENTS=./agents`, so `tiller` reads the agents of this folder. For the same with a plain `tiller` command, set `TILLER_AGENTS` in your shell, or link the folder: `mkdir -p ~/.config/tiller && ln -s "$PWD/agents" ~/.config/tiller/agents`.

`bun run typecheck` writes `agents/tsconfig.json`, which tells your editor where the types of the app are. Git ignores it, because its paths fit one machine.

## Add an agent

Put one folder for each agent in `agents/`, such as `agents/hello/`. The folder name is the agent id. The default export of its `agent.ts` is the result of `defineAgent`. Its other files, such as the prompt and the tests, sit next to it. [Agents](https://github.com/jrnxf/tiller/blob/main/docs/agents.md) explains each field.
