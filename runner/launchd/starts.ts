// The count of the runner's failed starts (runner issue 27). launchd starts
// the runner again 10s after each exit with a status other than 0, with no
// limit. So a start that fails in the same way each time loops for as long
// as the owner is logged in. The runner counts its own starts, as systemd
// (`StartLimitBurst=`) and pm2 (`max_restarts`) do, and stops the loop with
// a clean exit, which `SuccessfulExit` false does not restart.
//
// The desktop shell removes the record when the owner starts the runner, so
// this file uses only `node:` modules, as each file behind the door does.
//
// An agent can write the log folder (runner issue 26), so each read and
// write here refuses a link and anything that is not a regular file, and
// never blocks: a FIFO at the record must not hang a start.
import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"

import { LOG_FILE } from "./log"

/** The record of the recent starts, in the log folder. */
export const STARTS_FILE = "starts.json"

/** The burst of systemd (`DefaultStartLimitBurst=`). */
export const START_LIMIT = 5

/**
 * The window of the count. launchd waits 10s between two starts, so the
 * 10s of systemd never holds 2. 5 minutes holds the starts of one loop, and
 * a start at the next login is out of it.
 */
export const START_WINDOW_MS = 5 * 60_000

/**
 * A runner that serves this long after its start clears the record: the
 * time after which Docker resets its wait. No data exists for the best
 * value.
 */
export const STABLE_MS = 10_000

/** More times than the limit say nothing more. */
const KEPT = 50

/** The largest record that the runner reads. 50 times take about 750 bytes. */
const RECORD_LIMIT = 4 * 1024

/** What a start does: it goes on, or it stops the loop. */
export type StartCount = { stop: boolean; times: number[] }

/**
 * The count of one start at `now`, over the times of the record. A time in
 * the window counts. A stopped start adds no time, so the record does not
 * grow while launchd is still told to stop.
 */
export function countStart(times: readonly number[], now: number): StartCount {
  const recent = times.filter(
    (time) => time <= now && now - time < START_WINDOW_MS,
  )
  if (recent.length >= START_LIMIT) return { stop: true, times: recent }
  return { stop: false, times: [...recent, now].slice(-KEPT) }
}

/**
 * The text of a small regular file, or null for each other case: no file, a
 * link, a FIFO, a device, a folder, or a file over `limit` bytes. The open
 * does not follow a link at the path, and does not wait for a writer. With
 * `follow`, a link counts as the file that it names.
 */
export function readSmallFile(
  path: string,
  limit: number,
  { follow = false }: { follow?: boolean } = {},
): string | null {
  let fd: number
  try {
    fd = openSync(
      path,
      constants.O_RDONLY |
        constants.O_NONBLOCK |
        (follow ? 0 : constants.O_NOFOLLOW),
    )
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit) return null
    // One byte over the limit tells a file that grew after the `fstat`.
    const buffer = Buffer.alloc(limit + 1)
    let length = 0
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null)
      if (read === 0) break
      length += read
    }
    return length > limit ? null : buffer.toString("utf8", 0, length)
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

function readTimes(path: string): number[] {
  const text = readSmallFile(path, RECORD_LIMIT)
  if (text === null) return []
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    return value
      .filter((time): time is number => Number.isFinite(time))
      .slice(-KEPT)
  } catch {
    return []
  }
}

/**
 * Writes a new file and renames it over the record. `wx` does not follow a
 * link that waits at the temporary name, and the rename replaces a link at
 * the record, so the write never goes through a link.
 */
function writeTimes(path: string, times: readonly number[]) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(times), { flag: "wx", mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** Removes the temporary files that a kill between a write and its rename left. */
function sweepTemps(folder: string) {
  for (const name of readdirSync(folder)) {
    if (!name.startsWith(`${STARTS_FILE}.`) || !name.endsWith(".tmp")) continue
    try {
      rmSync(join(folder, name))
    } catch {
      // A folder at the name: it holds nothing of the runner.
    }
  }
}

/**
 * Adds one line to the end of the log, with no rotation, so the log keeps
 * the lines of the failed starts. The log opens later in a start that goes
 * on, and only that open rotates it.
 */
function appendLine(folder: string, text: string, now: number) {
  const flags =
    constants.O_WRONLY |
    constants.O_APPEND |
    constants.O_CREAT |
    constants.O_NOFOLLOW |
    constants.O_NONBLOCK
  const fd = openSync(join(folder, LOG_FILE), flags, 0o600)
  try {
    if (fstatSync(fd).isFile())
      writeSync(fd, `${new Date(now).toISOString()} ${text}\n`)
  } finally {
    closeSync(fd)
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The owner's start: the next start of the runner gets a full try. */
export function clearStarts(folder: string) {
  rmSync(join(folder, STARTS_FILE), { force: true })
}

/** A start that goes on. */
export type AdmittedStart = {
  /**
   * The runner serves: the record goes once the runner has run for the
   * stable time since its start, so a crash after that gets the full limit.
   */
  stable(): void
}

/**
 * Counts this start of the runner in `folder`, the log folder, before the
 * log opens. It gives null when the runner must stop the loop: it then
 * wrote the line that says so. A line about a fault goes to stderr, which
 * launchd writes to a file of the log folder.
 *
 * A record that cannot be read or written never stops a start: it would
 * keep the runner down for a fault of the log folder alone.
 */
export function admitStart(
  folder: string,
  {
    now = Date.now(),
    stableMs = STABLE_MS,
  }: { now?: number; stableMs?: number } = {},
): AdmittedStart | null {
  const path = join(folder, STARTS_FILE)
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    sweepTemps(folder)
  } catch (error) {
    console.error(`The log folder could not be read: ${message(error)}`)
  }
  const count = countStart(readTimes(path), now)
  if (count.stop) {
    const line = `The runner does not start: it failed to start ${START_LIMIT} times in ${START_WINDOW_MS / 60_000}m. The log lines of those starts say why. Start it again from the app.`
    try {
      appendLine(folder, line, now)
    } catch {
      console.error(line)
    }
    return null
  }
  try {
    writeTimes(path, count.times)
  } catch (error) {
    console.error(
      `The count of the starts could not be written: ${message(error)}`,
    )
  }
  return {
    stable() {
      // `unref`: the timer keeps no process alive. A runner that stops
      // before it fires stays in the record.
      setTimeout(
        () => {
          try {
            clearStarts(folder)
          } catch (error) {
            console.error(
              `The count of the starts could not be removed: ${message(error)}`,
            )
          }
        },
        Math.max(0, now + stableMs - Date.now()),
      ).unref()
    },
  }
}
