# The saved copy and the outbox

Status: done on 2026-12-31, except the parts that need a real phone: the file protection with a locked phone, and the time of one send there.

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

- `phone/src/machines/device.ts` opens both files for the whole app. They are in one folder that is protected until the first unlock and stays out of the backup. The module `phone/modules/tiller-files` sets both marks, because Expo has no option for them.
- Home, an opened thread and a new thread work with the machine off. A waiting new thread has a row in Home and a screen of its own.
- An approval, an answer and a stop never enter the outbox. With no connection each one says what did not happen.
- A sign-in end and a Remove clear the copy and the outbox of that machine only, and empty the write-ahead log. A new pairing first clears what the address still has, and does not go on when that fails.
- A Remove that cannot delete all of it says so, and the machine stays in the list with no credential. The next start, or a second Remove, tries again.
- A damaged outbox file is deleted, because no one can read it. One alert says that messages that waited can be lost.
- The agents and projects of each machine are kept too, so a new thread can wait after a start of the app with no connection.

## Left

1. Read the protection of the database files with a real phone locked. The simulator does not enforce it.
2. Measure one send on a real phone. Each write to the outbox blocks the JavaScript of the app until it is on the disk. In the simulator, a Release build took 30ms to 44ms for all writes of one send (three sends), and 14ms for the longest one.
3. Search does not find a thread that waits on this phone.
