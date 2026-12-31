# Codex approvals and questions

Wave 4. Spec: [more drivers](../spec.md), section 5.5.

Status: built in PR 589.

## What

1. A command approval and a file change approval each become one `approval` event with four options: Allow (`allow_once`, `accept`), a session answer (`allow_always`, `acceptForSession`) that names its grant, Deny (`reject_once`, `decline`), Deny and stop (`reject_once`, `cancel`). The question is "Codex wants to run `<command>`." (or the file or stdin title), and the reason of Codex is the "Why" field. The effect is the folder and the command, or the files with their change kinds.
2. A `mcpServer/elicitation/request` for a call of a tool gets a card (spec section 5.5). A `item/permissions/requestApproval` gets one too, when the card can show all of it. Each other one gets a decline, and a line in the log of the thread that says so.
3. `item/tool/requestUserInput` becomes one `question` event of version 2 (issue 03). The Codex question id goes in the `id` of the item. A question with no options is an item with an empty `options`. The driver maps each reply back by `id`: a label or a text is `answers: [value]`, a skip is an empty list.
4. A secret question (`isSecret`) never reaches the event or the store. The driver answers it with an empty list and writes "Codex asked for a secret. Type it in Codex CLI, not here."
5. A stop answers each open approval with `cancel` and each open question with an empty list.

All in `runner/drivers/codex/`.

## Why

An approval and a question must reach the owner, or the turn waits forever. The four answers are those of T3 Code (spec section 2.5). The secret rule is spec rule 6.

## Acceptance check

- A real Codex turn in the `auto` mode asks before a command that needs more than its sandbox (for example a network call), and "Allow" runs it in place.
- "Deny and stop" ends the turn.
- A fake question with no options shows a card with a text field, and the text reaches the fake app-server under its id.
- The thread log holds no text of a secret question.
- `bun preflight` passes.

## Tests

1. "an answer to a Codex question reaches the wrong question"
2. "a secret that Codex asks for is stored in the thread log"
3. "a stop leaves Codex waiting on an approval"
4. "a Codex command that the owner denies still runs"
5. "a Codex command with bidi controls reads as another command"
6. "a Codex approval of an unknown kind shows as a command"
7. "a Codex answer that the card did not offer declines"

## Dependencies

Issues 03 and 06.

## What the build changed

