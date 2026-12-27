# Protocol fixtures

Messages of the thread protocol as JSON lines: one message on each line. A client in any language can run each line through its own check and compare the result with the name of the file.

The name of a file is `<kind>.<what>.<outcome>.jsonl`. The last part says what the check must give for each line of the file.

| Outcome   | What the check must give                                           |
| --------- | ------------------------------------------------------------------ |
| `valid`   | The message passes.                                                |
| `invalid` | The message fails.                                                 |
| `unknown` | Events only: the type is not known. A reader keeps it and skips it. |

| Kind            | What each line is                                              |
| --------------- | -------------------------------------------------------------- |
| `events`        | One event, as a stored event or an `event` of a frame          |
| `entries`       | One entry of a log: `seq`, `at`, an optional `turn`, an `event` |
| `commands`      | One command of an app                                          |
| `receipts`      | One receipt of a command                                       |
| `frames-runner` | One frame that the runner sends down the line                  |
| `frames-hub`    | One frame that the hub sends down the line                     |
| `summaries`     | One thread summary of the list of threads (spec 5.8)           |
| `commands-pr`   | One pull request command: `pr.merge`, `pr.ready` or `pr.fix`   |
| `info`          | One answer of `GET /v1/info`                                   |
| `settings`      | One answer of `GET /v1/settings`                               |
| `settings-patch` | One body of `PATCH /v1/settings`                              |
| `gap`           | One `gap` frame of a tail stream (spec 5.13)                   |
| `history`       | One answer of `GET /v1/threads/:thread/history` (spec 5.14)    |
| `search`        | One answer of `GET /v1/search` (spec 5.22)                     |
| `file-list`     | One answer of `GET /v1/threads/:thread/files` (spec 5.25)      |

Rules of the files:

