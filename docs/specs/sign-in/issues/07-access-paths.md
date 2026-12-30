# The access paths, the close on a removal, and the push of a new pairing

Status: built in PR 601.

Wave 3. Spec: [sign-in and pairing](../spec.md), section 5.10, decision 6.2 item 9, and "done when" item 5 (its device half).

## What

1. The device paths of spec section 5.10, each behind a device credential: `POST /v1/pairings`, `GET /v1/pairings/:id`, `DELETE /v1/pairings/:id`, `GET /v1/devices`, `PATCH /v1/devices/:id`, `DELETE /v1/devices/:id` for a device by its id, `GET /v1/runners/access` and `DELETE /v1/runners/:id/access`.
2. `DELETE /v1/runners/current`, behind a runner credential: a runner removes itself.
3. A pairing made through `POST /v1/pairings` has `created_by` set to the device that asks. `GET /v1/devices` marks that device `current`.
4. A map from credential id to open connections, in `platform/access/connections.ts`. Each stream of `platform/http/routes/events.ts` joins it, with the credential id that issue 04 gives the handler. The line of the hub copy spec joins it later.
5. A removal deletes the row and the push rows of that device in one transaction. It then closes each open connection of that credential.
   A removal by `tiller devices remove` (issue 02) runs in another process on the host, so it closes nothing. This issue must make the running service close the open streams of a credential that the command removed, too.
6. On each new pairing, a push to each other device that has push: "A new device paired: Safari on iPhone." It uses the push of today (`platform/notify/web-push.ts`).
7. A browser that is already signed in and opens `/pair#<code>` redeems the code again (issue 05). Its old credential stays in the access list with no device to use it. Remove the old credential of that browser on such a redeem, or show it as stale in the list.
8. Optional hardening: the redeem refuses a `client` other than `browser` when the request has a `Sec-Fetch-Site` header. Only a browser sends that header, so a page cannot ask for the credential in the body.

## Why

The owner pairs and removes devices from any signed-in device, not only from the host (spec section 5.10). A removal that leaves an open stream would let a lost phone keep reading until the stream ends. The push tells the owner at once of a pairing they did not make (spec section 7, question 1).

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- "**Only the owner adds access.** A device credential makes a pairing. A runner credential cannot. The first pairing comes from the command line of the host."

Checks:

- A removal of a device closes its open stream within 1s, and its next request gets 401. ("Done when" item 5.) The runner half of that item waits for the line: issue 12.
- A runner credential gets 403 `credential_kind` on `POST /v1/pairings`.
- `GET /v1/devices` and `GET /v1/runners/access` answer rows that parse with the schemas of issue 03, with no digest.
- A new pairing sends one push to each other device, and none to the device that paired.
- The owner can remove the current device and the last one.
- `bun preflight` passes.

## Tests

1. "a removed device keeps its open stream"
2. "a runner credential makes a pairing"
3. "a removed device still gets push"

## Files

New: `platform/access/connections.ts`. Changed: `platform/http/routes/access.ts` (issue 05 made it), `platform/http/routes/events.ts` (each stream joins the map), `platform/db/access.ts`, `platform/notify/web-push.ts` or a new caller beside `platform/notify/notifier.ts`.

## Dependencies

Issues 01, 03 and 04. Issue 05 (the route file, and `DELETE /v1/devices/current`, the sign out, which this issue does not build again). Issue 02 for the `devices remove` code, which this issue calls too.
