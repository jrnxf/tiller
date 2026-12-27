// The icon files of the repositories (needs-you sidebar, issue 06). A runner
// reads the files of a repository, not the service: it offers the icon of
// each repository that its threads name, with a hash (thread protocol spec
// 5.29). The hub asks for the bytes that it lacks, and stores them, so the
// sidebar never waits for a runner. A repository with an upload is never
// asked for.
//
// A runner that offers nothing changes nothing: the hub keeps each mark that
// it has. An SVG from a repository is not trusted. The image route sends it
// with a sandbox CSP and nosniff, and the app shows it only in an img tag.

import {
  ICON_MAX_BYTES,
  isSvgIcon,
  type LineIcon,
  type LineIcons,
  parseRepository,
} from "@jrnxf/tiller/chat/protocol"

import { repositoryKey } from "../db/repository-key"
import {
  getMarkSummaries,
  storeLookedUpMark,
  versionOfHash,
} from "../db/repository-marks"

import type { Db } from "../db/pool"

/** The longest path of an icon file, in UTF-16 units. */
const PATH_MAX = 4096

type Listener = () => void
const listeners = new Set<Listener>()

/**
 * Tells each open tab that a mark changed: the live stream of /api/events
 * sends a `marks` frame, and the app reads the marks again.
 */
export function publishMarkChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`A mark change listener failed: ${text}`)
    }
  }
}

/** Listens to the changes of the marks until the returned function runs. */
export function subscribeMarkChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The open line of one runner, as the lookup uses it. */
export type IconLine = {
  /** Asks the runner for the bytes of the icon of a repository. */
  want(repository: string): void
}

export type MarkLookup = {
  /** A runner offers the icons of its repositories. */
  offered(line: IconLine, frame: LineIcons): Promise<void>
  /** The bytes of an icon came. False: they were refused. */
  received(line: IconLine, frame: LineIcon): Promise<boolean>
  /** The line closed: its offers count no more. */
  left(line: IconLine): void
  /**
   * Asks an open runner for the icon of a repository again, after the owner
   * removed its upload. With none open, the next line of a runner brings it.
   */
  check(repository: string): void
}

/** The key of an offered name, or null for a text that is no repository. */
function keyOf(repository: string): string | null {
  return parseRepository(repository) === null ? null : repositoryKey(repository)
}

const pathIsValid = (path: string) =>
  path !== "" && path.length <= PATH_MAX && !path.includes("\u0000")

export function createMarkLookup(deps: { db: Db }): MarkLookup {
  const { db } = deps
  // The offers of each open line, by the key of the repository. False: the
  // runner read the repository and found no icon.
  const offers = new Map<IconLine, Map<string, boolean>>()

  function isOffered(key: string): boolean {
    return [...offers.values()].some((held) => held.get(key) === true)
  }

  return {
    async offered(line, frame) {
      const held = offers.get(line) ?? new Map<string, boolean>()
      offers.set(line, held)
      const icons = new Map<string, LineIcons["icons"][number]["icon"]>()
      for (const { repository, icon } of frame.icons) {
        const key = keyOf(repository)
        if (key === null || (icon !== null && !pathIsValid(icon.path))) continue
        icons.set(key, icon)
        held.set(key, icon !== null)
      }
      const marks = await getMarkSummaries(db, [...icons.keys()])
      let changed = false
      for (const [key, icon] of icons) {
        const mark = marks.get(key)
        if (mark?.source === "upload") continue
        if (icon !== null) {
          const same =
            mark?.version === versionOfHash(icon.hash) &&
            mark.path === icon.path
          if (!same) line.want(key)
          continue
        }
        // The file is gone from this checkout. An older checkout on another
        // machine must not take away the icon that a newer one offers.
        if (mark?.version == null || isOffered(key)) continue
        if (await storeLookedUpMark(db, key, null, new Date())) changed = true
      }
      if (changed) publishMarkChange()
    },

    async received(line, frame) {
      const key = keyOf(frame.repository)
      // Only an icon that this line offered, so the hub asked for it.
      if (key === null || offers.get(line)?.get(key) !== true) return false
      if (!pathIsValid(frame.path)) return false
      // 4 characters of base64 hold 3 bytes.
      if (frame.data.length > Math.ceil(ICON_MAX_BYTES / 3) * 4) return false
      const bytes = new Uint8Array(Buffer.from(frame.data, "base64"))
      if (!isSvgIcon(bytes)) return false
      const file = { path: frame.path, mediaType: "image/svg+xml", bytes }
      if (await storeLookedUpMark(db, key, file, new Date())) {
        publishMarkChange()
      }
      return true
    },

    left(line) {
      offers.delete(line)
    },

    check(repository) {
      const key = repositoryKey(repository)
      for (const [line, held] of offers) {
        if (held.get(key) !== true) continue
        line.want(key)
        return
      }
    },
  }
}
