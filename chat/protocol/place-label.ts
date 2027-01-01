import type { ThreadPlace } from "./schema"

/**
 * The folder of the project of a place: the main checkout of a worktree, else
 * the folder itself. A worktree is no project of its own.
 */
export function projectFolder(
  place: ThreadPlace | undefined,
): string | undefined {
  return place?.worktree?.main ?? place?.folder
}

/**
 * The folder that names the project of a place: the top of its repository, so
 * a thread in a folder below it is no project of its own. A new thread starts
 * in `projectFolder`: the owner may trust only the folder below.
 */
export function projectTop(place: ThreadPlace | undefined): string | undefined {
  return place?.worktree?.main ?? place?.checkout ?? place?.folder
}

/**
 * A place with the name of its project folder, when another project has a
 * folder of the same name: "one/api" (`folderNames`). The list of the app
 * adds it. No source sends it.
 */
export type NamedPlace = ThreadPlace & { name?: string }

/**
 * The repository label of a place: its `repository`, else its `name`, else the
 * last part of the path of its project. A thread that "Choose a folder" started has
 * no repository (spec 5.2 and 5.13). Null when the place names neither.
 */
export function repositoryLabel(place: NamedPlace | undefined): string | null {
  const repository = place?.repository?.trim()
  if (repository !== undefined && repository !== "") return repository
  if (place?.name !== undefined) return place.name
  const parts = (projectTop(place) ?? "").split(/[\\/]/).filter((p) => p !== "")
  return parts.at(-1) ?? null
}
