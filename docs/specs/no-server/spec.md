# Spec: tiller with no server

Status: built on 2026-12-28. The owner approved it on 2026-12-27, to build in one run with the removal of the hub as the last wave. Section 11 has the evidence and what is not tested. The tasks are in [issues/](issues/), and each one says its own status. The plan has one task more than section 9: the paths and the thread tools of automations are apart from the clock.
Date: 2026-12-27.

## 1. Objective

Today the phone, the browser and the automations need a hub: a Linux server that is always on, with PostgreSQL and HTTPS. A person who downloads tiller and owns no server gets the Mac app only (`README.md:45`).

The goal: each feature works with the machines that the person already has. The runner on the Mac, or on a machine added over SSH, serves the phone, sends the pushes and keeps the clock of the automations. A person who owns an always-on machine adds it as one more runner. No separate server product exists.

### From download to a thread on the phone

Today:

1. Build and install the Mac app.
2. Get a Linux server that is always on, on a private network.
3. Install PostgreSQL 17 and Bun, and create an account, a database and a role (`docs/host.md:41-70`).
4. Install the app from the release file, write the env file and the systemd unit.
5. Put a certificate that the phone trusts in front of it (`docs/host.md:32`).
6. Run `tiller pair` on the server and open the link on the phone.
7. Run `tiller pair --runner` and pair the Mac with the hub.
8. Add the page to the Home Screen and allow notifications.

After:

1. Build and install the Mac app.
2. Install Tailscale on the Mac and on the phone, with HTTPS certificates on.
3. In Settings, turn on "Phone". The app shows a code to scan.
4. Scan it on the phone, add the page to the Home Screen and allow notifications.

## 2. Facts

Verified on 2026-12-27, on `main` at `62c6fb25`.

### 2.1 This repository

| Fact | Source |
|---|---|
| The runner listens on a Unix socket only, with no token. "The file mode of the socket is the check of the owner" | `runner/server/server.ts:355-357`, `:1029` |
| The runner already serves the thread paths: the list, the streams, commands, search, settings | `runner/server/server.ts:872-958` |
| The terminals are "on the socket only: no hub frame names them" | `runner/server/server.ts:980-981` |
| The page reads the runner and the hub through one protocol client | `web/src/api/thread-sources.ts:1-10`, `:60-76` |
| A browser page outside the shell reads only "the hub of the service, at the page origin" | `web/src/api/thread-sources.ts:9` |
| The origin of the service must use HTTPS, unless it is a loopback name | `platform/config.ts:49` |
| The session cookie has the `__Host-` prefix, which a browser takes only over HTTPS | `platform/http/guards.ts:104` |
| A credential is 32 random bytes, stored as a SHA-256 hash | `platform/access/credential.ts:29-36` |
| The service signs each push with a VAPID key pair and the `web-push` library | `platform/notify/web-push.ts:1-5`, `platform/config.ts:86-88` |
| The service worker handles `install`, `activate`, `push` and `notificationclick`. It has no `fetch` handler, so it caches no page | `web/public/sw.js` |
| An iPhone accepts a service worker and a push subscription on an origin of a private network, and the phone check of Web Push passed on 2026-11-30. The sender was a server, not a Mac | `SPEC.md:308`, `:791` |
| The slot engine imports one library, `croner`, and no database code | `platform/triggers/slots.ts:18` |
| A late run starts within 12h (`CATCH_UP_MS`) | `platform/triggers/automation.ts:68` |
| The default limits: 1h between runs, 24 runs a day, 20 active automations | `platform/automations/limits.ts:22-26` |
| The GitHub read loop is in the runner. It "hands each new event to the hub", and a machine that wakes reads each repository that is due | `runner/events/loop.ts:1-14` |
| The hub uses PostgreSQL features: a job queue (graphile-worker), LISTEN and NOTIFY, advisory locks | `package.json`, `platform/db/listen.ts`, `platform/db/copy.ts:129` |
| The schema of the service holds 63 tables | `platform/db/schema.ts` |
| The mailbox holds up to 1,000 commands for each runner | `platform/hub/mailbox.ts:66` |
| The keep-awake holds the Mac only while a turn runs | `runner/awake/decide.ts:27-32` |
| A machine added over SSH runs a plain process that the app starts at each connect. A machine "that must bring its runner back after a reboot with no connect" can reverse that | `docs/decisions/0020-runners-on-other-machines.md:35`, `:61` |
| "An app with no hub has no automations" | `docs/decisions/0021-automations.md:70` |
| Decision 0007 says of a full server on each machine: "For a product with many users who own no server, this is the right choice" | `docs/decisions/0007-the-runner-owns-its-threads.md:49` |
| Decision 0013 picked no hosted relay, and names the cost: "another person needs a server that is always on" | `docs/decisions/0013-product-scope.md:25` |
| The drop of the old tables waits for the owner's word and a tested backup | `docs/specs/remove-agents-in-code/spec.md:165`, `:188` |
| The receive path for webhooks is parked: no part of the service reads it | `docs/host.md:340` |

