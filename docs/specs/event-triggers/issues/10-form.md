# The form

Status: built in PR 1096. Changed from the plan:

- The group is "When", and its field is "Starts". The mark that says where a value comes from needs a name of a field.
- The repository of an event follows the place until the owner writes one. So the form does not give the place to the read of the sentence: a place that the owner picks after the sentence still fills the event. With no repository at all, the form says "No repository was read. Write it as owner/name."
- An empty branch is the default branch, and the field says so.
- "From" also shows for a check on pull requests, where "Anyone" takes those from a fork.
- A reminder on an event shows "Checks GitHub on", because a runner reads GitHub. A reminder of a thread keeps the runner of its thread, so the field does not show there. The thread tools need no change: their reminder always names its thread and runner.
- The form hides the time zone and the limit of the time between runs for an event. Neither holds there.
- A "Save" with a gap puts the focus in the input that needs a value.

Wave 4. Spec: [event triggers](../spec.md), sections 5.1, 5.10 and 5.14.

## What

1. The field "When" of the automation form gets a control with two parts: "At a time" and "On a GitHub event". The first holds the schedule fields of today.
2. "On a GitHub event" shows:
   - Event: "A pull request opens", "An issue opens", "A label is added", "A check fails".
   - Repository: `owner/name`, filled from the place of the automation.
   - For a pull request and an issue: "From", with "People with write access" and "Anyone", and the switch "Skip what I open myself". Under "Anyone": "On a public repository, a stranger can then start a run on this Mac."
   - For a label: the label name.
   - For a check: "On", with "A branch" and its name, or "Pull requests".
3. The summary under the field: the words of the trigger, then in the muted color: "This Mac checks GitHub every 60s. While this Mac sleeps, nothing starts. One catch-up run follows when it wakes." The name of the run place stands where "This Mac" is.
4. A field that an event does not use is not shown. The form shows no next times for an event trigger.
5. The control and each field get a stable logical id, in the form of `web/src/lib/keys.ts`.
6. The phone: one column, and each control has a touch area of 44px or more.

## Why

A change of one field must not need a new sentence. The owner must read the limit of the poll before the first run, not after a missed one.

## Acceptance check

- The form matches its mock at desktop and phone width, light and dark.
- A change of the event keeps the repository.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a change from a pull request to a check keeps the filter of the pull request"
2. "a reminder on a GitHub event has no Mac that reads GitHub"
3. "a repository that comes after the sentence does not reach its event"

Score for a browser test of the two parts of the field: 45 of 100. Do not add it. A test of the view model guards the bug.

## Dependencies

The trigger shape. The form of automations ([automations issue 15](../../automations/issues/15-form.md)).
