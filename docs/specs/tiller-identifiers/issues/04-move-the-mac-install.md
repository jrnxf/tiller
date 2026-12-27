# Move the install on the owner's Mac

Status: one line of the acceptance check is open. The Mac runs the job `co.jrnxf.tiller.runner` and tiller.app 0.1.0-pre.37. No data moved: the app made its own new folder, and the old store has 0 threads and 0 stored links, so there was nothing to move. Open: the old `agents` folders in `~/Library/Application Support` and `~/Library/Logs` remain, with the old preferences file, until the owner says to remove them.

Spec: [the tiller identifiers](../spec.md), sections 5.5 and 7.1.

## What

A move by hand, once, by an agent with the owner's go on the day, in this order (the owner, 2026-12-24). No migration code ships.

1. Build the package of issue 03 with `bun run desktop:package`.
2. Quit `Agents.app`, and quit `tiller.app` if it runs. Boot out `com.github.jrnxf.agents.runner` and `co.jrnxf.tiller.runner` if they are loaded. Check that no `agents-runner` process and no `tiller-runner` process runs (`pgrep -x`). The old plist names a program inside the folder that moves.
3. With the runner stopped, count the stored links with the old scheme (`agents://threads/` in the entry bodies) in `"$HOME/Library/Application Support/agents/runner/store.db"`. If the count is not 0, stop and ask the owner. Write down the row count of `threads` for the acceptance check: `sqlite3 -readonly "$HOME/Library/Application Support/agents/runner/store.db" 'select count(*) from threads'`.
4. Check whether `"$HOME/Library/Application Support/tiller"` or `"$HOME/Library/Logs/tiller"` exists (`test -e`). If neither exists, go to step 7. If one exists, the renamed app started before the move. Go to step 5.
5. Check that the `tiller` folder holds only what a first start makes: `sqlite3 -readonly "$HOME/Library/Application Support/tiller/runner/store.db" 'select count(*) from threads'` prints 0, or the store does not exist. If the count is not 0, stop and ask the owner: the renamed app did real work, and a move would hide it.
6. Keep a copy of each `tiller` folder that exists: rename it to `tiller.first-start-<YYYYMMDD>` in the same parent folder. If that target already exists, stop and ask the owner. Never overwrite it, and never move a second folder into it. For the data folder, run this as one command, only if the folder exists:
   ```sh
   src="$HOME/Library/Application Support/tiller"; dst="$src.first-start-$(date +%Y%m%d)"
   if test ! -e "$dst"; then mv "$src" "$dst"; else echo "$dst exists. Stop and ask the owner." >&2; exit 1; fi
   ```
   For the log folder, run the same command with `src="$HOME/Library/Logs/tiller"`, only if that folder exists. If a command prints the message, stop. Then check that `~/Library/Application Support/tiller` and `~/Library/Logs/tiller` no longer exist.
7. Write down the file count and the size of each `agents` folder: `find "$HOME/Library/Application Support/agents" -type f | wc -l` and `du -sk "$HOME/Library/Application Support/agents"`, and the same for `"$HOME/Library/Logs/agents"`. Right before each move, check that the `tiller` target does not exist: `mv` puts the source inside a target folder that exists. Run `test ! -e "$HOME/Library/Application Support/tiller" && mv "$HOME/Library/Application Support/agents" "$HOME/Library/Application Support/tiller"`, and `test ! -e "$HOME/Library/Logs/tiller" && mv "$HOME/Library/Logs/agents" "$HOME/Library/Logs/tiller"`. After the move, the file count and size of each `tiller` folder match the notes, with `runner/store.db-wal` and `runner/store.db-shm` among the files if present. The store runs WAL with `locking_mode` `EXCLUSIVE` (`runner/store/store.ts:577-578, 630-633`), so the `-shm` file can be absent. If one does not match, stop and ask the owner before step 8.
8. Install `tiller.app` in `/Applications` and open it. It installs the new launch agent and removes the old plist.
9. Remove `runner/bin/agents-runner` from the moved folder, `~/Library/Preferences/com.github.jrnxf.agents.plist`, and `Agents.app` (to the Trash). Move the `tiller.first-start-*` folders to the Trash only after the acceptance check passes.

## Why

The new data folder name and the new log folder name leave the old data behind (spec sections 5.3 and 5.5). One install exists, so a move by hand costs less than migration code. Ferdium shipped no move in the app, only scripts to run by hand, and its issue on the lost config is still open ([issue 4](https://github.com/ferdium/ferdium-app/issues/4)).

## Acceptance check

- `tiller.app` shows the same threads and the same theme as before. The settings of spec section 5.6 start fresh, by the owner's pick.
- `launchctl print "gui/$(id -u)/co.jrnxf.tiller.runner"` shows the job running. No job with the old label is loaded.
- The row count of `threads` in `~/Library/Application Support/tiller/runner/store.db` equals the count from step 3.
- No folder named `agents` is left in `~/Library/Application Support` or `~/Library/Logs`.

## Tests

None. It is a one-time move.

## Dependencies

Issue 03, and the owner's go on the day. The owner grants alerts to the new app when macOS asks.