- The line for the owner (a decline, a secret) is a tool step named "Codex" that failed, with the line as its output. No event type fits a plain line, and rule 5 adds none. The runner log gets the same line.
- A question counts as secret unless its `isSecret` is `false`. A missing or odd value never shows the question.
- A question that does not fit the card (more than four questions or options, the same text or id twice) gets an empty list for each question, and a line.
- A card that closes with no answer (the end of the turn, a stop of the host) answers `cancel`. "Deny and stop" also stops the turn as a stop does: the interrupt goes out, and the process ends if Codex does not end the turn in 5s.
- The old v1 methods `execCommandApproval` and `applyPatchApproval` get the v1 deny, `{ "denied": { "rejection": … } }`, and a line.
- The real check (Codex CLI 0.167.1, `auto` mode): Codex asked before `curl`, "Allow" ran it in place, and "Deny and stop" ended the next turn. Codex starts the command item before it asks, so the card has the step of the call. A real file change approval was not seen: the model answered in text and did not call `apply_patch`.
- The session answer names its grant: "Always allow `<the whole command>` here" (for this command in this folder, and no other one), "Allow network access to `<host>` port 443 (https) for the rest of the session" (for this host, port and protocol, and no other one), or "Allow changes to these files for the rest of the session". A change that asks for a whole folder (`grantRoot`) has none. A command card with this answer says "Always allow ends 2m after the last turn of this thread, or sooner if Codex or the runner restarts, you allow a write outside this folder, or you give more write access.". It has this answer only when Codex asks in the folder of the thread, by the exact text of its real path. The runner keeps each lasting answer, for the life of the Codex process, and Codex gets a plain `accept`. Codex then asks again (measured on Codex CLI 0.172.0 for a command, a file change and a host), and the runner answers the same request with no card while the answer holds. So it can end one at once, which Codex cannot, and it runs the checks below again at each request. An allow that gives the main agent or a sub-agent more write access, to a place in the folder too, ends every lasting answer, and no card offers one until Codex starts again. So does a turn in the mode "Full access". "Always allow" on a card that was open at that time allows once, with a line. An allowed change of a file outside the folder ends those of commands, as the file can be a git hook. In a link or in a folder below, the agent can put another repository at that path, and the push then goes there with no card. In each other folder the card names the folder (`In <folder>`) and has no session answer. The folder must also be the root of its checkout, a linked worktree too, with no git hook: none in the hooks folder, no hooks folder in the work tree, and no `hook.*` command in the git config, the global one too. In a folder below the root, the agent can write the files of a bare repository and so change where the push goes. A hook often runs files of the work tree, which the agent can change, and it then runs outside the sandbox. The index must hold no submodule, and the git config must have no `submodule.*` key and no `push.recurseSubmodules`: the agent can write the git folder of a submodule, and a fetch or a push then runs the programs of its config. No remote may be a path inside the folder, a `file://` address too: a push runs the hooks of that repository. A git command has the answer only as a push to `origin` with common arguments or as a plain `git fetch`. Another one (`git -C <folder>`, a path as the remote, `git add`, `git pull`) lets the agent change the repository, or add a submodule, after the grant. No card has the answer when the owner's Codex config gives a writable root (`writable_roots`) or a `TMPDIR` of its own, in each mode. The agent could write there a hook of a local remote or a program that `PATH` finds, or move the folder of the thread away with the folder above it. A test of what each root holds would miss a way, so each root counts. No card has the answer either when the `.codex/config.toml` of the folder has a `shell_environment_policy`, or when a variable of the command, or a start file of the shell, of `git` or of `ssh` in the home folder, leads to a path in the folder. The agent could then write the program that a granted push starts. A variable that the owner sets and that names no such path keeps the answer. The same rule holds for the git config that the command sees, with each included file, and for `git`, `ssh` and the shell on `PATH`: no file, no value and no link of them may lead into the folder. A path list, such as `LD_LIBRARY_PATH`, may hold no empty or relative entry. A program that a variable or the git config names may have no relative path, and no variable in its path that can lead into the folder. Known limits: the runner does not read a start file, so it can load another file or change `PATH`. It does not follow the other programs on `PATH`, such as a credential helper. Codex itself runs the `git` of `PATH` outside the sandbox at each turn, with or without a grant. A grant for a command that runs project code, such as `bun test`, always runs what the agent wrote. Known limit: a grant stays when the owner later allows one other command with no extra access, also when that command writes outside the folder, as the runner cannot tell what a command writes. The sentence differs from the one of Claude, because the grant ends with the Codex process. On the other cards, a "Session" fact says that the grant lasts until the Codex process ends (2m after the last turn, or a runner restart), across turns, or until the owner gives more write access. It is a fact and not an effect line, because the effect box scrolls at `max-h-40` and a long command hid the line below its fold. A stdin write, a compound command, a redirect (but a push that ends in exactly ` 2>&1` has the answer, for this exact command), a command with quotes, one over 80 characters, one that asks for more permissions, a host or folder that the button cannot show whole, and a change with no files offer no session answer, and an option that the card did not offer declines.
- A command approval of the kind `writeStdin` says "Codex wants to send input to a running command." The rows show the permissions that the command holds, the input and the command. The request names the command only by its item, which can be of an earlier turn. It has no stdin field (Codex CLI 0.167.1 and 0.172.0), so the card reads `stdin` if it comes, else `command`. When the card cannot show the whole command, the whole input (2,000 characters each) or each permission, the runner declines, and the line says which one. Any other kind but `command` and `humanCommand` is declined, with a line.
- A network approval comes with no command and no folder in Codex CLI 0.167.1, so its title is "Codex wants network access to <host> port 443 (https)". The request names the port only in its item id, `network#<environment>#<protocol>#<host>#<port>#<id>` (measured on Codex CLI 0.172.0, with managed network rules). When the id does not have this form, the card names no port and has no session answer.
- Control, format, line separator and surrogate characters, and each Default_Ignorable_Code_Point (bidi and zero-width characters, tag characters, variation selectors, the Hangul fillers) in model text show as escapes such as `⟨U+202E⟩`. A literal `⟨` shows as an escape too, so model text cannot pass off its own words as one. A newline in a title, a path, a folder or a host shows as `⟨U+000A⟩`; only the command and the reason keep their lines. A bracket that looks like `⟨` (such as `‹` and `⧼`) shows as an escape too. The event also sends each text in parts (the optional `parts` field of `approval`), with each hidden character apart, and the app draws it as a chip with its code point. Model text is always a text part, so it cannot make a chip, and a written `⟨U+202E⟩` or `‹U+202E›` shows as text. An older app reads the text, with its escapes. VS Code highlights an invisible character in its editor in the same way, with a hover that explains it. A non-spacing mark after three others in a row shows as an escape, so a stack of marks cannot draw over the text next to it. Four or more empty lines in a row, or more than 64 spaces in one line, show as a chip with their count (`⟨400 empty lines⟩`, `⟨300 spaces⟩`), so a long run of nothing cannot push the end of a command out of the card. Each effect line stops at 2000 characters, and a value in a title or a label at 200, with a "(cut)" mark. The cut never splits an escape or a surrogate pair. A card fact (such as "Why") scrolls past 10rem, so the facts below it stay in view.
- The Codex answer has no note field, so the owner's note goes to the Codex turn as a steer after the answer. With "Deny and stop", or when the turn already stopped, the thread gets the line "Codex takes no note with an answer."
- A second request with the id of one that waits gets its cancel and a log line. Each runner line has a step id with the turn id and a count.
- A command can ask for more permissions with it (`additionalPermissions`, with the `exec_permission_approvals` feature of Codex, which is off by default). An allow gives them to that command, so the card names each one above the command. The runner declines, with a line, when it cannot show all of them. Such a card has no session answer.

## Later

- A stdin request with no `stdin` field shows its whole `command` line, not only the input.
- An answer to an approval whose Codex process is gone writes no log line.
- The check for a reused request id looks only at the open requests of the current turn.
- The command step in the transcript (`runner/drivers/codex/map.ts`) shows the raw command, so a bidi override still reorders it there, above a card that shows the true command. It gets the same escapes as the card.
