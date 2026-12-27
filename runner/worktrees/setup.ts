// The setup steps of a new worktree (runner issue 30, runner spec 5.12).
// The runner reads `.tiller/worktree.jsonc` in the main checkout. The steps
// run in the new worktree, in the background, only when the owner approved
// their hash on the Mac: an agent can write the file, and the steps run
// outside each sandbox, as the runner user.
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import { trustedPath } from "../system/tools"

/** The folder and the file of the setup, in the main checkout. */
export const SETUP_FOLDER = ".tiller"
export const SETUP_FILE = `${SETUP_FOLDER}/worktree.jsonc`

/** The JSON Schema file in the repository, from its root. */
export const SETUP_SCHEMA_FILE = "schemas/worktree.v1.schema.json"

/** The default and the most of `setupSec`. */
export const SETUP_SEC = 600

/** The most bytes of the file. */
const FILE_BYTES = 256 * 1024

const stepSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(200)
    .describe("The name of the step, for the log and the dialog."),
  run: z
    .array(z.string())
    .min(1)
    .describe(
      'The argv of the step. No shell runs, unless the step names one: ["sh", "-c", "..."].',
    ),
})

/** The zod schema of `.tiller/worktree.jsonc`, version 1. */
export const worktreeFileSchema = z.strictObject({
  $schema: z
    .string()
    .optional()
    .describe("The address of this JSON Schema, for the editor."),
  version: z.literal(1).describe("The version of the file."),
  setup: z
    .array(stepSchema)
    .max(50)
    .describe(
      "The steps run in order, in the new worktree. A step that fails stops the rest.",
    ),
  setupSec: z
    .number()
    .int()
    .min(1)
    .max(SETUP_SEC)
    .optional()
    .describe(
      `The time limit of all steps together, in s. From 1 to ${SETUP_SEC}. With none, ${SETUP_SEC}.`,
    ),
})

/** The JSON Schema of the file, for the editor. */
export function worktreeJsonSchema(): unknown {
  return z.toJSONSchema(worktreeFileSchema, { target: "draft-7", io: "input" })
}

export type SetupStep = { name: string; run: string[] }

/** The setup of a main checkout, in its parsed form. */
export type SetupFile = {
  /** The SHA-256 of `setup` and `setupSec`, in their parsed form. */
  hash: string
  steps: SetupStep[]
  sec: number
}

/**
 * The hash that an approval pins: SHA-256 of the steps and the time limit,
 * in their parsed form, so a change of a comment or a space asks for
 * nothing.
 */
export function setupHash(steps: readonly SetupStep[], sec: number): string {
  const canonical = {
    setup: steps.map((step) => ({ name: step.name, run: [...step.run] })),
    setupSec: sec,
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex")
}

/**
 * Reads `.tiller/worktree.jsonc` of a main checkout. Null with no file, or
 * with no step. The reason for a file that the runner does not take: a link,
 * a file over 256 KiB, or a file that does not parse. The runner reads no
 * file of the old project folder.
 */
export function readSetup(main: string): SetupFile | { error: string } | null {
  const folder = join(main, SETUP_FOLDER)
  const path = join(main, SETUP_FILE)
  let text: string
  try {
    const top = lstatSync(folder, { throwIfNoEntry: false })
    if (top === undefined) return null
    if (!top.isDirectory()) {
      return { error: `${SETUP_FOLDER} is not a folder.` }
    }
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat === undefined) return null
    if (!stat.isFile()) {
      return { error: `${SETUP_FILE} is not a regular file.` }
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const opened = fstatSync(fd)
      if (!opened.isFile() || opened.size > FILE_BYTES) {
        return { error: `${SETUP_FILE} is over 256 KiB.` }
      }
      text = readFileSync(fd, "utf8")
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    return {
      error: `${SETUP_FILE} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  let value: unknown
  try {
    value = Bun.JSONC.parse(text)
  } catch (error) {
    return {
      error: `${SETUP_FILE} is not valid JSONC: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const parsed = worktreeFileSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.join(".") ?? ""
    return {
      error: `${SETUP_FILE}: ${where === "" ? "" : `${where}: `}${issue?.message ?? "not valid"}`,
    }
  }
  const steps = parsed.data.setup.map((step) => ({
    name: step.name,
    run: step.run,
  }))
  if (steps.length === 0) return null
  const sec = parsed.data.setupSec ?? SETUP_SEC
  return { hash: setupHash(steps, sec), steps, sec }
}

/** The end of a setup: all steps passed, one failed, or it was stopped. */
export type SetupEnd = "done" | "failed" | "stopped"

/** The log file of the setup of a thread, in the logs folder. */
export function setupLogFile(folder: string, thread: string): string {
  return join(folder, `${thread}.log`)
}

/**
 * Opens the log of a thread to append, in a private folder. Null with no
 * folder, or when the log cannot open: the steps still run.
 */
function openLog(folder: string | undefined, thread: string): number | null {
  if (folder === undefined) return null
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    return openSync(
      setupLogFile(folder, thread),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_APPEND |
        constants.O_NOFOLLOW,
      0o600,
    )
  } catch {
    return null
  }
}

/** Writes a line of the runner to the log of a thread. */
export function logSetupLine(
  folder: string | undefined,
  thread: string,
  line: string,
) {
  const fd = openLog(folder, thread)
  if (fd === null) return
  try {
    writeSync(fd, `${line}\n`)
  } finally {
    closeSync(fd)
  }
}

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    // The group is gone already.
  }
}

