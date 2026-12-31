import { expect, test } from "bun:test"

import {
  keptFiles,
  openDraftFiles,
  PUT_AGAIN_AFTER_MS,
  type FileKeep,
} from "./draft-files"

// The bug: a draft that opens while the machine is off loses its files.
test("a file stays when its upload fails", async () => {
  const photo = new File([new Uint8Array([1, 2, 3])], "notes.txt", {
    type: "text/plain",
  })
  const keep: FileKeep = {
    files: [{ key: "notes", name: photo.name, type: photo.type, bytes: 3 }],
    put: () => undefined,
    get: () => Promise.resolve(photo),
  }
  let off = true
  const list = openDraftFiles({
    client: {
      upload: (file, name) =>
        off
          ? Promise.reject(new Error("The machine is off."))
          : Promise.resolve({
              id: "up",
              name,
              kind: "file",
              bytes: file.size,
            }),
    },
    files: keptFiles(keep),
    keep,
    onError: () => undefined,
    changed: () => undefined,
  })
  list.start()
  await Bun.sleep(0)
  expect(list.list()).toMatchObject([
    { name: "notes.txt", ref: null, problem: { gone: false } },
  ])

  // The next Send brings it in.
  off = false
  expect(await list.putAgain(new AbortController().signal)).toBeNull()
  expect(list.list()).toMatchObject([{ ref: { id: "up" }, problem: null }])
})

// The bug: the pencil on a message that waited for long brings back a file
// that the machine then drops, and the next send names a file that is gone.
test("a file of an old queued message goes up again before the send", async () => {
  const ref = { id: "old", name: "notes.txt", kind: "file", bytes: 3 } as const
  const sent: string[] = []
  const list = openDraftFiles({
    client: {
      upload: async (file, name) => {
        sent.push(await file.text())
        return { ...ref, name, bytes: file.size }
      },
    },
    files: [],
    keep: undefined,
    readSent: (_, bytes) => Promise.resolve(bytes ? new Blob(["abc"]) : null),
    onError: () => undefined,
    changed: () => undefined,
  })
  list.restoreSent([ref], "Read it", Date.now() - 2 * PUT_AGAIN_AFTER_MS)
  expect(await list.putAgain(new AbortController().signal)).toBeNull()
  expect(sent).toEqual(["abc"])
  expect(list.list()).toMatchObject([{ ref: { id: "old" }, problem: null }])
})
