# Spec: sign-in and pairing

Status: approved. The owner decided the four choices of section 6.1 on 2026-12-21. Section 6.2 holds the reversible choices of this spec. Nothing in it is built. 13 issue files are in `issues/`.
Date: 2026-12-21.

Changed since: the runs token, the ticket token and the commands that sent them went with the agents in code ([issue 14](../remove-agents-in-code/issues/14-the-old-reminders-go.md)). Each request that is not public needs a credential, and an address that is not in `TRUSTED_PEERS` reaches no route.

This is one of the eight specs of decision [0014](../../decisions/0014-thread-system-plan.md), item 1. The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says: "The hub needs a sign-in for each device, and a runner takes work only from the hub that it paired with." Today the console has no sign-in. `docs/host.md` protects it on the network only. Once the hub has a copy and a mailbox, a person who can send a command to the hub can run code on a paired Mac. So the network gate alone is no longer enough.

This spec says:

- How a device (the Mac app, a browser, the phone, and the Expo app later) signs in to the hub.
- How a runner pairs with the hub, and what credential it keeps.
- What each request and each line carries to prove who it is.
- How the owner lists the paired devices and runners, and removes one.
- What stays from the host of today.

Decision [0013](../../decisions/0013-product-scope.md), item 6 rules out a hosted account and a hosted relay. So the hub issues its own credentials, and nothing outside the hub takes part.

The spec is a success when all of these are true:

1. Each request to the hub, other than the few public paths of section 5.9, fails with 401 when it carries no valid credential. This holds for each peer, loopback too.
2. The owner pairs a browser, the Mac app with its runner, and the installed web app on the phone, each from a one-time link or code, with no account.
3. The owner sees each paired device and runner with its last use, and a removal cuts its open streams and its line within 1s.
4. A runner takes commands only from the hub that it paired with, and a runner credential can do nothing but hold the line, the files and the automations of its own runner.

## 2. Facts

### 2.1 The host of today

| Fact | Where |
|---|---|
| "The console has no user login. Anyone who can reach it can read every run, its transcript and its store, start and cancel runs, and approve or deny tool calls." The host is reached on the private network only | `docs/host.md`, "Access to the console" and "What the host must provide" |
| Each request passes `checkRequest`: a peer rule, then a `Host` check, then the bearer tokens, then an `Origin` check on a request that changes state, then a size cap and a JSON type check | `platform/http/guards.ts` (`checkRequest`) |
| The peer rule: with `TRUSTED_PEERS` set, a peer off the list reaches only the run routes and the reminder routes, and only with `RUNS_API_TOKEN`. Loopback and `LISTEN_HOST` are always trusted. With no list, each peer is trusted | `platform/http/guards.ts` (`isTrustedPeer`), `docs/host.md`, "The runs token and trusted peers" |
| Two bearer tokens exist: `TICKETS_API_TOKEN` (the external status app) and `RUNS_API_TOKEN` (`tiller runs` on another machine). Each is one fixed value in the env file. A route takes a token only when it carries the mark `acceptsTicketToken` or `acceptsRunsToken`. Tokens are compared as SHA-256 digests with `timingSafeEqual` | `platform/http/guards.ts`, `platform/config.ts` |
| The routes of the service: 80 `method:` lines in `platform/http/routes/`, with 23 marks of `exemptOrigin`, `acceptsRunsToken` or `acceptsTicketToken` in 9 files | `platform/http/routes/`, counted on 2026-12-21 |
| The CLI of the host (`tiller runs`, `tiller tickets`, `tiller reminders`) and `scripts/tape.ts` call the service over HTTP at `TILLER_URL`. On the host they send no token: loopback is a trusted peer | `platform/runs/service-client.ts` (`createClient`), `platform/service-address.ts` |
| The service sets no cookie today | A search of `platform/http` and `web/src/api`, 2026-12-21 |
| A page load names its API reads in a `Link: rel=preload` header, so the browser starts them with the script | `platform/http/page-reads.ts` |
| Web Push subscriptions are rows keyed by their endpoint. No row names a device | `platform/db/push.ts` (`pushSubscriptions`) |

### 2.2 The runner and the Mac app

| Fact | Where |
|---|---|
| The app reaches the runner over a Unix socket of mode `0600`, in a folder of mode `0700`. "The file mode is the check of the owner." It is a security boundary: a person who can send a command to the runner can run code on the Mac | `runner/server/server.ts`, [runner spec](../runner/spec.md) section 5.7 |
| The id of the runner is a UUID that it makes at its first start and keeps in its store. "The hub pairs with this id (the sign-in spec), so a new id breaks the pairing." The name is the computer name, read at each start | Runner spec section 5.2, `runner/identity.ts` |
| The runner opens the line to the hub. The pairing is the sign-in spec. The hub side is the spec of the hub copy. A runner with no hub works alone | Runner spec section 5.8 |
| The window of the shell cannot open a Unix socket. The main process serves the runner on `app://app/runner/` and passes each request to the socket. It refuses each request whose `initiatorOrigin` is not `app://app` | [Desktop shell spec](../desktop-shell/spec.md) section 5.3 |
| "The pairing, the sign-in and the request headers of the hub are the sign-in spec." The shell sends nothing to the hub before this spec exists. "The sign-in spec adds the hub origin to `connect-src` and to `img-src` when it pairs a hub" | Desktop shell spec sections 5.3 and 5.4 |
| Over HTTP/1.1, 5 thread streams and the list stream use all 6 connections that Chromium gives one host, "so a hub must serve HTTP/2" | Desktop shell spec section 5.10 |
| "Pair a machine" on the Machines screen is a gap, hidden until this spec | Desktop shell spec section 5.24 |
| The app pins Electron 45.7.0 | `desktop/package.json` |
| The app stays ad-hoc signed until it has its final name | Decision 0014, item 7, and the build 3 plan |

