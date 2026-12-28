# Folders of an added machine, and the paired devices in the terminal

Status: built in PR 1182. Changed from the plan: no path is new on the runner, the door or the bridge, because the socket had each one. So the tests check that the door refuses the paths that exist, and that a write reaches one machine only. The owner types the path of a folder, because the app has no browser for the disk of another machine.

Wave 5. Spec: [tiller with no server](../spec.md), sections 5.2 and 5.3. Desktop shell spec, section 5.26. Runner spec, section 5.11.

## What

1. In the Mac app, Settings, Repositories shows a group "Folders on <name>" for each machine that the owner added over SSH. Each row has the name, the path and a "Not trusted" or "The folder is gone" note.
2. "Add…" takes a full path on that machine and the trust in one dialog. A path that the machine refuses stays in the field, with the reason of the runner below it. When the path is a link, or the machine trusted the folder already, the "Add a repository" row says which folder it trusts.
3. "Remove" asks first. It says when the machine no longer trusts the folder.
4. A machine that is off shows "<name> does not answer." and no button. An open dialog keeps its path and offers no act until the machine answers.
5. New thread reads the same list, so it offers a folder as soon as the owner trusts it, and drops one that the owner removes.
6. `tiller-runner device list` prints each paired device: a short id, the name, when it paired and when the runner last saw it. `tiller-runner device remove <id>` ends the access of one device and closes its streams.

## Why

A machine that the owner added over SSH offered only "No project" for a new thread. It had no trusted folder, and no screen could give it one.

A machine with no screen can pair a device with `tiller-runner pair`, but the owner could not see its devices there, or remove a lost phone.

The door gets no new right. Only the socket trusts a folder, and a device at the door sees and removes only itself.

## Acceptance check

- After "Trust and add" on an added machine, New thread offers the folder, and a thread starts in it on that machine.
- The same steps send no write to This Mac.
- With the added machine off, its group shows the state and no button.
- After `tiller-runner device remove <id>`, the open stream of that device closes and its next request gets 401. The other device keeps its access.

## Tests

- "a phone trusts a folder on my Mac, or takes one away"
- "I trusted a folder on my second machine, and this Mac trusts it too", and the other way round
- "a folder that I trusted in Settings does not show in New thread"
- "I removed a folder in Settings, and New thread still picks it and does not send"
- "the machine went off while I typed a path, and the path is gone"
- "I gave a short id that fits two devices, and the wrong one lost its access"
- "I removed my lost phone in the terminal and it still reads my threads"

## Dependencies

[22, The Mac app reads an added machine](22-the-mac-app-reads-an-added-machine.md): the connection to the added machine. [02, Credentials and pairing](02-credentials-and-pairing.md): the paired devices.

## Left out

The approval of a setup script of a folder on an added machine. New thread says that only that machine approves it, and the thread starts with no setup.