### 2.2 T3 Code

Read at `main` of `pingdotgg/t3code` on 2026-12-27.

| Fact | Source |
|---|---|
| The phone connects to the machine directly over a LAN or Tailscale. The hosted web app needs an HTTPS endpoint, such as Tailscale HTTPS | [remote-access.md](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md) |
| The machine stores its scheduled tasks, keeps the clock and runs the agent. A recurring fixed-time run that is more than 10 minutes late is skipped | `apps/server/src/scheduledTasks/Schedule.ts:121-130` |
| Background push on the phone needs its hosted relay. A direct or Tailscale connection alone does not deliver it | `docs/user/mobile-notifications.md:7` |
| Its phone app saves opened threads on the device and queues messages there | `docs/internals/09_connection-runtime.md:51`, `docs/user/composer.md:54-56` |

### 2.3 The owner's own use

Said by the owner on 2026-12-27. No measurement stands behind these lines.

- The owner is the only user of tiller today, and wants a design for a wider audience.
- The owner does not use the hub server in a meaningful way. On 2026-12-27 the service was stopped, to remove its server.
- The owner's Mac almost never sleeps.
- The automations of T3 Code, which run on the machine, work well for the owner.

### 2.4 Guesses

Each line is a guess until the gate or a task proves it.

- Tailscale Serve gives a certificate that iOS trusts, and passes a long stream with no buffer. The gate proved the stream through another front (section 2.5).
- The push services of Apple, Google and Mozilla take a push from a runner on a Mac. Google and Mozilla take one from a runner on Linux (section 2.5), and Apple takes one from a self-hosted server (section 2.1).
- iOS keeps the storage of a Home Screen web app, and removes the storage of a plain Safari tab after some days without use.
- iOS runs no code of a web app in the background, so a queued message leaves the phone only while the app is open.
- No data exists on how many people who download tiller own a server.

### 2.5 Results of the gate

Measured on 2026-12-27 on Linux, with the spike of section 4.1. It is on the branch `spike/no-server-gate`, which never merges. Two reverse proxies (Caddy 2.11.9) stood in front of the door: the first ended TLS with the certificate of a local test authority and spoke HTTP/2, the second spoke plain HTTP. The browsers were Chromium 159 and Firefox 159 of Playwright 1.65.1, on the same machine as the runner.

| # | Check | Chromium | Firefox | WebKit |
|---|---|---|---|---|
| 1 | A trusted origin | Pass for the origin: 200 over HTTP/2, a secure context, and the `__Host-` cookie is kept. The trust of the certificate is not proven: Chromium did not take the test authority, so the test pinned its key | Pass: 200 over HTTP/2 with the test authority in the profile, and no exception for the certificate | Not run |
| 2 | A thread stream | Pass: an entry shows on the page 37ms to 89ms after the send. 8 streams at once each got their entry within 121ms, and a read beside them took 6ms or less | Pass: 71ms to 127ms, and 126ms for 8 streams | Not run |
| 3 | The service worker | Pass: the registration is active | Pass: the registration became ready, and its worker reported the pushes of check 4 | Not run |
| 4 | A push from the runner | Pass: the push service of Google answered 201 for 9 of 9 pushes, and the service worker reported each one, 8 within 0.6s and one after 8.7s | Pass: the push service of Mozilla answered 201 for 6 of 6, each reported within 0.4s | Not planned |
| 5 | A thread read and a sent message | Pass: the page shows the thread. Each of 3 messages is one time in the log, with one result | Pass: the same for 4 messages | Not run |

- WebKit did not run: its system libraries are missing on the test machine, and their install needs a password. So check 3 passed in Chromium and Firefox only. The check of WebKit stays open for the test with no server (section 6.2). It does not block the door, because the owner's iPhone already took pushes from a page on a private origin (section 2.1).
- Tailscale Serve did not run: it needs a sign-in of the owner. No front with a public certificate ran either, because the test machine cannot reach one. Both stay open and block nothing.
- A quiet stream through both proxies stayed open for 610s with no keepalive (measured with a script, not with a browser), and the next entry then arrived. A second one with a keepalive each 15s did the same. The proxies had no stream settings, so they need none.
- With the default idle timeout of Bun, the door cut a quiet stream after 12s. A keepalive each 15s did not save it, because the cut comes first. One each 5s did. With `idleTimeout: 0` on the server, or `server.timeout(request, 0)` on the request, the stream stayed open.
- Over an HTTP/1.1 front, Chromium opened only 5 of the 8 streams beside the list stream, and a read then got no answer in 3s. The front must speak HTTP/2, or the page must keep the lower cap of streams.
- The front closed its connection to the door within 100ms after the browser closed a stream.
- With two proxies, `X-Forwarded-Proto` said `http` at the door while the browser used HTTPS. So the door compares the `Origin` header with the stored public origin (section 5.1), and never with the forwarded headers.
- The web build is 3.7 MB, or 0.9 MB in its Brotli files. The Linux binary of the runner is about 200 MB (decision 0020). So the build is small next to the binary.
- The runner with the page inside is 0.99 MB larger than without it, or 0.4% (Linux x64, 2026-12-28: 258,947,248 bytes against 257,956,016). It holds the Brotli copy of each file, in one archive.

