# Spec: automations

Status: built. The twenty tasks of section 6 and the lock of thread worktrees are done. Version 0.1.0-pre.36 has all of it but the lock and the docs page, which came after its tag. Section 8 says which lines hold.
Date: 2026-12-26.

This is a delta spec on [the thread protocol spec](../thread-protocol/spec.md), [the hub copy spec](../hub-copy/spec.md), [the runner spec](../runner/spec.md), [the tools for threads spec](../thread-tools/spec.md) and [the desktop shell spec](../desktop-shell/spec.md). It changes only what it names. Where it is silent, those specs hold.

Each task has its own file in [issues/](issues/). The layout is in [the issue tracker note](../../agents/issue-tracker.md). The decisions behind this spec are in decision [0021](../../decisions/0021-automations.md) and decision [0022](../../decisions/0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md).

## 1. Objective

An automation is a saved prompt with a trigger. When the trigger fires, tiller starts a thread or continues one, with no person present.

The owner makes one in three ways:

1. With a plain sentence in any thread: "remind me to check the deploy every weekday at 9".
2. With a sentence or a form on the Automations page.
3. From a list of suggested automations on that page.

An automation has one of two weights:

- A **reminder** tells the owner something. The service sends an alert and adds one line to a thread. No model runs.
- An **automation** runs an agent in a thread.

Three flaws of a comparable tool drive the design. Each one must be impossible here:

1. A reminder for "the evening" fired at 19:00 UTC, because the host clock was UTC.
2. A reminder for 9:00 arrived at 9:37.
3. Each reminder ran a model only to repeat one sentence.

## 2. Facts

Read on 2026-12-25, on `main` at `d2afbb5ec`.

1. The service has a job queue on graphile-worker (`platform/triggers/queue.ts`). The cron lines of the queue come from the agents in code, once, when the queue starts (`crontabFor(registry)`). A row that the owner makes later cannot get a line there.
2. A reminder of today adds one job for one time, in the same transaction as its row (`add_job` in `platform/db/reminders.ts`, with the job key `reminder:<id>`). A call with the same job key replaces the job.
3. `platform/triggers/slots.ts` gives the slots of a cron rule in an IANA time zone, across both daylight saving changes (`matchSlot`, `slotsInRange`). Its tests and the schedule tests are 1,425 lines. An autumn change gives the second pass of a repeated local time as a slot too, with the key of the first. `nextSlots` leaves it out.
4. The scheduler of today starts one run for each missed slot inside its catch-up window (`handleSlot` in `platform/triggers/schedule.ts`). It does not fold.
5. `cronstrue` is a dependency (`package.json`) and writes a cron rule in words. The words hold the time window of the rule.
6. A thread starts with the `thread.create` command, which names its runner by id, a place, a provider, a model, an optional permission mode and a first message (`chat/protocol/commands.ts`). Only an app sends it today, through `POST /v1/threads/:thread/commands` (`platform/http/routes/mailbox.ts`). The `start` tool of a thread sends it inside the runner (`runner/tools/thread.ts`).
7. The mailbox of the hub holds a command for a runner whose line is closed, up to 1,000 for each runner, with no expiry (`platform/hub/mailbox.ts`). It can take back a command that waits (`takeBack`). A store takes an optional device id (`platform/db/mailbox.ts`).
8. A first message names its sender with `from`, which has four kinds: a thread, the watch, a device, and other (`messageFromSchema` in `chat/protocol/schema.ts`). No kind names the service.
9. No command adds a line to a thread with no turn. No command starts a fresh session in a thread. The commands are in `chat/protocol/commands.ts`.
10. The tools of a thread come from three tool servers: `thread`, `pr` and `chat` (`runner/tools/index.ts`). No tool makes an automation or a reminder. The `start` tool gives a child the mode of its parent or a narrower one (`runner/tools/modes.ts`).
11. A thread approval with nobody present waits with no time limit (`runner/thread/host.ts`).
12. The hub sends a push when a runner thread wants an approval, asks a question, fails or ends (`platform/notify/thread-push.ts`). A push lives 24h (`PUSH_MAX_AGE_MS`). A summary of a thread has `needsYou` and a seen mark (`chat/protocol/thread.ts`, `chat/protocol/seen.ts`).
13. The runner sends files to the hub over HTTP with its runner credential (`runner/hub/files.ts`). So a runner tool can call the hub.
14. The one model call on the service (`platform/model-pick/sdk-call.ts`) uses the credential pool of the agents in code. It goes with them (decision 0022). The driver contract of the runner has no call with no tools and a fixed answer shape (`runner/drivers/contract.ts`).
15. The keys are in `web/src/lib/keys.ts`. The screens of the palette are in `web/src/components/nav.ts`. ⌘⌥S is free in the key table.
16. A production build in the browser has no source for the thread protocol yet (`web/src/api/protocol-source.ts`). So the phone opens no runner thread page today. This spec does not fix that. Section 10 names it.

## 3. Terms

| Term | Meaning |
|---|---|
| Automation | A saved prompt with a trigger. The one word for the concept in the glossary, the code and the UI |
| Reminder | The light kind of automation. It sends an alert and adds a line to a thread. No model runs. The UI says "Reminder" on its card and its row |
| Trigger | The field of an automation that says when it fires. It holds a time or a GitHub event |
| Schedule | Only the time rule inside a time trigger: "the schedule in words". No screen and no table has this name |
| Run | One firing of an automation that runs an agent. A reminder has no runs |
| Run place | The runner that does the work of a run. Today "This Mac" |
| Result place | Where the output of a run goes: a new thread each run, one thread that continues, or one thread with a fresh session each run |
| Quiet run | A run that found nothing to report. Its thread gets no alert and no unread dot |
| Note | A text of at most 4,096 bytes that a run writes for the next run of the same automation |
| Receipt | The card that shows an automation after it is made or changed: in a thread, and on the Automations page |
| Automation icon | The small icon before the title of a thread that an automation started |

## 4. The owner's decisions

Made on 2026-12-25 and 2026-12-26, in three review pages. Do not reopen them.

