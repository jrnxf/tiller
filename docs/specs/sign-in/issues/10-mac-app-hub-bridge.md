# The Mac app keeps a hub credential and reaches the hub through the main process

Status: built in PR 629. Open: whether an update of the app raises a Keychain prompt (spec 5.7). The check needs two packaged builds in a row and can open a prompt, so the owner runs it.

Wave 4. Spec: [sign-in and pairing](../spec.md), section 5.7 ("Pair a hub" steps 2 to 4, "The window reaches the hub through the main process" and "Where the credential lives"), and "done when" item 4 (its renderer half) and item 9. The owner's pick: section 6.1.3.

## What

1. `desktop/main/hub.ts` (new), in the main process:
   - `pair(url, code)`: reads `GET /v1/info` of the URL and checks that the kind is `hub`. It redeems the code with `{ code, kind: "device", client: "mac-app", name }`. The name is "tiller on <computer name>".
   - It keeps the credential, the URL and the id of the hub with `safeStorage`, in a file of the user data folder of the app.
   - With the device credential, it makes a pairing of the kind `runner` and sends its code and the hub URL to its own runner with `PUT /v1/hub` (issue 09).
   - `leave()`: sends `DELETE /v1/devices/current` to the hub, sends `DELETE /v1/hub` to the runner, and deletes the file.
   - `state()`: the hub name, the URL and the state of the device and of the runner. It never holds the credential.
2. IPC for these three calls, in `desktop/main/ipc.ts` and `desktop/preload/hub.ts`. No IPC answer holds the credential.
3. A handler for `app://app/hub/` in `desktop/main/scheme.ts`, beside `/runner/`. The same checks hold: `initiatorOrigin` must be `app://app`, the `Sec-Fetch-Dest` list, `Content-Security-Policy: sandbox` and `nosniff` on each answer, and a close of the answer closes the request.
4. The handler adds `Authorization: Bearer <credential>` and `Protocol-Version`, and sends the request over HTTPS with a Node `http.Agent` of its own.
   Build each hub URL with `new URL(path, hubUrl)`, never with a string join or a string compare, so a path cannot change the host.
5. The desktop shell spec section 5.4 loses two lines: the hub origin in the CORS answer, and the hub origin in `connect-src` and `img-src`. That spec takes the change in its own docs change, before or with this issue (sign-in spec section 5.7).

Issue 11 builds the screens on these calls, and the two measures of spec section 7.

## Why

The hub credential reads every thread and every host run, so it gets the stronger store (spec section 5.7). The main process serves the hub as it serves the runner today. So the hub needs no CORS answer for the app, the page needs no hub origin in `connect-src`, and the credential never enters the renderer, where a script that a message injects could read it.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Spec section 5.7: "The renderer never gets the credential." "The runner credential never passes through the app."

Checks:

- The renderer holds no credential: a test pairs a fake hub through IPC, then reads each storage of the window and finds none. The test reads `localStorage`, `sessionStorage`, IndexedDB, the cookies of the session and the globals of the preload. ("Done when" item 4, its second half.)
- A request to `app://app/hub/` from an initiator other than `app://app` gets the refusal of `desktop/main/bridge.ts`.
- The file of the credential holds no credential in plain text.
- `bun preflight` passes, and `bun run test:desktop` passes. ("Done when" item 9.)

## Tests

1. Desktop test: "the renderer holds the hub credential". It belongs in `desktop/e2e/` beside `bridge.spec.ts`, and it runs in `bun run test:desktop`. It is the one proof of the main reason for the pick of section 6.1.3.
2. "a request to app://app/hub/ from another initiator reaches the hub"
3. "leave keeps the runner paired"

## Files

New: `desktop/main/hub.ts`, `desktop/preload/hub.ts`, a desktop test in `desktop/e2e/`. Changed: `desktop/main/scheme.ts`, `desktop/main/bridge.ts` (the hub part of the checks), `desktop/main/index.ts`, `desktop/main/ipc.ts`, `desktop/preload/index.ts`, `desktop/test/fake-runner.ts` (the three hub paths).

## Dependencies

Issues 03, 05 (the redeem and `DELETE /v1/devices/current`), 07 (`POST /v1/pairings` for the runner pairing) and 09 (the socket paths of the runner).
