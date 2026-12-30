# The door of the runner

Status: built in PR 1160. Changed from the plan:

- The settings of the door live in `door.json` in the data folder, not in the settings row, so no store step was needed. `GET` and `PATCH /v1/door` on the socket read and write them, and give the live state: `off`, `on`, `port_taken` or `failed`.
- The door cannot be on with no public origin. A port that is taken gets a new try each 15s.
- The list also names the commands that a device may send: those of spec 5.3, and no other. A message and a new thread can name the model, the effort and the permission mode, as the composer sends them. `option.set`, a rename, a delete, git and the pull request stay closed until a task adds them. So does `GET /v1/threads/:id/home`, which spec 5.3 does not name.
- A write with a bearer and with another origin is refused too. A bearer with no origin passes, as a client that is no browser sends none.
- The cookie is `SameSite=Strict`, as on the hub, not `Lax` as in the gate.
- A stream ends at a quiet moment after 10m, and a reader that takes nothing for 60s loses its stream, as on the hub.
- A restart of the runner ends each open pairing code. A code ends on the clock of the process and on the wall clock, whichever comes first.
- A body can take seconds. So the door checks the credential and its own state again after a body, right before the command runs. A change of the origin starts a new listener, and ends each open stream and upload.
- A `thread.create` from an app that names `place.worktree` gets 403 `place_refused`, on the socket and at the door. The agent takes its hooks and its MCP servers from that folder, and the trust check does not read it. A later path that takes a place, such as `/v1/automations`, needs the same check.
- An open code passes at the failure limit, so wrong codes of a stranger block no pairing. The door reads at most 256 redeem bodies at one time (1 MiB together), and a new one ends the oldest. So a flood through a public front can block a pairing while it runs, but it gives no access.

Wave 1. Spec: [tiller with no server](../spec.md), section 5.1 and 5.3.

## What

1. A second listener on `127.0.0.1`, off by default, with its port and its public origin in the runner settings. It starts and stops when the setting changes, with no restart.
2. It wraps the handler of the socket. The order of the checks: the host and the path on the allowed list, the credential (the `__Host-` cookie or a bearer), then the origin of each write. Each path that no line of the list names gets 404.
3. The stream bounds of the hub: 32 streams for each credential, a keepalive each 15s with no idle timeout on the stream (the default of Bun cuts it after 12s), and a stream that ends when its device is removed.
4. The redeem path, with the failure limit. It is the one write that needs no credential.
5. A device reads its own row of the device list, and no other row.
6. The files of a thread and the uploads, by the rules of `platform/hub/files.ts` and `uploads.ts`.

## Why

It is the network route of the phone.

## Acceptance check

- A terminal path, a settings write and a pairing through the door get 404.
- A write from another origin is refused, and so is a write with no origin from a cookie.
- The door binds loopback only, and the socket behaves as before.
- A separate security review read the pull request.

## Tests

- "a page on another site sends a message to my agent through my browser"
- "a phone opens a terminal on my Mac"
- "a removed phone keeps its open thread stream"
- "the door answers before I turned it on"

## Dependencies

02, and the results of 01.
