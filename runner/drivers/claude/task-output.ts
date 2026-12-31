// The end of the output of a background task, from the file that Claude Code
// writes for it. The thread shows it in the row of the task.
import { plainText } from "@jrnxf/tiller/chat/protocol"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs"
import { basename, isAbsolute } from "node:path"

import { hideSecrets, secretForms, secretsOf } from "../scrub"

/** The most bytes of an output that an entry keeps: the end says how it went. */
export const TASK_OUTPUT_MAX = 16 * 1024

/**
 * Reads the end of the output file of a task, or gives null when there is
 * none to show. The path comes from a message of the agent, so only a real
 * file with the name of the task counts: a link or another file does not.
 */
export function readTaskOutput(
  path: string,
  task: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { output: string; outputCut: boolean } | null {
  if (!isAbsolute(path) || basename(path) !== `${task}.output`) return null
  let file: number | null = null
  try {
    // The open of a pipe waits for a writer, so the type comes first.
    if (!lstatSync(path).isFile()) return null
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const { size } = fstatSync(file)
    const start = Math.max(0, size - TASK_OUTPUT_MAX)
    const bytes = Buffer.alloc(size - start)
    const read = readSync(file, bytes, 0, bytes.length, start)
    let text = bytes.toString("utf8", 0, read)
    if (start > 0) {
      // The first line lost its start, which can be half of a secret. One
      // line longer than the cap has no safe start, so nothing of it stays.
      // A progress bar starts its line again with each `\r`.
      const line = /\r\n|\r|\n/.exec(text)
      if (line === null) return null
      text = text.slice(line.index + line[0].length)
    }
    return {
      // The redact comes first: a terminal code can take a letter of a secret.
      output: plainText(
        hideSecrets(text, secretForms(secretsOf(env)), start > 0),
      ),
      outputCut: start > 0,
    }
  } catch {
    // The file is gone, or this user cannot read it.
    return null
  } finally {
    if (file !== null) closeSync(file)
  }
}
