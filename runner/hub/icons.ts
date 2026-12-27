// The icons of the repositories, from the runner to the hub (thread protocol
// spec 5.29). The runner reads the icon of each repository that a thread
// names, in the folder of that thread, and offers its hash on each line. The
// hub asks for the bytes that it lacks.
//
// A read is some git calls, so it runs at the first thread in a folder and
// then once an hour, never at each change of a thread. A repository that
// cannot be read offers nothing, and the hub keeps the icon that it has.
import { repositoryKey, type ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import { readIcon, type RepositoryIcon } from "../repositories/icon"

import type { RunnerFrame } from "@jrnxf/tiller/chat/protocol"

/**
 * The time between two reads of each repository. No data supports the
 * number: the service read GitHub once a day.
 */
export const ICONS_EVERY_MS = 60 * 60_000

/** The most repositories in one `icons` frame: far under its 4 MB. */
const ICONS_CHUNK = 200

export type ReadIcon = (folder: string) => Promise<RepositoryIcon | null>

type Offer = { path: string; hash: string } | null

export type IconSender = {
  /** A line opened: it gets each icon that the runner knows, and each later one. */
  open(send: (frame: RunnerFrame) => void): void
  /** The line closed. */
  close(): void
  /** A thread is new or changed: a folder that is new is read. */
  saw(summary: ThreadSummary): void
  /** Reads each repository again when the last read is old. */
  refresh(): void
  /** The hub lacks the icon of this repository. */
  want(repository: string): void
}

/**
 * The folder that holds the files of the place of a thread. A worktree of
 * the runner goes with its thread, so its main checkout stands for it.
 */
function folderOf({ place }: ThreadSummary): string | null {
  const folder = place.worktree?.main ?? place.folder
  return folder === undefined || folder === "" ? null : folder
}

function keyOf({ place }: ThreadSummary): string | null {
  return place.repository === undefined ? null : repositoryKey(place.repository)
}

export function createIconSender(options: {
  /** Each thread, the newest first. */
  threads: () => readonly ThreadSummary[]
  now: () => number
  read?: ReadIcon
}): IconSender {
  const { threads, now } = options
  const readFile = options.read ?? readIcon
  /** The last read of each repository that could be read. */
  const known = new Map<string, Offer>()
  /** Each repository and folder that a read covers. */
  const seen = new Set<string>()
  /** The repositories that wait for a read. */
  const due = new Set<string>()
  let send: ((frame: RunnerFrame) => void) | null = null
  let readAt: number | null = null
  let reading = false

  /** The icon in the newest folder of a repository that can be read. */
  async function read(key: string) {
    const folders = new Set<string>()
    for (const summary of threads()) {
      const folder = folderOf(summary)
      if (folder !== null && keyOf(summary) === key) folders.add(folder)
    }
    for (const folder of folders) {
      try {
        const icon = await readFile(folder)
        const offer: Offer =
          icon === null
            ? null
            : {
                path: icon.path,
                hash: new Bun.CryptoHasher("sha256")
                  .update(icon.bytes)
                  .digest("hex"),
              }
        return { icon, offer }
      } catch {
        // The folder is gone, or is no checkout: the next one may do.
      }
    }
    return null
  }

  function offer(keys: Iterable<string>): void {
    const icons = [...keys].flatMap((repository) => {
      const icon = known.get(repository)
      return icon === undefined ? [] : [{ repository, icon }]
    })
    for (let at = 0; at < icons.length; at += ICONS_CHUNK) {
      send?.({ type: "icons", icons: icons.slice(at, at + ICONS_CHUNK) })
    }
  }

  /** Reads what is due, one repository at a time. */
  async function work(): Promise<void> {
    if (reading) return
    reading = true
    // The threads of one frame of changes join one read.
    await Promise.resolve()
    const changed = new Set<string>()
    for (const key of due) {
      // With no line, the rest waits for the next one.
      if (send === null) break
      due.delete(key)
      const found = await read(key)
      if (found === null) continue
      const before = known.get(key)
      known.set(key, found.offer)
      if (before === undefined || !Bun.deepEquals(before, found.offer)) {
        changed.add(key)
      }
    }
    reading = false
    offer(changed)
  }

  function refresh(): void {
    if (readAt !== null && now() - readAt < ICONS_EVERY_MS) return
    readAt = now()
    for (const summary of threads()) add(summary)
    void work()
  }

  function add(summary: ThreadSummary): boolean {
    const key = keyOf(summary)
    const folder = folderOf(summary)
    if (key === null || folder === null) return false
    seen.add(JSON.stringify([key, folder]))
    due.add(key)
    return true
  }

  return {
    open(next) {
      send = next
      offer(known.keys())
      refresh()
      if (due.size > 0) void work()
    },
    close() {
      send = null
    },
    saw(summary) {
      if (seen.has(JSON.stringify([keyOf(summary), folderOf(summary)]))) return
      if (add(summary)) void work()
    },
    refresh,
    want(repository) {
      const key = repositoryKey(repository)
      if (key === null) return
      void read(key).then((found) => {
        if (found === null) return
        known.set(key, found.offer)
        if (found.icon === null) {
          offer([key])
          return
        }
        send?.({
          type: "icon",
          repository: key,
          path: found.icon.path,
          data: Buffer.from(found.icon.bytes).toString("base64"),
        })
      })
    },
  }
}
