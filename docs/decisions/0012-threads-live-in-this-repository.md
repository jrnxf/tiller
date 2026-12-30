# 0012: Threads, the runner and the shells live in this repository

Status: the owner picked the option on 2026-12-19, in a review of two options. The owner approved the record for the repository on 2026-12-20.

## Question

tiller grew to about 141,000 lines in its first 22 days. The owner worries that a large repository slows the work. Do threads that a person drives join this repository, or do they get a new one?

## The data

| Fact | Where |
|---|---|
| The hub parts exist here: runs, approvals, push, Postgres and the runner of the sandbox, in 82,057 lines | `platform/`, TypeScript without tests, counted on 2026-12-19 |
| The chat protocol, the chat client and the chat parts are here | `chat/`, `web/src/components/chat` |
| The repository is public, with the MIT license | `LICENSE` |
| No public data links the size of a repository to its quality | - |

## Decision

**In tiller. The hub is the tiller service.** Threads, the runner on the Mac and the shells join this repository, each as its own package behind a lint wall, as the chat parts are today.

## The options

| Option | Why it lost, or won |
|---|---|
| In tiller: the hub is the tiller service | Picked. One hub and one database. One "Needs you" list can hold the approvals of the host and the questions of a Mac thread, because one service has both. The project is open from its first commit |
| A new repository for threads, which reads the HTTP API of agents | agents stays the size it is. The price is a second hub: its own database, sign-in, push and stream code. The chat protocol and the chat client would then live in one repository and serve two |

## Consequences

- tiller gets larger.
- The npm package that the host installs carries code that only the Mac uses, unless the packages split.

## What can reverse it

A measured cost of the size: a check that takes too long, or a package that the host cannot install.