### 2.6 One subscription, two senders

Measured on 2026-12-28 on Linux, in the Chromium of Playwright 1.65.1 with the real push service of Google (FCM). Each sender was a process of its own.

- **One subscription takes pushes from two senders that sign with one VAPID key pair.** Two runners, each with its own data folder and door, sent one push each to one subscription. The service worker showed both, and the one of the second runner linked to the page of the first.
- 6 new subscriptions got 12 sends each over 50s, by turns from two senders. Each push that the service took (201) arrived.
- A sender with another key gets 403: "the VAPID credentials in the authorization header do not correspond to the credentials used to create the subscriptions".
- FCM can answer 410 for a subscription that is some seconds old, and take the next push for it. 5 of 11 new subscriptions got one, and the last 410 came about 4s after the start. So the runner does not remove a subscription for a 410 in its first 60s. It tries again.

Not proven, because no iPhone took part:

- Apple's push service takes two senders with one key. The standard ties a subscription to a key and not to a sender (RFC 8292, section 4), so nothing known speaks against it.
- Safari shows a declarative push of the second machine, and a tap opens its link in the Home Screen app.
- Mozilla's push service does the same. It was not tested with two senders.

## 3. Rules

1. Only the machine that runs a thread writes its log. This rule of decision 0007 stays.
2. The runner opens no port to the network by itself. Its door listens on a loopback address, and the person's own HTTPS front reaches it.
3. No hosted relay, no account with the project and no telemetry. Decision 0013, item 6, stays.
4. A remote device reaches only an allowed list of paths. Each new path is closed until a task opens it.
5. One route in the end. A second permanent route needs a reason with data.

## 4. The gate: a first throwaway test

The gate is a spike on a branch that never merges. It answers five questions before any design work. Its results go into section 2 of this spec.

### 4.1 What the spike builds

- A loopback TCP listener in the runner, behind one fixed bearer and one cookie.
- The built web UI, served from that listener, with the runner at the page origin as its source.
- A VAPID key pair in the data folder, a path that stores a push subscription, and a send through `web-push`.
- A service worker that reports each push it gets back to the runner.

### 4.2 The checks

| # | Question | Pass | On a fail |
|---|---|---|---|
| 1 | Does an HTTPS front give a trusted origin for the listener? | A request gets 200 through the front with no certificate warning. Any HTTPS front counts. Tailscale Serve is one more check, when a tailnet is there | Try another front. If none works without a server, stop: the direct route needs a native app (decision 0009), and this spec goes back to the owner |
| 2 | Does a thread stream pass? | An entry reaches the page within 2s. A quiet stream stays open for 10 minutes. 8 streams run at once | Read the stream settings of the front. If it buffers, test a WebSocket. If neither works, stop as in check 1 |
| 3 | Does the service worker register on that origin? | The registration is active in Chromium and in WebKit | Stop as in check 1 |
| 4 | Does a push that the runner sends arrive? | The vendor answers 201, and the service worker reports the push | Read the vendor answer. If the vendors refuse a sender on a Mac, push needs a relay: ask the owner whether decision 0013, item 6, changes, or whether push stays out |
| 5 | Does a thread read and a sent message work through the door? | The page shows the thread, and a message starts a turn once | A bug of the spike. Fix it, and run the check again |

### 4.3 What a machine can check, and what needs a real iPhone

Automated here, with no phone:

- Checks 1, 2, 3 and 5, with Playwright in Chromium and WebKit, through any HTTPS front that the test machine has. Tailscale Serve needs a sign-in of the owner. Without it, that check stays open and blocks nothing else.
- Check 4 for Chromium and Firefox: a subscription from a desktop browser, a send from the runner, and the report of the service worker.
- The iOS Simulator on a Mac: the Home Screen install and the service worker in real iOS WebKit. The agent asks before it opens a window on the owner's Mac.

Needs a real iPhone:

- The delivery of a push that a Mac sends. The delivery of a push from a self-hosted server to a Home Screen web app on a private origin is proven (section 2.1).
- The trust of the certificate of Tailscale Serve on a real device.
- Whether iOS keeps the saved copy for weeks.

