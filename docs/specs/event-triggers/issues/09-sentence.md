# The sentence

Status: built in PR @PR@. Changed from the plan:

- A draft with no repository has the field `event` in place of `trigger`. The request to the runner is strict, so a new field there would make an older hub or runner refuse each sentence. The screen puts its repository in.
- The answer to an event outside the four has the reason `failed` with its own sentence. An older hub or app refuses a new reason, and would lose the sentence.
- `from: "anyone"` counts only with a word such as "anyone" or "fork" in the sentence. A real read took "someone" for anyone.
- The preview has one line on who can start it: what the owner opens does not, by default.
- The editor of the receipt takes an event sentence too. With no repository in it, the one of the automation stays.
- An older hub or app refuses a draft with an event trigger, and says "The sentence was not read. Fill in the fields." An older hub refuses the save of the thread tools with a sentence for the agent.

Wave 4. Spec: [event triggers](../spec.md), section 5.15.

## What

1. The draft reader (`chat/protocol/automation-draft.ts` and the reader on the runner) takes an event trigger. Its fixed answer shape gets the event, the repository and the filter.
2. The thread tools of automations (`runner/tools/automations.ts`) take an event trigger in a create and in a change. The tool text names the four events and says that a sentence about another event gets a plain answer, not a guess.
3. A sentence with no repository takes the repository of the thread, or of the place in the form. With none, the draft asks for it.
4. A sentence that names an event outside the four gives `none`, with this sentence for the owner: "tiller can start on a new pull request, a new issue, a label or a failed check."
5. The preview (`web/src/components/automation-preview.tsx`) shows the words of an event trigger where it shows the schedule in words.
6. "make it also for issues" in a thread changes nothing by a guess: one trigger has one event, so the tool makes a second automation only when the owner asks for one.

## Why

Natural language comes first in each place that makes an automation (decision 0021, item 12). A sentence that the reader cannot map must say so.

## Acceptance check

- "when a pull request opens in owner/name, review it" gives a draft with the event `pull_request.opened`.
- "tell me when main goes red" in a thread of a repository gives `check.failed` on its default branch.
- `bun preflight` passes.

## Tests

1. "a sentence about a merged pull request makes a trigger for an opened one"

## Dependencies

The trigger shape. The sentence draft and the thread tools of automations (built).