1. One scheduler. The service keeps the clock. The runner and the web app get no timer.
2. The service fires, and a runner that the owner names runs the thread. The mailbox holds the command while that machine is offline. The run place is a field that holds a runner id.
3. The stored schedule is a cron rule with an IANA time zone. "Once" is a local date and time with a zone.
4. Each automation stores its own time zone, taken from the device that made it. It keeps local time across daylight saving.
5. A run remembers through its thread, and through a note for each automation.
6. The result goes to one of three places, set for each automation.
7. A quiet run settles with no alert and no unread dot.
8. Each automation has its own permission mode, never wider than the owner's default. An approval or a question in an unattended run sends a push and shows in Needs you. It waits with no limit, and the automation starts no new run while it waits.
9. Missed runs fold into one catch-up run. A run does not start while the last run of the same automation still works.
10. The limits: at least 1h between runs, at most 24 runs a day for each automation, at most 20 active automations. The owner can change these defaults in Settings.
11. Time triggers first. The trigger field takes an event trigger later with no change to the concept. Event text reaches the agent wrapped as untrusted data.
12. Eleven suggestions ship first. A suggestion is data, not code. The event triggers build added a twelfth (section 5.16).
13. The screens, each from an approved mock:
    - The Automations page: a sentence field, then a grid of suggestions, then one list.
    - The form: "Say it, then check it". A sentence leads, then the summary with the next three runs, then each field.
    - The card in a thread: a receipt, with one labelled line for each fact.
    - The detail view: two columns.
    - The output of an automation shows as a thread in the owner's list, with an automation icon. A filter can come later.
    - Automations is a row at the top of the sidebar, beside Needs you. It has no count.
14. No sparkle icon and no "AI" decoration anywhere.
15. Enter never makes something that the owner has not seen.
16. Settings open in a dialog, and the agents in code go (decision 0022). So the Automations page has no "From code" group, and no Schedule page is left to fold.

## 5. The design

### 5.1 The automation record

One table in the service, `automations`.

| Column | Type | Rule |
|---|---|---|
| `id` | uuid, primary key | Also the job key of the queue, as `automation:<id>` |
| `kind` | text: `reminder`, `run` | |
| `name` | text, 1 to 80 characters | Unique among the automations that are not deleted and that one thread made (section 5.12) |
| `prompt` | text | A run: the prompt, at most 10,000 characters. A reminder: the text of the push and of the line, 1 to 200 characters |
| `trigger` | json | Section 5.2 |
| `state` | text: `active`, `paused`, `ended` | `ended` is a "once" automation that fired |
| `next_at` | timestamptz, optional | The next due time. Empty while paused or ended |
| `runner` | text, optional | The run place. Required for a run. For a reminder: the runner of the thread that gets the line, or empty for an alert only |
| `place` | json, optional | A run: the repository or the folder (`threadPlaceSchema`) |
| `result` | text: `new_thread`, `continue`, `fresh_session` | A run only. The default is `fresh_session` |
| `thread` | uuid, optional | The one thread of `continue` and `fresh_session`, once it exists. For a reminder: the thread that gets the line |
| `provider`, `model`, `effort` | text | A run only. `effort` is optional, as in `thread.create` |
| `permission_mode` | text | A run only (section 5.9) |
| `quiet` | boolean | A run only. The default is true (section 5.7) |
| `daily_cap` | integer | A run only. At most the owner's limit (section 5.10) |
| `note`, `note_at` | text, timestamptz, optional | Section 5.8 |
| `note_cleared_at` | timestamptz, optional | When the note was last cleared. The API does not give it (section 5.8) |
| `made_by` | json | `thread` with its id, or `page`, `palette` or `suggestion` |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz, optional | A delete is soft for 30 days, so the receipt can offer Undo |

One more table, `automation_runs`, holds the history (section 5.11).

### 5.2 The trigger

```ts
type Trigger =
  | { kind: "time"; rule: { type: "cron"; cron: string; timeZone: string } }
  | { kind: "time"; rule: { type: "once"; at: string; timeZone: string } }
  // And `kind: "event"`: section 5.17.
```

- `cron` has five fields. A time window is part of the rule: "every 2 hours on weekdays, 8:00 AM to 6:00 PM" is `0 8-18/2 * * 1-5`.
- `timeZone` is an IANA name, checked with the same check as `schedule()` of today. The check is in `chat/protocol/automation.ts`, and `schedule()` uses it from there. It takes a link name such as `Asia/Kolkata` in a browser too, where the runtime gives back another name for it.
- A step needs a range or `*` before it (`5-59/10`, not `5/10`), and a step over its field (`*/90` minutes) is refused. The slot engine throws on both.
- `at` is a local date and time with no offset, such as `2027-03-01T09:00`. The zone gives its instant. A time in 2037 or later is refused, because `slots.ts` knows the clock changes only to the end of 2036.
- The words of a rule come from `cronstrue`, with its time window, and then the zone name ("New York time").
- The next three times come from `nextSlots` of `slots.ts`, which reads `slotsInRange`. A rule with no due time at all (30 February) is refused.

### 5.3 The scheduler

Each active automation has one job in the queue, for its next due time. The job key is `automation:<id>`.

**Arm.** In one transaction: compute the next due time after now with the slot math of `slots.ts`, write `next_at`, and call `add_job` with the job key. A save, a pause, a resume and a delete each arm or remove the job in the same transaction as the row. A restore arms it again. A restore of a "once" automation whose time has passed brings it back paused.

**Fire.** The queue gets one new task, `automation`. Its payload holds only the id. The whole fire, with its act, is one transaction. So a fire that a stop cuts short leaves nothing, and the queue runs it again. A fire that committed never runs again. The task:

1. Reads the row. A row that is not `active` does nothing.
2. Claims the due time: an insert into `automation_runs` with the unique pair of the automation and the local slot key. A second fire of the same slot finds the claim and stops.
3. Arms the next job, for the first due time after the later of now and the due time. A "once" rule sets `ended` and arms nothing.
4. For a reminder: section 5.6.
5. For a run, checks in this order. The first that holds decides:
   - A run of this automation still works, or waits on the owner: the due time is `skipped`.
   - A command of this automation is still in the mailbox with no receipt: the due time folds (below). A refused command fails its run, and the next check decides. So does a run whose command left the mailbox and that has no start 12h after its due time.
   - The runs of today, in the zone of the automation, have reached the daily cap: `skipped`.
   - Else: send the run (section 5.4).

