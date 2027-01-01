# 0024: tiller needs no server

Status: the owner made the picks on 2026-12-27, in the plan of [tiller with no server](../specs/no-server/spec.md). Built. The status line of each [issue file](../specs/no-server/issues/) says what changed from the plan.

This record amends eight earlier ones:

| Decision | What changes |
|---|---|
| [0007](0007-the-runner-owns-its-threads.md) | The hub, its copy of the threads and its mailbox go. The phone talks to the runner. The rule of one writer for each thread stays |
| [0009](0009-the-phone-app.md) | The phone app is still the installed web app. The saved copy and the outbox are new parts of it |
| [0013](0013-product-scope.md), item 6 | The rule stays: no hosted relay (changed later, for alerts only, by decision [0028](0028-a-hosted-relay-is-a-choice.md)), no account, no telemetry. The cost changes: a person needs no server, but an HTTPS front such as Tailscale |
| [0014](0014-thread-system-plan.md) | Its hub copy goes with the hub. Its host runner (items 2 and 4) is not needed: a machine that is always on runs the normal runner |
| [0020](0020-runners-on-other-machines.md) | An added machine with an active automation gets a service, so its clock survives a reboot. An added machine pairs with no hub: the Mac app reads it over SSH |
| [0021](0021-automations.md), item 1 and its third consequence | The runner decides when, and the same runner does the work. An app with no server has automations |
| [0022](0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md), item 3 | The parked receive path for webhooks goes: the relay Worker, the queue reader and the signature check |
| [0023](0023-github-events-come-from-a-poll-of-the-runner.md), item 2 | The events of the poll go to the clock of the same runner, and to no service |

## Question

The phone, the browser and the automations needed a hub: a Linux server that is always on, with PostgreSQL and HTTPS. A person who downloads tiller and owns no server got the Mac app only. Can each feature work with the machines that the person already has?

## The data

| Fact | Number or source |
|---|---|
| Steps from the download to a thread on the phone | 8 with the hub, 4 without it (spec section 1) |
| Tables of the hub's database | 63 |
| An entry on the page after a send, through two reverse proxies, with HTTPS at the first | 37ms to 89ms in Chromium, 71ms to 127ms in Firefox |
| Pushes that a runner sent and a browser reported | 9 of 9 through Google, 6 of 6 through Mozilla |
| The page inside the runner binary | 0.99 MB more, or 0.4% |
| The full run with no hub (`bun run no-server`) | 39 of 39 checks |
| An automation in that run | It started 14ms after its time |

Limits of this data: each measured number is from one Linux machine, with the browser on the same machine. The spec has the method of each one in sections 1, 2.1, 2.5, 2.6 and 6.2.

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **The runner is the one server part.** It serves the page, sends the pushes and keeps the clock of the automations. A machine that is always on is one more runner | A hub that each person installs | The hub asked for a server, a database and a certificate before the first thread on a phone |
| 2 | **The hub code leaves the repository**, as soon as the full run with no hub passed, and with no waiting period | Keep it as an optional part | Two routes give two stores of automations, two senders of push and two sign-ins. No data shows a user of the second route. The owner is the only user, so nobody needs a waiting period |
| 3 | **The network door is off by default and listens on loopback only.** A front that the person runs gives HTTPS. A remote device cannot reach a terminal and cannot pair a device | A listener on the network. A relay | A page needs HTTPS for a service worker and for push. A loopback listener works with each front, and it opens no port |
| 4 | **Tailscale is the front that the app turns on and checks.** Any other HTTPS front works | Tailscale only | The door is the same for each front |
| 5 | **The phone saves the threads that it opened and the newest 50 of the list**, and it holds the messages that wait | The opened threads only | A thread that needs the owner is often one that the phone never opened. No data stands behind 50 |
| 6 | **One machine is the home of the phone, and the others are sources beside it** | One installed app for each machine. A home machine that passes the others through itself | The first gives one icon and one list for each machine. The last makes one machine a hub again |
| 7 | **A late run starts within 12h**, and missed times of one rule fold into one run | No limit. Skip each late run | A Mac that sleeps is late often. The owner kept the rule of decision 0021 |

## Consequences

- With the machine off, the phone reads only the threads that it saved before.
- A message for a machine that is off waits on the phone. It leaves when the app is open and the machine is back.
- No push comes while the machine sleeps or has no network.
- The Mac app holds no message for an added machine that is off: Send is off until the machine answers.
- A browser outside the private network of the person reaches nothing.
- The log of a thread is on one machine only. No second copy exists beyond the saved copy of a phone.

## What is not measured

- A real iPhone, Safari and the push service of Apple with this build. The owner's iPhone took pushes from a page on a private origin on 2026-11-30, from the earlier server.
- Tailscale itself, and a front with a public certificate.
- A Mac that sleeps and wakes, and a change of its network.
- How often the owner's Mac is asleep at a due time.

## What can reverse it

The removal is a one-way door in practice: the code stays in git history, and the data of a hub does not. Users who need a thread while each of their machines is off are the sign to think again. The first step is then a runner on a machine that is always on, not a hub.
