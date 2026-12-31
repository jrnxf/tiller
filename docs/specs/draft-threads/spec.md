# Draft threads

Goal: a new thread that the owner leaves before the send stays in the thread list as a draft. Opening it gives back everything as it was. T3 Code is the model.

## 1. Facts (main at 3d490ae5e)

1. The new thread page (`web/src/routes/protocol-new-thread.tsx`) keeps one text in a variable of a module. There is one for the app, it holds no files and no picks, and a reload loses it.
2. A file of the page is a live `File` with an upload (`useDraftFiles`). The runner drops a file that no message holds 24h after its last upload. The id of a file is the hash of its bytes, so a second upload gives the same id.
3. The model and the effort of the page are the last picks of the owner for each provider, not state of the page.
4. The page has no notes. Notes belong to a thread that exists, so a draft thread holds none.
5. T3 Code keeps its drafts on the client. It lists a draft that has text or files, newest first, over the threads. Picks alone make no draft. A new draft has no row while it is open for the first time. A discard asks nothing and offers an undo.

## 2. Words

- On screen: "Draft".
- In code: **unsent thread** (`UnsentThread`). "Draft" already names the text of an existing thread (`ThreadDraft`), a message on its way, an automation draft and a git draft.

## 3. Decisions

1. **A draft lives on the device.** The fields are in `localStorage`. The bytes of its files are in an IndexedDB database of its own, `tiller-unsent`. Reason: it needs no migration and no protocol change, it works while the machine is off, and it can move to the runner later. The cost: another device does not see it.
2. **The device keeps the bytes, not the runner.** When a draft opens, its files go up again. So the 24h limit of the runner takes no file from a draft.
3. **A failed upload never removes a file of a draft.** The machine can be off when the draft opens. The file stays with its reason, and Send tries again.
4. **A new thread is always a fresh one.** "New thread" while a draft is open leaves that draft in the list.
5. **The picks are saved as the page shows them:** the machine, the folder, the provider, the model, the effort and the mode. A new thread page with no pick of its own follows the last picks, so a pick in Settings shows on the open page. It stops at a pick on the page, and during a send, so a send that waits or goes again keeps its model. A draft that opens keeps its model. Opening a draft does not change the last picks of the owner.
6. **The draft has an address:** the search parameter `draft` on `/` and on `/threads/new`. A reload opens it again. The address comes with the first content, in place of the entry in the history, and the page does not mount again for it.
7. **Discard asks nothing.** A toast says "Draft discarded" with "Undo" for 5s.
8. **No limit on the number of drafts.** A limit would drop words of the owner with no notice.
9. **A device that a machine removed loses its drafts,** as it loses its waiting messages (no server spec 5.5).

## 4. The store

`chat/client/unsent-threads.ts` has the store, behind a `StoragePort` and a port for the bytes. `web/src/api/unsent-threads.ts` opens the one store of the app and has the React hooks.

```ts
export type UnsentFile = {
  key: string
  name: string
  /** The media type. */
  type: string
  bytes: number
}

/** What the new thread page shows, as it shows it. */
export type UnsentFields = {
  text: string
  files: readonly UnsentFile[]
  /** The key of the machine on this device (`HOME`, or an added machine). */
  machine: string
  /** Null: the page had no folder to show. */
  folder: RepositoryItem | null
  provider: string | null
  model: string | null
  effort: string | null
  mode: string | null
}

export type UnsentThread = UnsentFields & {
  id: string
  createdAt: number
  changedAt: number
}

export type UnsentStore = {
  /** The drafts to list: newest `createdAt` first. A stable snapshot. */
  list(): readonly UnsentThread[]
  /** One draft, listed or not. Null: sent, discarded or never here. */
  read(id: string): UnsentThread | null
  /**
   * Makes or changes a draft. A draft with no text and no files goes from
   * the store, and a later write with the same id makes it again. So does a
   * write of other fields after a discard: a page stops its writes before it
   * calls one. After a `remove` no write makes it again.
   */
  write(id: string, fields: UnsentFields): void
  /**
   * The page has a draft open that had no row when it opened, so `list()`
   * leaves it out until the returned call. In memory: a reload lists it.
   */
  hide(id: string): () => void
  /** Keeps the bytes of a file. Rejects when the device cannot. */
  putFile(id: string, key: string, file: File): Promise<void>
  /**
   * The kept file, or null when the device has it no more. Rejects when the
   * device does not answer: the file can still be there.
   */
  file(id: string, key: string): Promise<File | null>
  /** Takes the draft out of the list. The call it gives puts it back. */
  discard(id: string): () => void
  /** The thread started: the draft and its files go for good. */
  remove(id: string): void
  /**
   * Drops all: the machine removed this device. This page keeps nothing
   * after it, so a page that closes writes no draft back.
   */
  clear(): Promise<void>
  subscribe(listener: () => void): () => void
}
```