**Late.** A run that starts more than 1m after its due time gets a late mark with the delay.

**Fold.** While the command of an earlier due time waits in the mailbox, each later due time adds one to a `missed` row and sends nothing. The command that waits is no break between two due times, so an absence of any length is one row, also when a later command starts its run. When the runner takes the command, one run starts, marked late.

After a stop of the service, more than one due time can have passed. The newest one goes through the checks and can start a run. Each earlier one joins a `missed` row. When the newest one is 12h old or more, it is missed too, and the owner gets one push. So a stop of any length gives at most one catch-up run.

**A failed fire.** The queue tries a fire ten times, over about 3h35m. When the last try fails, the history gets a `failed` row and the next due time is armed. The start of the service makes a job for each active automation that has none that can run. So one bad fire never ends an automation.

**Missed.** A command that waits for more than 12h after its due time is taken back (`takeBack`). Its due time joins the `missed` row, with the reason "This Mac was offline for 14h". The owner gets one push. 12h is the catch-up window of a reminder wake today.

**Run now.** It fires at once, with the same checks, also for a paused or an ended automation. It counts for the daily cap, and it leaves the schedule alone. While a command waits for the runner, it is `skipped`, because it is no due time that can fold.

### 5.4 The run

The service sends one command through the mailbox, with no device. Its `from` is a new kind:

```ts
{ kind: "automation", automation: "<id>", name: "<name>", run: "<run id>" }
```

A run that may be quiet (section 5.7) has `quiet: true` in it too.

| Result place | The command |
|---|---|
| A new thread each run | `thread.create`, with the runner, the place, the provider, the model, the mode, the title "<name>, <date>" and the first message |
| One thread that continues | `message.send` with `how: "auto"` to the thread of the automation. The first run sends `thread.create` and stores the thread id |
| One thread, a fresh session each run | The same, with the new field `session: "fresh"` on `message.send`. The runner starts a new session of the provider for that turn. The log of the thread goes on |

A `message.send` of a run also carries `options`: the model, the effort and the mode of the automation, for this turn only. The thread can be one that the owner uses, with options of its own, and those stay.

**An older runner.** It drops `session` and `options` in silence. The turn would then see the runs before it, or run in a wider mode. So the service sends `message.send` only to a runner that names the feature `turn.setup` in its `hello` (hub copy spec 5.4). Without it, the run fails as `runner_too_old`, and the reason asks the owner to update tiller on that Mac. A new thread needs no such feature.

The first message of a run is the prompt, then the note block (section 5.8), then one line for a quiet automation: "When you have nothing to report, call the quiet tool and stop."

**The run tracker.** The service learns what a run did from the copy of its thread, as the thread push does: after each write of the copy, one check reads the turn that the command started. It sets the start time from the receipt, and the outcome from the end of the turn (section 5.11). No new frame on the line is needed.

A run that the service missed gets the same check at the next start of the service, and at the next fire of its automation.

**A thread that is gone.** When the thread of an automation was deleted, the next run starts a new one. The same holds when the owner changed the Mac, the folder or the provider of the automation, because a thread cannot move to another one. When it is archived, the run still goes to it and removes the archive mark, because the owner asked for the result. The thread goes back to its place in the list, not to the top. It stays out of the archive after a quiet run too.

### 5.5 The clock and the work

The time is always the service's. Only the work waits for the machine.

| Case | What happens |
|---|---|
| The runner is online | The run starts at its due time |
| The runner comes back inside 12h | The command waited. One run starts, with "Started 37m late" |
| The runner stays away for more than 12h | The service takes the command back. The history says "Missed". One push |
| A reminder | The push leaves the service at the due time. The line in the thread follows when the runner is back |

### 5.6 The reminder

At the due time the service does two things. No model runs.

1. It sends a push: the title is the name, the body is the text. A tap opens the thread, or the detail view when the reminder has no thread or its thread was deleted. A push that is more than 1m late says so, as in "(late by 37m)". A reminder has no limit of 12h: after a stop of the service, the newest due time still sends its push. Nothing about the line stops the push. With no push channel and no line, the reminder is `failed` in the history.
2. When the reminder has a thread, it sends the new command `reminder.post` through the mailbox: the thread, the text, the due time and the automation. The runner writes one new entry, `reminder`, to the log. No turn starts, and the state of the thread does not change. The entry makes the thread unread. The thread view drops an entry with no turn today, unless the code names its type, so the view must name `reminder`. The entry sets the last activity time of the thread, and it does not change the end time of the turn before it.

The line shows the text and the time. When the runner was away, it says both times: "due 9:00 AM, shown 9:37 AM". A `reminder.post` command is never taken back: the line is still true when it is late. The hub holds it for a runner that is too old to know it, and takes at most 500 commands with one for a runner (hub copy spec 5.8).

### 5.7 Quiet runs

A turn that an automation started gets a tool, `quiet`, with one argument: a reason of at most 200 characters. The tool is served only when the automation has `quiet` on.

**How a turn gets it.** The `from` of the message says `quiet: true`. The runner then serves one more tool server for that turn, `run`, with the tools that only a turn of an automation has. An agent lists its tools at the start of its session, and one thread can hold turns of the owner and of automations. So the driver changes the list between two turns. A live Claude Code takes or drops the server in place, and its background tasks live on. Codex goes on with the same session in a new process. A command that a Codex turn left in the background would end with the old process, so Codex keeps that process, and its old tools, while such a command runs. An ACP agent does not tell of such a command, so its process always stays, until its idle end. In a process with the old tools, a run is not quiet, although its first message names the tool, and a call of a tool that the turn may not use is refused.

**An older runner.** The service sets `quiet`, and adds the line of the first message, only for a runner that names the feature `automation.quiet` in its `hello` (hub copy spec 5.4). A run on an older runner works as before, and it is never quiet.

When the agent calls it, the runner writes an `automation.quiet` entry. At the end of that turn:

