import { pushKeysSchema, type PushKeys } from "@jrnxf/tiller/chat/protocol"
// The VAPID key pair of this runner (no server spec 5.6). A push service
// takes a push for a subscription only from the key that made it, so a lost
// key ends each subscription.
//
// The file is made on the first use. The private key leaves it as the signature
// of a push, and over the socket to a program of the owner, which gives it to
// another machine of the owner (no server spec 5.7). No answer of the door and
// no line of the log holds it.
import { createECDH, randomUUID } from "node:crypto"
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

import type { VapidDetails } from "../../shared/notify/web-push"

/** The file of the key pair in the data folder. */
export const PUSH_KEYS_FILE = "push-keys.json"

/**
 * Whom a push service can ask about these pushes. It goes to the vendor of
 * the browser, so it names the project and not the machine of the owner.
 */
const SUBJECT = "https://github.com/jrnxf/tiller"

function readKeys(file: string): PushKeys | null {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  try {
    return pushKeysSchema.parse(JSON.parse(text))
  } catch {
    // A new pair in its place would end each subscription with no word.
    throw new Error(
      `${file} holds no key pair. Delete it to make a new one: each device must then turn on its notifications again.`,
    )
  }
}

/** Writes the pair whole or not at all, with mode 0600. */
function writeKeys(file: string, keys: PushKeys): void {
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

/** Whether the private key makes the public one. A push service says no to
 * each push of a pair that does not fit. */
function fits({ publicKey, privateKey }: PushKeys): boolean {
  try {
    const curve = createECDH("prime256v1")
    curve.setPrivateKey(Buffer.from(privateKey, "base64url"))
    return curve.getPublicKey().toString("base64url") === publicKey
  } catch {
    return false
  }
}

export type PushKeyFile = {
  /** The key pair. The first call reads or makes it. */
  read(): VapidDetails
  /**
   * Signs with this pair from now on. `own`: this machine keeps its own pair,
   * because `used` says that a device has a subscription made with it, and a
   * push service takes no push of another pair for it. Null: no pair of keys.
   */
  take(next: PushKeys, used: () => boolean): "shared" | "own" | null
}

export function openPushKeys(folder: string): PushKeyFile {
  const file = join(folder, PUSH_KEYS_FILE)
  let keys: PushKeys | null = null
  return {
    read() {
      if (keys === null) {
        keys = readKeys(file)
        if (keys === null) {
          keys = generateVAPIDKeys()
          writeKeys(file, keys)
        }
      }
      return { ...keys, subject: SUBJECT }
    },
    take({ publicKey, privateKey }, used) {
      const next = { publicKey, privateKey }
      if (!fits(next)) return null
      keys ??= readKeys(file)
      if (keys?.publicKey === publicKey) return "shared"
      if (keys !== null && used()) return "own"
      writeKeys(file, next)
      keys = next
      return "shared"
    },
  }
}
