# Send the commands only when the list changes

Status: built in PR 1109. Changed from the plan: the stream of the runner did this already (runner issue 55, PR 958), so this adds the line to the hub, the state that the hub stores and the stream of the hub. A frame that leaves the list out says so with `commandsKept`.

Follow-up of [thread screens issue 14](../../thread-screens/issues/14-slash-menu.md) (the slash menu) and [runner issue 55](../../runner/issues/55-send-the-slash-command-list-only-on-change.md).

## The problem

The host makes a full state after each log entry. The runner sent it with the whole slash command list to the hub, and the hub sent it on to each open app. A list of 167 commands is about 35 KB, so each log entry cost about 36 KB for each view.

## The owner's decision (2026-12-27)

Send the commands only on a change, and only to a reader that says it knows this. A missing list means "no change" for such a reader. An older app gets the full list in each state, as before.

## What each hop does

The protocol spec has the rules (sections 5.3 and 5.7).

| Hop | How the reader says that it knows the rule | With an older side |
|---|---|---|
| Runner to an app on the same machine | The header `Session-Commands: changes` (since PR 958) | An older app sends no header and gets the list in each state |
| Runner to hub | The hub names `commands.changes` in `features` of `welcome` | An older hub names nothing and gets the list in each state. An older runner sends the list in each state |
| The stored state of the hub | - | The hub puts the held list in each state that it stores, so the store has the same form as before |
| Hub to a browser or a phone | The same header | An older hub ignores the header and sends the list in each state |
| The Mac app to a hub | The same header. Its bridge dropped the header, and now passes it | - |

- The first state of each stream and of each line holds the list. After a `reset`, or after a `want` from 0 on the line, the next state holds it again.
- An empty list is a value: it clears the menu.
- `commandsKept: true` marks a frame that leaves the list out. With no mark, a new app could not tell "no change" from an older source that has no list.
- The streams of the open cards in the thread list send the header too. They do not use the list.
- There is no general diff of the state.

## Measured

A real runner core with a fake agent, a real hub, one thread, a list of 167 commands (34,627 bytes), one turn of 23 log entries that come one at a time. "Before" is the same build with a reader that does not name the rule.

| | Before | After |
|---|---|---|
| Hub to one open app, for each log entry | 37,266 bytes | 1,141 bytes |
| Runner to hub, for each `state` frame | 35,619 bytes | 1,000 bytes |

The line sends fewer `state` frames than the stream (2 against 24 here), because it sends one only when the state differs. The bytes are before compression.