How the gap is handled: the repository rule forbids a phone task for the owner, so the gate does not wait for one. The service worker of the product reports each push to the runner, and the runner logs each report. The first time the owner pairs a phone in normal use, the log proves or disproves the delivery. The Settings screen shows "last push received" for each device, so a failure is visible with no test pass.

The risk that remains is small. The phone, the private origin and the push service of Apple already worked together, and only the sender changes. If a push from a Mac fails all the same, that shows in wave 2, at the first push task. The fallback then is the question of check 4. The hub stays in the repository until the last wave, so no way back is lost before that.

WebKit removes a subscription after some pushes that show no alert. So the service worker shows an alert for each push, also for one that it reports.

## 5. Design

Each part is proposed. The gate can change it.

### 5.1 The door of the runner

- A second listener on `127.0.0.1` with a port from the settings. It is off until the person turns "Phone" on.
- The person's HTTPS front reaches it. The documented front is Tailscale Serve. The runner stores the public origin, and refuses a write whose `Origin` header differs.
- The settings and the live state of the door are at `/v1/door` on the socket. The door never serves that path.
- With Tailscale, the runner makes the rule of the front when the owner turns it on, and removes only that rule. `POST /v1/door/tailscale` on the socket does both.
- The door wraps the handler of the socket with three checks: the credential, the allowed list and the stream bounds of today's hub (32 streams for each credential, a keepalive each 15s).
- The socket stays as it is, with no token, for the Mac app.

### 5.2 Pairing, tokens and removal

- The rules of the sign-in spec carry over: a one-time pairing with a short life, a credential of 32 random bytes, and only its hash in the store.
- The tables move to the SQLite store of the runner. The pure code of `platform/access/` moves to a shared folder.
- The Mac app shows the pairing as a code to scan. A machine with no screen turns the door on with `tiller-runner phone on` and Tailscale, or with `tiller-runner phone on --origin https://<host>`, and prints the link with `tiller-runner pair`.
- A browser holds the credential in the `__Host-` cookie. A source on another origin sends it as a bearer (section 5.7).
- Settings lists each device with its name, its last use and its last push. "Remove" deletes the credential and closes its streams in the same process.
- On a machine with no screen, `tiller-runner device list` prints the name of each device, when it paired, its last use and a short id. `tiller-runner device remove <id>` does the same as "Remove". Both use the socket, and neither prints a credential.
- The identity headers of Tailscale are not a sign-in. The credential is the check.

### 5.3 What a remote device may reach

A device credential can already send a message to an agent, and the agent runs commands as the owner (decision 0007, consequences). So the list limits the surface. It does not make the device harmless. The list is `DOOR_PATHS` and `DOOR_COMMANDS` in `runner/server/door-paths.ts`.

| Paths | Remote device |
|---|---|
| The thread list, the streams, one thread, history, seen | Yes |
| Commands: a message, an approval, an answer, a stop, a new thread, the options of a thread, a rename, an archive, a delete, git and the pull request | Yes. Each handler checks its own input |
| Automations and reminders | Yes. The default permission mode of a run changes on the socket only |
| Search, the providers, the limits, the info, the numbers of the machine | Yes |
| The files of a thread and uploads, by the rules of today's hub (`platform/hub/files.ts`, `uploads.ts`) | Yes |
| The push subscription and the device list of the own credential | Yes |
| The terminals (decision 0018) | No. Socket only, as today |
| Pairing a new device, removing another device | No. Socket only |
| The door itself, and the rule of Tailscale that leads to it | No. Socket only |
| Removing the device that asks | Yes |
| The path of the own folder of a chat with no project, and the count of its files | Yes |
| A new folder with its trust mark, `POST /v1/repositories` ([decision 0026](../../decisions/0026-a-paired-device-may-add-a-folder.md)) | Only while "Paired devices may add folders" is on. The switch is off at first and changes on the socket only |
| A change of settings, the commands of a repository, the files of a folder | No at first. A task opens each one with its own check |

### 5.4 The web UI from the runner

- The runner serves the built web UI at the door. The Mac app carries the build. The release asset of the runner carries it too, for a machine added over SSH.
- The page picks its source by where it runs: in the shell the bridge, else the runner at the page origin. The hub source goes in the last wave.
- The runner and the page it serves are one version, so no version check runs between them at the door.
- The door adds one tag to the page, `tiller-source`, so the page knows its source before its first request. The page and its files need no credential, and hold no data of the machine.
- `GET /v1/new-thread` gives the folders and the providers for a new thread. The door does not serve `/v1/providers`, because it names the arguments of an ACP agent, and those can hold a key.
- The page shows the name of the machine where the Mac app says "This Mac". It hides each control that has no path at the door.

### 5.5 The saved copy and the outbox on the phone

