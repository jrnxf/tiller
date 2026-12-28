# 0007: The runner owns its threads, and the hub has a copy

Status: the owner picked the option on 2026-12-19, in a review of four options. The owner approved the record for the repository on 2026-12-20. The types and rules of the thread protocol are built. The runner and the hub copy are not.

Amended on 2026-12-28. The hub, its copy and its mailbox go, and the phone talks to the runner. One writer for each thread stays (decision [0024](0024-tiller-needs-no-server.md)).

## Question

The owner wants threads that a person drives, on a Mac, a phone and a desktop app, next to the agents that run alone on the host. Three kinds of parts exist in each option:

- A **hub**: one server that is always on. Today it is the tiller service.
- A **runner**: a program on a machine that does the work of a thread there.
- An **app**: it shows threads and sends the words of the owner. It runs no work.

Where does the log of a thread live, and which part may write to it?

## The data

Counted on 2026-12-19.

| Fact | Number |
|---|---|
| Releases of agents in its first 22 days. Each one restarts the service | 28 |
| One round trip from another continent to the region of the hub | 0.13 s to 0.18 s |
| The client runtime of T3 Code at `v0.1.17`, which joins the lists of many servers | 113,392 lines |

The owner drives threads from the Mac and from the phone. The agents that run alone start on the host.

## Decision

**The runner owns its threads, and the hub has a copy.**

1. Only the machine that runs a thread writes the log of that thread. The hub keeps a copy and never writes to it.
2. A message from the phone goes to a **mailbox** on the hub. The runner takes it from there and puts it in order with the rest. So nothing merges.
3. The desktop app talks straight to the runner on its own Mac, and to the hub for everything else. The phone talks to the hub.
4. The runner opens the line to the hub by itself. The Mac opens no port to the network.
5. The host runner follows the same rule, on the same machine as the hub.
6. The runner has its own log from the first day.
7. A person with no server runs the desktop app and its runner alone on one computer. The hub is an addition: it gives the phone, a thread that stays readable while the Mac sleeps, and the agents that run alone.

Scheduled agents, webhook agents and ticket agents start work on the host only, never on the Mac. This is true today and stays.

Amended on 2026-12-26. For an automation, the service decides when, and the runner that the owner names does the work (decision [0021](0021-automations.md)). The agents in code go (decision [0022](0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

## The options

| Option | Why it lost, or won |
|---|---|
| The runner owns its threads, the hub has a copy | Picked. The Mac path is the main path, and no step of it crosses the network to the hub. A restart of the hub cuts no Mac thread. One writer for each thread, so the two copies cannot disagree |
| One hub holds all threads, with a runner on each machine | The Mac cannot run a thread when it cannot reach the hub. Each step of a Mac thread goes to the hub and back. Each release of the hub would cut the stream of each Mac thread |
| A full server on each machine, as T3 Code has | The phone must then reach a laptop that sleeps, through a relay. That link is the top source of issues in the trackers of such tools. The host would be one more machine in a list, with a database of its own. For a product with many users who own no server, this is the right choice. The owner owns one |
| The Mac first, with the hub as a copy that also takes writes | Two copies of each thread must then agree on one order. Each bug in those rules loses or repeats a message |

How each option does in four cases:

| Case | Runner owns | One hub | Server on each machine | Two copies that take writes |
|---|---|---|---|---|
| The Mac sleeps: read its thread on the phone | Yes, the copy on the hub | Yes | Only what the phone cached | Yes, the last copy |
| The Mac sleeps: send it a message | Yes. It waits in the mailbox | Yes | No | Yes, and it must merge on wake |
| Threads on the host | In the same list | In the same list | As one more machine | In the same list |
| The hub is down or far away | The desktop works. The phone waits | No Mac thread runs, or each step crosses the network | Works | Works |

## Consequences

- The desktop app has two sources, its own runner and the hub, and shows them as one list.
- A message from the phone has two states that the owner can see: at the hub, and taken by the Mac.
- The hub holds a mailbox, not the queue of a thread. The runner owns the order of a thread.
- The hub needs a sign-in for each device, and a runner takes work only from the hub that it paired with. The console has no sign-in today (`docs/host.md`), and a person who can command the hub could then run code on the Mac.
- The host has two kinds of thread until the host runner moves to the rule: the run chains of today, and the copies of runner threads.

## What is not measured

- The size of the work for a desktop app with two sources. No data.
- The delay of the copy from a runner that is far from the hub.

## What can reverse it

A desktop app with two sources that proves much larger than a client of one hub. The way back is short: without the direct line, the same runner and the same copy give the option "one hub holds all threads" for the apps, and the runner keeps its log.
