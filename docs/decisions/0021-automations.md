# 0021: Automations

Status: the owner made these picks on 2026-12-25 and 2026-12-26, in three review pages with sketches and mocks. The build is planned in [the automations spec](../specs/automations/spec.md). Nothing is built.

Amended on 2026-12-28. The runner decides when and does the work, so item 1 and the third consequence do not hold, and a run place pairs with no hub (decision [0024](0024-tiller-needs-no-server.md)).

This record amends two earlier ones:

- Decision [0013](0013-product-scope.md), item 2, left "a second scheduler in the app" out of the first build. That part comes back, as 0013 allows ("a part of decision 2 comes back when the owner's own use asks for it"). It is not a second scheduler: the one job queue of the service keeps the clock.
- Decision [0007](0007-the-runner-owns-its-threads.md) says: "Scheduled agents, webhook agents and ticket agents start work on the host only, never on the Mac." For an automation, the service decides when, and the runner that the owner names does the work. The rule of one writer for each thread does not change.

Amended on 2026-12-27. Event triggers come now, from a poll of the runner, and the floor of 1h in item 7 does not hold for them (decision [0023](0023-github-events-come-from-a-poll-of-the-runner.md)).

## Question

The owner wants a saved prompt with a trigger: an automation. When the trigger fires, a thread starts or continues with no person present. Where does the run happen, what does an automation store, and how does the owner make one and read its output?

## The data

Read on 2026-12-25.

| Fact | Number or source |
|---|---|
| Comparable products that were read (official docs only) | 8: Raycast, ChatGPT and Codex, Claude, Cursor, T3 Code, Devin, Copilot, Gemini |
| Products that run scheduled work in the cloud | 6 of 8. Raycast and T3 Code run on the user's machine, and both document "must be awake" |
| Products with a floor of one hour between runs | 4 of 8: Raycast, ChatGPT (paid plans), Claude routines, the form of Claude Desktop |
| Products that state what happens to an approval with nobody present | 4. Each one pauses and waits. None states a time limit |
| Products that keep scheduled work in a view of its own | 3: Claude Desktop, ChatGPT, Gemini. Raycast and T3 Code keep it in the main list |
| The slot code of the service, with its tests | `platform/triggers/slots.ts`, 345 lines, and 1,425 lines of tests. It handles a cron rule in an IANA zone across both daylight saving changes |
| Commands that the mailbox holds for a runner whose line is closed | Up to 1,000 for each runner, with no expiry (`platform/hub/mailbox.ts`) |
| Measurements of the owner's own use of automations | None. Each limit is a guess that one setting can change |

Limits of this data: the Cursor documentation redirected to another host on the day of the read, so its claims were not checked again. The Gemini page states no time zone rule.

## Decisions