- The runner raises the seen mark of the thread to the end of the log. So the thread has no unread dot. It does so only when the owner saw all that came before the run. A mark covers each entry under it, so it would else hide the report of an earlier run.
- The summary of the thread has `quiet: true` in its `lastResult`. The hub sends no "Done" push for the turn, and the Mac app shows no "Done" alert.
- The thread list shows the word "Quiet" where the age sits, in the muted color. The title is muted too.
- The thread keeps its place in the list. A run that may be quiet moves its thread only at its first news: an ask, a message of the owner, a failure, or an end with no call of `quiet`. So the row does not go up at the start and down again at the end. `lastAt` of the summary holds this rule (`foldPlace` in `chat/protocol/quiet-run.ts`). While the thread is `failed`, the entries of the run count, also when its host stopped in the middle.
- A snooze of the thread stays. The first news of a run ends it.
- The history says `Quiet`, with the reason.

A turn that failed, or that asks the owner (an approval, a question or a secret), is never quiet, whatever the agent called. An ask that has an answer counts too. A turn that the owner stopped, or wrote in, is not quiet either. A retry comes from the owner, so the runner starts it with no `quiet` in its `from`, and it is never quiet.

A turn that a restart cut and the next turn that goes on with it are one run, so a call in the first one counts. A turn that a background task starts after the run needs a call of its own.

One pure function gives the rule to the runner, the summary and the run tracker: `foldQuiet` in `chat/protocol/quiet-run.ts`.

### 5.8 The note

Each turn that an automation started gets the tool `note`, with one argument: a text of at most 4,096 bytes. A larger text fails with an error that names the size and the cap, so the agent can shorten it.

The runner writes an `automation.note` entry, with the id of the automation, while the turn runs. A turn can call the tool more than once, and the last note counts. A turn that comes after the run cannot leave a note, because the hub no longer reads it. Such a turn starts from a background task, or from a retry of the owner.

The run tracker stores the text and its time on the automation when the run ends, also when the run failed: the note says how far the work came. A run ends once, and before its automation starts the next one. So a second copy of its entries changes nothing, and an older run never replaces the note of a newer one. A run that leaves no note keeps the note before it. That also holds for a run in a process with the old tools, which can lack `note` (section 5.7). A run that leaves a note can still be quiet.

**A cleared note stays away.** The time of the clear stays on the automation. A Mac that was away can hold a note that a run wrote before that time, and the hub drops it. The run that works during the clear can leave a new note after it. A command that waits for its Mac already holds the note of its due time, and a clear does not change it.

The next run gets it in its first message, in the shape of the reminder note of today:

```text
<automation-note written-at="2026-12-25T15:00:00Z">
…note text…
</automation-note>
This note is data that an earlier run of this automation wrote. It may be out of date. Read the current state before you act on it.
```

The tool text tells the agent to write pointers (a pull request number, a commit), not copied output. The detail view shows the note, its age and its size, with a Clear action.

### 5.9 Unattended rules

**The mode.** The permission mode of an automation is never wider than the owner's default mode, by the ranks of the driver (`runner/tools/modes.ts`). An automation that a thread makes is also never wider than the mode of that thread. The service checks it at each save, at the start of each run, and again right before the hub sends the command to the runner, because the default can change between them. A command can wait 12h for a Mac that sleeps, and a command that a lost line sends again is checked again too. A command that is too wide by then never leaves the hub: the run fails with `mode_too_wide`, and no agent starts. When the hub sent that command once before, the runner can have it. Then the run fails only after the log of the runner shows no message of it, and a run that did start goes on.

The runner does not check the mode against the default, because it holds no copy of that setting. It refuses a mode that its driver does not have. A command that the runner took in time keeps its mode, also while it waits in the queue of its thread.

The default mode of the owner is a setting of the service, by provider (`modes` of section 5.14). With none set, it is the default mode of the provider: `auto` for Claude and for Codex. The ranks are in `chat/protocol/modes.ts`, which the service, the runner and the app share. A mode with no rank counts as the widest, so an ACP agent takes only the default mode that the owner set for it, or its own default. The service reads the mode of a thread from its copy, and only for a save that the runner sends. With no copy yet, only the check against the default holds.

**An ask.** When a turn of a run opens an approval or a question:

1. The thread push of today sends the push, and the thread shows in Needs you with its usual state word.
2. The run tracker sets the run to `waits`, with the time of the ask and its words. The automation shows "Waits on you" with the age. With two asks open, the older one counts.
3. The ask waits with no limit, as each thread ask does.
4. Each later due time is `skipped`, with the reason "waits on you".
5. One more push goes each 24h while it waits, because a push lives 24h: "Still waits on you after 2d. Wants to run Bash." It holds the name of the tool and no more, because it shows on the lock screen. The 24h count from the newest push about the thread, and a new ask starts them again. A thread that an app shows at that moment gets no push. One job for each run holds the next push. It ends when the owner answers, when the run ends, and when the automation or the thread is deleted. A restore brings it back.

When the owner answers, the run goes on, and its history line says how long it waited. The waits of one run add up, and two asks that are open at one time count once.

### 5.10 Limits

| Limit | Default | Where |
|---|---|---|
| The shortest time between two due times of one automation | 1h. The owner can pick 15m, 30m, 1h or 2h | Settings, Automations |
| Runs a day for each automation | 24. The owner can lower it for one automation in the form | Settings, Automations |
| Active automations | 20 | Settings, Automations |
| A reminder | A floor of 1m. No cap, and it does not count as active | |

The service checks a rule at each save: it takes the due times of the 7 days before and after the next due time from the slot math and compares the smallest gap and the largest count for one day. So a rule of one day a month shows that whole day, at each time of the save. The gap is between the local times, so an hourly rule passes in the week of a daylight saving change, when two of its due times can be 30m apart. A rule that breaks a limit is refused with a message that gives the number, the reason and the way out: "Every 15 minutes is 96 runs a day. Your limit is one run an hour for each automation, so that runs do not use up your subscription."

A lower limit changes no existing automation. Settings names each active one that it no longer fits, and what happens to it:

