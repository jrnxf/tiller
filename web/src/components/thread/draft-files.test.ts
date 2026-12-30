import { expect, test } from "bun:test"

import { keptFiles, openDraftFiles, type FileKeep } from "./draft-files"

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