- The page keeps a copy of each thread that the owner opened, and of the thread list, in IndexedDB. It follows a log by the pure copy rules of `chat/protocol/copy.ts`, which the hub uses today.
- The service worker caches the page files, so the installed app opens with no connection.
  - The build writes the list of its files, with a hash of each one, into `sw.js` (`web/page-files.ts`). The `install` step saves the whole build or nothing. A first install with no room still starts the worker, because a push needs it.
  - A saved file that the browser lost or cannot read comes from the machine. The worker then saves the build again, one time in its life.
  - The page comes from the machine first. After 2 s with no answer, or at an answer of 500 or more, the saved page opens. So a new version shows at the first reload.
  - Each script has the hash of its content in its name, so a page never runs a script of another build. The files of two older builds stay, for a tab that is still open on one.
- A thread from the copy shows when it was last in step.
  - This time is the last byte of the stream, keepalives too, because the page can see a lost connection long after the machine went away.
  - A stream of the door with no byte for 45 s is lost: the page shows the line and opens the stream again from its cursor.
  - The copy holds at most 50 MiB. The thread that the owner used the longest time ago goes first.
  - A 401 clears the copy and the outbox in each open tab: a removed device keeps no text, and sends none later. A machine that does not answer keeps both.
- A message sent with no connection waits in an outbox on the device. The page shows it as waiting, and the owner can take it back. Each command keeps its receipt key, so a repeat sends it once.
  - A new thread and a change of an automation wait too. An approval, an answer, Stop and "Run now" do not: hours later they can do harm.
  - The commands leave in order. A refused one shows its reason and does not hold the later ones. A failure that can pass holds them. One with no known result keeps its key when the owner tries again.
  - The owner can take a command back until its send starts.
- The outbox sends when the page is open and the machine answers. This replaces the mailbox of the hub.
- The copy and the outbox live in one module with a small interface: read a thread, follow it, queue a command, take it back.

### 5.6 Push

- The runner makes a VAPID key pair on the first use and keeps it in its data folder with mode 0600.
- The subscriptions move to the SQLite store. The rules of `platform/notify/` that decide when a thread needs the owner move to a shared folder.
- The runner sends with `web-push`. It needs HTTPS out to the push services.
- A window in front of an owner who makes no input holds the push of its open thread back (thread protocol spec 5.16). The push waits until the owner counts as away on each computer that shows the thread, or until one of them says that the owner is away. It does not go when the owner saw, answered, snoozed or settled the thread by then. A settle of the runner itself does not count. It waits in the store with the pushes that wait for their next try, so a restart of the runner keeps it. A restart also cancels an open card and cuts its turn. The push of that card then says that the runner restarted while the turn waited. A card whose push went out before gets no second one.
- A push that fails with "gone" removes its subscription, as today. In the first 60s of a subscription it counts as a failure that a later try can mend (section 2.6).

### 5.7 Several machines on one phone

A web app belongs to one origin, and each machine has its own origin. Three options are in open question 3. The proposed one:

- The phone installs the app from one machine, its home.
- Each other machine is a source that the page reads across origins, with a bearer from its own pairing. The door of that machine allows the home origin by name.
- The page joins the lists, as the desktop app joins sources today.
- The bearer stays on the device, in the storage of the page of the home. A script in that page could read it, and act at that machine as this device until the owner removes the device there.
- For push, the owner's machines share one VAPID key pair (section 2.6). The Mac app copies it from socket to socket when it adds a machine, and never the pairing: the private key does not go through the door or the phone.
- The page of the home may connect only to the machines that the owner added. The home keeps that list, and only its socket changes it. A removed machine forgets the home, its push key and its subscriptions, when it answers. Only a new key pair ends the access of a host that somebody else controls. [Issue 17](issues/17-other-machines-on-the-phone.md) has the contract.
- The Mac app reads each machine that it added over SSH through its own SSH connection to the socket of the runner there, with no door and no pairing. [Issue 22](issues/22-the-mac-app-reads-an-added-machine.md) has the contract.

### 5.8 The automation clock in the runner

