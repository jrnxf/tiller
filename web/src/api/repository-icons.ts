// The icons of the repositories (no server issue 19). Each machine gives those
// of its own threads. The path needs the header of the protocol, so an `<img>`
// cannot read it: the page reads the bytes and shows them from a blob URL.
//
// An icon is a file of a repository on a machine that is not trusted. Its URL
// goes in an `<img>` only, which runs no script of an SVG, and never in a link.
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { keys } from "./keys"
import { machineClient } from "./protocol-source"

/** The runner reads its files again after the same time. */
const ICON_STALE_MS = 60 * 60 * 1000

/**
 * How long a URL stays with no mark on the page. A row that leaves the view
 * and comes back then draws its icon at once, with no letters before it.
 */
export const ICON_URL_KEEP_MS = 10_000

type Held = {
  url: string
  users: number
  timer: ReturnType<typeof setTimeout> | undefined
}

/** The blob URL of each icon that a mark shows, or showed a moment ago. */
const held = new Map<Blob, Held>()

/** Takes the URL of an icon. The caller gives it back with the cleanup. */
export function holdIconUrl(icon: Blob): () => void {
  const one = held.get(icon) ?? {
    url: URL.createObjectURL(icon),
    users: 0,
    timer: undefined,
  }
  held.set(icon, one)
  clearTimeout(one.timer)
  one.users += 1
  return () => {
    one.users -= 1
    if (one.users > 0) return
    one.timer = setTimeout(() => {
      held.delete(icon)
      URL.revokeObjectURL(one.url)
    }, ICON_URL_KEEP_MS)
  }
}

export const iconUrl = (icon: Blob | null): string | null =>
  icon === null ? null : (held.get(icon)?.url ?? null)

/**
 * The blob URL of the icon of a repository, or null while it loads and when
 * the machine has none. `machine`: the key of the source of its thread.
 */
export function useRepositoryIcon(
  machine: string,
  repository: string | undefined,
): string | null {
  // Only `owner/name` can have one: the runner refuses each other name.
  const name = repository?.includes("/") ? repository : undefined
  const { data: icon = null } = useQuery({
    queryKey: keys.repositoryIcon(machine, name ?? ""),
    queryFn: async ({ signal }) => {
      const client = await machineClient(machine)
      if (client === null) throw new Error("No machine.")
      return client.repositoryIcon(name ?? "", signal)
    },
    enabled: name !== undefined,
    staleTime: ICON_STALE_MS,
    gcTime: ICON_STALE_MS,
    retry: false,
  })
  const subscribe = React.useCallback(
    (changed: () => void) => {
      if (icon === null) return () => undefined
      const release = holdIconUrl(icon)
      changed()
      return release
    },
    [icon],
  )
  return React.useSyncExternalStore(subscribe, () => iconUrl(icon))
}