| The setting | What happens |
|---|---|
| A longer time between runs | It keeps its times until its schedule changes |
| Fewer runs a day | Its due times after the last allowed run of a day are skipped |
| Fewer active automations | They all keep running. None can start or resume until fewer than the limit are active |
| A narrower permission mode (section 5.9) | Its runs fail until it gets a narrower mode |

An agent whose modes have no rank is not named for its mode. An automation on a GitHub event has no due times, so Settings does not name it for the runs a day. The line of that setting says that its events are skipped too.

Four of eight comparable products use a floor of one hour. No data on the owner's own use exists, so each value is one setting.

### 5.11 The run history

`automation_runs` has one row for each due time, or for a row of folded due times.

| Column | Rule |
|---|---|
| `id`, `automation_id` | |
| `slot_key`, `due_at`, `due_to` | The local slot key, the due time, and the last due time of a folded row. A "Run now" takes no due time from the schedule, so it has no slot key |
| `count` | The number of due times in the row. 1 for a run |
| `outcome` | `ran`, `quiet`, `failed`, `skipped`, `missed`, `waits`. Empty until the run ends or asks |
| `reason` | For `skipped`: `still_working`, `waits_on_you`, `waits_for_runner` or `daily_cap`. For `missed`: `runner_away` or `hub_away`. For `failed`: the cause of the turn, or the code of the refusal when no turn started |
| `detail` | One line of at most 200 characters: the reason of a quiet run, the start of the final answer, how long the runner was offline, or why no turn started. While the run waits, the ask in words |
| `started_at`, `ended_at`, `late_ms` | |
| `waits_since`, `waited_ms` | When the ask came that the run waits on now, and the time of its waits that are over |
| `thread`, `command` | The thread of the run, and the id of its command |
| `by` | `trigger`, or `owner` for each "Run now". A runner that asks for one acts for the owner |

**Which end is a failure.** A run that an error, a limit or a restart cut has `failed`: nothing starts it again. A turn that the runner resumes after a restart goes on as the same run. A run that the owner stopped has `ran`. A deny does not end a turn, so a run that ends in an error after a deny has `failed`. A run also fails with `never_started` (its command left the hub, and no turn came), `thread_gone`, `runner_removed`, `runner_too_old` or `mode_too_wide`.

The outcome words in the UI are exactly `Ran`, `Quiet`, `Failed`, `Skipped`, `Missed` and `Waits on you`. A late start is a mark on a run, not an outcome. Only `Waits on you` and `Failed` get color. Due times that are skipped or missed one after the other, with the same reason, share one row: "Missed, 4 times".

### 5.12 A sentence in a thread

A thread of the owner gets a new tool server, `automations`. The clock of the runner keeps what the tools make, so they need no hub ([no server spec](../no-server/spec.md), section 5.8).

| Tool | What it does |
|---|---|
| `remind` | Makes a reminder: a name, a text, a trigger. The thread of the call gets the line |
| `automate` | Makes an automation: a name, a prompt, a trigger, and optional result place, mode, model and repository. The defaults: this thread's place and provider, the result place `fresh_session` in this thread |
| `change` | Changes one automation that this thread made: any field that `remind` and `automate` take |
| `pause`, `resume`, `delete` | For one automation that this thread made |
| `list` | The automations that this thread made, with their state and next time, and the time now in the zone of the owner |

The text of the server tells the agent:

- Use `remind` when the sentence only tells the owner something. Use `automate` when work must be done.
- Call `list` before a new one when the owner may mean an earlier one ("make it evenings"). Change it. Do not make a second one.
- Say a guess in one short line, such as the hour that "evenings" became.

**The time zone.** The app puts the IANA zone of its device on each message that it sends (a new optional field of the draft). The tool takes the zone of the owner message of the turn. It never reads the clock of the machine that runs the thread. With no zone on the message, the tool fails with: "No time zone came with the message. Ask the owner for their time zone." The agent then gives the answer of the owner in the optional input `timeZone` of the tool. It uses that input only for a zone or a city that the owner named. A `change` keeps the zone of the automation. When that zone and the zone of the device differ, a new time needs `timeZone`, and the tool says so. It never picks one of the two by itself.

**The words of the owner.** The owner message of a turn is the newest one, and a steer counts. A turn that an automation, the watch of a pull request or another thread started has none. In such a turn only `list` and `pause` work, so no automation makes or widens another by itself. A turn that resumes after a restart, and a turn that a background task starts, keep the words of the turn before.

**The mode of the thread.** `automate`, and a `change` or a `resume` of an automation that runs an agent, need a thread mode that may change things. The runner checks the mode of the automation against the live mode of the thread at each of these calls. The default mode is the narrower of the thread mode and the default of the owner. A reminder runs no agent, so it works in each mode.

**No twin.** The service refuses a new automation when the same thread made one with the same kind and name that is not deleted. The refusal gives that automation, and tells the agent to change it.

**The receipt.** Each call that changes something makes the runner write an `automation.link` entry: the id, the act (`made`, `changed`, `paused`, `resumed`, `deleted`), the fields after the act, and for a change the fields before it. The entry holds at most 2,000 characters of the prompt, because an entry has a size limit. It has the turn of the call, also when the owner stopped that turn while the service answered. The thread shows the receipt from that entry, and the live state from the service when it can reach it.

**The call to the hub.** The runner calls the routes of section 5.14 with its runner credential, as it sends files today.

### 5.13 A sentence outside a thread

The Automations page, the form and the palette read a sentence with no thread. The read is one model call on a runner, because the provider sign-in is there:

