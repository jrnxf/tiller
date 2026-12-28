// The VAPID key pair of this runner (no server spec 5.6). A push service
// takes a push for a subscription only from the key that made it, so a lost
// key ends each subscription.
//
// The file is made on the first use. The private key leaves it only as the
// signature of a push: no answer of the door and no line of the log holds it.
import { randomUUID } from "node:crypto"
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"
import { generateVAPIDKeys } from "web-push"
import { z } from "zod"

import type { VapidDetails } from "../../shared/notify/web-push"

/** The file of the key pair in the data folder. */
export const PUSH_KEYS_FILE = "push-keys.json"

/**
 * Whom a push service can ask about these pushes. It goes to the vendor of
 * the browser, so it names the project and not the machine of the owner.
 */
const SUBJECT = "https://github.com/jrnxf/tiller"

const keysSchema = z.object({
  publicKey: z.string().min(1),
  privateKey: z.string().min(1),
})
type Keys = z.infer<typeof keysSchema>

function readKeys(file: string): Keys | null {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  try {
    return keysSchema.parse(JSON.parse(text))
  } catch {
    // A new pair in its place would end each subscription with no word.
    throw new Error(
      `${file} holds no key pair. Delete it to make a new one: each device must then turn on its notifications again.`,
    )
  }
}

/** Writes the pair whole or not at all, with mode 0600. */
function writeKeys(file: string, keys: Keys): void {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const handle = openSync(temp, "wx", 0o600)
    try {
      writeSync(handle, `${JSON.stringify(keys)}\n`)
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

/** The key pair of the data folder. The first call reads or makes it. */
export function openPushKeys(folder: string): () => VapidDetails {
  const file = join(folder, PUSH_KEYS_FILE)
  let keys: Keys | null = null
  return () => {
    if (keys === null) {
      keys = readKeys(file)
      if (keys === null) {
        keys = generateVAPIDKeys()
        writeKeys(file, keys)
      }
    }
    return { ...keys, subject: SUBJECT }
  }
}
