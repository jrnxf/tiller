import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  requestSecrets,
  secretsRoot,
  threadSecrets,
  writeSecretFiles,
} from "./files"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

// Bug: "another user of the machine can read the secret file". The umask is
// 0 here, so a mode set after the create, or left to the umask, shows.
test("only the owner's user can read a secret file or list its folders", async () => {
  const data = mkdtempSync(join(tmpdir(), "secret-files-"))
  cleanups.push(() => rmSync(data, { recursive: true, force: true }))
  const umask = process.umask(0)
  cleanups.push(() => process.umask(umask))
  const thread = crypto.randomUUID()
  const request = crypto.randomUUID()

  const files = await writeSecretFiles(data, thread, request, {
    token: "ghp_example",
  })

  const path = files["token"] ?? ""
  expect(readFileSync(path, "utf8")).toBe("ghp_example")
  const mode = (at: string) => statSync(at).mode & 0o777
  expect(mode(path)).toBe(0o600)
  for (const folder of [
    secretsRoot(data),
    threadSecrets(data, thread),
    requestSecrets(data, thread, request),
  ]) {
    expect(mode(folder)).toBe(0o700)
  }
})
