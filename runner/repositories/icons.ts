// The icon of a repository, for the mark of its threads (no server spec,
// issue 19). `GET /v1/repository-icon` gives the bytes.
//
// - Only a repository that a thread or the repository list names has an icon.
//   A caller names a repository and never a folder, so no request reads a
//   folder that the runner does not work in.
// - A read is some git calls, so its result serves for an hour. Two requests
//   for one repository join one read.
// - A failed read serves for a minute, so the requests for a folder that is
//   gone do not each start git. A folder that comes back waits that long.
import { repositoryKey } from "@jrnxf/tiller/chat/protocol"

import { readIcon, type RepositoryIcon } from "./icon"

import type { Repository, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

/** How long a read serves. No data supports the number. */
export const ICON_FRESH_MS = 60 * 60_000

/** How long a failed read serves. No data supports the number. */
export const ICON_FAILED_MS = 60_000

export type RepositoryIcons = {
  /**
   * The icon of `owner/name`, or null for a repository that the runner does
   * not know and for one with no icon.
   */
  find(repository: string): Promise<RepositoryIcon | null>
}

/**
 * The folder that holds the files of the place of a thread. A worktree of
 * the runner goes with its thread, so its main checkout stands for it.
 */
function folderOf({ place }: ThreadSummary): string | undefined {
  return place.worktree?.main ?? place.folder
}

function sameRepository(name: string | null | undefined, key: string) {
  return typeof name === "string" && repositoryKey(name) === key
}

export function openRepositoryIcons(options: {
  /** Each thread, the newest first. */
  threads: () => readonly ThreadSummary[]
  /** The repository list of the runner. */
  repositories: () => readonly Pick<Repository, "folder" | "repository">[]
  now?: () => number
  read?: (folder: string) => Promise<RepositoryIcon | null>
}): RepositoryIcons {
  const { threads, repositories, now = Date.now, read = readIcon } = options
  /** The icon of each repository, and the time of its next read. */
  const known = new Map<
    string,
    { icon: RepositoryIcon | null; until: number }
  >()
  const reading = new Map<string, Promise<RepositoryIcon | null>>()

  /** The folders of a repository: those of the newest threads come first. */
  function foldersOf(key: string): Set<string> {
    const folders = new Set<string>()
    for (const summary of threads()) {
      const folder = folderOf(summary)
      if (folder && sameRepository(summary.place.repository, key)) {
        folders.add(folder)
      }
    }
    for (const row of repositories()) {
      if (sameRepository(row.repository, key)) folders.add(row.folder)
    }
    return folders
  }

  async function readNow(
    key: string,
    folders: ReadonlySet<string>,
  ): Promise<RepositoryIcon | null> {
    for (const folder of folders) {
      try {
        const icon = await read(folder)
        known.set(key, { icon, until: now() + ICON_FRESH_MS })
        return icon
      } catch {
        // The folder is gone, or is no checkout: the next one may do.
      }
    }
    // No folder could be read, so nobody knows whether the icon changed.
    // The icon from before stays.
    const icon = known.get(key)?.icon ?? null
    known.set(key, { icon, until: now() + ICON_FAILED_MS })
    return icon
  }

  return {
    async find(repository) {
      const key = repositoryKey(repository)
      if (key === null) return null
      const folders = foldersOf(key)
      if (folders.size === 0) {
        // Its last thread or row is gone, so the runner knows it no more.
        known.delete(key)
        return null
      }
      const last = known.get(key)
      if (last !== undefined && now() < last.until) return last.icon
      const running =
        reading.get(key) ??
        readNow(key, folders).finally(() => reading.delete(key))
      reading.set(key, running)
      return running
    },
  }
}
