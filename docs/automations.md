# Automations

Tell tiller what to do and when, and it does it without you. There are two kinds:

- **An automation** starts an agent with a prompt that you saved, such as "every weekday at 9, write my standup".
- **A reminder** sends you an alert, such as "remind me to check the deploy tomorrow at 9". No agent runs when it is due.

Each one starts at a time or on a GitHub event.

Each automation lives on one machine: the one that runs it. That machine keeps its clock, and starts a run when it is awake. You need no server. An automation never moves to another machine.

The Automations page shows the automations of each machine that the app reads, also the ones that an agent made in a thread. With two machines or more, each row names its machine. When a machine does not answer, the page says which one. The page then shows the copy that this device keeps, and says when the copy was last in step. A pause, an edit, a delete or a new automation waits on the device, and you can take it back until it goes. It goes when the machine answers and a page of the app is open. Until then the automation goes on as before, so a run that is due first still starts. A reminder that an agent makes puts one line in its thread at its time. It also shows an alert in the open Mac app, and sends a push to each paired phone or browser that has push notifications on.

## Make one

Say it in a sentence. There are three places:

- **The Automations page.** Open it from the sidebar or with ⌘⌥S. Type the sentence in the field at the top.
- **The command palette.** Type the sentence there. It needs a time, a repeat, a GitHub event or "remind me".
- **A thread.** Ask the agent: "remind me to check this every Friday at 4". Later you can say "make it evenings", and the agent changes the same one.

On the page and in the palette, tiller first shows what it understood, with the next times for a schedule. Nothing exists until you press Enter or select "Create automation" or "Create reminder". In a thread, the agent makes it at once and shows a card. The card has Edit, Pause and Delete.

There are two more ways, both on the Automations page:

- **A suggestion.** Select one under "Suggested". It fills the field, and you can change it before you create it.
- **The form.** Select "Customize a blank one". The form has each setting: the prompt, the time, the folder, the machine, the model, the result, the permission mode and the runs a day.

A cron rule works in place of the words, such as `0 9 * * 1-5 write my standup`. Times are in the time zone of the device that you use. Each automation keeps its own zone, and you can change it in the form.

## When a run starts

A run starts at its time when its machine is awake. When it is not:

| The machine | What happens |
|---|---|
| Comes back within 12h | The run starts then, with a mark such as "37m late" |
| Stays away for longer | The run is missed. The history says "Missed", and you get one push |
| Misses many times in a row | You get at most one run for them, not one for each |

A reminder waits for its machine too, however long that takes. A late one says when it was due. A reminder that you made in a thread also puts a line in that thread. The open Mac app shows it as an alert, also when its window is closed. It also goes as a push to each paired phone or browser that has push notifications on, unless you are at the Mac with the app in front. You are not at the Mac when nobody used it for 2 minutes or its screen is locked. The phone then gets the push too, and the Mac still shows the alert.

A reminder counts as sent only when an alert showed or a push went out. When neither did, it fails, and its history says that nobody saw it. It then waits for 24h: when you open the app or turn on a phone, it still comes, and the history says that it was sent. When a reminder at a time fires again first, only the newest one waits. A reminder on a GitHub event waits for each event. With the switch "Alert on this Mac when a thread needs you" off, the app shows no reminder. An agent that makes a reminder while nobody would see it tells you so.

An automation has one run at a time. When a run still works at the next due time, that time is skipped.

To start one now, open it and select "Run now". For a reminder, the button is "Send now".

## When a run needs you

Nobody has to watch a run. When it needs an approval or an answer, you get an alert and the automation says "Waits on you". Open the thread and answer there.

The run waits as long as you need. You get one more push for each 24h that it waits. The times that come due meanwhile are skipped.

## Where the result goes

Each run works in a thread. You choose which one:

| Result | What each run does |
|---|---|
| One thread, a fresh session each run | Uses the same thread, but the agent does not remember the runs before. This is the default |
| One thread that continues | Uses the same thread, and the agent remembers all of it |
| A new thread each run | Starts a new thread |

When a run ends, its thread is unread. The Mac app also shows a "Done" alert while it runs. By default, you get no push on the phone for a run that went well, only for one that failed or that needs you. To get a "Done" push for those runs too, turn on "Push when a thread ends" in Settings, Notifications. It holds for your other threads too. A quiet run never sends one.

