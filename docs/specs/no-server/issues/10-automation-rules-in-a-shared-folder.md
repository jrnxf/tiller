# The automation rules in a shared folder

Status: built in PR 1156. Changed from the plan: `asks.ts` moved whole, so the approval and question texts of a push moved to `shared/notify/push-text.ts`. The filter of the door is `event-filter.ts`. The alias `@shared` is for the web app only: the service and the runner use a relative path, because the package ships no `tsconfig.json`. The guard is a lint rule. [Rules that stayed](#rules-that-stayed) lists what is tangled with a query.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. A new top folder `shared/`, with `shared/automations/`: the slot engine (`platform/triggers/slots.ts`), `trigger.ts`, `limits.ts`, `modes.ts`, `first-message.ts`, `late.ts`, `github-states.ts`, and the pure filter of `door.ts` (`passes`). Take also `platform/notify/urls.ts`, which `github-states.ts` imports, and each pure rule that sits next to a query in `platform/triggers/automation.ts` and, in `platform/automations/`, `track.ts`, `settle.ts`, `send-check.ts` and `asks.ts`, when it splits with no change of behavior.
2. Their tests move with them, with no change of an assertion.
3. The path alias, the typecheck, the lint rules, the package files and the docs know the folder. The web app imports from `@shared/automations/`, not from `@platform/automations/`.
4. No file in `shared/` imports from `platform/`, `runner/` or `web/`. A lint rule or a typecheck setting guards it.

## Why

The runner needs the rules, and `platform/` leaves in the last wave.

## Acceptance check

- The tests of the engine pass in the new place with no change.
- The web app imports no code of `platform/automations/`.

## Tests

- None new. The moved ones.

## Dependencies

None. This issue sets the folder up. Issue 02 runs at the same time and takes its setup at the merge.

## Rules that stayed

These rules are still in `platform/`, because each one is mixed with a query or with the mailbox of the hub. The clock in the runner needs its own form of them.

| Rule | Where |
|---|---|
| The fold of missed due times: the newest can run, the others are one missed row | `fire`, `platform/triggers/automation.ts:332` |
| The due times that came, and the next one after the later of the due time and now | `dueOfTrigger`, `platform/triggers/automation.ts:494` |
| The order of the checks before a run: open run, 12h, daily limit | `stopOf`, `platform/triggers/automation.ts:525` |
| A late mark on a reminder, and a failure when it reached nobody | `store`, `platform/triggers/automation.ts:432` |
| One more push each 24h for an open ask | `handleAutomationAsk`, `platform/triggers/automation.ts:253` |
| A command that waited 12h becomes a missed run, and the words for it (hub only) | `settleCommand`, `awayWords`, `platform/triggers/automation.ts:579`, `:610` |
| The order of the settle of events: changed, too old, open run, daily limit, one run | `settle`, `platform/automations/settle.ts:64` |
| One push for missed events, then at most one each 12h | `miss`, `platform/automations/settle.ts:144` |
| The states of a run, and the walk over its resumed turns | `trackRunIn`, `readTurns`, `platform/automations/track.ts:120`, `:312` |
| When an ask counts, and when its row changes | `openAskOf`, `setAsk`, `platform/automations/track.ts:252`, `:269` |
| A run that never started (hub only) | `canHaveTaken`, `sendsNoMessage`, `platform/automations/track.ts:220`, `:296` |
| An event starts only an active automation of its runner | `isActiveOn`, `platform/automations/door.ts:24` |
| The mode check at the send (hub only, its rule is `checkAutomationMode`) | `sendRefusal`, `platform/automations/send-check.ts:32` |

This task did not name these files, and they hold rules too:

| Rule | Where |
|---|---|
| The limits of a save: daily cap, active count, twin name, ended | `platform/db/automations.ts:183`, `:197`, `:228`, `:387` |
| What a change, a resume and a restore do to the state and the next due time | `platform/db/automations.ts:359`, `:413`, `:456` |
| Which missed or skipped rows join | `shares`, `platform/db/automation-runs.ts:548` |
| The shape of an automation of each kind, and who can reach it | `checkShape`, `checkReach`, `platform/http/routes/automations.ts:335`, `:244` |
| The text of a reminder with events, the title of a run, and the choice of its thread | `platform/automations/act-reminder.ts:41`, `platform/automations/act-run.ts:50`, `:65` |
