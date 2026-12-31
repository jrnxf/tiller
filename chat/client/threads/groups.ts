// The groups of the list (desktop shell spec 5.7): one group for each
// repository of the places, so a folder with no repository has a group of
// its own. A worktree goes with its main checkout, and a folder inside a
// checkout with the top of it. The screen names a group with the repository
// label of the thread screens (its issue 01, item 6) from the `place` of the group.
import {
  projectFolder,
  projectTop,
  repositoryLabel,
  type NamedPlace,
} from "../thread-turns"

import type { ThreadPlace } from "../../protocol"
import type { ListThread } from "./join"

export type ThreadGroup = {
  /** The repository, else the top folder of the project, else "" for a place with neither. */
  key: string
  /** The place of the newest thread of the group, for its label. */
  place: NamedPlace
  threads: ListThread[]
  count: number
}

/**
 * The name of a place, as the sidebar and the palette show it: its
 * repository label, else "No project" for a thread with no folder and no
 * repository (no-folder threads spec 4.2).
 */
export function placeLabel(place: NamedPlace): string {
  return repositoryLabel(place) ?? "No project"
}

/** The last part of a label: "tiller" of "example/tiller". */
function lastPart(label: string): string {
  return label.split("/").at(-1) ?? label
}

/**
 * The short name of each group, by its key: the name of its repository. The
 * owner stays only on a name that two groups share.
 */