### 2.3 The protocol

| Fact | Where |
|---|---|
| Each source serves the same paths under `/v1`. `GET /v1/info` gives the kind, the id, the name and the versions | [Protocol spec](../thread-protocol/spec.md) sections 5.10 and 5.11 |
| The hub "checks the sign-in and the schema of a command" before it puts the command in the mailbox | Protocol spec section 5.6 |
| The line of a runner starts with `hello` (the version, the id and the name of the runner) and `welcome`. "The hub accepts entries only for a thread whose owner is the runner of the line" | Protocol spec section 5.7 |
| An error is `{ code, message }` with a 4xx or 5xx status. The list of codes only grows | Protocol spec section 5.11 |
| `user.message` names its command, not its device. So "From your phone" on the Mac waits for a gap to close | [Thread screens spec](../thread-screens/spec.md) section 5.10 |

### 2.4 Libraries

Each line was read through Context7 on 2026-12-21.

| Fact | Source |
|---|---|
| Electron `safeStorage` on macOS keeps its key in the Keychain "in a way that prevents other applications from loading them without user override". "On macOS, access to the system Keychain is required and may prompt the user" | Electron docs, `docs/api/safe-storage.md` |
| `Bun.secrets.get`, `set` and `delete` take a `service` and a `name`, and store the value in the credential manager of the OS | Bun docs, `docs/runtime/secrets.mdx` |
| The `WebSocket` of Bun takes a second argument with `headers`, "custom headers for the upgrade request", such as `Authorization`. It "does not work in browsers" | Bun docs, `docs/runtime/http/websockets.mdx` |
| `expo-secure-store` encrypts values on the device. On iOS the default access is `WHEN_UNLOCKED`. "Historically, some iOS releases refused values above roughly 2048 bytes" | Expo docs, SDK `securestore` |
| The `maxSockets` of a Node `http.Agent` is `Infinity` by default | Node docs, `http.html` |

