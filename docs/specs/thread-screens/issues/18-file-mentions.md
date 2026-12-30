# Files in the @ list

Status: built on the Mac. The phone part comes in a later change.

Spec: [the screens of a thread](../spec.md), section 5.17. The path: [thread protocol](../../thread-protocol/spec.md) section 5.25. The owner picked the files that git does not ignore, links that point inside only, the Mac and the phone, and fuzzysort 4.0.2 (decision 0019).

## What

1. The runner lists the files of the thread's place folder that git does not ignore, with the safe git config and no trace2 target. A folder in no work tree gets the same walk with an empty repository of the runner.
2. A link stays only when its real path is inside the folder, with no `.git` part, and is a file or a folder. The list never goes into a link.
3. At most 25,000 paths, 8 MiB of git output and 5s. One list of each folder is kept 10s.
4. The runner serves `GET /v1/threads/:thread/files?q=` on its socket, and ranks the rows with fuzzysort, at most 50.
5. The composer shows the file rows before the thread rows. A pick puts `@path ` in the text.

## Why

Claude Code, Codex, T3 Code, Zed and Cursor each show the files of the folder in the `@` list. The owner had to type each path by hand.

## Acceptance check

- `@` and part of a path lists the file before the thread rows. Enter puts `@path ` in the text, and the sent message holds it.
- An ignored file, a deleted file and a link that points out of the folder do not show.
- A thread with no place folder shows only threads.
- `bun preflight` passes.

## Tests

1. "lists the tracked and the untracked files, not the ignored or deleted ones" (the file list)
2. "keeps a link only when its real path is inside the folder, through `..` and nested links" (the file list)
3. "runs no file system monitor and writes no trace2 file of the config" (the file list)
4. "honors .gitignore in a folder that is in no repository", "stops at 25,000 paths and says so" and "gives the best 50 matches, with runner/queue/types.ts first for qtyp" (the file list)
5. "the file list" (the runner socket): a 404 for an unknown thread, the files of a thread with a place, and an empty list for a thread with no place
6. "a file pick puts one path in the text" (the composer)
7. "a file pick puts the path in the sent message" (the hidden Electron check)

## Dependencies

Issue 02 and issue 14. The phone part needs a hub path and two line frames.
