import { appleKeyPutSchema } from "@jrnxf/tiller/chat/protocol"
// The push key of the owner at Apple (phone app spec 5.5). It comes over the
// socket, from Settings of the Mac app. It leaves this file only as the
// signature of a token: no answer and no line of the log holds it.
import { createPrivateKey, type KeyObject } from "node:crypto"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { writeSecretFile } from "./secret-file"

import type { AppleKeyPut } from "@jrnxf/tiller/chat/protocol"

/** The file of the key in the data folder. */
export const APPLE_KEY_FILE = "apple-push-key.json"

/** A key that can sign. */
export type AppleKey = { keyId: string; teamId: string; sign: KeyObject }

/** The key, or null when the text holds no private key of the P-256 curve. */
function parsed({ key, keyId, teamId }: AppleKeyPut): AppleKey | null {
  try {
    const sign = createPrivateKey(key)
    return sign.asymmetricKeyType === "ec" &&
      sign.asymmetricKeyDetails?.namedCurve === "prime256v1"
      ? { keyId, teamId, sign }
      : null
  } catch {
    return null
  }
}

export type AppleKeyFile = {
  read(): AppleKey | null
  /** False when the text is not a key that Apple gives. */
  put(key: AppleKeyPut): boolean
  remove(): void
}

function load(file: string): AppleKey | null {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  try {
    const key = parsed(appleKeyPutSchema.parse(JSON.parse(text)))
    if (key !== null) return key
  } catch {
    // The text of the error can hold a part of the file.
  }
  // Settings shows no key, and the owner adds it again.
  console.error(`${file} holds no push key of Apple.`)
  return null
}

export function openAppleKey(folder: string): AppleKeyFile {
  const file = join(folder, APPLE_KEY_FILE)
  let held: AppleKey | null | undefined
  return {
    read() {
      if (held === undefined) held = load(file)
      return held
    },
    put(next) {
      const key = parsed(next)
      if (key === null) return false
      writeSecretFile(file, next)
      held = key
      return true
    },
    remove() {
      rmSync(file, { force: true })
      held = null
    },
  }
}
