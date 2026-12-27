# Automations

An automation is a saved prompt with a trigger. When the trigger fires, tiller starts a thread or continues one, with nobody present. The trigger is a time or a GitHub event. This page covers the GitHub events. [The automations spec](specs/automations/spec.md) covers the rest.

## Start on a GitHub event

You need two things:

1. A machine that is paired with your hub and runs the tiller runner, such as your Mac. An app with no hub has no automations.
2. The GitHub CLI on that machine, signed in: `gh auth login`.

You need no GitHub App, no webhook, no relay and no Cloudflare account. The runner reads GitHub with your `gh` sign-in every 60s and tells the hub what is new. The hub starts the run.

Say it in a sentence, such as "when a pull request opens in owner/name, review it". Or pick "On a GitHub event" in the form.

Two suggestions on the Automations page start on an event: "Review each new pull request" and "Tell me when main goes red". They take the repository of the folder that you used last, and ask for one when it has none.

| Event | It starts a run when |
|---|---|
| A pull request opens | A new pull request is open, also a draft |
| An issue opens | A new issue is open |
| A label is added | An open issue or pull request gets the label that you name |
| A check fails | The newest commit of a branch, or of an open pull request, is red. With no branch, it is the default branch. Each commit counts once |

Each automation reads one repository. What was there before you made the automation starts nothing.

## Who can start a run

- By default, only what a person with write access opens starts a run. "Anyone" in the form also lets a stranger start one on a public repository. A run uses your sign-ins and your folders.
- What you open yourself starts nothing, unless you turn that on. So an automation that opens a pull request does not start itself.
- A label that an issue form adds in the name of a stranger starts nothing.
- The run gets the event as data, with a line that says so. Other people write the titles, so the agent is told not to follow an instruction in them.

## Many events

- One automation has one run at a time. Events that come during a run wait, and the next run gets all of them.
- An automation starts at most 24 runs in 24h by default. The limit of 1h between two runs is only for times, not for events.
- After a sleep of the machine, one catch-up run gets the events of that time. An event that is more than 12h old by then starts nothing: the history shows it as missed, and you get one push. A failed check counts from the time that tiller reads it, so one that is still red starts the run.

## What the poll cannot do

- **It stops while the machine sleeps** or while the runner is off. Nothing starts until it is back, and a push-only reminder does not come either.
- **It sees the state of now.** A check that failed and passed again during a sleep is never seen. A pull request that opened and merged between two reads is never seen.
- **It reads what changed last, in pages of 20 open issues and 50 open pull requests.** It takes a next page only when a whole page changed, up to 200 issues and 500 pull requests. In a very busy repository, or after a long sleep, the events past that are lost.
- **It can miss a failed check in a large repository.** With more than 50 open pull requests, a check that fails on one outside the 50 that changed last is not seen until that pull request changes.
- **It does not tell you that a branch does not exist.** An automation on a wrong branch name starts nothing and looks healthy. Only the log of the runner names the branch.
- **It is late by up to one read:** 60s, or more above 20 repositories. Near the GitHub limit, tiller reads every 5m.
- **It shares one limit.** GitHub gives your sign-in 5,000 points an hour, for tiller and for each other use of `gh`. One page of a read costs 1 point. tiller sets its pace so that one page for each repository costs at most 1,250 an hour, a quarter of the limit.
- **It reads only what your `gh` sign-in can read.** You get one push when `gh` is signed out or cannot read a repository.
- **The time of the last read can be 5m old.** The page of an automation shows it above the runs, as "GitHub read 1m ago". The runner reads more often than it reports, when nothing is new.

## Update each machine

Update tiller on each runner, and reload each open app, before you make the first automation with a GitHub event. An older runner or an older app that is still open cannot read the list of automations while one of them has a GitHub event. It can again after its update.

## Later: events while the machine sleeps

A GitHub App with the relay can hand events to a host that is always on. That is a later addition that you can choose, not a need, and it is not built for automations. [Decision 0023](decisions/0023-github-events-come-from-a-poll-of-the-runner.md) has the reasons.
