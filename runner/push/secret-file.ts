// A file of the data folder that holds a secret, as JSON.
import { randomUUID } from "node:crypto"
import {
  closeSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs"

/** Writes the value whole or not at all, with mode 0600. */
export function writeSecretFile(file: string, value: unknown): void {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const handle = openSync(temp, "wx", 0o600)
    try {
      writeSync(handle, `${JSON.stringify(value)}\n`)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