Rules:

- Storage holds the truth. Each write reads the newest copy first, so a second window keeps its drafts. A write of another window reaches the listeners (the `storage` event).
- An entry that does not parse drops alone. An entry that storage refuses stays in memory.
- A discard is a mark with a time in the entry. A mark older than 1 minute goes for good, with its bytes, at the next start. So a crash during the undo loses nothing.
- A `remove` leaves a mark for 1 day. No write of a second window makes the draft again. When that window wrote over the mark before it saw it, the window that sent puts the mark in again. A draft that the window emptied and then wrote again has new words, and stays.
- A change that storage refused goes when another window changes the same draft after it.
- Bytes with no draft go at a start, only when they are older than 1 day. A second window can be between its two writes.
- A file that a draft names no more goes the same way, at a start and after 1 day.
- Nothing reads the thread list when the module loads: that breaks the pairing page.

## 5. The page

1. Each change of the text, the files or a pick writes the draft, at most 300ms later. Leaving the page, `pagehide` and a hidden page write at once. A page writes only what it changed (the text, the files, the place, the picks), so a second window keeps its own changes.
2. Content is text that is not only spaces, or a file.
3. Opening a draft gives back each field of 4. A machine that this device no longer follows gives the home machine and its default folder, and the words and the files stay. A model, a mode or a provider that is no longer in the list gives its default.
4. A file with no kept bytes shows by its name with the reason "This file is not on this device any more.", and Send stays off until the owner removes it.
5. The send removes the draft when the machine accepted the thread, or when the message waits on this device. A refusal or an error keeps it. A send that ends after the owner left the page still removes the draft, and does not navigate.
6. From the send to its end, the draft and its thread never show at the same time. A page that opens the draft during its send shows the send, and then opens the thread. One window at a time sends a draft (a lock of the browser). A second window shows the send, and goes to a fresh page when the thread starts. A page that closes before the answer of the trust or the setup dialog starts nothing, and the draft stays.
7. "Take back" on a waiting thread makes a draft from the words and the picks of the command, and opens it. The device gave the files to the machine, so they show by their names, as in 5.4.
8. An id in the address with no draft shows a fresh page, and the parameter goes.

## 6. The rows

1. A group over the thread list, under the groups "Waiting" and "Failed" and over the threads, with a thin divider under it. It has no heading. With no draft, it takes no space.
2. The row has the layout of a thread row. Line 1: an amber pencil-in-square icon, the icon and the name of the project, and at the right the age. Line 2: the title. Line 3: the machine and the icon of the provider.
3. The title is the first line of the text that has words. With no text: the name of the one file, or "3 files".
4. On hover and on focus, an X takes the place of the age, with no move of the other parts. Its label is "Discard draft". The row menu (right press) has "Discard draft" too. The open row always shows the X.
5. The open draft has the surface of the open thread. The others are quiet.
6. The phone list has the same rows, with the X always there and a target of 44px. The X has its own column at the right, so the age stays.
7. A discard of the open draft opens a fresh new thread. The undo opens the draft again.
8. The groups of "Needs you" and of a search do not show drafts.

## 7. Waves

1. [The store](issues/01-store.md).
2. [The page](issues/02-page.md) and [the rows](issues/03-rows.md), at the same time.
3. [The end-to-end check](issues/04-end-to-end.md).

## 8. Done when

In a local build of the real app: a new thread with a text, an image, a file, a folder, a model and a mode stays as a row when the owner leaves it. After a reload, it opens with everything. Two drafts work at the same time. One is discarded, the other is sent, and its files arrive with the message.

## 9. Not in this build

- Drafts on more than one device (a runner store).
- Drafts in the command palette, on the board and in "Next thread".
