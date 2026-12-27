# A device uploads a file to the hub

Status: built in PR 690 (see "What the build changed").

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), sections 5.5 (`hub_files`) and 5.10, rule 3. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.6 and 5.9.

## What

1. `POST /v1/attachments` on the hub, with a device credential and the bytes. The hub checks the size against the limits of the runner store (an image up to 10 MiB, another file up to 50 MiB), writes `hub-files/<sha256>` in its data folder (`DATA_DIR`), then the row in `hub_files`. It answers the id. The id is the SHA-256 of the bytes, the key of `hub_files` (spec section 5.5). The same bytes again answer the same id with no write.
2. `GET /v1/attachments/:id` on the hub serves the bytes to a device. A file that has not come from the Mac yet answers 404 with `file_pending` (issue 01).
3. The screen shows "On the Mac. Not copied yet." in place of a file that answers `file_pending`. It shows the name of the file from the entry.
4. The `upload` function of the client sends the bytes to the source that it talks to (protocol section 5.9). On the hub source of issue 06, that is this path.
5. A device puts each file again before each command that names it, even a file that the hub holds. The put moves `last_put_at` of `hub_files`, and the sweep of issue 10 keeps a file 24h after its last put. So the sweep cannot delete a file between its put and its command. The delete of the sweep also checks the waiting and sent commands, as a second guard. The hub reads and hashes a repeat put, so it answers the same id only for the same bytes.

## What the build changed

- **The codes are the codes of the runner.** Both sources answer the device paths in the same shape, `{code, message}`, with the same codes: `name_invalid`, `length_required` (411), `body_invalid` (400, also for an empty file and a body that ends early), `image_too_large` and `file_too_large` (413), `attachment_unknown` (404). The hub adds `insufficient_storage` (507), `timeout` (408) and `file_pending` (404). The guard answers before them: 401 `signin_required` with no credential, 403 `credential_kind` for a runner credential.
- **A new file answers 201, the same bytes again 200**, as `PUT /v1/runner/files/:sha256` does. Both carry the reference. The name of the answer is the name of the request. The row keeps the name of the first put.
- **The hub finds the id itself.** The device sends no hash, so each upload streams to a temp file, a repeat too, and the hash of the bytes is the id. Under the lock of that id, a held file only moves `last_put_at` and the temp file goes; a new one is renamed and gets its row. The size checks run first: 50 MiB from the Content-Length before any byte, 10 MiB for an image from its first bytes. A refusal removes the temp file. The kind follows the rule of the runner store: the first bytes of an image decide the 10 MiB limit, and the whole file decides the kind (`sniff`), so bytes with the first bytes of a PNG and no size in the header are a file on the hub and on the Mac.
- **A put has a time limit for its whole body** (also the runner put of issue 10): 60s, then its length at 32 KiB/s (262 Kbps), with 408 `timeout` after it. A put counts its length against the free disk until it ends, and the idle limit of the server (60s) let a body of one byte every 59s hold up to 50 MiB of that count for as long as it stayed connected. The rate sits under the 400 Kbps upload of the slowest network preset of Chrome DevTools ("3G"): a file of 50 MiB needs about 1049s (17.5m) there, and gets 60s + 1600s (27.7m). The runner sender tries a 408 again.
- **`GET /v1/attachments/:id` serves any file that the hub holds**, as an image inline or as a download, with the read headers of the host. A hub has one owner, so each device of the owner reads each file. `file_pending` needs an entry of a live copy that names the id. Any other id answers `attachment_unknown`, so the answer says nothing of an id that no thread names.
- **The thread screen shows the files of a message**, which it did not before. The bytes come through the client of the thread, with its credential, so an image shows from an object URL: an `<img>` cannot send the header. A file that is not an image reads only the answer, not its bytes. A pending file is a chip with its name from the entry and the line "On the Mac. Not copied yet." under it. No event tells a device that a file came, so the screen asks again for a pending file: after 1s, then twice as long after each answer or fault, up to 60s, the steps of the runner sender. A 401, a 403 or `attachment_unknown` stops it: no later read changes them. Held bytes never change (the id is their hash), so the screen never asks for them again.
- **Item 4 needs no change.** `upload` of the protocol client posts to `/v1/attachments` of the base of its source. A client made on the base of the hub (issue 06) sends to this path.
- **The composer puts a file again before a send when its last put is older than 1h**, not before each send. The hub keeps a file 24h after its last put, so a put of 1h or less is still there when the command comes, and a second put of the same bytes at once would only read them twice. A draft that waits a day puts its files again first. The composer keeps each `File` of the draft for that. Send shows the wait. A draft that changes in that time stays in the field, as with "Send as a file".

## Why

A command with attachments keeps their bytes on the hub, and the runner gets them before it accepts the command (protocol section 5.6). So a phone that sends an image to a sleeping Mac must put the bytes on the hub first. Issue 10 then gives them to the runner. The phone also reads a file that the Mac sent with this path.

## Acceptance check

The security rules of the sign-in spec that these paths carry, word for word:

- "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."

Checks:

- A request with no credential gets 401 on both paths.
- A runner credential gets 403 `credential_kind` on both paths.
- A file over its limit is refused with 413, and nothing is written.
- An upload of the same bytes twice writes one file and one row.
- A file that the Mac has not sent yet answers 404 `file_pending`, and the screen shows "On the Mac. Not copied yet."
- `bun preflight` passes.

## Tests

1. "a runner credential uploads a file to the hub"
2. "a file over the limit is written to the hub"
3. "a file that the Mac has not sent shows as missing"

## Files

New: `platform/hub/uploads.ts`. Changed: `platform/http/routes/attachments.ts` (it holds `/api/attachments` and `/api/attachments/:id` today, and the `/v1` paths go beside them), `platform/http/router.ts`, `platform/hub/files.ts` (issue 10 makes it, so whichever lands second merges the base), `chat/client/threads/` (the hub source), `web/src/api/attachments.ts` and `web/src/hooks/use-uploads.ts` (the upload), and the file view in `web/src/components/thread/thread-phone.tsx`.

## Dependencies

Issues 01 (`file_pending`), 02 (`hub_files`) and 06 (the hub source). Sign-in issue 04 (the proof on each request). Issue 10 builds on this issue: its `GET /v1/runner/files/:sha256` serves the files that this path writes.
