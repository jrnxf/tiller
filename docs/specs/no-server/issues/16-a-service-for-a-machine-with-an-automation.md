# The runner service for an added machine with an automation

Status: not started.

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
