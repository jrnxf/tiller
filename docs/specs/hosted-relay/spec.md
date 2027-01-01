# Spec: the hosted relay

Status: accepted by the owner on 2026-12-31, for alerts only. The connection part is dropped for now.
Date: 2026-12-31.

This spec changes item 6 of decision [0013](../../decisions/0013-product-scope.md) ("no hosted relay"). The record is decision [0028](../../decisions/0028-a-hosted-relay-is-a-choice.md).

## The two-minute page

**The goal.** A person with the app from the App Store gets alerts, the Live Activity and the widget with no Apple key of their own.

**How it works.**

```
1. Alerts    runner on the Mac ──▶ relay ──(the Apple key of the app)──▶ Apple ──▶ iPhone
2. Threads   runner on the Mac ◀──── Tailscale, a LAN or an own front ────▶ iPhone
```

- The relay is a Cloudflare Worker with one Durable Object for each machine. It needs no account.
- It holds the one Apple push key of the App Store app. That key cannot go to users: a person who has it can send alerts to each phone with the app.
- The text of an alert is encrypted for the phone. The relay sees addresses, times, sizes and the counts of the Live Activity.
- It is off until the person turns it on. A person who builds the app keeps an own key.
- With the relay down, no alert comes, and threads open as before.

**What was dropped.** The first plan had a second part: the relay also carries the threads, so that a person needs only a QR code. The owner chose the simpler plan on 2026-12-31. The reasons:

| | Relay for all | Alerts only (chosen) |
| --- | --- | --- |
| Setup for a person | Scan a QR code | Tailscale on both devices, one switch, scan a QR code |
| The relay is down | No alerts, no threads away from home | No alerts |
| The terms of Cloudflare | They forbid "a virtual private network or other similar proxy services", and it is not clear if this counts (section 11) | No question |
| The data of people | All threads pass through the account of the publisher, encrypted | Only alerts pass, encrypted |

The connection part can come back when people ask for it. Its design stays here as a record: sections 4, 5.2 to 5.7 and 6, and the tasks 3, 5, 6 and 7. The alerts part does not depend on it.

**The price of alerts only, for the publisher**, a month, above the 5 USD of the paid plan. It is calculated from the prices of 2.3 and the measured cost of one push (6.5): one Worker request, one object request, 1.2ms of CPU and 0.02 rows written. One million pushes cost about 0.52 USD. The use is assumed: 120 pushes a day for each person, or 600 on a heavy day.

| People | Normal | Heavy |
| --- | --- | --- |
| 1,000 | under 1 USD | about 5 USD |
| 10,000 | about 13 USD | about 81 USD |
| 100,000 | about 167 USD | about 849 USD |

This holds because most pushes write no row to storage. One row for each push would add up to 1,750 USD in the last line. Alerts are free, with a daily limit for each machine. Look at a payment near 1,000 people.

## 1. Objective

Today a person needs an HTTPS front to reach the runner from a phone. Tailscale is the one that the app explains, and one press sets it up (PR 1304). That still asks for a Tailscale account and the Tailscale app on each device. And each person needs an own Apple push key (99 USD a year) for alerts in the native app (decision [0027](../../decisions/0027-the-phone-gets-a-native-app.md)). The phone app spec names this as open for a public release (section 8 there).

The goal: one QR code, no account, no other product.

**Done when:**

- An alert arrives with no Apple account of the person.
- A copy of everything that the relay holds shows no thread text, no command, no file and no credential.
- With the relay off or down, a route over Tailscale works as before.

## 2. Facts

### 2.1 This repository

| Fact | Source |
| --- | --- |
| The door listens on loopback only. It checks the Host, the path list, the origin and the credential, in this order | `runner/server/door.ts` |
| A client that is no browser sends a bearer credential and no origin | `runner/server/door.ts` |
| The door forwards five named headers to the handler, and never the credential | `PASSED_HEADERS` in `runner/server/door.ts` |
| A stream ends after 10m and the app opens it again from its cursor. A device holds at most 32 streams | `runner/server/door-stream.ts` |
| A stream sends a keepalive each 15s | `shared/page/stream` |
| A file has at most 50 MiB | `fileLimits` in `chat/protocol/files.ts` |
| A pairing code has 60 bits and works one time, for 10m. 10 failed tries a minute stop all tries | `shared/access/pairing.ts` |
| A credential is 32 random bytes. The store holds its SHA-256 digest only | `shared/access/credential.ts` |
| The runner sends each push to Apple itself, with the key of the owner. The alert text is in an AES-256-GCM box | PR 1270, `shared/notify/apple-push.ts` |
| The answer to an alert goes out from Swift, because the JavaScript part may not run with the app closed | phone app spec 5.5 |
| The JavaScript engine of the app (Hermes) has no `crypto` | the proof of the phone app |

### 2.2 What other products do

