# The Mac app reads an added machine over SSH

Status: built in PR 1179. Changed from the plan: the runner itself checks the id of each request (`Runner-Id`), so a runner from before this change counts as too old. One runner has one card: a second card with the same runner is refused. New thread treats an added machine as a phone treats it: that machine trusts its folders and approves its setup scripts. So a new machine offers only "No project" until it has a trusted folder. The app holds no message for an added machine that is off: Send is off until it answers.

Wave 4. Spec: [tiller with no server](../spec.md), section 5.7. Desktop shell spec, sections 5.3 and 5.26.

## What

1. The main process keeps one SSH connection to each machine that the owner added. It starts the runner there if none runs, and forwards a local socket (mode `0600`, in a private folder) to the socket of that runner.
2. The connection starts with the app, with an add and with a Reconnect. It ends with the removal and with the quit. It comes back after a sleep, a network change or a dead peer, with a longer wait after each failed try. It asks for no password and opens no window.
3. The bridge serves each machine at `app://app/remote/<runner id>/`, beside `app://app/runner/` of this Mac. The window learns the runner id, a name and a state. It never learns a socket path, and it cannot name a host or a socket.
4. Each request to an added machine carries the id of the runner that it is for. A runner with another id refuses it before it reads anything else.
5. A machine that is off answers as a runner that is off, at once. A runner that is too old or too new shows that on its card.
6. The Mac app gives each machine to the web app as one more source, with its own mark, copy and writes. One list shows the threads of each machine, with its name. New thread picks the machine and then its folders.

## Why

The Mac app read a second machine only through the hub, and the hub leaves the repository. The README promises that the Mac app runs threads on a machine that it added over SSH.

The door of that machine is the other way. It needs an HTTPS front and a pairing on each machine, and it has no path for a terminal. SSH is there already, and the socket has each path that the Mac app uses.

## Acceptance check

- With two machines, one list shows the threads of both, each with the name of its machine. A message reaches the machine of its thread.
- A machine that is off holds back nothing of this Mac.
- After a replaced host, no request for the old runner reaches the new one.
- The app quits at once while a connection hangs, and leaves no ssh process.

## Tests

- "I typed a message for the old machine and the new one at that address ran it"
- "the page reached a socket or a host that I did not add"
- "I closed the app and ssh kept running"
- "the network changed and my second machine stayed away until I restarted the app"

## Dependencies

[17, Other machines on the phone](17-other-machines-on-the-phone.md): the web app reads several machines. The removal of the hub source from the apps waits for this task.