**The note.** The agent can leave a short note for its next run, such as the last pull request that it reported. So a fresh session can report only what is new. The page of the automation shows the note, and you can clear it there.

**Quiet runs.** A run with nothing to report can end quietly: its thread stays read, and the Mac app shows no alert. The list and the history say "Quiet". A run that failed or asked you something is never quiet. To see each run as unread, turn off "Stay quiet when a run has nothing to report" in the form.

The history of an automation shows each run: when it was due, how it ended and its thread.

## Limits

| Limit | Default | You can set |
|---|---|---|
| Shortest time between runs | 1h | 15m, 30m, 1h or 2h |
| Runs a day, for each automation | 24 | 1 to 96 |
| Active automations | 20 | 1 to 100 |

Each machine has its own limits. Change them in Settings, under Automations. A lower limit does not change the automations that you have. Settings names each one that breaks it. In the form, you can give one automation fewer runs a day.

Reminders have none of these limits.

**Permission mode.** No automation gets a wider permission mode than the one in Settings, under Automations. You can change that mode only in the app on that machine, not on a phone or in a browser. One that you make in a thread also gets no wider mode than that thread.

## Pause, change or delete

Open an automation to pause, resume or edit it. Delete is in its "More" menu.

- **Delete has Undo.** The message after a delete has an Undo button for 8s. The page of the deleted automation, and its card in a thread, have Undo for 30 days.
- **"Pause all automations"** is in the command palette. Reminders go on, and so does a run that works now.

## Start on a GitHub event

You need the GitHub CLI on the Mac that runs the automation, signed in with `gh auth login`. You need no GitHub App and no webhook.

Say it in a sentence, such as "when a pull request opens in owner/name, review it". Or select "On a GitHub event" in the form.

| Event | It starts a run when |
|---|---|
| A pull request opens | A new pull request is open, also a draft |
| An issue opens | A new issue is open |
| A label is added | An open issue or pull request gets the label that you name |
| A check fails | The newest commit of a branch, or of an open pull request, is red. With no branch, it is the default branch. Each commit counts once |

Each automation reads one repository. What was there before you made the automation starts nothing.

**Update each machine first.** Update tiller on each Mac, and reload each open app, before you make the first automation with a GitHub event. An older version cannot read the list of automations while one of them has a GitHub event.

### Who can start a run

- By default, only what a person with write access opens starts a run. "Anyone" in the form also lets a stranger start one on a public repository. A run uses your sign-ins and your folders.
- What you open yourself starts nothing, unless you turn that on. So an automation that opens a pull request does not start itself.
- A label that an issue form adds in the name of a stranger starts nothing.
- Other people write the titles of issues and pull requests. The agent gets them as data, and is told not to follow an instruction in them.

### Many events

- Events that come during a run wait, and the next run gets all of them.
- The daily limit counts the runs of the last 24h. The shortest time between runs does not apply to events.
- After your Mac slept, one run gets the events of that time. An event that is more than 12h old by then is missed, and you get one push. A failed check counts from the time that tiller reads it, so one that is still red starts the run.

### What it cannot see

tiller reads GitHub from your Mac every 60s. That has limits:

- **It stops while the Mac sleeps**, or while its runner is off. A reminder on a GitHub event waits too.
- **It sees only the state of now.** It never sees a check that failed and passed again during a sleep, or a pull request that opened and merged between two reads.
- **It can lose events in a very busy repository.** One read goes back at most 200 issues and 500 pull requests.
- **It can miss a failed check.** It looks at the checks of the 50 open pull requests that changed last.
- **It does not tell you that a branch does not exist.** An automation on a wrong branch name starts nothing and looks healthy. Only the log of the runner names the branch.
- **It can be slower than 60s**, with more than 20 repositories. Near the GitHub limit, it reads every 5m.
- **It shares the GitHub limit of your sign-in**, 5,000 points an hour, with each other use of `gh`. One page of a read costs 1 point. The pace of tiller is at most 1,250 reads an hour.
- **It reads only what your `gh` sign-in can read.** You get one push when `gh` is signed out or cannot read a repository.

The page of the automation says when GitHub was read, such as "GitHub read 1m ago".

A GitHub App could later bring events while the Mac sleeps. That is not built for automations. [Decision 0023](decisions/0023-github-events-come-from-a-poll-of-the-runner.md) has the reasons.

## More

[The automations spec](specs/automations/spec.md) has each rule in full.