Not from Context7: a web app on the Home Screen of iOS does not share its storage with Safari. WebKit [bug 181849](https://bugs.webkit.org/show_bug.cgi?id=181849) says so. A [forum report](https://forum.xojo.com/47447-cookies-safari-vs-home-screen-webapp) says that iOS copied a Safari cookie into the web app once, at install. That copy is anecdotal and not verified. So a QR code that the camera opens in Safari does not sign in the installed web app.

### 2.5 Comparable products

The research of the build 3 plan opened these on 2026-12-21. This spec opened T3 Code, OpenCode and Happy again on 2026-12-21, because the picks lean on them.

| Product | How a device or a machine signs in | Source |
|---|---|---|
| T3 Code | Over a LAN or a private network: a one-time pairing link or QR (`t3 pair`, or Settings → Sharing & access). "Sessions unused for 30 days must re-pair." The owner lists and revokes sessions in Settings or with `t3 auth session revoke`. "Browser cookies, bearer tokens, and DPoP tokens share the scoped session model." "Only the creation response returns a raw pairing credential. Access listings expose metadata only." Clients "mint short-lived tickets over authenticated HTTP so long-lived tokens never appear in socket URLs". An optional approval of a new device uses "a short code (valid 10 minutes)" | [remote-access.md](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md), [04_environment-auth.md](https://github.com/pingdotgg/t3code/blob/main/docs/internals/04_environment-auth.md) |
| OpenCode | `POST /api/pair`: "a short-lived, single-use code for a `/auth/connect/:code` pairing link". On redeem, "Browsers receive a session cookie … requests that accept JSON receive a session token to use as the password." A server password exists too. A list of devices: not found | [opencode.ai/docs/server](https://opencode.ai/docs/server/) |
| Happy | A device signs a challenge with its key pair (`POST /v1/auth`) and gets a bearer token. A new terminal makes an auth request, and a signed-in device approves it (`POST /v1/auth/response`). It runs a hosted server | [docs/api.md](https://github.com/slopus/happy/blob/main/docs/api.md) |
| Claude Code Remote Control | A QR code, with the vendor account on top. Outbound HTTPS only | [Remote Control docs](https://code.claude.com/docs/en/remote-control), plan research, not reopened |
| Codex app | A QR code, with the vendor account on top, through a relay | [Remote connections](https://learn.chatgpt.com/docs/remote-connections), plan research, not reopened |
| Omnara | Browser OAuth on its hosted service, and an API key in an env variable for its SDK | [github.com/omnara-ai/omnara](https://github.com/omnara-ai/omnara), plan research, not reopened |
| Vibe Kanban | Allowlists of origins and hosts. No user login | [github.com/BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban), plan research, not reopened |

Not found for sign-in, in the plan research: Conductor, Zed, Emdash, Superset, Orca, Cursor.

## 3. Terms

| Term | Meaning |
|---|---|
| Device | A program that the owner uses to read and drive threads: a browser, the Mac app, the installed web app on the phone, the Expo app later |
| Runner | As in the protocol spec. A runner is not a device. It holds the line, and it reads no thread of another runner |
| Credential | A long random secret that the hub gave to one device or one runner. It is the proof of who sends a request |
| Pairing | A one-time grant that the owner makes on the hub. A device or a runner redeems it once and gets its credential |
| Pairing code | The secret of a pairing: 12 characters that the owner can type, also inside the pairing link and its QR code |
| Pairing link | `https://<hub>/pair#<code>`. It opens the pairing page of the hub |
| Access list | The list of the paired devices and runners on the hub |
| Network gate | The checks of today: the private network, the reverse proxy, `TRUSTED_PEERS`, the `Host` and `Origin` checks |

## 4. Rules

1. **Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential.
2. **One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working.
3. **The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only.
4. **A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send.
5. **A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing.
6. **Only the owner adds access.** A device credential makes a pairing. A runner credential cannot. The first pairing comes from the command line of the host.
7. **The network gate stays.** Sign-in is a second wall inside it, not a reason to open the hub to the internet.

## 5. Design

### 5.1 The parts

```text
 phone (installed web app) ─┐  cookie or bearer
 browser ───────────────────┼──────────────▶ reverse proxy ─▶ hub ── Postgres: devices,
 Mac app (main process) ────┘  bearer             (network gate)       runners, pairings
                                                     ▲
 Mac runner ─────────── line, runner bearer ─────────┘
 host CLI ── writes a pairing to Postgres, or calls HTTP with the runs token
```

Two walls protect the hub. The network gate of today is the outer wall. The credential of this spec is the inner wall, on each request.

### 5.2 The credential

An opaque random secret for each device, stored as a digest. Section 6.1.1 gives the decision and its reasons.

- A credential is 32 random bytes in base64url, after a prefix that names its kind: `agd_` for a device, `agr_` for a runner. The prefix lets a secret scanner find a leaked one, and lets the hub refuse a credential of the wrong kind by name. The prefix keeps "ag" until the final name (decision 0014, item 7). A rename keeps the old prefixes valid.
- The hub stores the SHA-256 digest of the credential, its id (a UUID), its kind, its name, its client, the time it was made, the time of its last use and the address of its last use. The id is public. The secret is shown one time, in the answer of the redeem.
- The hub checks a credential by its digest, with one indexed read. A fast hash is enough because the secret has 256 bits.
- A credential that has not been used for 30 days stops working. The hub shows it in the access list as "Expired", and the owner removes it or pairs again. T3 Code uses the same 30 days (section 2.5).
- The hub writes the last use at most one time a minute for each credential, so a stream of reads makes no stream of writes.

### 5.3 The pairing

A one-time link with a QR code and a typed code. Section 6.1.2 gives the decision and its reasons.

1. The owner makes a pairing on a signed-in device: "Pair a device" or "Pair a machine". The device sends `POST /v1/pairings` with `{ kind: "device" | "runner" }`.
2. The hub makes a pairing code: 12 characters of Crockford base32 (60 bits), shown in groups of four: `K7M2-9QXA-P4TB`. A typed code ignores case, dashes and spaces, and reads `O` as `0` and `I` and `L` as `1`.
3. The answer holds the code, the link `https://<hub>/pair#K7M29QXAP4TB` and the time it ends. The device shows the link as a QR code, the code in large type, a Copy button and the time left ("9m left").
4. A pairing lasts 10 minutes, and it works one time. T3 Code uses 10 minutes for its approval code (section 2.5).
5. The new device or runner sends `POST /v1/pair/redeem` with the code and what it is (section 5.4 to 5.7). The hub checks the digest, the time and the kind, marks the pairing used and makes the credential, in one transaction.
6. The hub refuses a redeem after 10 failed redeems in the last minute, for the whole hub, with 429. With 60 bits, 10 minutes and 10 tries a minute, a guess has a chance of 100 in 2^60.
7. A pairing that a redeem used, or that ended, shows on the device that made it as "Paired: Safari on iPhone" or "This code ended". The device that made it reads `GET /v1/pairings/:id`.

Why the code sits in the fragment: the browser does not send a fragment to the server. So the code does not land in the log of the reverse proxy, in a `Referer` header or in a history sync of the server. The page reads it and sends it in the body of a `POST`. A `GET` that redeems would also let a link preview bot use the code before the owner opens it.

### 5.4 The first pairing, and a lost hub

No device is signed in at the first start. So the command line of the host makes the first pairing:

```sh
tiller pair            # a pairing for a device
tiller pair --runner   # a pairing for a runner
```

The command writes the pairing to Postgres through `platform/db/`, as the other commands of the host do. It prints the link, the code and a QR code in the terminal. It needs no HTTP call and no credential: a person who can run it on the host can read the database already.

The same command is the way back when the owner has removed each device or lost them. `tiller devices list` and `tiller devices remove <id>` give the access list on the host too.

### 5.5 A browser

- A page of the hub with no valid cookie shows the sign-in page: the name of the hub (`GET /v1/info`), a field "Pairing code" and the button "Sign in". When the URL holds a code in its fragment, the page fills the field and sends it at once.
- The redeem body: `{ code, kind: "device", client: "browser", name }`. The name is the browser and the system from the user agent, such as "Safari on iPhone". The owner can rename it in the access list.
- The hub answers with `Set-Cookie: __Host-tiller_session=<credential>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000` (400 days, the cap of Chromium). The hub, not the cookie, decides when the credential ends (section 5.2).
  - `HttpOnly`: a script of the page cannot read it. So a script that agent HTML injects cannot take it.
  - `SameSite=Strict`: a request from another site carries no cookie. The `Origin` check of today stays on each request that changes state.
  - `__Host-`: the cookie must be `Secure`, with `Path=/` and no `Domain`. So no other host of the domain can set it.
- A page load and its preloads carry the cookie, because they are same-origin. The service names the preloads of `platform/http/page-reads.ts` only when the page request carries a valid cookie. So a page with no cookie starts no read that fails.
- Sign out: the browser sends `DELETE /v1/devices/current`. The hub removes the credential and clears the cookie.

### 5.6 The phone

**The installed web app now** (decision [0009](../../decisions/0009-the-phone-app.md)). The web app on the Home Screen has storage of its own, apart from Safari (section 2.4). A QR code that the camera opens goes to Safari. So:

- The owner opens the installed web app. It shows the sign-in page.
- The owner types the 12 characters of the code, which another device shows. Or the owner copies the link on a device that shares the clipboard (Universal Clipboard) and pastes it into the field. The field takes a full link too.
- The redeem and the cookie are those of a browser (section 5.5). The name is "Home Screen app on iPhone".

**The Expo app later** (decision 0009). The phone app spec owns it. This spec fixes only what it needs:

- The app scans the QR code with its own camera screen, or takes the typed code.
- The redeem body: `{ code, kind: "device", client: "phone-app", name }`. The answer holds the credential in the JSON body, as for the Mac app.
- The app keeps it with `expo-secure-store`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, so a backup that moves to a new phone does not carry it. The credential is 48 characters, far under the size limit of section 2.4.
- Each request carries `Authorization: Bearer <credential>`.

### 5.7 The Mac app and its runner

The main process keeps the credential and serves the hub on `app://app/hub/`. Section 6.1.3 gives the decision and its reasons.

**Pair a hub.** On a Mac with no hub, Settings → Hub shows "Pair a hub", with two fields: the URL of the hub and the pairing code. A pasted link fills both. The owner gets the link from another signed-in device or from `tiller pair` on the host.

1. The main process reads `GET /v1/info` of the URL. It checks that the kind is `hub`, and shows its name: "Pair with tiller-hub?"
2. It redeems the code with `{ code, kind: "device", client: "mac-app", name }`. The name is "tiller on <computer name>".
3. It keeps the credential, the URL and the id of the hub with `safeStorage`, in a file of the user data folder of the app. The renderer never gets the credential.
4. With the device credential, it makes a second pairing of the kind `runner` and gives its code and the hub URL to its own runner over the socket (section 5.8). So one step of the owner pairs both. The runner credential never passes through the app.

**The window reaches the hub through the main process.** The main process serves the hub on `app://app/hub/`, as it serves the runner on `app://app/runner/` (desktop shell spec section 5.3):

- The same checks hold: `initiatorOrigin` must be `app://app`, the `Sec-Fetch-Dest` list, `Content-Security-Policy: sandbox` and `nosniff` on each answer, and a close of the answer closes the request.
- The handler adds `Authorization: Bearer <credential>` and `Protocol-Version`, and sends the request over HTTPS to the hub with a Node `http.Agent` of its own.
- The window reads the hub at the base URL `app://app/hub`, with the same client code as for the runner.
- So the hub needs no CORS answer for the app, the page needs no hub origin in `connect-src`, and the credential never enters the renderer, where a script that a message injects could read it.
- The connection limit of Chromium is per host. A Node agent has no limit by default (section 2.4). So the shell does not need HTTP/2 on the hub for its streams. Not verified: that Chromium sends a request of a custom scheme handler outside its pool of 6. Issue work on the bridge measures it with 8 open streams.

This replaces two lines of the desktop shell spec section 5.4: the hub origin in the CORS answer, and the hub origin in `connect-src` and `img-src`. The images of the hub load from `app://app/hub/…`, which `img-src 'self'` covers. The owner took this pick on 2026-12-21. The desktop shell spec takes the change in its own docs change. This spec does not edit it.

**Where the credential lives.** `safeStorage` keeps its key in the Keychain, and other apps cannot read that key without a prompt (section 2.4). A file of mode `0600` is open to each process of the user. The hub credential reads every thread and every host run, so it gets the stronger store. Not verified: whether an ad-hoc signed app that updates gets a Keychain prompt at each update. The issue of the Mac app checks it on two builds in a row. If it prompts each time, the credential lives in a file of mode `0600` until the app has a Developer ID signature, and the spec records that.

### 5.8 A runner

**What the runner keeps.** The hub URL, the hub id, the runner credential and the time of the pairing. They live in a file `hub.json` in the data folder of the runner, mode `0600`, in the folder of mode `0700`. The socket of the runner has the same guard, and a process that can use the socket can already run code on the Mac. So a Keychain item adds no wall for the runner. It would add a prompt risk on each update of an ad-hoc signed runner binary (section 5.7, not verified).

**Paths on the socket of the runner.** The runner serves three new paths. Only the socket serves them, never the hub.

| Method and path | What it does |
|---|---|
| `GET /v1/hub` | The state of the pairing: `none`, `paired` with the hub URL, its id and name and whether the line is open, or `refused` with the code of the hub |
| `PUT /v1/hub` | `{ url, code }`. The runner reads `GET /v1/info` of the URL, redeems the code, writes `hub.json` and opens the line |
| `DELETE /v1/hub` | The runner closes the line, sends `DELETE /v1/runners/current` to the hub when it can, and deletes `hub.json` |

**The redeem of a runner:** `{ code, kind: "runner", runner: { id, name } }`. The `id` is the runner id of the runner spec. The hub binds the credential to that id. A second pairing of the same runner id replaces the credential of the first, so one runner never holds two.

**The line.** Whatever transport the hub copy spec picks, the runner sends `Authorization: Bearer <agr_…>` on the request that opens the line: an HTTP request, or the upgrade of a WebSocket. The `WebSocket` of Bun can set that header (section 2.4). The hub then checks:

1. The credential is of the kind runner and is valid.
2. The runner id of `hello` is the id bound to the credential. Else the hub closes the line with the code `runner_mismatch`.
3. Each frame of the line acts only for that runner. Protocol section 5.7 has the rule for entries already.

**The runner checks the hub too.** The line uses HTTPS with a certificate that the Mac trusts. `welcome` names the id of the hub. A runner that reads another id than the one in `hub.json` closes the line and reports `refused` with `hub_mismatch`. So a runner takes commands only from the hub that it paired with (decision 0007). A URL that now points to another server cannot feed it commands. Before each connect, the runner reads `GET /v1/info` of the URL, with no credential. When that names another id than `hub.json`, the runner sends nothing and reports `refused` with `hub_mismatch`. When the URL names no hub (no answer, a redirect, or a server that is not a hub), the runner sends nothing and tries again with the backoff. The credential still reaches another server in two cases. First, a server that copies the public hub id into `GET /v1/info` passes the read, as it passes the `welcome` check. Second, the URL changes hands (a DNS change, round-robin DNS or a stale load-balancer member) after the read: the upgrade carries the credential, before the runner reads `welcome`, and so does the probe after a failed upgrade. In the second case, the `welcome` check or the 401 check stops the line, or the next read sends nothing. A refusal drops the credential from `hub.json`, so the runner sends it there no more. The owner removes the runner on the hub, which ends the credential.

**The loopback exception.** A hub URL may use `http` when its host is `127.0.0.1` (any address of 127.0.0.0/8) or `[::1]`, so the quickstart on one computer can pair. A hub URL never holds a user name or a password, as in `http://user:pass@host`. Traffic to a loopback host never leaves the computer. `localhost` does not count for a hub URL: it can name both `127.0.0.1` and `[::1]`, and a client may try `[::1]` first. While the hub runs on `127.0.0.1:P`, a second process can listen on `[::1]:P` and get the bearer of each request to `http://localhost:P`, with no stop of the hub. `PUBLIC_ORIGIN` may still use `localhost`: a browser sends its sign-in cookie to each port of the host anyway (see below), so `localhost` opens no new gap there. The rest of this section holds, with one gap: no certificate binds the URL to the hub. If the hub stops and another local process takes its port, that process gets the `agr_…` bearer of the runner on the next try, and it can send the hub id of `hub.json` in `welcome`. So the exception trusts every process of the computer, and it is for development only. A browser on loopback `http` also sends the sign-in cookie to every port of that host, as a cookie does not name a port. Chromium keeps the `Secure` `__Host-` cookie on loopback `http`. Safari drops it, so a Safari sign-in needs `https`.

**A refused line.** A 401 on the line means the owner removed the runner, or its credential expired. The runner stops the tries, reports `refused` in `GET /v1/hub`, and keeps its threads. The app shows "The hub removed this Mac. Pair again." with the button "Pair again". A server with another id answers 401 too, as it does not know the credential. So after a 401 the runner reads `GET /v1/info` of the URL, with no credential. When that names another id than `hub.json`, the runner reports `hub_mismatch` in place of `signin_required`. When the URL cannot be reached, or names the same id, it reports `signin_required`. A dishonest server can name any id. So each `/v1/info` read can only refuse the line, delay the connect, or pick the message. It never makes the runner trust a server more.

### 5.9 What each request carries

| Line | Who | Proof | Where it lives |
|---|---|---|---|
| App to runner | The Mac app | None. The file mode of the socket (runner spec) | - |
| App to hub | A browser, the installed web app | The cookie `__Host-tiller_session`. The `Origin` check on a request that changes state | The cookie store of the browser |
| App to hub | The Mac app | `Authorization: Bearer agd_…`, added by the main process | `safeStorage` (section 5.7) |
| App to hub | The Expo app, later | `Authorization: Bearer agd_…` | `expo-secure-store` |
| Runner to hub | A runner | `Authorization: Bearer agr_…` on the request that opens the line | `hub.json`, mode `0600` |
| A tool to the hub | `tiller runs`, the status app | `RUNS_API_TOKEN`, `TICKETS_API_TOKEN`, as today, on their routes only | The env file and a token file, as today |
| GitHub to the hub | The relay | The webhook signature, as today | - |

A stream (SSE) carries the same proof as a request: the cookie, or the bearer header that the main process adds. No credential and no ticket goes in a URL (rule 4). The Expo app reads streams with `fetch`, which can set the header (decision 0009, consequences).

**The public paths.** These answer with no credential:

- The files of the web build and the sign-in page. They hold no data.
- `GET /v1/info`. It gives the kind, the id, the name and the versions, which the pairing page and the runner need before they hold a credential.
- `POST /v1/pair/redeem`, with its limit of section 5.3.
- The webhook routes, which check their own signature (`exemptOrigin` today).
- The health check that the host uses, if one exists.

**The order of the checks** in `checkRequest`:

1. The peer rule of today, unchanged (`TRUSTED_PEERS`).
2. The `Host` check, unchanged.
3. The proof: a public path, a token of today on a route that takes it, a device credential, or a runner credential as a bearer on a path that takes it (section 5.10). Else 401 with `signin_required`. A credential of the wrong kind gets 403 with `credential_kind`.
4. The `Origin` check on a request that changes state and carries a cookie. A request with a bearer skips it, as a token request does today: a page of another site cannot set that header.
5. The size cap and the JSON check, unchanged.

The hub checks the proof on each peer, loopback too. The reverse proxy connects from its own address, often loopback, and each browser comes through it. So a peer address cannot tell the owner from anyone who reaches the proxy.

### 5.10 The access list

**On the hub.** Two new tables in Postgres, through Drizzle in `platform/db/`:

- `access_credentials`: `id`, `kind` (`device` or `runner`), `digest` (unique), `name`, `client` (`browser`, `mac-app`, `phone-app`, `runner`), `runner_id` (for a runner, unique), `created_at`, `created_by` (the id of the device that made the pairing, or null for the host command line), `last_used_at`, `last_address`.
- `access_pairings`: `id`, `kind`, `digest` (unique), `created_by`, `created_at`, `expires_at`, `used_at`, `used_by` (the credential it made).
- `push_subscriptions` gets `device_id`, so the removal of a device ends its push.

**The paths of the hub.** Each needs a device credential.

| Method and path | What it does |
|---|---|
| `POST /v1/pairings` | Makes a pairing. Answers the code, the link and the end time |
| `GET /v1/pairings/:id` | The state of a pairing: open, used (by which device), or ended |
| `DELETE /v1/pairings/:id` | Ends an open pairing |
| `GET /v1/devices` | The devices: id, name, client, made, last use, last address, expired, and `current` for the device that asks |
| `PATCH /v1/devices/:id` | `{ name }` |
| `DELETE /v1/devices/:id` | Removes a device. `current` names the device that asks: that is sign out |
| `GET /v1/runners/access` | The paired runners: runner id, name, paired, last use, last address, line open |
| `DELETE /v1/runners/:id/access` | Removes a runner |
| `DELETE /v1/runners/current` | A runner removes itself, with its own credential. A runner credential reaches this path, the line, the two file paths of the hub copy spec (`/v1/runner/files/:sha256`) and the automation paths (`/v1/automations`, [automations spec](../automations/spec.md) section 5.14), and no other. The automation paths take a device credential too |

The schemas of these paths join `chat/protocol` as an addition (protocol rule 7), in a file of their own, `chat/protocol/access.ts`. So each app uses one client code.

**A removal.** The hub deletes the row in one transaction with the push rows of that device. It then closes each open stream and the line that the credential opened. The hub keeps a map from credential id to open connections for that. A test proves the close within 1s. A removed runner can open no line. What happens to the copy of its threads and to its waiting commands is the hub copy spec (section 10).

**The owner may remove each device, the current one and the last one too.** The confirm of the last device says: "You will need the command line of the host to pair again."

**On each new pairing**, the hub sends a push to each other device that has push: "A new device paired: Safari on iPhone." The access list shows it at the top. T3 Code offers a stricter mode, "Require approval for new devices" (section 2.5). This spec does not add it (section 7).

### 5.11 The screens

The desktop shell spec owns the Settings screens and the Machines screen. This spec adds what they show.

**Settings → Devices** (a new group, shown when a hub is paired, in the shell and in the browser build):

| Part | What it shows |
|---|---|
| A row for each device | The name, the client icon (a laptop, a browser, a phone), "This device" on the current one, "Last used 2d ago" or "Now", the last address. "Expired" in grey on an expired one |
| The row menu | Rename, Remove |
| "Pair a device" | Opens the pairing sheet |
| The pairing sheet | The QR code, the code in groups of four, Copy link, "9m left", then "Paired: Safari on iPhone" when a redeem used it. A line: "Open the link on the new device, or type the code in its sign-in page." |

**Machines** (desktop shell spec section 5.13): "Pair a machine" shows, and opens the same sheet for a runner. Each runner card gets a menu with "Remove from the hub". The list of runners and the numbers of a Mac stay with the hub copy spec.

**Settings → Hub** (the shell): with no hub, "Pair a hub" (section 5.7). With a hub: its name and URL, the state of the device and of the runner ("This Mac is paired. The runner line is open."), and "Leave the hub", which signs out the device and sends `DELETE /v1/hub` to the runner.

**When the hub refuses the device**, each screen that reads the hub shows one line in place of its data: "This device was removed from the hub. Pair again." The source list marks the hub source as `refused`, and the shell keeps the runner threads.

### 5.12 The errors

New codes for the list of protocol section 5.11. The list only grows.

| Code | Status | When |
|---|---|---|
| `signin_required` | 401 | The request carries no valid credential, or an expired one |
| `credential_kind` | 403 | A runner credential on a device path, or the reverse. A runner credential in the session cookie of a request with no bearer, on any path that is not public: a runner sends it only as a bearer. |
| `pairing_invalid` | 400 | The code is not a code of an open pairing of that kind. One code for a wrong, used and ended code, so an answer tells nothing |
| `pairing_limit` | 429 | Too many failed redeems in the last minute |
| `runner_mismatch` | 403 | The runner id of `hello` is not the id of the credential |

`hub_mismatch` is a state of the runner, not an answer of the hub.

### 5.13 What stays from the host of today

| Part | After this spec |
|---|---|
| The private network and the reverse proxy | Stay. `docs/host.md` keeps "Never expose the port … to the internet" |
| `LISTEN_HOST` at `127.0.0.1` | Stays |
| `TRUSTED_PEERS` | Stays, as the outer wall |
| The `Host` and `Origin` checks | Stay. The `Origin` check covers each cookie request that changes state |
| `RUNS_API_TOKEN` and `TICKETS_API_TOKEN` | Stay, on their routes only. They are tools, not devices |
| The host command line over HTTP | Loopback no longer proves the owner. `tiller runs`, `tiller tickets` and `tiller reminders` on the host send `RUNS_API_TOKEN` (or the ticket token), which they read from the env file of the host. `docs/host.md` then says that the runs token is required for the command line |
| "Access to the console" in `docs/host.md` | Rewritten: the console has a sign-in, and the first pairing is `tiller pair` on the host |

The deploy of this change locks the browser out until it pairs. The owner runs `tiller pair` on the host right after the deploy. The release notes say so.

## 6. Decisions

### 6.1 Decided by the owner

Each one is costly to undo. The owner took the recommended option of each on 2026-12-21.

**6.1.1 What a device and a runner hold.** Each paired device and runner keeps it for months, and the hub stores its form. Decided: an opaque random secret for each device, stored as a digest.

| Option | Who does this | The data |
|---|---|---|
| **An opaque random secret, one for each device, stored as a digest on the hub.** A cookie in a browser, a bearer header elsewhere (decided) | T3 Code (sessions in a store, as a cookie or a bearer). OpenCode (a session cookie, or a session token used as the password). Happy ends in a bearer token too | A removal is one deleted row, and it holds at the next request. 256 bits make a guess hopeless. A leak of a log line with the header leaks the secret. That is why rule 4 keeps it out of URLs |
| A signed token (a JWT) that lasts minutes, plus a refresh secret | No product of section 2.5 names one | The hub must still store the refresh secret to remove a device. So it adds a signing key and a refresh flow, and still needs the table |
| A key pair on each device. The hub stores the public key, and each request or each session start is signed | Happy (its sign-in). T3 Code offers DPoP as an option next to the bearer | A leaked header is useless without the key. A browser can keep a key that it cannot export (WebCrypto), but each client must sign. The Expo app and the runner need their own signing code |

**6.1.2 How a pairing starts.** Each device and runner of the owner goes through it, and each client builds its screen. Decided: a one-time link with a QR code and a typed code.

| Option | Who does this | The data |
|---|---|---|
| **A one-time link with a QR code and a typed code, made on a signed-in device or on the host command line** (decided) | T3 Code (a pairing link or QR). OpenCode (a single-use code in a link). Claude Code Remote Control and the Codex app (a QR, with an account) | 4 of the 7 products of section 2.5. The typed code is needed: the installed web app on iOS does not share storage with Safari, so a scanned QR does not sign it in |
| The new device asks and shows a code. A signed-in device approves it | Happy (a terminal auth request that a phone approves). T3 Code (T3 Connect, "Add a machine without signing in on it") | It needs no code typed on a phone, and it fits a runner with no screen. But each pending request needs a list on the hub that anyone behind the network gate can add to, and the owner must compare two codes to be safe |
| A passkey on the hub (WebAuthn) | No product of section 2.5 | No account and phishing-proof. But a passkey binds to the origin of the hub. The window of the shell is `app://app`, and a runner has no screen, so both still need another way. Two ways to keep |

**6.1.3 How the Mac app holds its credential and reaches the hub.** A security boundary of the shell. Decided: the main process keeps the credential and serves the hub on `app://app/hub/`.

| Option | Who does this | The data |
|---|---|---|
| **The main process keeps the credential in `safeStorage` and serves the hub on `app://app/hub/`, as it serves the runner** (decided) | No product of section 2.5 documents how its desktop window calls its server. The runner bridge of the desktop shell spec section 5.3 is the same design | The credential never enters the renderer. No CORS on the hub and no hub origin in the page policy. A Node agent has no limit of 6 connections, so HTTP/2 on the hub is not needed for the shell (not verified for a custom scheme). The cost: one more proxy path in the main process |
| The window calls the hub directly. The preload gives it the credential, and the hub answers CORS for `app://app` | The desktop shell spec section 5.4 drafted this, before this spec | One code path with the browser. But the credential sits in the memory of the renderer, where a script that a rendered message injects could take it. The hub must serve HTTP/2, or 6 streams use every connection |
| The window calls the hub directly with a cookie | OpenCode gives a browser a cookie | `app://app` is another site than the hub, so the cookie needs `SameSite=None` and a CORS answer with credentials. Each browser that blocks cookies of another site breaks it |

**6.1.4 Which routes need the sign-in.** It changes how the console and each tool of today work. Decided: each route of the hub needs the sign-in.

| Option | Who does this | The data |
|---|---|---|
| **Each route of the hub, the console of today too. The network gate stays outside** (decided) | T3 Code and OpenCode protect their whole server | One rule, and no route that a person can forget. The console starts runs that cost money and answers approvals, which is as strong as a thread command. The cost: the host command line must send the runs token, and the browser pairs once after the deploy |
| Only the thread paths (`/v1/…`) and the runner line. The console (`/api/…`) stays behind the network gate alone | Vibe Kanban keeps a server with no login, behind allowlists | Less change now. But a page that reads both would hold two rules. And a person on the network can still approve a tool call on the host with no sign-in |
| No sign-in. The network gate alone | Vibe Kanban | Decision 0007 rules it out: a person who reaches the hub could run code on each paired Mac |

### 6.2 Taken in this spec

Each one is easy to change later. The reason is next to it.

1. **A credential ends after 30 days with no use** (section 5.2). T3 Code does the same. A number in the code.
2. **A pairing lasts 10 minutes and works one time** (section 5.3). T3 Code uses 10 minutes for its code. OpenCode says "short-lived, single-use".
3. **A pairing code of 12 Crockford base32 characters, 60 bits, and a limit of 10 failed redeems a minute** (section 5.3). Short enough to type on a phone. The limit makes a guess hopeless in 10 minutes.
4. **The code goes in the fragment of the link, and the redeem is a `POST`** (section 5.3). So no log holds it and no link preview uses it.
5. **The cookie is `__Host-`, `Secure`, `HttpOnly`, `SameSite=Strict`** (section 5.5). The page shell is public, so a link from another site still opens the app, and each API read after it is same-site.
6. **A runner keeps its credential in a file of mode `0600`** (section 5.8). The socket has the same guard. No Keychain prompt risk.
7. **The Mac app pairs its own runner with a second pairing of the kind runner** (section 5.7). One step for the owner. The runner credential never passes through the app.
8. **Two kinds of credential, a device with every power and a runner with the line only.** No scopes on a device. T3 Code has scopes, for linked machines and agents. This product has one owner, and a scope column can be added later with "all" as its default.
9. **A push to the other devices at each new pairing** (section 5.10). It uses the push of today.
10. **The host command line sends the runs token on the host** (section 5.13). It needs no new kind of credential.
11. **The runner checks the id of the hub in `welcome`** (section 5.8). Decision 0007 asks that a runner takes work only from the hub that it paired with.
12. **The device name comes from the client, and the owner can rename it** (section 5.5). T3 Code names a machine by its machine name, and offers a rename.
13. **The limit of failed redeems is one counter for the whole hub, not one for each address** (section 5.3). The cost: a person who reaches the hub and keeps sending wrong codes blocks every pairing, the owner's too, for as long as they send. The network gate is the only defence against that person. A count for each address cannot replace the hub count, because each browser comes through the reverse proxy, which connects from its own address, often loopback (section 5.9). So each request has the same address. The counter lives in the memory of the service, so a restart of the service clears it. Each redeem takes its place in the count before it reads the database, so redeems sent at one time cannot pass the limit together. The door of the runner ([tiller with no server](../no-server/spec.md), section 5.1) differs: an open code passes at the limit too, so wrong codes of a stranger block no pairing there. The 60 bits, the 10 minutes and the one use of a code are the defence.

## 7. Questions

No product data or measure exists for these. Each has a recommendation.

1. **"Require approval for new devices", as T3 Code offers.** A pairing already needs a signed-in device. Recommendation: not in the first build. The push of each new pairing tells the owner at once.
2. **The Keychain prompt of an ad-hoc signed app** (section 5.7). Not verified. Recommendation: the issue of the Mac app measures it on two builds in a row, and falls back to a file of mode `0600` if each update prompts.
3. **The connection limit of Chromium on a custom scheme** (section 5.7). Not verified. Recommendation: the issue of the bridge opens 8 streams through `app://app/hub/` and records whether the 7th and the 8th wait.
4. **A local socket for the host command line**, as the runner has, in place of the runs token on the host. Recommendation: no. The runs token works today, and a second listener is a second thing to guard.
5. **A runner with no Mac app**, such as a runner on another machine. Recommendation: a command of the runner, `pair <link>`, that calls the same redeem. Not in the first build, because each runner of the first build runs beside the Mac app.

## 8. Waves

The 13 issue files are in `issues/`, one pull request each. A wave starts when the issues it depends on have merged. No time is given: no measured base exists for one.

| Wave | Parts |
|---|---|
| 1 | The tables and the credential code in `platform/db/` and `platform/access/`. `tiller pair` and `tiller devices`. The schemas in `chat/protocol/access.ts` |
| 2 | The proof in `checkRequest`, the public paths, the cookie, the sign-in page, the preload rule of `page-reads.ts`, the runs token in the host command line, `docs/host.md` |
| 3 | The access paths, Settings → Devices and the pairing sheet in the web UI, the close of open streams on a removal, the push of a new pairing |
| 4 | The Mac app: "Pair a hub", `safeStorage`, the `app://app/hub/` bridge. The runner: `hub.json` and the three socket paths |
| Later | The check of the line, with the hub copy build, which owns the line |

## 9. Done when

1. A request with no credential gets 401 `signin_required` on each route of the hub but the public paths of section 5.9, from loopback too. A test walks the route table and checks each route.
2. `tiller pair` prints a link. The browser opens it, gets the cookie, and the console works. The same link fails a second time with `pairing_invalid`.
3. A typed code signs in a page with no fragment, in a WebKit browser test, as the installed web app does.
   The typed-code test runs in Chromium. WebKit is not in CI.
4. The Mac app pairs a hub from one pasted link, and its runner shows `paired` in `GET /v1/hub`. The renderer holds no credential: a test reads each storage of the window and finds none.
5. A removal of a device closes its open stream within 1s, and its next request gets 401. A removal of a runner closes its line, and its next connect gets 401.
6. A runner credential gets 403 `credential_kind` on `GET /v1/threads`.
7. A runner that reads another hub id in `welcome` closes the line and reports `hub_mismatch`.
8. `tiller runs` on the host works with the runs token, and fails with 401 without it.
9. `bun preflight` passes, and `bun run test:desktop` passes.

## 10. Out of scope

- **The transport of the line between the runner and the hub**, its frames after `hello`, its time-outs and its reconnect: the hub copy spec, with protocol question 7.1. This spec fixes only the proof on the request that opens the line, the check of the runner id and the check of the hub id.
- **The hub copy**: the copy in Postgres, the mailbox, the list of runners with their numbers on the Machines screen, and what happens to the copy and to the waiting commands of a removed runner: the hub copy spec.
- **The device of a message.** The hub knows which device sent each command, by its credential. The hub copy spec decides whether the mailbox keeps that id, so the delivery line "From your phone" of the thread screens spec can show it.
- **The phone app (Expo)**: its screens, its camera screen and its store. Section 5.6 fixes only its redeem and its storage.
- **The host runner** under the rule of one writer: a spec of its own (decision 0014, item 4). It runs on the hub machine and can get its credential from the host command line.
- **A hosted account, a hosted relay and a sign-in from outside the private network**: decision 0013, item 6.
- **Scopes on a device**, guest links and links between two hubs.
- **The final name** and the prefix of the credentials after it (decision 0014, item 7).
- **A change to the desktop shell spec.** Section 5.7 names the one change it needs, now that the owner picked option 6.1.3.
