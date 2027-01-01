# The relay

The relay sends the alerts of people who have the iPhone app from the App Store and no push key of Apple. That app takes a push only from the key of its publisher. So the publisher runs one relay, and the key stays there.

It is one Cloudflare Worker with one object for each machine, in `relay/`. It carries alerts only: threads never pass through it. A machine needs no account.

## What it does

A runner makes three signed requests: its list of push tokens, one push, and "remove this machine". `shared/relay/contract.ts` has the shapes, and `shared/relay/signed-request.ts` has the signature.

- The address of a machine is a hash of its public key. So nobody can take the address of another machine, and the relay keeps no key.
- A request works one time, and for 5m. [What a push writes](#what-a-push-writes) has the one exception.
- The hosts of Apple and the app are constants in the code. A runner says only `sandbox` or `production`.
- The relay does not read a push, and does not keep it. It writes no log.

For each machine it keeps the push tokens, the counts of the day and the time of its last list. The tokens go at once when the person turns the relay off, and the rest goes 10m later. After 90 days with no runner, all of it goes.

Two others can see more than that:

- **Cloudflare** runs the relay, so it can see what the relay sees: the network address of the runner, the push tokens and each push. It can also bring back the rows of the last 30 days, and the publisher can ask for that ([point in time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api)). So a removed token is gone for good after 30 days.
- **Apple** gets each push, as with a key of your own. The text of an alert is encrypted. The counts of a Live Activity, the id of the runner and the id of the first thread that needs you are not.

## Limits

The values are in `relay/src/machine.ts` and `relay/wrangler.jsonc`. They are first values, with no data of real use behind them.

| Limit | Value |
| --- | --- |
| Pushes of a machine | 60 a minute, about 2,000 a day |
| Updates of its Live Activities, in the limits above | 45 a minute, about 1,500 a day |
| Push tokens of a machine | 16 |
| Tokens that come | 500 a day. A token that goes does not count |
| Tokens that Apple never knew for this app | 3 a day, then no push until the next day |
| Requests from one network | About 300 a minute |
| New machines from one network | About 5 a minute |

The updates have a lower limit, so that an alert does not lose to one. Ten busy agents with a phone and an iPad make about 1,750 pushes in 8h. A start, an end and a thread that begins to need you count as alerts here.

A day ends at 00:00 UTC. Cloudflare counts the last two in each of its locations, so they are not exact.

## What a push writes

A stored row costs more than a request. So most pushes write nothing.

- **The count of the day** goes to the storage for one push in 50, by chance, and that push counts for 50. The limits of the day are then exact to about 300. Nothing of it waits in memory, so no count gets lost.
- **The count of the minute and the ids of the pushes** are in memory only. Cloudflare takes an object with no work out of memory after some seconds, and at a deploy.

After that, a machine can send its 60 pushes again before the minute ends. The limit of the day still holds. And a copy of a push works again, until its signature is 5m old. The copy goes to the same phone with the same text, and it counts for the limits. Only a person who reads the traffic inside TLS can make one.

A list of tokens and a "remove" always write. They hold the time of the runner, and the relay takes only a newer one. So a copy of them never works.

## The first deploy

Do these steps in `relay/`. Each secret comes from a file, so no value is on the screen.

1. Run `bunx wrangler deploy`. The Worker has no address yet, and it takes no machine.
2. Make a push key at Apple for sandbox and production, and put the `.p8` file in a safe place.
3. Run `bunx wrangler secret put APPLE_KEY < key.p8`. Put the key id and the team id each in a file, and do the same for `APPLE_KEY_ID` and `APPLE_TEAM_ID`.
4. Give the Worker its address in the Cloudflare dashboard: a custom domain, on **Settings**, **Domains & Routes**.
5. Read `https://<address>/health`. It must say `"alerts": true`.
6. Let new machines in: `echo on | bunx wrangler secret put NEW_MACHINES`.
7. Put the address in `RELAY_URL` of `runner/push/relay.ts`, and release the app. Until then the switch does not show in Settings, and a runner makes no request to a relay.
8. Connect the repository with Cloudflare Workers Builds, so that `main` deploys. The root directory is `relay`, and the deploy command is `bunx wrangler deploy`.
9. Set a budget alarm in the Cloudflare dashboard, at 5 times the cost of a normal day.

A deploy keeps the secrets. Do not put one of these names in `vars`: that takes the secret away.

## The switches

Each one works at once, with no deploy of code.

| What | How |
| --- | --- |
| Take no new machine | `echo off \| bunx wrangler secret put NEW_MACHINES` |
| Another daily limit | `echo 500 \| bunx wrangler secret put PUSHES_A_DAY`. Without the secret it is 2,000 |
| Block machines | Put the addresses in a file, one on each line. Then `bunx wrangler secret put BLOCKED < blocked.txt`. The file is the whole list, and at most 5 KB |
| Block a network | A rule of the Cloudflare firewall for the address of the relay |
| Stop all alerts | `bunx wrangler secret delete APPLE_KEY` |

A blocked machine can still remove its rows.

## A new push key

Do this after a theft of the key, or when Apple says that it is not good.

1. Make a second key at Apple.
2. Put it in with the same commands as above: `APPLE_KEY`, then `APPLE_KEY_ID`. Between the two commands, Apple refuses the pushes.
3. Read `/health`, and look that an alert comes.
4. Revoke the old key at Apple.

No machine and no phone has to do anything.

## A test deploy

`relay/test-deploy/` has a second entry and config with the name `tiller-relay-test`, and a fake Apple. Only that entry can send to another host than Apple. Never give it a real key.

1. In `relay/test-deploy/`, run `bunx wrangler deploy -c wrangler.apple.jsonc`. It prints the address of the fake Apple.
2. Run `bunx wrangler deploy --var FAKE_APPLE:<that address>`.
3. Set the secrets as above, with a throwaway key: `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out key.p8`.
4. For a trial with a runner, start a test runner with `TILLER_RUNNER_RELAY=<address of the test relay>`. Only a runner with a scripted agent reads it.
