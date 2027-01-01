# 0013: The scope of the thread product

Status: the owner made these picks on 2026-12-19, in a review of research on the tools of today. The owner approved the record for the repository on 2026-12-20.

Amended on 2026-12-28. The rule of item 6 stays. Its cost changes: a person needs no server, but an HTTPS front such as Tailscale (decision [0024](0024-tiller-needs-no-server.md)).

Amended on 2026-12-31. Item 6 no longer forbids a hosted relay: a person can turn one on for alerts (decision [0028](0028-a-hosted-relay-is-a-choice.md)). No account and no telemetry stay.

## Context

Before any build, the owner asked what frustrates people in the existing tools, which features are missing, and where the tools are heavy. The research read the most-reacted issues of seven public issue trackers and 138 public comments, next to the owner's own use. The owner is the first user. The project is open source, with no goal for a large number of users.

Fixed by the owner before the picks:

- Chat is the main way to talk, on each device. The phone app has no terminal.
- Any provider, with the user's own subscription.
- A reply to a part of an agent message, references to other threads, and diagrams and HTML in the thread.
- Great attention to detail on each screen.

## Decisions

| # | Decision | Options that lost | The data |
|---|---|---|---|
| 1 | **Providers.** Claude and Codex are full drivers. One generic ACP driver covers the others. One driver interface from the first day. Each driver runs the provider's own CLI with the sign-in that the CLI holds. The app never reads a token | A full driver for each of many providers. ACP only, for each provider and for Claude too | The owner's own work runs on Claude and on GPT models, so two full drivers cover it. The provider code of T3 Code at `v0.1.17` is 135,950 lines for 10 drivers. 28 of its 80 most-reacted open issues name a provider that is not Claude |
| 2 | **Left out of the first build.** A browser preview panel and a device panel. Code hosts and ticket tools other than GitHub. A second scheduler in the app. Themes and a large settings screen. A code editor and a language server | Each of the five as a part of the first build | The hub has triggers for a schedule. No public data on the other four |
| 3 | **Code and tasks.** GitHub for pull requests. Specs and tickets are markdown files in the repository (`docs/agents/issue-tracker.md`). The app has no ticket integration: a ticket is a file that a thread can open | Integrations with other code hosts and ticket tools | The owner's work is on GitHub pull requests, so a diff view stays |
| 4 | **Notes on output.** One mechanic for all output: select a part of a message, a diagram, a diff or a rendered page, and write a note on it. Several notes go in one send. Pages and diagrams use a page layer that the owner built | The same mechanic written new. Cite for text only, with a rendered page for viewing. A reply to a whole message | The owner reviews rendered pages with notes. The page layer is 1,518 lines with no dependency, and its browser tests are 2,806 lines |
| 5 | **Voice.** None. The owner dictates with the keyboard of the device, in a normal text field | An own voice button with its own transcription. Two-way voice | 4 issues of T3 Code say that its own voice input hears the wrong language |
| 6 | **The open project.** Self-host only: no hosted relay, no account, no telemetry | Self-host plus a hosted relay. A hosted service first | The relay is where three tools get their connection issues. Telemetry is where one tool lost trust (an issue with 37 reactions). The cost: another person needs a server that is always on |
| 7 | **The first sentence of the README.** Set aside. The owner liked none of the three lines | - | - |

## What the first build keeps

These are core, by the votes of other people and by the owner's own use:

- A message queued while the agent works.
- Pull request link, watch and CI tools.
- A wait for background work.
- Nested sub-work.
- Read or drive other threads.
- Slash commands and skills.
- A new thread from a thread.

## The test list for the phone

Each line is a detail that broke in a phone app of another tool:

- The scroll position of a long thread.
- The composer and its draft.
- A message that the owner sent while the app goes to the background.
- The same diagram renderer on each device.
- The state of sub-work.
- Approvals that follow one rule on each device.
- A final answer that looks different from the steps.

## Limits of the data

- A reaction count shows people who clicked. It is not a share of users.
- The owner's own use shaped the picks. The record gives no counts of it.

## What can reverse a line

A part of decision 2 comes back when the owner's own use asks for it. Decision 6 changes only with a goal for many users.

Decision [0021](0021-automations.md) brought one part of decision 2 back on 2026-12-26: automations, on the one job queue of the service.