/**
 * Runs the setup steps in the worktree, in order (runner issue 30, item 3).
 * Each step is an argv list in its own process group. `PATH` is
 * `trustedPath()`, and the environment gets `TILLER_ROOT_PATH`,
 * `TILLER_WORKTREE_PATH` and `TILLER_BRANCH`. The output of each step goes
 * to the log of the thread. A step that fails stops the rest. At `sec`, or
 * at an abort, the runner kills the process group of the step.
 */
export async function runSetup(input: {
  setup: SetupFile
  main: string
  worktree: string
  branch: string
  thread: string
  /** The folder of the logs, in the data folder. */
  logs: string | undefined
  signal: AbortSignal
}): Promise<SetupEnd> {
  const { setup, signal } = input
  const deadline = performance.now() + setup.sec * 1000
  const log = openLog(input.logs, input.thread)
  const write = (line: string) => {
    if (log !== null) writeSync(log, `${line}\n`)
  }
  const env = {
    ...process.env,
    PATH: trustedPath(),
    TILLER_ROOT_PATH: input.main,
    TILLER_WORKTREE_PATH: input.worktree,
    TILLER_BRANCH: input.branch,
  }
  try {
    write(`# setup ${setup.hash} at ${new Date().toISOString()}`)
    for (const step of setup.steps) {
      if (signal.aborted) {
        write("# stopped")
        return "stopped"
      }
      const left = deadline - performance.now()
      if (left <= 0) {
        write(`# the setup passed its limit of ${setup.sec}s`)
        return "failed"
      }
      write(`$ ${step.name}: ${JSON.stringify(step.run)}`)
      const [command = "", ...args] = step.run
      const end = await new Promise<
        { code: number | null; signal: string | null } | { error: string }
      >((resolve) => {
        const child = spawn(command, args, {
          cwd: input.worktree,
          env,
          stdio: ["ignore", log ?? "ignore", log ?? "ignore"],
          // A group of its own, so a stop kills each process of the step.
          detached: true,
        })
        const stop = () => {
          if (child.pid !== undefined) killGroup(child.pid)
        }
        const timer = setTimeout(stop, left)
        signal.addEventListener("abort", stop, { once: true })
        const done = (
          value:
            | { code: number | null; signal: string | null }
            | { error: string },
        ) => {
          clearTimeout(timer)
          signal.removeEventListener("abort", stop)
          resolve(value)
        }
        child.once("error", (error) => done({ error: error.message }))
        child.once("exit", (code, killed) => done({ code, signal: killed }))
      })
      if ("error" in end) {
        write(`# ${step.name} could not start: ${end.error}`)
        return "failed"
      }
      if (signal.aborted) {
        write("# stopped")
        return "stopped"
      }
      if (end.code !== 0) {
        write(
          performance.now() >= deadline
            ? `# the setup passed its limit of ${setup.sec}s`
            : `# ${step.name} exited with ${end.code ?? end.signal}`,
        )
        return "failed"
      }
    }
    write("# done")
    return "done"
  } finally {
    if (log !== null) closeSync(log)
  }
}
