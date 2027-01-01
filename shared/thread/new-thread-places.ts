// What the new thread page of each app offers for a machine: the folders of
// its threads, and its agents as they are in one folder.
import {
  placeOf,
  providerIn,
  type RepositoryItem,
} from "@jrnxf/tiller/chat/client"

import type {
  ProviderInfo,
  Repository,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

/** The threads of a runner, each at the checkout that outlives its worktree. */
export const atHome = (threads: readonly ThreadSummary[]): ThreadSummary[] =>
  threads.map((thread) => {
    const main = thread.place.worktree?.main
    return main === undefined
      ? thread
      : { ...thread, place: { ...thread.place, folder: main } }
  })

/**
 * The providers for a folder. Its settings can name another default model, and
 * a worktree takes the settings of the main checkout.
 */
export function providersAt(
  listed: readonly ProviderInfo[],
  item: RepositoryItem | null,
  rows: readonly Repository[] | null | undefined,
  defaults: Repository["defaults"],
): ProviderInfo[] {
  const place = item === null ? null : placeOf(item)
  const named =
    defaults === undefined || !place?.folder
      ? rows
      : [{ folder: place.folder, defaults }]
  return listed.map((one) => providerIn(one, place, named))
}
