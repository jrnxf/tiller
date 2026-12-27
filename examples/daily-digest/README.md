# daily digest

A full project that runs one agent on [tiller](https://github.com/jrnxf/tiller). Each morning the agent reads a list of RSS and Atom feeds, picks the items it did not send before, and mails one digest. It uses the plan pool, the store, two tools of its own, a mail template and a result schema. Copy this folder to start a project that does more than [the starter](../starter).

## What is here

- `agents/daily-digest/agent.ts`: the agent. It runs at 07:00 UTC each day and on a start by hand.
- `agents/daily-digest/prompt.ts`: the prompt and the names of the store keys.
- `agents/daily-digest/tools/rss.ts`: the `rss.fetch` tool. It reads one feed through the address guard of the app. The guard looks up the host of the feed and of each redirect, and refuses a private address at that lookup. The connection looks up the name again, so a host that changes its DNS answer between the two lookups (DNS rebinding) can still reach a private address.
- `agents/daily-digest/tools/mail.ts`: the `mail.send` tool. It sends one mail over SMTP to the one address in the config. The model cannot pick the recipient.
- `agents/daily-digest/mail/digest.tsx`: the mail, in the shared mail frame of `@jrnxf/tiller/mail`.
- `agents/daily-digest/**/*.test.ts`: the tests. They run each tool against a local feed server and a local SMTP server, and a scripted model that follows the prompt.
- `agents/daily-digest/fixtures/feeds/`: the sample feeds of the tests.

## Start

1. Install the app: `bun add --global https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz`, with the version of the newest [GitHub release](https://github.com/jrnxf/tiller/releases) in both places. The app is not on npm. To update, run the same command with the new version.
2. Install the packages of this project: `bun install`. It holds the packages that the app does not give: the mail components, the feed parser and the SMTP client. The app gives `@jrnxf/tiller/*` and `zod`. Commit the `bun.lock` that it writes.
3. Check the agent: `bun run typecheck`, `bun run test` and `bun run check`. The last one prints `daily-digest`. The tests start a throwaway PostgreSQL 17, so they need `initdb` and `pg_ctl` on `PATH`, or their folder in `PG_BIN`.
4. Copy `.env.example` to `.env`. Set a PostgreSQL 17 database, a plan token from `claude setup-token` and the six mail variables.
5. Start the service: `bun run start`.
6. Give the agent its feeds. In the console, open `daily-digest`, then the Store tab, and add the key `feeds` with a list of feed URLs. Or run `TILLER_AGENTS=./agents tiller store set daily-digest feeds '["https://example.com/feed.xml"]'`.
7. Start a run by hand to see the first digest. After that, the schedule sends one each morning.

A run with no new item sends no mail. Its result says "No new items, no digest sent".

[Agents](https://github.com/jrnxf/tiller/blob/main/docs/agents.md) explains each field of `defineAgent`.
