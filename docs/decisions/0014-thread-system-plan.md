# 0014: Plan decisions for the thread system

Status: the owner made these picks on 2026-12-19, in a review of the list of specs. The owner approved the record for the repository on 2026-12-20.

Amended on 2026-12-28. The hub copy goes with the hub. The host runner of items 2 and 4 is not needed (decision [0024](0024-tiller-needs-no-server.md)).

## Context

Decisions 0007 to 0013 give one system: threads that a runner owns, a hub that has a copy, a desktop shell, and one note mechanic. This record keeps the choices about how the system is specified and built, with the option that lost.

## Decisions

| # | Decision | Options that lost | The data |
|---|---|---|---|
| 1 | **Eight specs, one for each part**: the thread protocol, the runner on the Mac, the hub copy and the mailbox, sign-in and pairing, more drivers, tools for threads, the desktop shell, and notes on any output. The host runner, the screens of a thread and the phone app get a spec later | Five larger specs. One spec for the whole system, with waves | Each of the eight has a "done when" that passes or fails alone. The 11 spec folders of the repository have a median of 18 KB and 8 issue files, and the four older specs in one file are 75 KB to 200 KB. No measurement shows that a small spec gives fewer defects |
| 2 | **The order of the build is "Mac first"**: the protocol, the runner with the Claude driver, tools for threads, the desktop shell, sign-in and then the hub copy, the Codex and ACP drivers, the host runner. Notes run beside the others, after the protocol | Hub first, with the host runner as the first runner. One thin line through each part first, then each part in full | Most of the owner's work starts at the Mac (decision 0007), and that path works after two steps. The cost: the phone gets nothing new until the hub copy |
| 3 | **The protocol build proves the copy early.** It has a test in which a second reader copies a log and a mailbox feeds it | No such test before the hub part | The size of the work in decision 0007 is not measured. This test checks its main rule before the hub part exists |
| 4 | **The host runner moves to the rule of one writer last**, in a spec of its own | With the hub copy, as the first runner that the hub copies | The host path works, and it recovers from a restart today: the recovery code resumes a run from its log. The executor is 3,617 lines, and each run of the host goes through it. The cost: two kinds of thread in the hub for some time |
| 5 | **The wire is frozen, the screen is not.** Work on the chat UI goes on. A change to `chat/protocol` goes through the protocol spec | A freeze of the chat UI too. No freeze | The desktop shell shows the web UI of today, and the chat parts take the state of the client as props (decision 0005). The protocol is the one file set that both lines of work change |
| 6 | **Effect gets a trial in the runner.** The first task of the runner build writes the queue of a thread two times, plain and with Effect, against the same tests. The result decides for the runner. The wire stays plain in each case (decision 0011) | Plain TypeScript with no trial. Effect for the whole runner with no trial | 49 of the 266 test files of agents wait on real time, and Effect has a test clock. agents holds no Effect code. No data shows whether agents write Effect 4 code with fewer errors or with more. The trial is the one option that gives data |
| 7 | **The specs use the name "agents" for now.** The final name is a task of its own, before the first build of the desktop app | "agents" for good. A new name now | No spec before the desktop shell needs the final name. The id of the Mac app and the scheme of a thread link start with the desktop shell, and both reach other machines |

## Consequences

- Until the hub copy is built, a thread on the Mac shows only in the app on that Mac.
- The trial of decision 6 compares three things: the number of tests that wait on real time, the errors that a review finds, and the lines of each version.
- No step has a time estimate. No measured base exists for one.
