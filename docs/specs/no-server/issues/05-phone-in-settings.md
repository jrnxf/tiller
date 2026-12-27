# Phone in Settings

Status: not started.

Wave 1. Spec: [tiller with no server](../spec.md), section 5.2 and 5.3.

## What

1. A "Phone" part in the settings of the Mac app, in the form of the parts that are there: a switch for the door, the public origin, a check of that origin, and the code to scan.
2. The check of the origin asks the runner at that origin over HTTPS and says in one sentence what is wrong: no answer, a certificate that is not trusted, or another server.
3. When the `tailscale` command is there, the screen gives the exact command for Tailscale Serve and reads its status. Any other front works with its origin typed in.
4. The list of devices with the name, the last use, and Remove.

## Why

A person sets the phone up with no command line.

## Acceptance check

- The four steps of spec section 1 work with a test front.
- A removed device loses its open stream.
- The screen has no loading text and no layout shift.

## Tests

- "I removed my lost phone in Settings and it still showed my threads", at the level of the runner when issue 03 does not cover it.

## Dependencies

03.