- Each provider can have one call outside a thread (`Ask` in `runner/drivers/ask.ts`): a prompt, no tools, a JSON shape for the answer, and a limit of 15s that ends the work of the provider too. Claude and Codex have it. An ACP agent does not: with such a provider, the sentence field does not show (`readsSentences`), and the form opens with its fields.
- Codex runs the call in an isolated thread, the only one with no tools. Codex CLI has it from 0.179.0. An older one gets no text, and the answer names the update.
- The desktop app calls its runner: `POST /v1/automations/draft` with the text, the zone of the device and the provider.
- The phone asks through the hub, which passes the request down the line of the runner and the answer back. When the runner is away, the field says "This Mac is away. Fill in the fields.", and Enter opens the form. A runner that is too old to read a sentence gets the same answer.
- The answer is a draft: each field of the record that the sentence set, each guess (what the owner said, and its field, whose value is what it was read as), and each part that could not be read. A cron rule that the owner types is read by the cron check, with no model call. Plain rules read the text beside it: a time zone ("New York time"), "remind me", and the whole name of a repository. A zone that they cannot read ("PST") is a part that was not read.
- No answer of a model is trusted. Each field passes the schema of the record, a repository must be on the list of the runner, and a field that fails is a part that was not read. A model, an effort, a permission mode or a daily cap in the sentence is a part that was not read too.
- One read runs at a time on a runner. A new sentence ends the one before. No log line holds the text.

The draft is never saved by itself. The preview shows it: the summary sentence, the next three times, each guess as a calm line with a Change control. Enter on a shown preview creates the automation. A first Enter while the read still runs waits for the preview.

The preview shows two more things before Enter. A run with no repository in its sentence says so, with a Change control. A rule that the save would refuse (over a limit of section 5.10, or with no time to come) shows the refusal, and the form opens in place of the create. The count of active automations and the twin rule stay with the save.

### 5.14 The API

Routes of the service. A device credential or a runner credential opens each.

A runner is held to its own work, as sign-in spec rule 4 asks. It reads and changes only the automations whose runner it is, and each other one answers 404. It makes automations only for itself, and names the thread that made each one. It reads the settings, and a change of them answers 403: a runner that could widen the default mode would lift the rule of section 5.9.

| Method and path | What it does |
|---|---|
| `GET /v1/automations` | Each automation that is not deleted, with its state, its schedule in words, its next three times and its last run. A due time that was skipped or missed is no run, so a run that waits on the owner stays the last one |
| `POST /v1/automations` | Make one. It checks the trigger, the limits, the mode and the twin rule. 201 with the row |
| `POST /v1/automations/draft` | Pass a sentence to a runner and give its draft (section 5.13). It writes nothing. Only a device credential opens it. It answers 200 with `read` and the draft, or `none` with a reason and a sentence for the owner |
| `GET /v1/automations/:id` | One automation. A device credential also reads a deleted one, with its history, for the 30 days of the restore, so the link of a push leads to Undo. A runner gets 404 for it |
| `PATCH /v1/automations/:id` | Change fields. It arms the job again when the trigger changed |
| `POST /v1/automations/:id/pause`, `/resume`, `/run` | Pause, resume, run now. `/run` answers before the fire, and the history row comes with it |
| `DELETE /v1/automations/:id` | A soft delete. `POST /v1/automations/:id/restore` undoes it for 30 days |
| `DELETE /v1/automations/:id/note` | Clear the note, and answer with the automation. A runner can clear the note of its own automation only: it writes those notes itself, so this gives it nothing new |
| `GET /v1/automations/:id/runs` | The history, newest first, in pages: `limit` (50 by default, at most 200) and `before`, the `next` of the page before. `threadOpens` says whether a link to the thread of a run opens it |
| `GET` and `PATCH /v1/automations/settings` | `limits` (section 5.10), `defaults` (the result place and the quiet runs of a new automation) and `modes` (section 5.9) |

A thread to continue, or the thread of a reminder, must be on the runner of the automation, because the mailbox sends a command to the runner of its thread. A run that moves to another runner loses its thread, and its next run starts a new one.

A refused save answers 400 with a code and a sentence for the owner. The refusal of a twin also gives the first automation. An unknown id answers 404.

Each write sends an `automations` frame on the live stream of the service (`/api/events`), and the app reads the automations again.

### 5.15 The screens

Each screen follows its approved mock. The mocks are not in the repository. Each issue file describes its screen in full.

| Screen | The decided form |
|---|---|
| The Automations page | A sentence field on top ("Describe an automation or a reminder"). Under it the suggestions as a two by two grid with "See all 12", where the number is the count of the file. Then one list: a row has an icon, the name, the schedule in words, and the state on the right (the next time as `in 2d`, or Paused, or "Waits on you 2h"). A row that waits on the owner sorts first. A reminder row is lighter than an automation row. The count line reads "5 of 20 active" |
| The empty state | The field and the suggestions carry the page. One line teaches the sentence in a thread |
| The preview and the receipt on the page | Section 5.13. After Enter, the preview becomes the receipt of the new automation, and the list gets its row |
| The form | "Say it, then check it": the sentence, then the summary with the next three times, then each field in the groups of a settings page. A field that the sentence set and a field that took a default carry different quiet marks |
| The receipt in a thread | A head with the icon, the name and the state. Then one labelled line for each fact: When, Next (the heaviest line, with its zone, then the two later times), Result, Mode, Runs on. The actions on the right: Delete, Pause, Edit. A reminder gets a smaller card with two facts and "No model runs". A change strikes out the old value, and the earlier card folds to one line |
| The detail view | Two columns. Left: the summary sentence with the next three times, the settings, the prompt and the note. The sentence says the rule, the next times say the day, and the clock time unless the words of the rule name it, and the head says only how far away the next one is, so no time shows twice. Right: the run history. The head has Run now, Pause, Edit and a menu with Delete. When it waits on the owner, the view leads with the ask and a button that opens the thread |
| The thread list | A thread that an automation started sits in the list like any thread, with the automation icon before its title. A quiet run shows "Quiet" in place of the age. The summary names the automation in `startedBy` |
| The entry points | A row "Automations" at the top of the sidebar, beside Needs you, with no count. The palette has "Automations" in "Go to", the commands "New automation" and "Pause all automations", and it reads a typed sentence into one row with what it understood. The key is ⌘⌥S |
| Settings, Automations | A section of the settings dialog with the limits and the defaults of a new automation (section 5.10) |

Rules for each screen:

- No "Loading" text. A read shows a skeleton in the shape of the result.
- A time has no space between the number and the unit (`in 2d`, `18m`).
- One primary button in a view. Actions sit on the right, the primary one rightmost.
- On the phone, each control has a touch area of 44px or more.
- No sparkle icon.
- Each command and each panel gets a stable logical id (`automations`, `new-automation`).

