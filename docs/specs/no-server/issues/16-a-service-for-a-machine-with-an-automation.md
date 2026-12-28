# The runner service for an added machine with an automation

Status: built in PR 1166. Changed from the plan:

- The runner on the host installs the service itself, so it needs no connected app. It does not use `tiller-runner service install`: the unit runs the binary in its versions folder with no copy, and a mark tells it from a service of the owner (runner spec 5.20).
- The service needs linger, and the runner turns it on when the host lets it do so with no password. With no linger, the last logout ends a service, so such a host keeps the plain process.
- A Mac keeps the plain process, with the same sentence in the app. Its launch agent starts only at a login on its screen.
- The runner changes from the plain process to the service only when no turn, background task or terminal is open. The unit is enabled at once, so a reboot before that counts too.
- The service takes over only when it has each variable of the plain process. It reads the exports of the login shell. When one would be lost, the plain process stays, and the app names the variable.
- With linger off again, a connect turns it on, or removes the service and starts a plain process.
- The app learns the state at an add and at Reconnect, from the line of `start`. An automation made later shows on the card at the next one.
- The service stays when the last automation goes. Only a remove takes it away.

How the reboot was tested: a restart of a container (Debian 13, systemd 257, logind, polkit, sshd) with a compiled runner that the start script of the app started over SSH. No SSH connect came after the restart. The slot of an automation fired 49ms after its time, and the threads from before were there. A real machine with a real power cycle was not tested, and neither was a Mac.

Wave 3. Spec: [tiller with no server](../spec.md), section 5.8.

## What

1. A machine added over SSH that gets its first active automation gets the runner service (`tiller-runner service install`), with the same data folder and no lost thread.
2. The app says that it did so. A machine with no user service manager keeps the plain process, and the app says that its automations stop at a reboot.
3. Remove of the machine removes the service.

## Why

The clock must survive a reboot.

## Acceptance check

- With systemd: after the plain process ends and the service starts with no connect, a due slot fires. Say how the reboot was tested.

## Tests

- "my server restarted and my nightly automation never ran again"

## Dependencies

11, 12.
