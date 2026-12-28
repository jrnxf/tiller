# The door of the runner

Status: not started.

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