export function shortNames(
  groups: readonly ThreadGroup[],
): ReadonlyMap<string, string> {
  const labels = groups.map((group) => placeLabel(group.place))
  const counts = new Map<string, number>()
  for (const label of labels) {
    const name = lastPart(label).toLowerCase()
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return new Map(
    groups.map((group, index) => {
      const label = labels[index] ?? ""
      const name = lastPart(label)
      const shared = (counts.get(name.toLowerCase()) ?? 0) > 1
      return [group.key, shared ? label : name]
    }),
  )
}

/**
 * The short name of one place label, as `shortNames` gives it for a group:
 * the owner stays only when a group with another label has the same name.
 */
export function shortNameIn(
  groups: readonly ThreadGroup[],
  label: string,
): string {
  const name = lastPart(label)
  const shared = groups.some((group) => {
    const other = placeLabel(group.place)
    return (
      other !== label && lastPart(other).toLowerCase() === name.toLowerCase()
    )
  })
  return shared ? label : name
}

/** The key of the group of a place: "" for a place with no project. */
export function placeKey(place: ThreadPlace): string {
  return place.repository ?? projectTop(place) ?? ""
}

/** The last `count` parts of a path. */
const tail = (parts: readonly string[], count: number) =>
  parts.slice(-count).join("/")

/**
 * The name of each project folder whose last part another project folder has
 * too, by the key of its group: "one/api" and "two/api". It takes one more
 * parent folder until the names differ. A folder with a name of its own is not
 * in it, and a repository has the name of its owner.
 */
export function folderNames(
  places: Iterable<ThreadPlace>,
): ReadonlyMap<string, string> {
  const byName = new Map<string, Map<string, string[]>>()
  for (const place of places) {
    if ((place.repository?.trim() ?? "") !== "") continue
    const key = placeKey(place)
    const parts = key.split(/[\\/]/).filter((part) => part !== "")
    const name = parts.at(-1)?.toLowerCase()
    if (name === undefined) continue
    const same = byName.get(name) ?? new Map<string, string[]>()
    byName.set(name, same.set(key, parts))
  }
  const names = new Map<string, string>()
  for (const same of byName.values()) {
    if (same.size < 2) continue
    for (const [key, parts] of same) {
      let count = 2
      while (
        count < parts.length &&
        [...same].some(
          ([other, its]) =>
            other !== key &&
            tail(its, count).toLowerCase() === tail(parts, count).toLowerCase(),
        )
      ) {
        count += 1
      }
      names.set(key, tail(parts, count))
    }
  }
  return names
}

/** A place with the name that `folderNames` gives its project, if any. */
export function namedPlace(
  place: ThreadPlace,
  names: ReadonlyMap<string, string>,
): NamedPlace {
  const name = names.get(placeKey(place))
  return name === undefined ? place : { ...place, name }
}

/** Where "New thread in" of a group starts: a machine, and a folder of it. */
export type GroupStart = {
  /** The source of the machine. */
  source: string
  /** The main checkout, never a worktree. Left out: no project. */
  folder?: string
  repository?: string
}

/**
 * The place of a new thread in a group: that of its newest thread that names a
 * folder. Null: no thread of the project says where its folder is. The threads
 * of a source in `replaced` do not count: another machine took its address, so
 * nothing can start there.
 */
export function groupStartOf(
  group: Pick<ThreadGroup, "key" | "threads">,
  replaced: ReadonlySet<string>,
): GroupStart | null {
  for (const { source, summary } of group.threads) {
    if (replaced.has(source)) continue
    if (group.key === "") return { source }
    const { repository } = summary.place
    const folder = projectFolder(summary.place)
    if (folder === undefined) continue
    return {
      source,
      folder,
      ...(repository === undefined ? {} : { repository }),
    }
  }
  return null
}

/**
 * The threads by the repository of their place. The groups keep the order
 * of their newest thread, and each group keeps the order of the list.
 */
export function groupByPlace(threads: readonly ListThread[]): ThreadGroup[] {
  const groups = new Map<string, ThreadGroup>()
  for (const thread of threads) {
    const { place } = thread.summary
    const key = placeKey(place)
    const group = groups.get(key)
    if (group === undefined) {
      groups.set(key, { key, place, threads: [thread], count: 1 })
    } else {
      group.threads.push(thread)
      group.count += 1
    }
  }
  return [...groups.values()]
}

/**
 * The groups in the order that the owner set on this device (app shape
 * issue 06). A group that the order does not name is new: it goes first,
 * in the order of its newest thread. A key of the order with no group
 * leaves no hole.
 */
export function orderGroups(
  groups: readonly ThreadGroup[],
  order: readonly string[],
): ThreadGroup[] {
  const at = new Map(order.map((key, index) => [key, index]))
  const fresh = groups.filter((group) => !at.has(group.key))
  const placed = groups
    .filter((group) => at.has(group.key))
    .toSorted((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0))
  return [...fresh, ...placed]
}

/**
 * The order after the owner moves the group `key` to the index `to` of the
 * groups that show (`shown`, in their order). `all` holds every group, shown
 * or not, in the order of `groupByPlace`. A group that does not show, such
 * as one that the "Needs you" filter hides, keeps its place among the
 * others, also when the order does not name it yet.
 */
export function moveGroup(
  order: readonly string[],
  all: readonly string[],
  shown: readonly string[],
  key: string,
  to: number,
): string[] {
  if (!shown.includes(key)) return [...order]
  const moved = shown.filter((other) => other !== key)
  moved.splice(Math.max(0, Math.min(to, moved.length)), 0, key)
  const known = new Set(order)
  const inView = new Set(shown)
  // The order that shows with no filter: a group that the order does not
  // name goes first (`orderGroups`).
  const full = [
    ...[...all, ...shown].filter(
      (other, index, list) =>
        !known.has(other) && list.indexOf(other) === index,
    ),
    ...order,
  ]
  let next = 0
  return full.map((other) => {
    if (!inView.has(other)) return other
    const kept = moved[next] ?? other
    next += 1
    return kept
  })
}

/**
 * The order cut to `max` keys. The keys with no group (`live` holds the
 * keys of the groups) go first, from the end, then the end of the order.
 */
export function capOrder(
  order: readonly string[],
  live: ReadonlySet<string>,
  max: number,
): string[] {
  let over = order.length - max
  if (over <= 0) return [...order]
  const kept: string[] = []
  for (let index = order.length - 1; index >= 0; index--) {
    const key = order[index] ?? ""
    if (over > 0 && !live.has(key)) {
      over -= 1
      continue
    }
    kept.push(key)
  }
  return kept.toReversed().slice(0, max)
}
