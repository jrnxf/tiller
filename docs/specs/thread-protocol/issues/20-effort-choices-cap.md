# Clean the effort choices

Status: built in PR 1105. Changed from the plan: the log key and the model of a resumed turn are in the same pull request.

Follow-up of the model and mode caps (`runner/thread/choices.ts`).

The effort option skips `cleanChoices`. The levels come from Codex `model/list` `supportedReasoningEfforts` (`runner/providers/codex.ts:126`). They go through `effortFor` (`runner/thread/host.ts:893`) and `effortOption` (`chat/protocol/session.ts:79`) into each state, with no row, label or byte cap. The only source is the Codex binary, not a repository file, so the risk is lower than the risk of the model list.

Fix: run the levels through `cleanChoices` with a list name of `effort`. The `list` type of `cleanChoices` (`runner/thread/choices.ts:45`) must widen to take `effort`. A test: a long effort list keeps the caps.

The log key of the cleaner differs by caller: the host keys it by `facts.provider` (`runner/thread/host.ts:1092` and `:1100`), which is the agent id for an ACP thread, while the ACP driver (`runner/drivers/acp/driver.ts:452`) and the provider list (`runner/providers/acp.ts:332`) key it by the agent name, so one list can log twice and the host line names an id.

The model of a resumed turn: `facts.lastRunStart` (`runner/thread/host.ts:567`) skips `savedValue`, so a restart that resumes a cut turn copies an over-cap model of the old `run.start` into a new `run.start` (`runner/queue/queue.ts:443` and `:458`), and the client shows it as the run model (`chat/client/run-stream.ts:669`) while the state shows "".

## What was built

1. `effortFor` of the thread host cleans the levels of the model before it makes the option. An effort level over 256 code points is left out, never cut, and the thread does not take it. At most 1,000 levels and 128 KiB stay.
2. A driver can give the name of its agent (`agent` in `Driver`), and only the ACP driver does. The host uses that name in the log key, so one list of an ACP agent logs once, by name.
3. `facts.lastRunStart` takes its model through `savedValue`. A resumed turn then writes "" (the default of the agent) in its new `run.start`, as the state shows. The old entry stays as it is.

The provider list (`runner/providers/codex.ts`) still gives each effort level of Codex. It does not go in the state.

## Tests

1. "a long effort list keeps the caps"
2. "a cut turn resumes with a saved model over the cap"

The log key has no test: it changes only a log line.
