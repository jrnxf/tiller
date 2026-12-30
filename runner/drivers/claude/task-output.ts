// The end of the output of a background task, from the file that Claude Code
// writes for it. The thread shows it in the row of the task.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs"
import { basename, isAbsolute } from "node:path"

import { scrubSecrets } from "../scrub"

/** The most bytes of an output that an entry keeps: the end says how it went. */
export const TASK_OUTPUT_MAX = 16 * 1024

// The color and cursor sequences of a terminal (CSI), and its titles (OSC).
const sequences =
  // oxlint-disable-next-line no-control-regex -- these are the characters to remove
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\^_])/g
// oxlint-disable-next-line no-control-regex -- these are the characters to remove
const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/** The text as a terminal ends with it: a progress line keeps its last state. */
function plainText(raw: string): string {
  return raw
    .replaceAll(sequences, "")
    .split("\n")
    .map((line) => {
      const kept = line.replace(/\r+$/, "")
      return kept.slice(kept.lastIndexOf("\r") + 1).replaceAll(controls, "")
    })
    .join("\n")
}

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
      output: scrubSecrets(plainText(text), env),
      outputCut: start > 0,
    }
  } catch {
    // The file is gone, or this user cannot read it.
    return null
  } finally {
    if (file !== null) closeSync(file)
  }
}
