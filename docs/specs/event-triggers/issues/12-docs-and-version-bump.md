# The docs, two suggestions and the version bump

Status: built in PR 1099, and item 5 with [automations issue 18](../../automations/issues/18-suggestions.md). Changed from the plan:

- Item 5: "Tell me when main goes red" is a reminder, not a quiet automation. The event is the news, so no agent has to run. With no known repository, both suggestions ask for one and make nothing (automations spec 5.16).
- The decision record is [0023](../../../decisions/0023-github-events-come-from-a-poll-of-the-runner.md).
- The docs had no page about automations. The limits are in a new one, `docs/automations.md`. It covers only the GitHub events, and automations issue 20 adds the rest.
- The docs name more limits that the build found: a read has at most 10 pages of what changed last, a failed check past the first 50 pull requests is not seen, a wrong branch name shows no state, a label of an issue form in the name of a stranger starts nothing, the time of the last read can be 5m old, and an older runner or open app cannot read the list until it updates. Spec section 5.16 has them too.
- `docs/host.md` keeps the setup of the GitHub App and the relay for the agents in code, and says that an automation needs none of it.
- The version bump is a pull request of its own, on top of this one.

Wave 5. Spec: [event triggers](../spec.md), sections 5.16 and 5.17.

## What

1. A decision record with the next free number: the runner reports and the service fires, the four events, the fold, the pace, who can start a run. It holds the data of spec sections 2.2 to 2.4 and what can reverse each pick.
2. The automations spec, section 5.17, points to this spec and says that event triggers are built.
3. The README and `docs/host.md` say that a GitHub event needs only `gh` signed in on the run place. They name the GitHub App and the relay as a later opt-in, not as a need.
4. The limits of spec section 5.16 go into the docs of automations, in the same plain words.
5. Two suggestions, as data in the suggestion file: "Review each new pull request" (a pull request opens), and "Tell me when main goes red" changes from an hourly schedule to the event `check.failed`. This part waits for [automations issue 18](../../automations/issues/18-suggestions.md).
6. The version bump, in its own pull request. The tag waits for the owner's word.

## Why

A person who downloads tiller must read that GitHub events need no GitHub App. The decision record keeps the data behind each pick.

## Acceptance check

- `rg -n "GitHub App" README.md` gives no line that names the App as a need for a GitHub event.
- `bun preflight` passes.

## Tests

None.

## Dependencies

Each other task of this build.
