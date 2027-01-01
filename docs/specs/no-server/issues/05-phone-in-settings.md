# Phone in Settings

Status: built in PR 1164. Changed from the plan:

- The check sends an id for one use, and the door answers with a separate secret (`GET /v1/door-check/:id`, public, only while a check runs). So a server that echoes the request does not pass. The check trusts the roots of the machine too, for a private authority.
- The check also names a front that changes the `Host` header, and a front that cannot reach the door.
- Since 2026-12-31, a switch in Settings makes and removes the rule of Tailscale Serve. At first, Settings showed the command and never ran it, because the command opens a port to the network of the owner. The access then stayed dead until the person ran the command, and the address said "No server answers". The press of the owner is the consent now.
- The runner stores the address of Tailscale only after a new read shows the rule. It never replaces or removes a rule of another service. An address that the owner typed stays. Turning the switch off removes the rule, and the access goes off when it used that address. When a device is paired, a dialog says first what the device loses.
- The command shows only when Tailscale refuses the change, as it does on Linux for a user who is not root. The rule takes a free HTTPS port, so it replaces nothing that Tailscale serves already. It also skips a port where another server answers, because Tailscale takes the port from a server that it does not know. The runner reads the rules again right before each change. After a change of the local port, the switch replaces the old rule of the door, so the phones keep their address. `door.json` holds the old ports for that.
- A change of the address asks first, because each paired phone must pair again.
- After the switch turns on, the code opens by itself when the check passes and no phone is paired.
- `tiller-runner phone on|off|status` does the same on a machine with no screen. `phone on` with no stored address uses Tailscale. When the stored address is the one of Tailscale and its rule is gone, `phone on` makes the rule again. `phone off` keeps the rule of Tailscale. It has no command for the device list.
- The Mac app shows "A new device paired: <name>". `onPaired` in `runner/access/access.ts` is the signal, and `GET /v1/devices/events` on the socket carries it.
- The last push says "No push yet" until the push task fills it.
- The test for a removed phone is in `door.test.ts`, from issue 03. No real Tailscale and no real phone ran.

Wave 1. Spec: [tiller with no server](../spec.md), section 5.2 and 5.3.

## What

1. A "Phone" part in the settings of the Mac app, in the form of the parts that are there: a switch for the door, the public origin, a check of that origin, and the code to scan.
2. The check of the origin asks the runner at that origin over HTTPS and says in one sentence what is wrong: no answer, a certificate that is not trusted, or another server.
3. When the `tailscale` command is there, one switch turns Tailscale Serve on, and the screen reads its status. Any other front works with its origin typed in.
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