- The slot engine and the pure rules of automations move from `platform/` to a shared folder, with their tests. No behavior changes in that step.
- The runner stores automations, their runs and their limits in SQLite. One timer ticks each minute and compares the last tick with now, as the GitHub loop does. So a machine that wakes finds each slot that it missed.
- Late runs follow today's rule: missed times fold into one run, and it starts if it is at most 12h late. An older one is recorded as missed, with no run.
- A run does not start while the last run of the same automation works. An ask with nobody present waits.
- The limits and their defaults stay. The owner changes them in Settings of that machine.
- A rule keeps its IANA time zone. The zone of the machine plays no part.
- A reminder sends a push and adds a line with no model, as today. It fires only while its machine is awake.
- The open Mac app is a way for a reminder too. Its window follows `GET /v1/alerts/events` on the socket of each runner that the app reads, and answers on `POST /v1/alerts/:run`. A window claims a reminder before it shows it, so two windows of one computer give one alert. The runner counts it as sent only when the window says that the alert showed. The phone gets no push when the owner had that window in front, used that Mac in the last 2 minutes, and its screen is not locked. The shell answers the last two (`readOwner`). With no answer the phone gets the push.
- An owner in front who makes no input can read the reminder, or left a moment ago. So the push waits until they count as away: until the 2 minutes end, or until the Mac locks. An input on that Mac before then means that they saw it, and no push goes out. With two such computers the last deadline counts, and an input on one of them is enough. The push also drops when the owner deleted, paused or changed the automation, when it fired again, or when they read its line, snoozed or settled its thread on another device. A thread that settles by itself in the wait drops nothing. It has the words of the due time. The wait is in the store of the runner, so a restart keeps it. After the wait the push goes as each push of a reminder: a device counts as done only when the push went out, and a failed one comes again each minute for 24h. Each try first asks whether the reminder is still news.
- A reminder that nobody saw is `failed`, also when its line is in the thread. It stays for 24h, and a window or a phone that comes later gets it. The history then says that it was sent. Only the newest fire at a time waits, so an app that opens shows one alert. Each fire of an event waits, because its words are its own.
- Each automation lives on the machine that runs it. The Automations page joins the machines. A change needs that machine, or waits in the outbox. A pause that waits does not stop a run that starts before the pause arrives, and the page says so.
- A machine added over SSH that holds an active automation gets a runner service (runner spec 5.20), so the clock survives a reboot. A Mac, or a Linux host where linger cannot be turned on, keeps the plain process, and the app says that its automations stop at a reboot. This is the case that decision 0020 names as its own reversal.

### 5.9 GitHub triggers

The read loop stays in the runner. It hands each new event to the local clock, not to the hub. The runner writes the seen key and the run in one transaction. The loop takes what it reads from the active automations of the clock, and follows each change with no restart. An event that the clock did not take comes again at the next read.

The runner keeps how the last read of each repository went, and when the owner heard that the reads stopped. So a restart does not tell the owner twice. The runner no longer reads GitHub for an automation of the hub: that one shows the state "too old" until the hub goes.

## 6. Decisions

### 6.1 Decided by the owner on 2026-12-27

1. tiller needs no server. The runner on the Mac, or on an added machine, keeps the clock and runs the automations.
2. The phone connects straight to a machine and keeps saved copies of threads on the device.
3. A late run still starts within 12h.
4. The owner's server goes. Its removal is the work of another build, and nothing here waits for it.

### 6.2 Decided: the hub code goes

| Option | For | Against |
|---|---|---|
| **Remove it in the last wave (decided)** | One route to keep correct. PostgreSQL, the job queue, the copy, the mailbox, 63 tables and the relay leave the repository. A person with an always-on machine runs a runner there, which gives the same benefit with one kind of part | No thread is readable while each machine is off, beyond the saved copy. No way back after the removal, except from git history |
| Keep it as an optional part | A message waits on a server while the Mac sleeps. A browser with no saved copy reads a thread of a sleeping Mac | Two routes for each feature: two stores for automations, two senders of push, two sign-ins. The owner does not use it, so nobody finds its bugs |

The reason is rule 5: no data shows a user of the second route, and the saved copy with the outbox covers its two cases for a person at the phone. The removal has no waiting period, because the owner is the only user. It starts when the test with no server passes: with no hub in reach, a browser at the door opens a thread, sends a message and gets a push, and an automation fires.

**Result: passed on 2026-12-28.** The run is `bun run no-server` (`e2e/no-server.ts`), on the commit `d42928be1a987c262accc338f0b93c82c50566ef`: `main` at `2328bb0ecf3c4bcb7e991c9659aaccef967d8094` plus the files of the run. One runner with a scripted agent, its door, and a Chromium that is paired with it. Each of the 39 checks passed.

| Step | Result | Evidence |
|---|---|---|
| No hub in reach | Pass | No process of the runner is a hub or a database. The script first clears the hub settings of its own environment, and the runner got none. The runner and its children reached the DNS server and addresses that a DNS answer gave for the push service, and nothing else, also on the machine itself. The page asked only the door, and no path of the hub |
| The door and the pairing | Pass | The pairing link worked, and the page turned the push on |
| A thread at the door | Pass | The store holds one message, one turn and one result |
| A push | Pass | It went through the push service of Google. Chromium recorded the push event, the notification and a real click, and the click opened the thread |
| An automation at its time | Pass | It started once, 14ms after its time. Its push opened its thread |
| The runner stops | Pass | With no connection at all, a reload opened the page, the thread was readable and a message waited. The same was true behind a front with no runner. The message arrived once after the start |
| Times that passed with no runner | Pass | 1m late: one run. Three times of an hourly rule: one run and one missed row of two. 13h late: no run, and a "Missed" push. A late reminder came. Each of the four sent its own push once. A crash of the runner (SIGKILL) and a start began nothing again |
| The store after the last stop | Pass | It holds the five threads of the run and no other one. Each message and each run made exactly one turn |

