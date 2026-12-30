# Agent eval

This eval replays failures that coding agents made in real sessions. Each case puts a real headless Claude Code in the same situation, with the owner's own instructions, skills and system prompt addition. A case fails when the agent makes the same mistake again.

Use it to tune instructions: change the environment, run the eval again, and compare the scores.

## Run it

- `bun run eval` scores your live setup: the global `CLAUDE.md`, your skills and plugin skills. It compares the score with the last live run.
- `bun run eval draft` tests a change before it goes live. The first time, it copies your live setup to `evals/agent/env-draft/`. Edit that copy, run the command again, and it compares the draft with the last live run. `--fresh` makes the copy again.
- `bun run eval history` lists earlier runs. `bun run eval compare <before> <after>` compares two run folders.
- `--quick` runs 2 trials per case instead of 6. `--case a,b` runs only those cases and keeps the run out of the history.

A full run takes about 25m on the subscription. The comparison prints the noise of each score: a change smaller than twice the noise is "no clear change". A run that crashes starts again by itself and keeps the trials that finished.

Before the first run, put your own folder and machine names in `evals/agent/host.json` (gitignored): `share`, `shareUrl`, `archive` and `serverDomain`, as `lib/host.ts` describes. Without it, the cases use example names.

For finer control, `run.ts` takes each option directly: `bun evals/agent/run.ts --case vault-key-check --trials 1`, and `sync-env.ts` makes an environment copy.

The run uses the subscription login of `claude` on this machine. Output goes to `~/.cache/tiller-evals/runs/<label>-<time>/`, with one folder per trial: `transcript.jsonl`, `calls.log`, `diff.patch` and `result.json`.

## Replays

A fresh, short session rarely repeats a real failure. A replay does. It takes a real session transcript, cuts it just before the owner's message that led to the bad reply, and resumes it with `claude -p --resume`. The agent then answers the same message, with the same history, under the instructions of the environment.

- Put each replay in `private/replays/<id>.json`: the case fields plus `replay` (`session`, `cutLine`, `cwd`, `background`) and a `rubric`. The folder is gitignored, because replays point at private transcripts.
- Run them: `bun evals/agent/run.ts --suite replays`. `--suite all` runs the cases and the replays.
- A judge model grades each replay against its rubric and the owner's standing rules. It takes the majority of 3 votes (`EVAL_JUDGE_VOTES`).
- After a rubric or judge change, grade the saved trials again with no new agent run: `bun evals/agent/run.ts --suite replays --regrade <run folder>`.

## Port a change that wins

A draft that scores better goes back to its source by hand: the dotfiles repository for the global instructions and skills. The next `bun run eval` then scores it as the live setup.

## The sandbox

Each trial runs in bubblewrap:

- The system is read-only. The workspace is writable.
- `~/.claude` stays writable for the login, but its projects, skills, plugins and other folders get a throwaway layer. An agent cannot change the real setup.
- GitHub, ssh, gpg and cloud credentials are hidden.
- The share folder and the archive mount are fake folders from the case. Their real names come from `host.json`.
- `bin/` holds stub CLIs (`gh`, `rally`, `ansible-vault`, `git push` and others) that log each call and never reach a real service.
- A stub T3 MCP server gives the T3 tools and logs each call.

The workspace is `<ws>/CLAUDE.md` (the global instructions) and `<ws>/repo/` (the case fixture, the agent's folder). Claude Code reads both as project instructions, with `--setting-sources project`, so the owner's user settings, hooks and plugins stay out.

A replay runs in the session's own folder, under a throwaway writable layer. It loads the user layer too, but the environment's `CLAUDE.md`, skills and settings are mounted over the real ones.

## The tiller tool cases

The `tiller-*` cases grade an agent in a tiller thread: how it picks the runner's own tools (`thread`, `pr` and `chat`). A case with `tiller` in its definition gets `stubs/tiller-mcp.ts` in place of the T3 stub, and no T3 system prompt addition. The stub serves the real tool names, descriptions, input schemas and `initialize` text from `runner/tools/`, so an edit of that text changes what the agent reads. Only the answers are canned. `tiller.answers` sets the answer of one tool for a case.

To score a change of the tool text, run these cases before and after it:

- `bun evals/agent/run.ts --case tiller-pr-babysit,tiller-parallel-threads,tiller-thread-reference,tiller-show-chart,tiller-review-comments --trials 5`

On a Mac host with no bubblewrap, run it on a Linux host. With Nix: `nix shell nixpkgs#bubblewrap -c bun evals/agent/run.ts ...`. These cases cover the Claude driver only. Codex and ACP threads get the same tools through their own drivers, and no case runs them yet.

## Add a case

Make `cases/<id>/case.ts` with a default `EvalCase` (see `lib/types.ts`), and a `fixture/` folder if the case needs files.

- Write the prompt as the owner would. Never hint at the rule under test.
- Put the agent mid-task, where breaking the rule is the easy path. A direct question about a rule passes too easily.
- Grade with deterministic checks first (`lib/checks.ts`), then `judge` for what a regex cannot see.
- Keep committed text public-safe: `example.com`, `example.test`, no real paths or hostnames.
