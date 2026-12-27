// The rows of the Repositories screen (desktop shell spec 5.13).
import {
  placeLabel,
  repositoryLabel,
  type ThreadGroup,
} from "@jrnxf/tiller/chat/client"

export type RepositoryRow = {
  /** The key of the group of the full list: the repository, else the folder. */
  key: string
  /** The repository, else the last part of the folder path. */
  label: string
  /** `owner/name`, for the run profile page. Null for a bare folder. */
  repository: string | null
  /** The open threads of the summaries. */
  open: number
}

/** A folder of the runner's repository list (`GET /v1/repositories`). */
export type RunnerFolder = { folder: string; repository: string | null }

/**
 * The repositories of the host that no thread may name yet, each list as
 * the host gives it. Each one is required, so a caller cannot leave one out
 * (desktop shell issue 22).
 */
export type HostRepositories = {
  /** The repositories with a mark (`/api/repository-marks`). */
  marks: readonly string[]
  /** The repositories whose run profile waits for the owner. */
  waits: readonly string[]
  /** The repositories with an approved run profile (the same read). */
  profiled: readonly string[]
  /** The folders of the runner's repository list. */
  folders: readonly RunnerFolder[]
}

/**
 * The rows of the Repositories screen: one for each folder in the places of
 * the summaries, then each folder of the runner's list that no summary
 * names, then each repository of the host that no row names yet. The groups
 * keep the order of the list, and the others follow by name. The screen and
 * the count of its section both read these rows, so the two agree.
 */
export function repositoryRows(
  groups: readonly ThreadGroup[],
  host: HostRepositories,
): RepositoryRow[] {
  const hostRepositories = [...host.marks, ...host.waits, ...host.profiled]
  const rows: RepositoryRow[] = groups.map((group) => {
    const repository = group.place.repository?.trim() ?? ""
    return {
      key: group.key,
      label: placeLabel(group.place),
      repository: repository.includes("/") ? repository : null,
      open: group.count,
    }
  })
  // The host stores lowercase profile keys. Keep the spelling of the thread
  // or mark when the two sources name the same GitHub repository.
  const seen = new Set(
    rows.map((row) => row.repository?.toLowerCase() ?? row.key),
  )
  const folders = new Set(
    groups.flatMap((group) =>
      group.threads.map((thread) => thread.summary.place.folder),
    ),
  )
  const added = host.folders
    .filter((one) => !folders.has(one.folder))
    .map((one): RepositoryRow => {
      const name = one.repository?.trim() ?? ""
      const place =
        name === "" ? { folder: one.folder } : { ...one, repository: name }
      const repository = name.includes("/") ? name : null
      return {
        key: name === "" ? one.folder : name,
        label: repositoryLabel(place) ?? one.folder,
        repository,
        open: 0,
      }
    })
    .filter((row) => {
      const key = row.repository?.toLowerCase() ?? row.key
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .toSorted((a, b) => a.label.localeCompare(b.label))
  const extra = hostRepositories
    .filter((repository) => {
      const key = repository.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .toSorted((a, b) => a.localeCompare(b))
    .map((repository) => ({
      key: repository,
      label: repository,
      repository,
      open: 0,
    }))
  return [...rows, ...added, ...extra]
}