- A `valid` line may hold a field that version 1 does not know. It still passes (rule 7).
- An entry passes with an event of any type. Only `events` files tell a known type from an unknown one.
- `entries.unknown-event.valid.jsonl` is one log, in order. Its entry 3 has an event type that version 1 does not know. A reader keeps entry 3, skips it, and reads entries 4 and 5. Its cursor ends at entry 5.
- Some `invalid` frames are valid frames on the wrong line: lines 8 and 9 of `frames-hub.invalid.jsonl` are runner frames, and lines 11 and 12 of `frames-runner.invalid.jsonl` are hub frames.
- Line 2 of `summaries.valid.jsonl` is a summary of the hub, with `owner` and `waiting`. The other lines are summaries of a runner.
- The `delta` frame on line 8 of `frames-runner.invalid.jsonl` fails because it lacks `stored: false`.
- The `state` frame on line 12 of `frames-runner.valid.jsonl` carries the changes of its place (spec 5.3), and line 13 says `"reading"`: no read yet. Line 17 of `frames-runner.invalid.jsonl` fails because a count is negative, and line 18 because `changes` is a word that the protocol does not know.
- A `valid` line of each kind but `events` comes back from its parse equal to itself, newer fields too (rule 7).
- The `thread-tools` and `pull-requests` files hold the additions of the tools for threads spec: `from`, `parent`, `pr.link` and `pullRequests`. The other files hold the older shapes, with none of them.
- A runner of today does not run a `commands-pr` command. It gives it a refused receipt with the code `command_unknown`.
- A `from` of a kind that a reader does not know passes (line 5 of `commands.thread-tools.valid.jsonl`). A known kind must fit its shape.
- The `hub-copy` files hold the additions of the hub copy spec (section 5.13): `hello.versions`, the `machine` frame, `owner.name` and the `device` kind of `from`. A `hello` whose `version` is outside its `versions` fails (line 2 of `frames-runner.hub-copy.invalid.jsonl`). Any text passes as the `client` of a device (line 2 of `commands.hub-copy.valid.jsonl`), but the `device` must be a UUID.
- Any text passes as `github` of `info` (line 4 of `info.valid.jsonl`). A reader treats a value that it does not know as not known.
- The `entry-limit` files hold events over the size limit of an entry, which the runner cut (spec 5.15). Each has `cut`. A reader that does not know `cut` keeps it and shows the text with its cut line. The `file` of line 2 is null: the whole string was over the limit of the file store.
- The `cancel-cause` and `default-mode` files hold the additions of spec sections 5.19 and 5.20. A `cause` that a reader does not know passes (line 3 of `events.cancel-cause.valid.jsonl`), and the reader maps it to `unknown`. A `run.cancel` with no `cause` is from a runner of today (line 4). A `thread.create` with no `permissionMode` passes: the runner takes the default mode of the provider. A mode that is not a string fails (`commands.default-mode.invalid.jsonl`).
- The `seen-mark` files hold the seen mark (spec 5.16): `seenSeq` of a summary and the `seen` frame on each line. A mark is a whole number from 0.
- The `task-turn` files hold the additions of runner issue 16 (runner spec 5.13): `origin` of `run.start`, the `task.stop` command and `tasks` of a summary. Any text passes as `origin` and as the `kind` of a task (line 2 of `events.task-turn.valid.jsonl` and of `summaries.task-turn.valid.jsonl`). A reader treats a value that it does not know as no origin, or as a task with no kind.
- The `summary-facts` files hold the facts of a summary (spec 5.17): `stateSince`, `latestEvent`, `lastResult`, `lastCardAnswer`, `limit`, and the `since` of a `state` frame. Line 1 of `summaries.summary-facts.valid.jsonl` has each field, and lines 2 to 7 have each kind of `latestEvent`. A kind that version 1 does not know passes as it came (line 8), and a reader reads it as absent. So does an `answer` that it does not know (line 9). A text value is one line of at most 160 UTF-16 code units: line 11 has 160, and line 1 of the invalid file has 161.
- The `needs-you` file holds one summary of each case of the "needs you" mark (spec 5.18) that the summary facts add: a cut turn that waits (line 1), a limit that holds (line 2), a failure that the owner saw (line 3) and one that the owner did not see (line 4). Its `needsYou` is the value of `needsYouOf` with the `seenSeq` of the line. The `needsYou` of the other files is not set by that rule.
- The `search` files hold the answer of `GET /v1/search` (spec 5.22). A hit with a field that the protocol does not name passes, as does an answer with one (line 3 of `search.valid.jsonl`). A snippet over 240 characters fails (line 1 of `search.invalid.jsonl`), as do a negative `seq` (line 2), an answer with no `more` (line 3) and a hit with no `seq` (line 4).
- The `owner-git` files hold the additions of the owner git spec (section 5.7): the commands `git.draft`, `git.commit`, `git.push` and `pr.create`, the `ahead`, `filtered`, `head` and `current` of `changes`, and `gitDraft` of a `state` frame. A commit with no path, a message of only spaces, or a `head` that is not a whole commit id fails. So do a negative or fractional `ahead`, a short `head` and a `filtered` that is not a list (`frames-runner.owner-git.invalid.jsonl`).
- A `gitDraft` that a reader cannot parse, such as one with a `state` that it does not know, does not fail its frame: the reader drops it and reads no draft. No file holds one, because its parse does not give the line back equal to itself.
- A fixture holds no real host name, path or address.
- A `history` page is a range of `seq` with no hole. It starts one after the `seq` of its `before`, or at `seq` 1 when `before` is null (lines 1 to 3 of `history.invalid.jsonl`). Line 1 of `history.valid.jsonl` holds the late `result` of an older turn: a page holds each entry of its range.
- The `file-list` files hold the answer of the file list (spec 5.25). A row with a field that the protocol does not name passes, as does an answer with one (line 3 of `file-list.valid.jsonl`). A row with a kind other than `file` or `folder` fails (line 1 of `file-list.invalid.jsonl`), as do an empty path (line 2) and more than 50 rows (line 3).
- The `icons` files hold the frames of the icon of a repository (spec 5.29). An offer with no `icon` fails, and `null` says that the repository has none.