**The same run with no hub code in the runner: passed on 2026-12-28.** On the commit `ebb44bb4b6663c2b493ef5cfeec46cbbdd297efd` of PR 1176, each of the 39 checks passed again. The runner of that commit has no file of the hub, and `/v1/hub` is no path of it. The check "the runner has no hub" is now "no hub code can start".

Two of the late times went back by a write in the throwaway store, because the run cannot wait for hours. Not tested: a real phone, Safari, the push services of Apple and Mozilla, a public certificate, a real agent, a real sleep of the machine, the compiled runner (it ran from source), the automation form (the script makes the automations with a request of the page), GitHub events, a second machine on the phone, the Mac app with no hub. What the hub does with no replacement is in [the issue](issues/18-the-test-with-no-server.md#not-replaced).

## 7. The path away from the hub

- **The automations of today.** No move is needed. The server is stopped, and it ran a release from before the automations.
- **The host rename.** The host steps of the [identifiers spec](../tiller-identifiers/spec.md) close as "not done: the host is gone". The spec gets one status line.
- **The drop of the old tables** (issue 17 of [remove the agents in code](../remove-agents-in-code/spec.md)). The whole database goes, so the issue and its pull request close as replaced by the last wave.
- **The parked webhook path.** `relay/`, the queue reader and the `CLOUDFLARE_*` keys leave with the hub. This covers the code of this repository only.
- **The owner's server.** It is outside this repository, and so is its deploy tooling.

Decisions that a new record amends:

| Decision | What changes |
|---|---|
| 0007 | The hub, the copy and the mailbox go. The phone talks to the runner. One writer for each thread stays |
| 0009 | The phone is still the installed web app. The saved copy and the outbox are new parts of it |
| 0013, item 6 | No change of the rule. The cost line changes: no server, but an HTTPS front such as Tailscale |
| 0020 | A machine with an active automation gets a service |
| 0021, item 1 and its third consequence | The runner decides when, and runs the work |
| 0022, item 3, and 0023 | The parked webhook path goes. Events go to the local clock |

Decision 0014 orders the earlier builds. Its hub copy goes with the hub. Its host runner (items 2 and 4) is not needed: an always-on machine runs the normal runner.

## 8. What users lose

- A thread is readable on the phone while the machine is off only if the phone saved it before.
- A message for a machine that sleeps waits on the phone. It leaves only when the app is open and the machine is back.
- No push comes while the machine sleeps or has no network. A reminder is late then.
- An automation on a Mac that sleeps is late. After 12h it is skipped.
- The phone needs Tailscale, or another HTTPS front that the person runs. A plain LAN address does not work.
- A browser on a computer outside that private network reaches nothing.
- With several machines, the phone sees a machine only while that machine is on.

## 9. Waves

Each task is one pull request. The checks follow [the testing note](../../testing.md): one test for a named bug or a critical flow.

| Wave | Task | Why | Acceptance check | Needs |
|---|---|---|---|---|
| 0 | The gate of section 4 | It settles the guesses. Work that no guess touches (the shared folder, the clock) can start beside it | Each check has a recorded result in section 2 | - |
| 1 | Credentials and pairing in the runner store | The door needs a sign-in | A pairing works once. A removed credential gets 401 | The gate |
| 1 | The door: the loopback listener, the allowed list, the origin check, the stream bounds | The network route | A terminal path through the door gets 404. A write from another origin is refused. The socket behaves as before | The task above |
| 1 | The web UI from the runner, and the source at the page origin | The phone needs the page | A production build loads from the door with no console error and shows a thread | The door |
| 1 | "Phone" in Settings: turn on, the code to scan, the devices, remove, and a check of the origin | A person can set it up with no command line | A removed device loses its open stream | The door |
| 2 | Push from the runner, with the report of each push | The phone learns that a thread needs the owner | An ask sends one push. A "gone" answer removes the subscription | Wave 1 |
| 2 | The page files in the service worker | The app opens with no connection | The installed page opens while the door is closed | Wave 1 |
| 2 | The saved copy on the device | A thread is readable while the machine is off | An opened thread shows its entries with the door closed, and catches up with no gap or repeat | The task above |
| 2 | The outbox on the device | It replaces the mailbox | A message sent with no connection arrives once, in order. A message taken back never arrives | The saved copy |
| 3 | The slot engine and the automation rules in a shared folder | The runner needs them | The tests of the engine pass in the new place with no change | - |
| 3 | The store and the clock of automations in the runner, with late runs and limits | Automations with no server | A slot fires once. Missed slots fold into one run. A slot more than 12h late starts nothing | The task above |
| 3 | Reminders in the runner | The light kind of automation | A reminder sends one push and adds one line, with no model turn | The clock, push |
| 3 | GitHub events to the local clock | Event triggers with no server | An event starts one run, also after a restart between the read and the run | The clock |
| 3 | The Automations screens on the runner source | The owner makes and reads automations | The page lists the automations of each connected machine | The clock |
| 3 | The runner service for an added machine with an automation | The clock must survive a reboot | After a reboot with no connect, a due slot fires | The clock |
| 4 | Other machines as sources on the phone | One list on one phone | Threads of two machines show in one list. A push from the second machine arrives | Wave 2 |
| 4 | The Mac app reads an added machine over SSH | Only the hub gave this, and the hub leaves | Threads of two machines show in one list of the Mac app. A machine that is off holds back nothing. A quit leaves no ssh process | The task above |
| 5 | The test with no server | It proves that each replacement works before the hub goes | With no hub in reach: a thread opens at the door, a message starts one turn, a push arrives in a desktop browser, an automation fires | Waves 2 and 3 |
| 5 | Remove the hub line from the runner and the hub source from the apps | One route | The Mac app and the phone work with no hub. No request goes to one | The test with no server |
| 5 | Remove the hub: `platform/`, the database code, `relay/`, the host page | The parts have no reader | The checks pass. The README names no server | The task above |
| 5 | The decision record, and the status lines of the amended specs | The records must match the code | Each record of section 7 has its line | The task above |

## 10. The picks

The owner approved the plan with these picks. A pick that can change later may change when a task finds a better answer, with its reason written here.

1. **Does the hub code stay?** Decided: remove it, in the last wave. Reason: section 6.2.
2. **Which HTTPS front does the product document?** Options: Tailscale Serve only, or any front with Tailscale as the example. Pick: any front, with Tailscale as the one that the app checks and explains. Reason: the door is a loopback listener, so each front works, and T3 Code documents Tailscale HTTPS for the same case.
3. **Several machines on one phone.** Options: one installed app for each machine; a home machine with the others as sources across origins; a home machine that passes the others through itself. Pick: the home machine with sources. Reason: the first gives one icon and one list for each machine, and the third makes one machine a hub again. The push part of the pick is a guess (section 5.7).
4. **Which threads does the phone save?** Options: each opened thread; the opened ones and the newest 50 of the list. Pick: the opened ones and the newest 50. Reason: a thread that needs the owner is often one that the phone never opened. No data stands behind 50.
5. **When does the hub code go?** Decided: as soon as the test with no server passes, with no waiting period.

## 11. Done when

The state on 2026-12-28, after the hub left the repository (PR 1181). Each check ran on Linux, with a real runner and a scripted agent. "The full run" is `bun run no-server`: 39 of 39 checks.

| Done when | Evidence | Not tested |
|---|---|---|
| A new user reaches a thread on the phone with the four steps of section 1 | The full run turns the door on, pairs a browser with the link and opens a thread | A real phone, Tailscale, and steps 1 and 2 of section 1 on a real Mac |
| The phone reads a thread, sends a message and answers an approval through the door | The full run in Chromium. `e2e/door.spec.ts` covers the pairing and the page | Safari |
| A remote device cannot reach a terminal or pair a device | `runner/server/door.test.ts`: "a phone opens a terminal on my Mac". The reviews of the door | - |
| A removed device loses access at once | `runner/server/door.test.ts`: "a removed phone keeps its open thread stream". In a review, `device remove` cut two open streams in 274ms, and the next request got 401 | - |
| A push arrives on the phone, and Settings shows its last receipt | The arrival: the full run, through the push service of Google in Chromium. The stored receipt: `runner/push/push.test.ts` | An iPhone with this build, the push service of Apple, and the receipt row in Settings |
| An opened thread is readable with the machine off, and a queued message arrives once | The full run and `e2e/outbox.spec.ts` | A connection that drops in the middle of a send on a real network |
| An automation, a reminder and a GitHub trigger fire on a machine with no hub. A late run follows the 12h rule | The full run: an automation at its time, late runs, a missed one after 13h, and a late reminder. GitHub triggers: `runner/events/loop.test.ts` | A real GitHub event in the full run, and a real sleep of a Mac |
| The README, the host page and the decisions describe one route | PR 1181 removed the host page and changed the README. Decision [0024](../../decisions/0024-tiller-needs-no-server.md) amends eight records | - |
| The repository holds no hub, no database code of the service and no relay | PR 1181: 260 files and about 44,000 lines went | - |

## 12. Out of scope

- A hosted relay and an account.
- A native phone app (decision 0009).
- Waking a Mac that sleeps for a due run.
- Team use.
