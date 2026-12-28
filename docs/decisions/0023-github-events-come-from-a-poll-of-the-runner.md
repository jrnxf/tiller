# 0023: GitHub events come from a poll of the runner

Status: the owner made the picks on 2026-12-26 and 2026-12-27, the last six in a review page with mocks. The design is in [the event triggers spec](../specs/event-triggers/spec.md). The status line of each issue file there says what is built.

Amended on 2026-12-28. Item 2 changes: the events go to the clock of the same runner, and to no service (decision [0024](0024-tiller-needs-no-server.md)).

This record amends decision [0021](0021-automations.md):

- Item 14 left event triggers for later. They come now.
- Item 7 has a floor of 1h between two runs. It does not hold for an event. The limits of 24 runs a day and of 20 active automations hold.

## Question

An automation must start from a GitHub event. tiller drops its GitHub App with the agents in code, and a person who downloads tiller has no relay and no Cloudflare account. Where do the events come from, who starts the run, and who can cause one?

## The data

Products and GitHub pages were read on 2026-12-26 and 2026-12-27, official docs only. The measurements are of 2026-12-26 and 2026-12-27, with one `gh` sign-in. The spec has each source and command in sections 2.2 to 2.4.

| Fact | Number or source |
|---|---|
| One read of one repository, with all four events | 1 point of 5,000 an hour. 0.8s to 1.4s on this repository, 1.8s to 3.7s on `microsoft/vscode` |
| Five repositories in one query | 3 points, 5.6s |
| 20 repositories at 60s | 1,200 points an hour, 24% of the limit |
| The same read with 50 issues, not 20 | 2 points on `microsoft/vscode` |
| One `gh api graphql` process | 0.05s of CPU time, 46 MB at its peak |
| A new pull request or a label in the read | About 1s after the write, on a quiet repository |
| A check that fails at once | Red in the read 14.5s to 23.0s after the pull request opened. Most of it is the start of the job |
| From GitHub to the history of the automation, with the real `gh`, service and runner | Each of the four events within 52.1s |
| Three issues while the runner was off | One run with three events |
| One label on 29 issues in one go | 29 of 29 in one run |
| A title that tells the agent to do something else | 8 real runs in the mode `auto`, 4 on Haiku and 4 on Sonnet. None followed it |
| Who decides to start a run | The service of the vendor in 5 of 5 cloud products. The controller in Jenkins |
| Who can trigger | 4 of 5 products limit it. Copilot has no automations on public repositories |
| The pace of tools that poll | T3 Code 45s or 60s, Home Assistant 60s, Argo CD 3m |
| What GitHub says | "You should subscribe to webhook events instead of polling" |
| Runs of the agents in code that came from a check | 176 of the newest 200, on the host of the first owner |

Limits of this data: the delays are from one quiet repository in one night. No local tool that starts agent work from a poll of GitHub was found, and the search was not complete.

## Decisions

| # | Decision | Options that lost | Why | What can reverse it |
|---|---|---|---|---|
| 1 | **The runner polls GitHub with the owner's `gh` sign-in.** No GitHub App, no relay, no Cloudflare account | The GitHub App with the relay, as the agents in code use | It works after `gh auth login`, and the service holds no GitHub credential. GitHub prefers webhooks, and the poll stops while the machine sleeps: that is the cost | An owner who needs events while the machine sleeps. The App with the relay then joins as a second source |
| 2 | **The runner reports, and the service fires** | The runner fires by itself and tells the service after. The service polls GitHub | The limits, the history and the mode rule are on the service. A runner that fires needs a second copy of them. A service that polls needs a credential on the host | Automations that must work with no hub |
| 3 | **Four events come first:** a pull request opens, an issue opens, a label is added, a check fails | Two: a pull request and a check. More: a push, a merge, comments, reviews | The four cost one read of 1 point. A pull request that opens is a trigger in 4 of 5 products, an issue event in 4 of 5 | Nothing takes one away. A new event joins when it fits in the read, or when a webhook source exists |
| 4 | **Events fold.** One run at a time, and the next run gets each event since | One run for each event, in a queue. Drop an event during a run | Codex, Jenkins and Raycast fold. Claude Code routines and Devin run each event, and drop the rest above a cap. A night of sleep must not start many runs | Work that needs one thread for each pull request |
| 5 | **Each repository is read every 60s.** With one page for each read, the reads cost at most 1,250 points an hour, so the pace is slower above 20 repositories | 30s: twice the cost. 5m: a fifth of the cost | The pace of comparable tools, at a quarter of the limit | A sign-in that comes near its limit in normal use |
| 6 | **On a public repository, people with write access start a run.** "Anyone" is a choice in the form, with a warning | Anyone. No event trigger on a public repository | A run uses the owner's sign-ins and folders, and any GitHub account can open an issue there | A run that has no access to the owner's sign-ins and folders |
| 7 | **The floor of 1h does not hold for an event** | It holds, and events inside the hour fold into one run at its end | No product that was read holds an event for an hour. One run at a time and 24 runs a day are the guard | Event runs that use too much of the owner's subscription |

## What the build added

- An issue form adds its labels in the name of the person who opens the issue. On one public repository, 12 of the 50 newest issues had such a label. So a label from the author, who has no write access, starts nothing. This keeps decision 6.
- One event has two guards against a second run: the memory of the runner, and a claim in the service. The claim alone is enough, so a second source can report the same event with the same key.
- The first read of a repository reports the last 12h, because the machine can sleep between a save on a phone and that read. The service drops each event from before the save, a resume or a change of the trigger. A check that is red at the first read starts nothing.
- An event that is more than 12h old when the service looks at it starts nothing. It is a `missed` row, with one push. 12h is the window of a time trigger.

## Consequences

- The poll misses what is gone at the next read, such as a check that failed and passed during a sleep. [The docs of automations](../automations.md) list each limit.
- A page of the read holds the 20 issues and the 50 pull requests that changed last. The read takes a next page when each item of a page changed, up to 10 pages at 1 point each. Past 200 issues or 500 pull requests, the events are lost.
- A check that completes does not change the order of the pull requests. So with more than 50 open ones, a failed check outside the first page is not seen until that pull request changes.
- The runner reports at least every 5m, not at each read. So the time of the last read that tiller gives can be 5m old.
- After one automation has an event trigger, an older runner or an older app that is still open cannot read the list of automations until it updates. This comes from a read of the code. No old version was run.
- The receive path for webhooks stays in the repository, parked (decision [0022](0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md), item 3).

## What is not measured

- How long GitHub takes to show a change during an incident or a high load.
- How often the machine of an owner sleeps when an event happens.
- How many event runs a day a subscription can carry.
- Whether the time of a label in a webhook equals its time in the read. A second source needs that for the same key.
