// The rows of the Repositories screen (desktop shell spec 5.13).
import {
  folderNames,
  namedPlace,
  placeLabel,
  projectFolder,
  repositoryLabel,
  type ThreadGroup,
} from "@jrnxf/tiller/chat/client"

import { HOME } from "./other-machines"

export type RepositoryRow = {
  /** The key of the group of the full list: the repository, else the folder. */
  key: string
  /** The repository, else the last part of the folder path. */
  label: string
  /** `owner/name`, for the settings of the repository. Null for a bare folder. */
  repository: string | null
  /** The key of the machine that has it: the one of its newest thread. */
  machine: string
  /** The open threads of the summaries, as the count line counts them. */
  open: number
}

/** A folder of the runner's repository list (`GET /v1/repositories`). */
export type RunnerFolder = { folder: string; repository: string | null }

/**
 * The rows of the Repositories screen: one for each project in the places of
 * the summaries, then each folder of the runner's list that no summary
 * names. The groups keep the order of the list, and the others follow by name.
 * The screen and the count of its section both read these rows, so the two
 * agree.
 */
export function repositoryRows(
  groups: readonly ThreadGroup[],
  listed: readonly RunnerFolder[],
  /** The ids of the open threads (`openThreadsOf`). */
  open: ReadonlySet<string>,
): RepositoryRow[] {
  // A folder that no thread works in can have the name of another one too.
  const names = folderNames([
    ...groups.map(({ place }) => place),
    ...listed.flatMap(({ folder, repository }) =>
      repository?.trim() ? [] : [{ folder }],
    ),
  ])
  const rows: RepositoryRow[] = groups.map((group) => {
    const repository = group.place.repository?.trim() ?? ""
    return {
      key: group.key,
      label: placeLabel(namedPlace(group.place, names)),
      repository: repository.includes("/") ? repository : null,
      machine: group.threads[0]?.source ?? HOME,
      open: group.threads.filter(({ summary }) => open.has(summary.id)).length,
    }
  })
  // A name on GitHub has no case. The row keeps the spelling of the thread.
  const seen = new Set(
    rows.map((row) => row.repository?.toLowerCase() ?? row.key),
  )
  const folders = new Set(
    groups.flatMap((group) =>
      group.threads.map((thread) => projectFolder(thread.summary.place)),
    ),
  )
  const added = listed
    .filter((one) => !folders.has(one.folder))
    .map((one): RepositoryRow => {
      const name = one.repository?.trim() ?? ""
      const place =
        name === "" ? { folder: one.folder } : { ...one, repository: name }
      const repository = name.includes("/") ? name : null
      return {
        key: name === "" ? one.folder : name,
        label: repositoryLabel(namedPlace(place, names)) ?? one.folder,
        repository,
        machine: HOME,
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
  return [...rows, ...added]
}
