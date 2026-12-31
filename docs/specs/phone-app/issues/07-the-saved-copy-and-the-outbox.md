# The saved copy and the outbox

Status: the base is done (`chat/client/saved/`). No screen uses it yet.

Wave 7. Spec: [the native phone app](../spec.md).

## What

1. Write the store of `chat/client/saved` on SQLite.
2. Move the browser-only parts behind that seam.
3. Send the waiting messages at a new connection.

## Why

A phone loses its connection often.

## Acceptance check

- Home and an opened thread show with the runner off.
- A message sent with the runner off arrives one time after it returns, also after a restart of the app.
- A 401 clears both.

## Tests

- The present tests of the outbox run on both stores.

## Dependencies

Tasks 5 and 6.

## Done

- `device.ts` names what the saved copy and the outbox need from a device. `browser.ts` gives it for the web app, and `sqlite.ts` gives it for the phone.
- The outbox and the saved copy have their own SQLite file. A send is on the disk before `send` returns.
- The tests of the outbox and of the saved copy run on both devices. More tests stop the app before each statement of a send, of a Retry and of a write to the copy.

## Left for the screen task

1. Add `expo-sqlite`, and make one `sqliteDevice` for the whole app. All machines share it, because the locks are in memory.
2. Give it the two files. Open the outbox with `openDatabaseSync` and the saved copy with `openDatabaseAsync`. Set `useNewConnection: true`: Expo otherwise gives the old connection again after a failure. `exec`, `run` and `all` are `execSync`, `runSync` and `getAllSync`, or the same names with `Async`.
3. Put both files in a folder of their own that is protected until the first unlock and stays out of the iCloud backup. `expo-sqlite` has no option for either. The folder must cover the `-wal` and `-shm` files too.
4. `removeSaved` deletes the file of the saved copy. `deleteDatabaseAsync` throws when the file does not exist, and that is not a failure here.
5. `onHide` is the move to the background. Call `flush` of each open follow there. Call `wake` of each outbox when the app comes back and at a new connection.
6. A `signin_required` clears the saved copy and the outbox of that machine only, as `web/src/api/other-machines.ts` does.
7. An approval, the answer to a question and a stop never enter the outbox.
8. `outbox-view.ts` still says "browser" and "reload of this page" in some sentences. Give them words for a phone.
9. Measure one send on a real phone. A write to the outbox blocks the app until it is on the disk: about 0.5ms on a Mac, and not known on a phone.
