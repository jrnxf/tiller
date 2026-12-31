# 0028: a hosted relay is a choice

Status: proposed on 2026-12-31. Not accepted. It waits for the owner's answers to the five questions of the [hosted relay spec](../specs/hosted-relay/spec.md). Nothing is built.

If the owner accepts it, this record reverses one line and amends two records:

| Decision | What would change |
| --- | --- |
| [0013](0013-product-scope.md), item 6 | "No hosted relay" goes. "No account" and "no telemetry" stay |
| [0024](0024-tiller-needs-no-server.md), item 3 and its consequences | A relay is one more front, beside Tailscale. The door still listens on loopback only |
| [0027](0027-the-phone-gets-a-native-app.md), item 2 | A runner sends its pushes through the relay, or with the owner's own key |

## Question

A person with no server, no domain and no Tailscale wants tiller on the phone after one scan. And the App Store app has one Apple push key, so a person cannot bring an own key to it. Does the project run a relay?

## The data

The spec has the method and the source of each number.

| Fact | Number or source |
| --- | --- |
| Decision 0013 says what can reverse item 6 | "A goal for many users" |
| The phone app spec names the gap | Section 8: "A public release needs an answer" |
| Where the relays of two other tools failed | In their database: T3 Code issues 67186, 50657 and 67336, Happy issue 1866 (8h) |
| What this relay stores | For a machine: one public key, at most 16 tags, at most 16 push tokens, counters. No message |
| The key exchange, each side | 0.1ms |
| A request through a local relay, more than through the door alone | 1.3ms to 2.2ms |
| A plain request from one Mac to the nearest Cloudflare place | 14ms |
| The price for 1, 100 and 10,000 people a month | 0 or 5 USD, about 5 USD, 35 to 182 USD |
| The Swift and the TypeScript library derive the same keys | Run on 2026-12-31 |

Limits of this data: each measured number is from one Mac with all parts local. Nothing ran on the Cloudflare network, on a phone or against Apple. No data exists on how much a person uses the phone, so the price uses two assumed days.

## Proposed decisions

| # | Decision | Options that lost | Why |
| --- | --- | --- | --- |
| 1 | **The project runs one relay, and a person turns it on by choice.** No account | No relay. An account | A public release has no other answer for alerts. An account adds a database, which is what failed elsewhere |
| 2 | **Two parts with two switches**: alerts, and connection | One switch | A person with Tailscale needs alerts only |
| 3 | **The relay stores no message and reads none** | A relay that keeps messages for a machine that is off | The stored data is what failed in two other tools, and it is what a thief would want |
| 4 | **HPKE (RFC 9180) in PSK mode, with the public key of the runner in the QR code** | Noise IK. An own format around a shared secret. A key that the relay hands out | Apple ships HPKE in CryptoKit, and the answer to an alert runs in Swift. A key through the relay can be swapped |
| 5 | **A Cloudflare Worker with one Durable Object for each machine** | An own server that passes TCP. A tunnel product for each machine | No server to keep running. An idle machine costs nothing |
| 6 | **The web app in a browser stays out** | The relay serves the page | Who serves the code of the page can read everything |
| 7 | **Free, with limits for each machine and switches for the whole relay** | Payment. No limits | At 10,000 people the cost is at most about 182 USD a month |

## Consequences

- The project runs a service. Today one person is on call for it, and it has no promise of service.
- The relay and Cloudflare see the IP addresses, the times and the sizes. The privacy text says so before a person turns it on.
- A stolen relay can send an alert with any text to a phone of the app. It cannot read or answer a thread.
- With the relay down, a phone with the relay only reads its saved threads and gets no alert.
- The phone app gets a Swift module for the tunnel, so its Swift part grows.
- Self-host stays complete: Tailscale, a LAN or an own front, and the owner's own Apple key for a person who builds the app.

## What is not verified

- Everything on the real network: section 6.5 of the spec.
- If the terms of Cloudflare permit the connection part. They forbid "a virtual private network or other similar proxy services" (section 11 of the spec). Cloudflare must answer in writing before that part opens to other people.
- The rules of the App Store for the encryption answer.

## What can reverse it

A cost or an abuse that the limits do not hold. A rule of Apple or of Cloudflare against it. The way back is small: the relay is one front among others, and no data lives in it.
