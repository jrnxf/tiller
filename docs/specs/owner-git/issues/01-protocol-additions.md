# The protocol additions

Status: built.

Wave 1. Spec: [the owner's git buttons](../spec.md), sections 5.4 and 5.7, rules 3 and 4.

## What

1. Four commands in `chat/protocol/commands.ts`, each added to `commandSchema`:
   - `git.draft`: `kind`, `commit` or `pr`. For a commit, `paths`, the ticked paths.
   - `git.commit`: `paths` (at least one), `message` (not empty) and `head`, the full commit id that the owner saw.
   - `git.push`: `head`.
   - `pr.create`: `title`, `body`, `draft` and `head`.
2. The session field `gitDraft` in `SessionInfo` (`chat/protocol/session.ts`) and `sessionInfoSchema` (`chat/protocol/schema.ts`): `kind`, `command`, `state` (`drafting`, `ready` or `failed`), `subject` or `title`, `body`, `paths`, `cut` (the files that were cut), `chars` and `model`.
3. Four optional fields of `PlaceChanges` and `placeChangesSchema`: `ahead`, the count of commits that wait for a push; `filtered`, the changed paths that have a git filter; `head`, the full id of `HEAD`; and `current`, the short name of the current branch. The runner leaves out `ahead` and `head` on the base branch, on a detached `HEAD`, and when it has no owner git.
4. The refusal codes `turn_running`, `head_moved`, `clean_filter` and `git_failed`.
5. The rows of the four commands in the command table of the thread protocol spec, section 5.

## Why

The runner, the app and the hub copy share these schemas. The session field carries the draft to each device with no new frame ("choice 1 = session field").

## Acceptance check

- A runner of today answers each new command with a refused receipt, code `command_unknown`.
- An old app reads a session frame with `gitDraft` and ignores it: the schema is a loose object.
- `bun preflight` passes.

## Tests

None. The schemas are data, and issues 02 to 05 test the paths that use them.

## Files

Changed: `chat/protocol/commands.ts`, `chat/protocol/session.ts`, `chat/protocol/schema.ts`, `docs/specs/thread-protocol/spec.md`.

## Dependencies

None.