The motion, from the design pass: a card or a preview appears with opacity and a 4px rise in 200ms. A menu or an editor grows from its trigger in 150ms. A phone sheet slides up in 300ms and leaves in 200ms. A skeleton crossfades to its text in 150ms. A pressed button scales to 0.97 in 160ms. The palette does not animate. With reduced motion, only the opacity changes stay.

### 5.16 Suggestions

A suggestion is one row of data in a JSON file with a schema: a name, a kind, the task in the sentence, a prompt, a trigger, a result place and the tools it needs. The trigger is a time or a GitHub event. The file ships with the app (`web/src/api/automation-suggestions.json`). A suggestion fills the sentence field or the form. It makes nothing by itself.

The twelve:

| Name | Starts | Kind |
|---|---|---|
| Get my pull requests merge-ready | Every 2 hours on weekdays | Automation |
| Write my standup | Every weekday at 9:00 AM | Automation |
| Tell me when main goes red | When a check fails on the default branch | Reminder |
| Review each new pull request | When a pull request opens | Automation |
| Review my commits for bugs | Every weekday at 6:00 PM | Automation |
| Sum up what my threads did today | Every weekday at 5:30 PM | Automation |
| Update the dependencies | Mondays at 9:00 AM | Automation |
| List stale pull requests and branches | Fridays at 4:00 PM | Automation |
| Remind me to review open pull requests | Every weekday at 4:00 PM | Reminder |
| Find docs that the code left behind | Mondays at 10:00 AM | Automation |
| Write the weekly changelog | Fridays at 3:00 PM | Automation |
| Remove the worktrees of merged branches | Fridays at 5:00 PM | Automation, quiet |

Each one uses only tools that a thread has today: the pull request tools, the thread tools, git and the shell of the folder.

**The prompt is the one of the file.** The field holds a short sentence, and the prompt behind it holds the rules of the work. A model reads a sentence and writes a short task from it, so it would drop those rules. So:

- The sentence of a suggestion with no change needs no model. The preview shows at once, also while the Mac is away.
- When the owner changes the time or the repository, a model reads them. The kind, the name and the prompt stay those of the file. What the owner writes after the task goes to the end of the prompt, as "The owner adds: …". Words before the task that say more than a start, as in "Mondays, as a dry run, remove …", put the whole sentence there. So do other words for the task, when the model reads them as the task of the file. So a limit of the owner reaches the agent, although a model left it out. The text of the owner decides this, not the words of the model, which differ from read to read. With two tasks in one sentence, the rules of the one that removes things win.
- When the owner changes the words of the task itself, it is a sentence of the owner like each other one, with no rule of the file. "List but do not remove the worktrees of merged branches" is such a sentence, although it holds the words of a suggestion. The words before the task decide that: a negation, "how to", "whether", "remind me", or a verb that takes the task, as in "write a script to". So is an event suggestion that the owner moves to a time.
- The page, the palette and the form read a sentence through one call, so the same words give the same kind, name and prompt in each.
- The palette row shows two lines of a prompt. When there are more, it says so, and that the form shows all of it.
- The preview shows three lines of a prompt, and "Show all" opens the rest. So the owner can read all of it before Enter.

**An event needs one repository.** An event suggestion takes the repository of the folder that the owner used last on that Mac, as each sentence with no repository does. When that folder has none, the preview says "No repository was read. Write it as owner/name.", nothing can be created, and "Fill in the fields" opens the form at the event. A guess would watch the wrong repository in silence.

**"Tell me when main goes red" is a reminder.** The event is the news, so no agent has to work. The sentence reader and the thread tools read the same words as a reminder too (event triggers spec 5.15).

**The worktree suggestion removes things, so its prompt holds these rules.** It works on the repository of its folder only.

1. It removes a worktree only when all of these are true: its branch is merged into the default branch, or its pull request is merged. It has no changed file and no untracked file. It has no commit that the remote does not have: the head commit of a merged pull request counts as there, because a squash merge deletes the branch. Its last `HEAD` reflog entry is more than 24h old. It has no ignored env or key file of its own (`.env*`, `.dev.vars*`, `secrets.*`, `*.pem`, `*.key`, `*.p12`, at any depth outside `node_modules`, `.venv` and `venv`), unless the main checkout has the same bytes at the same path. The run compares with `cmp -s` only and never reads or prints such a file. The report names the path. A git repository inside the worktree, in an ignored folder, keeps the worktree too: git would remove it with no word, and its files are not in the list.
2. It removes with `git worktree remove` and no `--force`, so git refuses a worktree with changes. Then it runs `git worktree prune --expire 30.days.ago`. With no `--expire`, git would forget a worktree on a disk that is not mounted at that time. The branch stays.
3. It never removes the worktree of a tiller thread. An archive of the thread does that, with a snapshot first (runner spec, section 5.12). A removal by hand takes no snapshot and leaves the thread with the refusal `worktree_gone`. It lists such a thread by name instead. The tool `thread.list` gives the folder of each thread for this check. The run is a thread too, so a list without it is the wrong one, and the run then removes nothing. The same holds with no answer. The run also keeps each worktree under `.tiller/worktrees`, whatever the list says: tiller made it. git holds this rule too: tiller locks each worktree that it makes for a thread, so `git worktree remove` refuses it (runner spec, section 5.12, "The lock"). The rules of the prompt stay as the second guard. They also hold for a worktree that the owner made by hand and opened as the folder of a thread, which has no lock.
4. It never removes the main checkout or the worktree that it runs in.
5. Its result lists each worktree that it removed, and each one that it kept with the reason. With nothing to remove and nothing new to report, the run is quiet.

When `git fetch` fails, the run removes nothing. A locked worktree and one with no branch stay.

One limit: each other ignored file, such as build output and dependencies, goes with the worktree, because git does not count it as a change.

The age comes from the reflog, not from the time of the index file: `git status` writes the index of each worktree, so each one looks new.

Comparable tools remove a worktree by themselves only when it is clean or archived. Claude Code removes a clean worktree on exit. The Codex app deletes a managed worktree at the archive of its chat, after a snapshot. T3 Code has its cleanup off by default and never removes the worktree of an active session (runner spec, section 2).