| # | Decision | Options that lost | Why |
|---|---|---|---|
| 1 | **The service fires, and a runner that the owner names runs the thread.** The mailbox of the hub holds the command while that machine is offline. The run place is a field that holds a runner id | Build the host runner first. Run as a service agent with no thread | The mailbox already holds a command for a runner that is offline, and can take one back. The provider sign-in and the owner's folders are on the Mac. Decision 0014 puts the host runner last. A run with no thread cannot give a card, a continued thread or a fresh session. The cost: a run is late when the machine sleeps, and the history says so |
| 2 | **One word: automation.** A reminder is the light kind of automation. A trigger is the field that says when it fires. "Schedule" means only the time rule in a time trigger | Separate concepts for reminders and schedules | 8 of 8 products show scheduled work in one list |
| 3 | **The stored schedule is a cron rule with an IANA time zone.** "Once" is a local date and time with a zone. The zone comes from the device that made the automation | An RFC 5545 rule. Presets only | One slot engine, already proven on daylight saving. `cronstrue` writes the words. The trigger has a rule type, so another rule type can join later |
| 4 | **Two weights.** A reminder sends a push and adds a line to a thread, and no model runs. An automation runs an agent | A model turn for each reminder | A model turn that repeats one sentence spends the subscription for nothing |
| 5 | **Memory: the thread, and a note for each automation** of at most 4,096 bytes | The continued thread only. None | A fresh session with a note keeps the context small, and still lets a run report only what changed. The note follows the reminder note of today |
| 6 | **Three result places:** a new thread each run, one thread that continues, one thread with a fresh session each run. The default is the third | One fixed place | Six products offer a new thread, five or six a continued one. The third gives one row in the list for each automation |
| 7 | **Limits: at least 1h between runs, at most 24 runs a day for each automation, at most 20 active automations.** Each is a default that the owner can change in Settings | 15m and 48 a day. No floor, a cap only | Four of eight products use a floor of one hour. Raycast holds 20 for each device |
| 8 | **An ask with nobody present waits with no limit.** It sends a push, shows in Needs you, and the automation starts no new run while it waits. One more push goes each day | Deny after 24h. Never ask in an unattended run | Each product that documents this pauses and waits. It is the rule of each thread today |
| 9 | **Missed times fold into one catch-up run.** A run does not start while the last run of the same automation still works. A command that waits for more than 12h is taken back | One run for each missed time, as the scheduler of today does | Raycast folds the same way. 12h is the window of a reminder wake today |
| 10 | **A quiet run settles with no alert and no unread dot.** The agent says so with a tool call | An alert for each run | Only one product documents quiet runs, and a watch that runs each hour is useless without them |
| 11 | **The output of an automation is a thread in the owner's list, with an automation icon.** A filter that shows only such threads can come later | Hide such threads until they need the owner. A group or a stack in the sidebar | The whole difference between the options is two kinds of thread: a quiet one, and one that the owner read. A filter adds a way to look and hides nothing, so it can come later with no loss |
| 12 | **Natural language first, in each place that makes an automation.** A sentence leads, then a summary with the next three times, then each field. Enter never makes something that the owner has not seen | A form first | The owner's own pick, after the first mocks |
| 13 | **Eleven suggestions ship first**, as data. The owner added the eleventh after the first ten: it removes the worktrees of merged branches. The event triggers build added a twelfth: it reviews each new pull request | Eight. A longer list | Raycast shows 22 and Devin 21. No data shows that a longer list helps |
| 14 | **Time triggers first.** The trigger field takes an event trigger later. Event text reaches the agent as untrusted data | Events in the first build | Seven products have event triggers. The record is shaped for them now |

## The screens

The owner picked one direction for each screen from hi-fi mocks, after a design pass:

| Screen | The pick |
|---|---|
| The Automations page | A sentence field, then a grid of suggestions, then one list |
| The form | "Say it, then check it" |
| The card in a thread | A receipt: one labelled line for each fact, with the next time and its zone as the heaviest line |
| The detail view | Two columns: the settings and the note, beside the run history |
| The sidebar | A row "Automations" at the top, beside Needs you, with no count |

No competitor data exists for the card after a sentence. That point comes from the owner's own use of a comparable tool, where prose hid a wrong time zone.

## Consequences

- The service gets a sender of its own in the thread protocol, a command that adds a line with no turn, and a field that starts a fresh session. Each goes through the protocol spec (decision 0014, item 5).
- The model call that reads a sentence outside a thread runs on a runner, because the provider sign-in is there. With the runner away, the form opens with its fields.
- An app with no hub has no automations: the one scheduler is on the service.
- A run waits for its machine. A machine that is always on, added over SSH (decision 0020), can be a run place after it pairs with the hub.

## What is not measured

- How often the owner's Mac is asleep at a due time.
- How many runs a day the owner's subscription can carry.
- Whether a filter for the threads of automations is needed.

## What can reverse it

A host runner that speaks the thread protocol makes the host a run place, with no change to the record. Runs that are late too often on the owner's Mac are the sign to build it, or to pair a machine that is always on.
