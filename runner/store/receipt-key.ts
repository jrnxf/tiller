// The key of the digests of the runner receipts (more drivers issue 11). A
// receipt keeps an HMAC of its command, not the command, and the body of an
// `acp_agent.add` holds the environment of the agent. With a plain SHA-256,
// a guess of a short value could be checked against the digest. The key
// lives beside the store, readable only by the owner of the runner.
import { randomBytes } from "node:crypto"
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"

/** The name of the key file in the data folder. */
export const RECEIPT_KEY_FILE = "receipt.key"

const KEY_BYTES = 32

// The last step of a refusal, when no key file can come back. A new key
// keeps the agents, but a stored receipt no longer matches the HMAC of its
// command, so a retry of that command is refused as a reused id.
const NEW_KEY =
  "the runner then makes a new key at its next start. The agents stay, but the runner refuses a retry of an agent add or remove that was sent before the new key."

/**
 * Reads the key of the folder, and makes it (mode 0600) when it is missing.
 * The caller holds the store lock, so no other runner writes a key here.
 */
export function receiptKey(folder: string): Uint8Array {
  const file = join(folder, RECEIPT_KEY_FILE)
  // First, so a temp file that a crash left is not a second link to the key.
  removeTemps(folder)
  try {
    return readKey(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  makeKey(folder, file)
  return readKey(file)
}

/**
 * Writes a new key to a file of its own, then links it to `file`. A crash
 * in the write leaves only that file, never an empty key. The link fails
 * when the key is there, so two opens never write two keys: the caller
 * reads the one that is there.
 */
function makeKey(folder: string, file: string): void {
  const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`
  try {
    const fd = openSync(temp, "wx", 0o600)
    try {
      const key = randomBytes(KEY_BYTES)
      if (writeSync(fd, key) !== KEY_BYTES) {
        throw new Error(`The receipt key ${temp} was not written in full.`)
      }
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(temp, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    // The new name lives in the folder, so a loss of power can drop it
    // until the folder is on the disk too.
    const dir = openSync(folder, "r")
    try {
      fsyncSync(dir)
    } finally {
      closeSync(dir)
    }
  } finally {
    rmSync(temp, { force: true })
  }
}

/**
 * Removes the temp files of a key write that crashed before its own
 * removal. Such a file can be a second link to the live key.
 */
function removeTemps(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (name.startsWith(`${RECEIPT_KEY_FILE}.`) && name.endsWith(".tmp")) {
      rmSync(join(folder, name), { force: true })
    }
  }
}

/**
 * Reads the key, and makes the file readable only by its owner. It does not
 * follow a link, and it takes only a file of this user with no other name,
 * so the mode change never reaches another file. `O_NONBLOCK`: the open of a
 * FIFO does not wait for a writer, so the check below refuses it.
 */
function readKey(file: string): Uint8Array {
  const changed = `The receipt key ${file} changed while it was read. Make sure that no other process writes or removes it, then start the runner again.`
  let fd: number
  try {
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (error) {
    // `O_NOFOLLOW` fails a link at the path with ELOOP, also a link to a
    // missing file. The folder itself was read already.
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw new Error(
        `The receipt key ${file} is a link. Remove the link: ${NEW_KEY}`,
        { cause: error },
      )
    }
    throw error
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new Error(
        `The receipt key ${file} is not a file. Move it away, and put the key file back. With no key file, only move it away: ${NEW_KEY}`,
      )
    }
    // No name: the file was removed after the open, whatever its size.
    if (stat.nlink === 0) throw new Error(changed)
    if (stat.size !== KEY_BYTES) {
      throw new Error(
        `The receipt key ${file} has ${stat.size} bytes, not ${KEY_BYTES}. Put back the key file from a backup. With no backup, remove it: ${NEW_KEY}`,
      )
    }
    if (stat.nlink !== 1) {
      throw new Error(
        `The receipt key ${file} has another name (a hard link), so another path holds the key. Remove it and its other name: ${NEW_KEY}`,
      )
    }
    const uid = process.getuid?.()
    if (uid !== undefined && stat.uid !== uid) {
      throw new Error(
        `The receipt key ${file} belongs to another user. Remove it: ${NEW_KEY}`,
      )
    }
    // A copy or a restore can give the file a wider mode.
    if ((stat.mode & 0o777 & ~0o600) !== 0) fchmodSync(fd, 0o600)
    const key = readFileSync(fd)
    if (key.length !== KEY_BYTES) throw new Error(changed)
    return key
  } finally {
    closeSync(fd)
  }
}
