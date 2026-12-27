// The secret files (secret prompt spec 5.5 and 5.6). Each value of a secret
// card goes to `<data>/secrets/<thread>/<request>/<field name>`: each folder
// has mode 0700 and each file 0600, set at the create, not after it. The
// file holds the value as the owner typed it, as UTF-8, with no line break at
// the end, so `"$(cat <file>)"` and `< <file>` both give the exact value.
//
// The runner unlinks a file when its turn ends. It does not overwrite it
// first: on a solid-state disk an overwrite does not reach the old blocks.

import { constants, rmSync } from "node:fs"
import { lstat, mkdir, open, rm, rmdir } from "node:fs/promises"
import { join } from "node:path"

/** The folder of the secrets, in the data folder of the runner. */
export const SECRETS_FOLDER = "secrets"

/** The most bytes of UTF-8 of one value (spec 5.5). */
export const SECRET_VALUE_BYTES = 4096

/** A name of a field, as the tool takes it. */
export const SECRET_NAME = /^[a-z][a-z0-9_]{0,31}$/

// A thread id and a request id are UUIDs: one part of a path each.
const ID = /^[A-Za-z0-9-]{1,64}$/

function part(text: string, rule: RegExp): string {
  if (!rule.test(text)) throw new Error("A secret path part is not plain.")
  return text
}

/** The folder of the secrets of the runner. */
export function secretsRoot(data: string): string {
  return join(data, SECRETS_FOLDER)
}

/** The folder of the secrets of one thread. */
export function threadSecrets(data: string, thread: string): string {
  return join(secretsRoot(data), part(thread, ID))
}

/** The folder of the files of one secret card. */
export function requestSecrets(
  data: string,
  thread: string,
  request: string,
): string {
  return join(threadSecrets(data, thread), part(request, ID))
}

/**
 * Makes a folder with mode 0700, or takes one that exists when it is a real
 * folder, not a link. The umask can only take bits away, so the mode holds.
 */
async function privateFolder(path: string, fresh: boolean): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 })
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || fresh) {
      throw error
    }
  }
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("A secret folder is not a real folder.")
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error("A secret folder can be read by other users.")
  }
}

/**
 * Writes the values of one card, one file for each name. It gives the path
 * of each file. The request folder must be new: a second write for the same
 * card fails, and writes no file.
 */
export async function writeSecretFiles(
  data: string,
  thread: string,
  request: string,
  values: Readonly<Record<string, string>>,
): Promise<Record<string, string>> {
  const folder = requestSecrets(data, thread, request)
  await privateFolder(secretsRoot(data), false)
  await privateFolder(threadSecrets(data, thread), false)
  await privateFolder(folder, true)
  const paths: Record<string, string> = {}
  try {
    for (const [name, value] of Object.entries(values)) {
      const path = join(folder, part(name, SECRET_NAME))
      // O_EXCL: a file that is there is no file of this card. O_NOFOLLOW:
      // no link. The mode is set at the create.
      const flags =
        constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW
      const handle = await open(path, flags, 0o600)
      try {
        await handle.writeFile(value, "utf8")
      } finally {
        await handle.close()
      }
      paths[name] = path
    }
  } catch (error) {
    await removeRequestSecrets(data, thread, request)
    throw error
  }
  return paths
}

/**
 * Removes the files of one card, and the folder of the thread when no other
 * card has files. A card with no files is no error.
 */
export async function removeRequestSecrets(
  data: string,
  thread: string,
  request: string,
): Promise<void> {
  await rm(requestSecrets(data, thread, request), {
    recursive: true,
    force: true,
  })
  await rmdir(threadSecrets(data, thread)).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      throw error
    }
  })
}

/** Removes the files of each card of a thread. */
export async function removeThreadSecrets(
  data: string,
  thread: string,
): Promise<void> {
  await rm(threadSecrets(data, thread), { recursive: true, force: true })
}

/**
 * Removes each secret file at the start of the runner: a crash or a kill
 * left them, and no turn of an earlier process runs now. It runs before any
 * thread opens, so it is sync.
 */
export function sweepSecrets(data: string): void {
  rmSync(secretsRoot(data), { recursive: true, force: true })
}