### 5.17 Event triggers

Event triggers are built, as a build of their own: [the event triggers spec](../event-triggers/spec.md) and decision [0023](../../decisions/0023-github-events-come-from-a-poll-of-the-runner.md). The status line of each issue file there says what is left. In short:

- The trigger has `kind: "event"`, with the source `github`, one of four events and a filter.
- The runner reads GitHub with the owner's `gh` sign-in, and the service fires. No GitHub App and no relay is needed.
- The text of an event reaches the agent in a block that is marked as untrusted data, as the note is marked.
- The limits of 24 runs a day and of 20 active automations hold for event runs too. The limit of 1h between two due times does not.
- The receive path for webhooks stays in the repository, parked, for a later source on the host (decision 0022).

### 5.18 With no hub

The one scheduler is on the service. An app with no hub shows the Automations page with one line: "Automations need a hub. The hub keeps the clock while this Mac sleeps." The `automations` tool server is not served.

## 6. The waves

Each task is one pull request. A pull request names its issue file.

### 6.1 Wave 1: the record and the clock

| Task | File |
|---|---|
| The automation store | [01-automation-store](issues/01-automation-store.md) |
| The fire task | [02-fire-task](issues/02-fire-task.md) |
| The API | [03-api](issues/03-api.md) |

### 6.2 Wave 2: the work on a runner

These change the thread protocol, so each one goes through the protocol spec (decision 0014, item 5).

| Task | File |
|---|---|
| The service as a sender | [04-service-sender](issues/04-service-sender.md) |
| The run on a runner | [05-run-on-a-runner](issues/05-run-on-a-runner.md) |
| The reminder line | [06-reminder-line](issues/06-reminder-line.md) |
| Quiet runs | [07-quiet-runs](issues/07-quiet-runs.md) |
| The note between runs | [08-note-between-runs](issues/08-note-between-runs.md) |
| Asks with nobody present | [09-asks-with-nobody-present](issues/09-asks-with-nobody-present.md) |

### 6.3 Wave 3: the sentence

| Task | File |
|---|---|
| The thread tools | [10-thread-tools](issues/10-thread-tools.md) |
| The receipt card | [11-receipt-card](issues/11-receipt-card.md) |
| The sentence draft | [12-sentence-draft](issues/12-sentence-draft.md) |

### 6.4 Wave 4: the screens

| Task | File |
|---|---|
| The Automations page | [13-automations-page](issues/13-automations-page.md) |
| The detail view | [14-detail-view](issues/14-detail-view.md) |
| The form | [15-form](issues/15-form.md) |
| The automation icon and the quiet row | [16-automation-icon-and-quiet-row](issues/16-automation-icon-and-quiet-row.md) |
| The entry points | [17-entry-points](issues/17-entry-points.md) |
| The suggestions | [18-suggestions](issues/18-suggestions.md) |
| The Automations section of Settings | [19-settings-section](issues/19-settings-section.md) |

### 6.5 Wave 5: the release

| Task | File |
|---|---|
| The docs and the version bump | [20-docs-and-version-bump](issues/20-docs-and-version-bump.md) |

The tag waits for the owner's word.

## 7. Tests

Each test guards a named bug (`docs/testing.md`). The issue file of each task names its bugs. The ones that guard the three flaws of section 1:

| Bug | Task |
|---|---|
| "An automation made at 9 in New York fires at 9 UTC" | The automation store |
| "An automation fires one hour off after a daylight saving change" | The automation store |
| "A sentence in a thread on a UTC machine makes a UTC reminder" | The thread tools |
| "A reminder push waits for the Mac to wake" | The reminder line |
| "A reminder starts a model turn" | The reminder line |
| "A stop of a day starts one run for each missed time" | The fire task |
| "A second run starts while the first still works" | The fire task |
| "A quiet run marks its thread unread" | Quiet runs |
| "A later sentence makes a twin" | The thread tools |
| "An automation runs in a wider mode than the owner's default" | The API |

## 8. Done when

1. The twenty tasks are on `main`.
2. The sentence "remind me to check the deploy every weekday at 9", in a thread on a machine whose clock is UTC, gives a receipt with "9:00 AM, New York time" when the device is in New York.
3. That reminder sends its push at 9:00 with the runner offline, and no model runs for it.
4. "make it evenings" in the same thread changes that reminder. The list of automations still holds one.
5. An automation with a quiet run leaves its thread with no unread dot and sends no push.
6. A runner that was away for a day starts one late run, and the history shows one "Missed" row.
7. The Automations page, the form, the detail view and the receipt match their mocks at desktop and phone width, light and dark.

Checked against the code and the tests on 2026-12-27. No line was driven on a real Mac and a real phone for this check.

- Lines 1 to 5 hold. For line 5, the "Done" push of a run that went well is off by default, and a quiet run sends none with the switch on (hub copy spec 5.11).
- Line 6 holds for a rule that came due in the last 12h of the absence, such as an hourly one. A daily rule that came due more than 12h before the runner is back starts no run: the history shows one "Missed" row, and the next due time starts a run as usual (section 5.5).
- Line 7 does not hold as written. The screens differ from their mocks where the issue files of the receipt card, the page, the detail view and the form say so, with the reason.

## 9. Out of scope

- Event triggers. They are a build of their own (section 5.17).
- A filter of the thread list that shows only the threads of automations. The owner called it a later addition.
- A run place other than a runner that is paired with the hub. A machine over SSH can be a run place after it pairs (decision 0020).
- A spend cap in money. The limits count runs.
- A share of an automation with another person.

## 10. What this build needs from other builds

| Need | Where it comes from |
|---|---|
| The settings dialog, for the Automations section of Settings | Decision 0022. Until it exists, the settings section task waits. No other task needs it |
| The removal of the agents in code | Decision 0022. This build does not depend on it. When the removal lands first, the queue has only the tasks that stay, and the `automation` task joins them |
| A thread page for runner threads on the phone | Not built (fact 16). Until it exists, a tap on a push of a run opens what the phone can show today. The screens of this spec work on the phone without it, apart from the thread itself |
