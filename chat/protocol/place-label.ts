import type { ThreadPlace } from "./schema"

/**
 * The repository label of a place: its `repository`, else the last part of
 * its `folder` path. A thread that "Choose a folder" started has no
 * repository (spec 5.2 and 5.13). Null when the place names neither.
 */
export function repositoryLabel(place: ThreadPlace | undefined): string | null {
  const repository = place?.repository?.trim()
  if (repository !== undefined && repository !== "") return repository
  const parts = (place?.folder ?? "").split(/[\\/]/).filter((p) => p !== "")
  return parts.at(-1) ?? null
}
