# The hub line and the hub source go

Status: the runner half is built in PR 1176. The apps' half (`web/`, `chat/client/` and `desktop/`) is built in PR 1180.

Changed from the plan:

- The task has two halves, because other tasks changed the apps at the same time.
- The runner got one new path, for the icon of a repository. Only the hub read the icons before, so with no hub each mark was two letters.
- The hub parts of `chat/protocol/` and `chat/server/` stay until [the hub goes](20-the-hub-goes.md), because `platform/` builds on them.
- The runner no longer reads `hub.json` in its data folder, and it does not delete it. The owner can delete the file.
- An earlier Mac app kept its hub credential, encrypted, in `hub-access.json` in the data folder of the app. Nothing reads it now, and the app does not delete it. The owner can delete the file.
- The numbers of a machine (CPU, memory, disk) left the Machines screen: only the hub had them, and no runner reads them. The upload of a picture for a repository left too. The icon comes from the files of the repository.
- "Where a new thread runs", the approvals of the host and Settings, Devices are gone. A paired phone is in Settings, Phone.
- `bun run dev --fixtures` starts no runner and shows the threads of the fake source, because the fake service that served them went with the hub.
- A home machine that took a connection and never answered held Send back for 52s, and a new page for as long as the silence. Now a new page waits 1s for the machine, as for an added machine. A page that was already open waits until its list stream ends, which took 47s: an open stream can also mean a slow machine.
- While the list stream of a machine is open, only the machine names its models, so Send waits for it. The page guesses them only for a machine that is silent or off. The guess holds the last model and effort of the owner on this device, and the message that waits sends them. The runner refuses an effort that the model does not have, and the thread then shows "Not started" with the reason.

Wave 5. Spec: [tiller with no server](../spec.md), section 7.

## What

1. Remove `runner/hub/` with its paths, settings and store rows, the hub source of the web app, the hub bridge of the desktop app (`desktop/main/hub.ts`), and the hub parts of Settings.
2. Keep what other code uses under a name with no hub in it.

## The icon of a repository

`GET /v1/repository-icon?repository=owner/name`, on the socket and at the door. The web half reads it for the mark of a thread.

- It sends `Protocol-Version` as each other path does, so an `<img src>` with this path fails. Read the bytes with the client of the source, make a blob URL, and show it only in an `<img>`. Never open the blob URL as a page.
- `200`: the bytes of an SVG, of 256 KiB at most (`ICON_MAX_BYTES`).
- `404` with `icon_missing`: the runner does not know the repository, or the repository has no icon. Show the two letters.
- `400` with `query_invalid`: no `repository`, or an empty one.
- The case of the name does not matter. The runner knows the repositories of its threads and of its repository list. It takes no folder from the caller.
- An icon serves for one hour in the runner, and for one hour in the browser (`Cache-Control: private, max-age=3600`). A new icon can take two hours to show. A folder that the runner cannot read gives the icon from before, or none, and the runner reads it again after a minute.
- The headers make the bytes a download and never a page: `Content-Disposition: attachment`, `nosniff`, and a `sandbox` policy with no script.

## Why

One route.

## Acceptance check

- The Mac app and the page at the door work with no hub. No request goes to one.

## Tests

- A test of a removed part goes with it.
- The store step keeps each row of a thread, an automation and a device (`runner/store/store.test.ts`).
- The window reads the runner of this Mac and nothing else (`desktop/e2e/own-runner-only.spec.ts`).
- The pairing sheet shows the redeem of a phone, and a close or the end time ends its code (`desktop/e2e/pairing-sheet.spec.ts`).
- A home machine that never answers holds no message back, and the message keeps the model and the effort of the owner. A home machine that is only slow starts no thread without them (`e2e/outbox.spec.ts`).
- An added machine cannot send a page or an endless file as an icon (`web/src/api/protocol-client.test.ts`), and the page drops the URL of an icon that no mark shows (`web/src/api/repository-icons.test.ts`).
- A phone gets the icon of a known repository as a download, and no icon of another one (`runner/server/door.test.ts`).
- A phone gets no argument of an agent and no setup step with the facts of a new thread (`runner/server/door.test.ts`).
- A thread takes the repository of its folder at its start, or at the next start of the runner (`runner/core/core.test.ts`).
- The icon of a worktree comes from its main checkout, a read serves for an hour, and a failed read for a minute (`runner/repositories/icons.test.ts`).

## Dependencies

18, and it passed.