Read on 2026-12-31. A reaction count shows people who clicked. It is not a share of users.

| Product | Account | The path of the data | Can the middle read it | What fails for its users |
| --- | --- | --- | --- | --- |
| T3 Code, T3 Connect | Yes (a sign-in service). 3 machines free, 10 or 100 paid | A tunnel of Cloudflare for each machine (`cloudflared`). A relay Worker with a database gives access and sends pushes | TLS of such a tunnel ends at Cloudflare (how the tunnel product works, not checked in the code of T3). For alerts the machine "shares titles, models and status with the relay" | Relay timeouts when its database was slow: issues 67186 (23 reactions), 50657 (21), 16810. A relay outage also stopped LAN and Tailscale routes, because their tokens came from the relay: 67336 (18). Outgoing port 7844 is blocked on some networks. A new address needs up to 35m of DNS |
| Happy | No sign-in. The app makes a secret key | A server relays and stores each message as an encrypted blob | No, by design. But the key of a new terminal comes through the server with no check: issue 1503 | Outages of the one server: issue 1866 (8h, "our DB grew to 2.5 TB"), and 319, 323, 334 in January 2026. "Self-hosting is thoroughly broken": 246 (11 reactions). "Could Tailscale replace relay server?": 24 |
| Tailscale | Yes, with a sign-in provider, and its app on each device | Direct, or through a relay (DERP) | No: "it's impossible for a DERP server to decrypt your traffic" | Not a relay problem: the setup. HTTPS needs MagicDNS and certificates turned on. Funnel takes ports 443, 8443 and 10000 only, with a bandwidth limit that the person cannot set |
| Home Assistant Cloud | Yes | The home instance connects out to a proxy. The proxy routes by the name in the TLS handshake | No: TLS ends in the home, with a Let's Encrypt certificate | Not researched |

Sources: T3 Code at commit `a594e16d` ([internals](https://github.com/pingdotgg/t3code/blob/a594e16db91fe8ba2f58bde59044c42d009e3546/docs/internals/06_t3-connect.md), [troubleshooting](https://github.com/pingdotgg/t3code/blob/a594e16db91fe8ba2f58bde59044c42d009e3546/docs/user/t3-connect-troubleshooting.md), [remote access](https://github.com/pingdotgg/t3code/blob/a594e16db91fe8ba2f58bde59044c42d009e3546/docs/user/remote-access.md)) and its issues. Happy at commit `95790303` ([encryption](https://github.com/slopus/happy/blob/95790303de063fdc77868914b0ed2f29f911c15c/docs/encryption.md)) and its issues. Tailscale: [DERP servers](https://tailscale.com/docs/reference/derp-servers), [Funnel](https://tailscale.com/docs/features/tailscale-funnel), [quickstart](https://tailscale.com/docs/how-to/quickstart). Home Assistant: [Remote access, deep dive](https://support.nabucasa.com/hc/en-us/articles/25619268678557-Remote-UI-Deep-dive).

Four lessons:

1. **The database is what fails.** Both relays that store data had outages from it. This relay stores a few rows for each machine and no message.
2. **A direct route must not need the relay.** Pairing and credentials stay in the runner.
3. **A key must not come through the relay.** The QR code carries it, from the screen of the Mac to the camera.
4. **The design of Home Assistant fits a browser best** (a real HTTPS name for each machine). A Worker cannot do it: it takes no raw TCP. Section 5.7 says what follows.

### 2.3 Cloudflare

Read on 2026-12-31 from the [Durable Objects price page](https://developers.cloudflare.com/durable-objects/platform/pricing/) (changed 2026-12-30), the [Workers price page](https://developers.cloudflare.com/workers/platform/pricing/), the [limits](https://developers.cloudflare.com/durable-objects/platform/limits/) and the [WebSocket page](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).

| Fact | Number |
| --- | --- |
| Workers Paid | 5 USD a month. 10 million requests, then 0.30 USD a million. 30 million CPU ms, then 0.02 USD a million |
| Durable Object requests | 1 million a month, then 0.15 USD a million |
| A WebSocket message that comes in | 20 count as 1 request. A message that goes out is free. A protocol ping is free |
| Durable Object duration | 400,000 GB-s a month, then 12.50 USD a million GB-s. Each object counts as 128 MB |
| Duration of an idle object that can hibernate | None, "even before the runtime has hibernated them" |
| Data transfer | No charge |
| Free plan | 100,000 Worker requests and 100,000 object requests a day. Past a limit, "further operations ... may fail" |
| One WebSocket message | At most 32 MiB |
| One object | A soft limit of 1,000 requests a second |
| The state of a socket across hibernation | An attachment of at most 16,384 bytes |
| The rate limit binding | A period of 10s or 60s, counted for each Cloudflare place, not exact |

With the hibernation API the object leaves memory when no event comes, and the sockets stay open. A local `wrangler dev` never removes the object, so the wake is not measured here.

### 2.4 Apple push through a relay

| Fact | Source |
| --- | --- |
| A push key belongs to the developer team of the app. So the App Store app has one key, and a person cannot use an own key with it | [Apple](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) |
| A provider token is new at most each 20m and at least each 60m | Apple, same page |
| The relay Worker of T3 Code sends to `api.push.apple.com` with `fetch` | `infra/relay/src/agentActivity/ApnsClient.ts` at `a594e16d` |
| It signs the token with a fixed time and a deterministic signature, so each copy of the Worker makes the same token and no store is needed | `infra/relay/src/agentActivity/apnsJwt.ts` |
| Not verified here: a send from a Worker to Apple | Needs a deploy and a key |

### 2.5 The construction and its libraries

The construction is HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)), PSK mode (5.1.2), with X25519, HKDF-SHA256 and AES-256-GCM. Each end exports one key for each direction, as section 9.8 of the RFC describes.

| Fact | Source |
| --- | --- |
| CryptoKit has HPKE with a PSK and an export | Run on 2026-12-31 with macOS 26.6.2 (section 6.3). Apple names iOS 17 as the first version. Not run on a phone |
| `@hpke/core` is version 1.11.0 of 2026-12-30, with 1,968,380 downloads in the last week | npm, read on 2026-12-31 |
| CryptoKit and `@hpke/core` derive the same two keys, and CryptoKit opens a frame that Bun sealed | Section 6.3 |
| Bun 1.4.5 has AES-GCM in `node:crypto`, and no ChaCha20-Poly1305 | Run on 2026-12-31 |
| HPKE gives no forward secrecy when the key of the receiver leaks, and no replay protection | RFC 9180, 9.1 and 9.7 |
| A PSK must have 32 bytes of entropy | RFC 9180, 9.5 |

**Why not Noise.** The Noise IK pattern gives forward secrecy. Its JavaScript library has 127,381 downloads a week, and Swift has no first-party library. Forward secrecy protects old traffic after the key of the runner leaks. That key lies beside the thread store on the Mac, so who takes the key has the threads already. The answer to an alert runs in Swift, so the Swift side must use what Apple ships.

## 3. Rules

1. **The relay is a choice.** It is off until the person turns it on, and a page says what it sees before that.
2. **No route needs the relay but its own.** Pairing, credentials and the door work with the relay down.
3. **The relay stores no message.** It holds for each machine: one public key, at most 16 device tags, at most 16 push tokens, and counters.
4. **No key travels through the relay.** The QR code carries the public key of the runner.
5. **No own cipher.** HPKE and AES-256-GCM, from CryptoKit and `@hpke/core`. The frame format around them is own code, with a fixture that both sides test.
6. **The door stays the one gate.** The tunnel gives requests to the door. The path list, the credential and the command list decide as today.
7. **An approval never waits** (phone app rule 1). With no relay it fails, and the app says so.
8. **Each limit has a number**, and the relay answers a limit with a reason that the app shows.

## 4. The two parts

Only the alerts part is built.

| Part | What it does | Who needs it |
| --- | --- | --- |
| **Alerts through the relay** | The runner gives the encrypted alert to the relay. The relay signs it with the key of the app and sends it to Apple | Each person with the App Store app, also with Tailscale |
| **Connection through the relay** | The tunnel of this spec | A person with no Tailscale and no own front |

Each has its own switch in Settings. The owner's own key in Settings (PR 1270) stays for a person who builds the app.

## 5. Design

### 5.1 Parts

| Part | Where | What |
| --- | --- | --- |
| The relay | `relay/`, a new workspace | A Worker, a Durable Object class `Machine`, and the Apple sender |
| The tunnel | `shared/relay/` | The key exchange, the frames and the multiplexer, in TypeScript. Pure code |
| The runner end | `runner/relay/` | One outgoing socket, the tunnel, and a call into the door |
| The phone end | `phone/`, a Swift module | The socket, CryptoKit, and a `fetch` for the JavaScript part |

### 5.2 Pairing and the QR code

The code is a link of the app, not a web page: `tiller://relay#v=1&m=<machine>&k=<public key>&s=<secret>`.

| Field | Bytes | What |
| --- | --- | --- |
| `m` | 16, random | The address of the machine at the relay |
| `k` | 32 | The X25519 public key of the runner |
| `s` | 32, random | The pairing secret: one time, 10m |

1. The owner turns the relay on. The runner makes `m`, its key pair and a signing key for the relay, and connects.
2. The app scans the code and connects to the relay with a tag made from `s`.
3. The key exchange uses `s` as the PSK. Inside the tunnel, the app redeems `s` at the door as it redeems a code today, and gets its credential.
4. The Mac shows "iPhone paired", with the name of the phone.

A web link would open a page of the relay when the app is not installed, and that page could read the secret. So the screen of the Mac shows a second code for the App Store.

A phone may hold more than one route for a machine, such as Tailscale and the relay, with one credential. It tries the direct route first.

### 5.3 The keys

**The key exchange**, at each connect:

1. The runner sends a random challenge of 32 bytes.
2. The phone runs HPKE in PSK mode to the public key `k`. The `info` holds the machine and the challenge. The PSK comes from the digest of the credential, which both ends hold. The PSK id is the device id.
3. Both export two keys of 32 bytes: one to the runner, one to the phone.
4. Each frame is sealed with AES-256-GCM. The nonce is a counter. No nonce is on the wire.

| Case | What happens |
| --- | --- |
| **Pairing** | The secret of the QR code is the PSK, and the runner takes it one time. The runner proves that it holds the key of the QR code, or the exchange fails |
| **A lost phone** | The owner removes the device in Settings of the Mac. The credential stops, so its PSK stops, and the runner drops its tag and its push token at the relay. Nothing on the phone opens old traffic of other devices |
| **A removed device** | The same. The relay refuses its socket, and the runner would refuse its key |
| **A new key** | "New relay address" in Settings makes a new `m` and a new key pair. Each phone scans a new code. No silent change of the key exists in the first build |
| **Replay of a session** | An old first message meets a new challenge and gives other keys (measured: the keys differ) |
| **Replay of a frame** | A frame that is doubled, missing or out of order does not open (measured), and the session ends |
| **Replay of a one-shot request** (5.4) | It carries the time and a random id. The runner keeps the ids of the last 5m. An approval also names the card that the device saw |
| **A leaked key of the runner** | Recorded traffic of that key opens. The thread store was beside it. The fix is a new key |

**A stolen relay** (a person who controls the Worker and its secrets):

| It can | It cannot |
| --- | --- |
| See the address of each machine, the IP addresses, the times and the sizes | Read a thread, a command, a file or a credential |
| Drop, delay or cut each connection | Change a frame or put one in |
| See each push token and the counts of the Live Activity | Read the text of an alert |
| Send an alert with any text to a phone of the app, with the Apple key | Add Approve or Deny to it: the phone adds the buttons only after it opened the box |
| Stop all pairing | Pair a device of its own, or stand in the middle: it has no public key of the QR code |

The alert with any text is the real loss. The app must show its fixed words when the box does not open. Then only an alert that the extension never saw shows other text. The fix after a theft is a new Apple key, which needs no new app.

### 5.4 The protocol

**The sockets.** Each end opens `wss://<relay>/m/<machine>/runner` or `/phone`. The runner signs a challenge of the relay with its signing key: the first runner claims the address, and no other can take it. A phone shows its device tag. With no runner socket, a phone gets "The machine is offline".

**To the relay.** A frame of a phone goes to the runner with a channel number in front. A frame of the runner names its channel. The relay reads no more.

**Inside the tunnel.** Each sealed frame holds a type, a stream number and bytes:

| Type | What |
| --- | --- |
| Request | The method, the path and the headers that the door passes |
| Answer | The status and the headers |
| Data | A part of a body, at most 64 KiB |
| End, Reset | The body is whole, or the stream stops now |
| Credit | The reader took this many bytes |

| Question | Answer |
| --- | --- |
| **HTTP and the event stream on one connection** | Each request is a stream. An event stream is an answer whose body does not end. Measured: 32 thread streams on one socket, each with its whole turn |
| **Order** | A WebSocket keeps the order, and the counter of the cipher proves it. Inside a stream the order is the order of the door |
| **Reconnect** | A closed socket ends each stream. The app opens the streams again from their cursors, as it does today after 10m. Measured: a drop after 5 events of a turn, then 17 more with no gap and none twice |
| **A large file** | Data frames of 64 KiB under a credit window of 1 MiB for each stream. So the relay holds at most the window, and a slow reader slows the sender. Measured: 50 MiB each way, the same bytes |
| **Many threads** | The limit of 32 streams of the door stays. Requests beside a large file wait behind its frames: 31ms against 1.7ms. A second socket for files solves it, if a real network shows the need |
| **The keepalive** | The runner end drops the keepalive of the door, and the phone end makes it again. An idle stream then sends nothing. The socket has the protocol ping, which is free and wakes no object |
| **A request with the app closed** | One POST to the relay with a sealed request (HPKE single shot, with the time and a random id). The relay holds it until the sealed answer of the runner, for at most 10s. The answer to an alert and the widget use it. Not in the prototype |
| **The runner socket drops** | The relay closes each phone. Measured: the phone socket closed after 145ms, and a new session answered after 183ms |

The runner connects again with a wait that doubles to 60s, with a random part.

### 5.5 The door

The tunnel gives each request to a second entry of the door, in the process of the runner. It keeps the path list, the credential, the standing check, the stream bounds, the upload bounds and the command list. It drops the checks of a browser: the Host, the origin and the cookie. A tunnel request has a bearer only.

A failed key exchange counts as a failed redeem, in the limiter that exists.

### 5.6 The web pages in the app

Review, automations, usage and the board are web pages of the runner (phone app issue 11). A page needs an origin. The relay gives none that the phone can trust.

The plan: a URL scheme of the app, `tiller-machine://<machine>/`. A handler in Swift answers each request of the page through the tunnel, and adds the credential itself. So the page needs no cookie.

Proven in the simulator on iOS 27.2, with a test runner on loopback in place of the tunnel. All four pages work. The web app and the runner need no change. `crypto.randomUUID` exists, 82 of 84 stream events came within 6ms, and the pages need no service worker. Two machines have separate storage.

The handler must do what WebKit does not do on such a scheme:

- **Check the origin.** WebKit sends no CORS preflight here. In the test, a sandboxed frame sent a POST that reached the runner with the credential. The tunnel entry drops the origin check (5.5), so the handler is the only place for it. It accepts a request when `Origin` equals the origin of the page, or, with no `Origin`, when `Referer` starts with it. Else it refuses each `/v1/` request and each request that is not a GET. In the test this guard stopped each request of the frame.
- **End the requests of a closed page.** With no such step, a stream ran on for 176s.
- **Keep the asset files.** WebKit asks for all 22 files again at each open: 6.3 MB, or 1.7 MB with Brotli. Their names hold a hash, so the app can store them. The tunnel does not decode Brotli, so the app must.

A Blob, a File or a FormData as a request body arrives empty. The web app sends none today. A lint rule keeps it so.

### 5.7 The web app in a browser: out

A browser needs a page from an HTTPS address. Two ways exist, and both lose:

| Way | Why it loses |
| --- | --- |
| The relay serves the page, and the page encrypts in the browser | Who serves the code can change it. A stolen relay then reads everything. The native app has no such gap, because its code comes from the App Store |
| A name and a certificate for each machine, as Home Assistant does | The relay must take raw TCP, which a Worker cannot. It needs servers that run all the time, and the one who holds the DNS can make a certificate |

A browser reaches tiller over Tailscale or an own front, as today.

### 5.8 Alerts through the relay

```
phone ──(push token, in the tunnel or over Tailscale)──▶ runner
runner ──POST /m/<machine>/push: token slot, sealed alert──▶ relay ──▶ Apple
```

- The runner registers each push token at the relay, signed with its signing key. The relay keeps at most 16 for a machine.
- A send is a plain request to the Worker, not a frame on the socket. The object answers the token and the limit in one short call. The Worker then waits for Apple. So the wait costs no object duration.
- The payload is the one of PR 1270: the box, the id of the send and fixed words. The relay adds the topic and the provider token.
- A 410 or `BadDeviceToken` of Apple removes the token. Three tokens in a day that Apple never knew stop the pushes of that machine for the day. A token of another app counts too. A 410 does not count, because each Live Activity ends with one.
- The Live Activity and the widget use the same route. Their counts stay readable for Apple, and now for the relay too.
- When the relay is down, the runner tries again after 5s, 30s, 2m and 10m, as it does for Apple.

### 5.9 Abuse with no account

With no account, the relay cannot block a person. It can block an address of a machine, an IP address, a network, or everything new.

**The cost of an attack**, from the prices of 2.3. The billed time of 1ms a frame is an assumption until a deploy measures it.

| What an attacker sends | Cost for the relay |
| --- | --- |
| 1 million frames | About 0.009 USD (50,000 requests, and 128 GB-s) |
| 1 million socket connects | About 0.45 USD |
| 1 million push requests | About 0.45 USD, and the trust of Apple in the key |
| 1 TB through one tunnel at 64 KiB a frame | About 0.15 USD. No charge for the bytes |
| 1,000 frames a second to one object for a month | About 24 USD |

Money is not the main risk. The risks are a use as a free tunnel for other data, which the terms of the host forbid (section 11), and bad pushes.

**Limits** (each number is a first value, with no data behind it but the counts of section 6):

| Limit | Value | The reason |
| --- | --- | --- |
| Frames of a machine in a day | 200,000 | A heavy day in section 7 has 21,600 |
| Bytes of a machine in a day | 2 GiB | 40 files of the largest size |
| Phone sockets of a machine at one time | 8 | More than a person has |
| A frame | 128 KiB | Twice a data frame |
| Pushes of a machine | 60 a minute, 2,000 a day | A heavy day has 600 |
| Updates of the Live Activity | Three quarters of each push limit | So an update never takes the place of an alert. Ten busy agents with two phones make about 1,750 pushes in 8 hours |
| New machines from one network | About 5 a minute | The rate limit binding has no period longer than a minute. Not exact |
| Sockets from one IP address | 60 a minute | The same |
| A machine with no runner for 90 days | Removed | So old tokens do not stay |

A machine at its limits costs about 0.002 USD a day.

**How to block.** A list of blocked machines in the Worker. A rule of the Cloudflare firewall for an address or a network. One switch that refuses new machines, and one that turns the connection part off for all and keeps alerts. A budget alarm of Cloudflare at 5 times the expected day.

A later lever, if pushes are abused: App Attest of Apple proves that a request comes from the real app. It needs no account.

### 5.10 Who runs it, an outage, and the way out

**Who.** The publisher of the App Store app runs the one relay, because the Apple key belongs to that developer team. Today that is the owner, with no other person on call. The Worker deploys from `main` with Cloudflare Workers Builds. The address is a setting of the runner, so another person can run a relay for the connection part. Alerts in the App Store app come only from the relay that holds its key.

**An outage.**

| Who | What they see |
| --- | --- |
| A phone with the relay only | "The relay does not answer." It reads its saved threads. Messages wait in the outbox. An approval fails |
| A phone with Tailscale too | It uses the direct route. No alert comes while the relay is down |
| The Mac app | Settings shows "The relay does not answer", with the time of the last connect |
| The runner | It tries again with a wait up to 60s. Threads run as before |

A deploy of new relay code may close each socket. The reconnect covers it. Not verified.

**The way out.** No account and no data to move: the threads are on the Mac. A person turns on Tailscale, and each paired phone gets the new route inside the tunnel, with the same credential. Then "Turn off the relay" removes the rows of the machine at the relay. If the relay ends for good, the app says so, and a phone pairs again over another route.

### 5.11 The privacy text

It must say, in plain words, before the person turns the relay on:

1. **What the relay sees**: the IP address of the Mac and of the phone, the random address of the machine, the push token of each phone, the time and the size of each message, and the counts of the Live Activity ("3 working, 1 needs you").
2. **What it cannot read**: threads, commands, files, names of machines and folders, credentials.
3. **What it keeps**: the push tokens, one public key and the counters of a machine, until the person turns the relay off or 90 days with no runner. It keeps no message and no log of addresses of its own.
4. **Who runs it**, on Cloudflare, and that Cloudflare and Apple have their own records.
5. **That it has no promise of service**, and how to turn it off.

The App Store asks for a privacy label and an answer about encryption. Both are tasks of the owner. This spec gives no legal answer.

## 6. Measurements

One Mac with an Apple M4 Pro, macOS 26.6.2, Bun 1.4.5, wrangler 4.177.0, on 2026-12-31. A test runner from source with the fake agent, a relay in `wrangler dev`, and a client in Bun that plays the phone. All on loopback. The prototype is not in the repository.

A turn of the fake agent has 10 text steps with 5 live parts each: 22 log events and 72 live frames. The recorded real turns in `tests/fixtures/sdk` have 4 to 50 text parts and 4 to 12 messages.

### 6.1 The cost of the encryption

| What | Bun (the runner) | CryptoKit on the Mac |
| --- | --- | --- |
| The key exchange, one side | 0.10ms to 0.12ms (median), 0.15ms (p95) | 0.07ms |
| Seal and open a frame of 200 bytes | 0.001ms | 0.002ms |
| Seal and open a frame of 64 KiB | 0.023ms (2,904 MB/s) | 0.018ms |
| The same in pure JavaScript, 64 KiB | 0.295ms (222 MB/s) | - |

The pure JavaScript row is why the phone encrypts in Swift. An iPhone is not measured.

### 6.2 The relay hop

Each row is the median, then p95. Requests ran 300 times on each route, in turns.

| What | The door alone | An HTTPS front | The relay tunnel |
| --- | --- | --- | --- |
| `GET /v1/info` (153 bytes) | 0.09ms, 0.15ms | 0.14ms, 0.22ms | 1.68ms, 3.56ms |
| `GET /v1/threads` (25 KB, 32 threads) | 0.18ms, 0.36ms | 0.32ms, 0.59ms | 2.39ms, 5.46ms |
| `GET /v1/threads/:id/history` | 0.10ms, 0.16ms | 0.15ms, 0.25ms | 1.61ms, 3.56ms |
| The command `message.send` (35 times) | 15.3ms, 131.6ms | - | 16.4ms, 44.9ms |

| What | Number |
| --- | --- |
| Connect and key exchange (50 times) | 2.2ms, p95 3.2ms |
| A live event, later than on a direct stream (550 events, two runs) | 0.44ms and 0.54ms (median), 5ms and 28ms (p95) |
| Open 32 thread streams on one socket | 196ms and 502ms |
| Reconnect in a turn, from the drop to the open stream | 55ms |
| 50 MiB up, 64 KiB frames | 34 and 43 MB/s. Direct: 236 and 327 MB/s |
| 50 MiB up, 256 KiB frames | 46 and 50 MB/s |
| 50 MiB down | 24 and 25 MB/s |
| The relay process in a 50 MiB file | 73 MiB more at its peak, then 9 MiB more for the next file. This is the whole local server, not one object |
| A phone with a wrong key | Refused |

The tunnel is slower for a file because two local sockets and a JavaScript relay stand in the path. A real network is slower than each of these numbers.

**The plain network time** from this Mac to the nearest Cloudflare place, 12 requests each to two addresses, on a wired network: TCP connect 12ms, TLS 18ms to 21ms, a request on an open connection 14ms to 15ms, ping 10ms.

So on this network one hop through the relay adds about 15ms to 30ms for a request, if the object lives in the same place. That sum is an estimate, not a measurement.

### 6.3 CryptoKit and `@hpke/core` together

A Swift script with CryptoKit alone made the first message of the phone. `@hpke/core` in Bun took it as the runner. Both exported the same key for each direction. CryptoKit opened an AES-256-GCM frame that Bun sealed with a counter nonce.

### 6.4 Relay frames, counted

Both directions count, because each frame comes in at the object.

| What the phone does | Frames | Bytes |
| --- | --- | --- |
| Pair (connect, keys, redeem) | 8 | 930 |
| Connect and key exchange | 2 | 108 |
| Load the list of 32 threads | 5 | 25,899 |
| Load the history of a thread | 4 | 745 |
| Open a thread stream (573 log events) and the list stream | 9 | 267,825 |
| Watch one turn on the open thread | 86 | 62,179 |
| A 50 MiB file | 803, and about 100 credits | 50 MiB |
| 61s idle with two streams, with the keepalive of the door | 2 to 15 | 80 to 516 |
| 30s with no phone, the runner socket open | 0 | 0 |

### 6.5 The alerts part on a real deploy

Measured on 2026-12-31 on a test address, from one Mac on a home network, with a fake Apple as a second Worker.

| Case | Pushes | Failed | Median | p95 | Slowest |
| --- | --- | --- | --- | --- | --- |
| Busy machine | 440 | 0 | 39ms | 46ms to 64ms | 189ms |
| One push each 20s | 40 | 0 | 45ms | 120ms | 140ms |
| During a deploy (older code) | 85 | 0 | 69ms | not kept | 467ms |

- The first request of a new machine took 287ms to 421ms.
- A push uses 1.2ms of Worker CPU at the median, reads 1 row and writes 0.02 rows.
- The Worker reached the sandbox host of Apple, which answered `403 MissingProviderToken`, as it must with no key. No push with a real key went out.

**What still needs a real deploy.** Only the lines about Apple apply to the alerts part:

- The delay through the Cloudflare network, also with the phone far from the Mac. The object lives near the one that made it.
- The wake of an object that hibernates, and that it does hibernate with open sockets.
- The billed duration for each frame. Section 7 assumes 1ms.
- The speed of a file on a real uplink, and the memory of one object.
- A push with a real key from a Worker to Apple, and the rule of Apple for a new token with many copies of a Worker.
- What a deploy of new code does to open sockets.
- A phone on a mobile network, and a change from Wi-Fi to mobile.

## 7. Price

This section is the price of the two parts together, before the connection part was dropped. The price of alerts only is on the two-minute page.

No data exists on how much a person uses the phone. So two days are assumptions, and the frame counts in them are measured.

| | A normal day | A heavy day |
| --- | --- | --- |
| Opens of the app | 30 | 150 |
| Threads opened | 20 | 100 |
| Turns watched | 40 | 200 |
| Files of 5 MiB | 2 | 10 |
| Alerts and Live Activity updates | 120 | 600 |
| Socket connects (the phone, and the Mac after sleep) | 50 | 250 |
| **Frames a day** | 4,320 | 21,600 |

For one person and one month, a normal day gives 129,600 frames (6,480 object requests), 1,500 connects and 3,600 pushes. That is 11,580 object requests, 5,100 Worker requests and about 20 GB-s.

| People | A normal day | A heavy day | What is paid |
| --- | --- | --- | --- |
| 1 | 0 USD on the free plan, 5 USD on Paid | The same | 386 object requests a day, against 100,000 free |
| 100 | 5.15 USD | 5.75 USD | 1.2 and 5.8 million object requests. All else is inside the plan |
| 10,000 | About 35 USD | About 182 USD | Object requests 17 and 87 USD. Worker requests 12 and 74 USD. Duration 0 and 12.50 USD. CPU 0.42 and 4.50 USD |

Pushes are 70% of the Worker requests. Per person at 10,000 people: 0.0035 to 0.018 USD a month.

The 5 USD is the base price of an account, and it covers all Workers of that account. An account that has it already pays only the rest: 0.15 to 0.75 USD for 100 people, and 30 to 177 USD for 10,000. Other Workers of the account use the same included amounts.

Fixed costs beside it: the Apple Developer Program (99 USD a year, needed for the app in each case) and a domain.

The free plan fails when a limit is passed, so a relay for more than the owner belongs on Paid.

## 8. Checks

- Pure code in `shared/relay/` gets `bun test`, under the bar of [testing](../../testing.md). One fixture file holds a key exchange and three frames. The TypeScript side and the Swift side both open it.
- The Worker runs in the local runtime of wrangler, in a test that pairs two sockets.
- The door entry gets the tests of the door that fit: a closed path, a removed device, a command that is not allowed.
- No test calls the real relay or the real Apple. The Apple sender of the relay runs against the local HTTP/2 server of PR 1270.
- A deploy to a test address needs the go of the owner (question 2).

## 9. Waves

| Order | Task | What the owner gets | Needs |
| --- | --- | --- | --- |
| 1 | [The proof on the real network](issues/01-the-proof.md) | The numbers of 6.5, from a test relay | The go for a deploy |
| 2 | [The relay Worker](issues/02-the-relay-worker.md) | The Worker, the object and the limits | 1 |
| 2 | [The tunnel](issues/03-the-tunnel.md) | The key exchange and the frames, with the fixture | - |
| 3 | [Alerts through the relay](issues/04-alerts-through-the-relay.md) | An alert with no own Apple key | 2 |
| 4 | [The runner end](issues/05-the-runner-end.md) | The switch in Settings, the QR code, the door entry | 2, 3 |
| 5 | [The phone end](issues/06-the-phone-end.md) | Scan, connect and read from everywhere | 3, 4 |
| 6 | [The web pages through the tunnel](issues/07-the-web-pages.md) | Review, automations, usage and the board | 5 |
| 6 | [The limits and the switches](issues/08-the-limits-and-the-switches.md) | Each limit of 5.9, tested | 2 |
| 7 | [The privacy text and the records](issues/09-the-privacy-text-and-the-records.md) | The text, the label and the accepted record | All |

The phone app (spec `phone-app`) merges first. The alerts task is the one that the App Store release needs.

## 10. Out of scope

The web app in a browser. Android. A relay that stores messages for a machine that is off. A second relay place or a second provider. Payment. An account. A relay for the terminal. Forward secrecy.

## 11. Not verified

- The lines in 6.5 that still need a real deploy.
- The answer of Apple for the token of a Live Activity that ended. If it is `BadDeviceToken` and not 410, three of them stop the pushes of a machine until 00:00 UTC. The first test with a real key must check it.
- An iPhone: the speed of CryptoKit there, and a page on a URL scheme of the app through the real tunnel (5.6). iOS 18, the lowest version of the app, was not tried either.
- The one-shot request of 5.4.
- The limits of 5.9: no number comes from real use.
- The terms of Cloudflare for the connection part. The [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/), section 2.2.1 (j), forbids the use of the services "to provide a virtual private network or other similar proxy services". The version that starts on 15 January 2027 keeps the clause. It is not clear if a tunnel between the two devices of one person counts. The alerts part is not a proxy. The connection part is dropped for now. If it comes back, it does not open to other people before Cloudflare answers in writing. If the answer is no, the connection part needs another host, and this spec has no price for one.
- The rules of the App Store for the encryption answer and the privacy label.

## 12. The answers of the owner

On 2026-12-31 the owner accepted the picks of questions 1, 2 and 4. For question 3 the owner noted that the account has the paid Workers plan already. The build takes the pick, free with limits, and a price can come later. Later that day the owner chose alerts only, so the connection part in question 2 is dropped for now, and question 4 needs no more work.

1. **Does tiller get a hosted relay, as a choice that is off by default?**
   My pick: yes. Without it each person of a public release needs an own Apple key and Tailscale. The relay holds no message, and a relay that holds none is the kind that did not fail in section 2.2. The cost is 5 USD a month up to about 100 people. It reverses item 6 of decision 0013, which names "a goal for many users" as its reason to change.

2. **Which part comes first, and may a test relay be deployed for the proof?**
   My pick: alerts first, and yes to a test deploy of the alerts part. The connection part waits for the answer of Cloudflare about its terms (section 11). The alerts part is small (no tunnel), and the App Store release cannot work without it. The connection part also needs the numbers of a real network, because each number here is local.

3. **Free for all with limits, or a second plan from the start?**
   My pick: free with the limits of 5.9, and no account. At 10,000 people the cost is 35 to 182 USD a month, so payment is no need yet. A switch that refuses new machines covers a surprise.

4. **The web app in a browser through the relay: in or out?**
   My pick: out. The relay would serve the code of the page, so a stolen relay could read everything. The native app has no such gap. The browser keeps Tailscale.

A fifth question is answered by a proof: the web pages in the app (review, automations, usage, board) work with the relay only (5.6), so they are in.
