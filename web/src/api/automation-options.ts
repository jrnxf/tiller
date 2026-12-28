// What the form of an automation offers for its run place (automations spec
// 5.15): the runners, and the folders and the models of one runner. The
// runner of this Mac answers for itself. For another one, the threads that
// it ran tell what it has.
import {
  CLAUDE_PROVIDER,
  modelLabelOf,
  modeName,
  needsTrust,
  providerLabelOf,
  repositoryItems,
  repositoryLabel,
  trustedFolders,
  type AppSettings,
  type RepositoryItem,
} from "@jrnxf/tiller/chat/client"
import { defaultModeOf, rankedModesOf } from "@jrnxf/tiller/chat/protocol"

import type {
  ProviderInfo,
  Repository,
  ThreadPlace,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { RunnerFact } from "./automation-defaults"

/** A machine that can run an automation. */
export type RunnerOption = {
  id: string
  name: string
  own: boolean
  /**
   * `silent`: it is connected, but its settings did not come yet. `removed`:
   * the app is not connected to it.
   */
  state: "online" | "silent" | "offline" | "removed"
  /** A save works: the machine answers, or the save waits for it. */
  takes: boolean
}

export function runnerOptions({
  runners,
  own,
  current,
  nameOf,
  isSilent = () => false,
  keeps = () => false,
}: {
  runners: readonly RunnerFact[]
  /** The runner of the page, or null while it is not known. */
  own: string | null
  /** The runner of the automation. It always shows. */
  current: string | null
  nameOf: (id: string) => string
  /** The settings of a runner did not come yet. */
  isSilent?: (id: string) => boolean
  /** A change for a runner waits on this device while it is offline. */
  keeps?: (id: string) => boolean
}): RunnerOption[] {
  const live = runners.filter(({ removed }) => !removed)
  const options = live
    .map((runner): RunnerOption => {
      const state = !runner.open
        ? "offline"
        : isSilent(runner.id)
          ? "silent"
          : "online"
      return {
        id: runner.id,
        name: nameOf(runner.id),
        own: runner.id === own,
        state,
        takes: state === "online" || (state === "offline" && keeps(runner.id)),
      }
    })
    .toSorted(
      (a, b) =>
        Number(b.own) - Number(a.own) ||
        Number(b.state === "online") - Number(a.state === "online"),
    )
  const listed = new Set(options.map(({ id }) => id))
  if (current !== null && !listed.has(current)) {
    options.push({
      id: current,
      name: nameOf(current),
      own: current === own,
      state: "removed",
      takes: false,
    })
  }
  return options
}

export type PlaceOption = RepositoryItem & {
  /** False: the runner refuses a run in a folder with no trust. */
  trusted: boolean
}

/** The threads of a runner, each at the checkout that outlives its worktree. */
export const atHome = (threads: readonly ThreadSummary[]): ThreadSummary[] =>
  threads.map((thread) => {
    const main = thread.place.worktree?.main
    return main === undefined
      ? thread
      : { ...thread, place: { ...thread.place, folder: main } }
  })

/** `rows`: the list of the runner of this Mac, or null for another one. */
export function placeOptions(
  threads: readonly ThreadSummary[],
  rows: readonly Repository[] | null,
): PlaceOption[] {
  const seen = atHome(threads)
  const trusted = trustedFolders(
    rows,
    repositoryItems(seen).map(({ folder }) => folder),
  )
  return repositoryItems(seen, rows ?? []).map((item) => ({
    ...item,
    trusted: !needsTrust(item.folder, trusted),
  }))
}

/** `known`: the list of the runner of this Mac, or null for another one. */
export function providerOptions(
  threads: readonly ThreadSummary[],
  known: readonly ProviderInfo[] | null,
): ProviderInfo[] {
  if (known !== null) return [...known]
  const models = new Map<string, Set<string>>([[CLAUDE_PROVIDER.id, new Set()]])
  for (const { provider, model } of threads) {
    const seen = models.get(provider) ?? new Set()
    models.set(provider, seen.add(model))
  }
  return [...models].map(([id, seen]) => ({
    id,
    label: providerLabelOf(id),
    kind: id === "claude" || id === "codex" ? id : "acp",
    ready: true,
    models: ["", ...[...seen].filter((model) => model !== "")].map((value) => ({
      value,
      label: modelLabelOf(value),
      efforts: [],
    })),
    defaultModel: "",
    // An ACP agent alone knows its modes, and starts in its own.
    modes: (rankedModesOf(id) ?? []).map((value) => ({
      value,
      label: modeName(value),
    })),
    defaultMode: defaultModeOf(id),
  }))
}

/**
 * What a machine that does not answer can run: the models of its threads, and
 * the last pick of the owner on this device. The first message waits, and it
 * must start with that pick. The machine refuses an effort that it does not
 * have, and the thread that waits then shows why.
 */
export function guessedProviders(
  threads: readonly ThreadSummary[],
  { lastModels, lastEfforts }: AppSettings,
): ProviderInfo[] {
  return providerOptions(threads, null).map((provider) => {
    const model = lastModels[provider.id]
    if (model === undefined) return provider
    const effort = lastEfforts[provider.id]
    const picked = {
      value: model,
      label: modelLabelOf(model),
      efforts: effort ? [effort] : [],
    }
    return {
      ...provider,
      models: provider.models.some(({ value }) => value === model)
        ? provider.models.map((one) => (one.value === model ? picked : one))
        : [...provider.models, picked],
    }
  })
}

/**
 * The folder of another runner that holds the same repository, or null. A
 * folder path of one Mac means nothing on the next one.
 */
export function samePlaceOn(
  place: { repository?: string } | null,
  options: readonly PlaceOption[],
): PlaceOption | null {
  const repository = place?.repository
  return repository === undefined
    ? null
    : (options.find((one) => one.trusted && one.repository === repository) ??
        null)
}

/**
 * Why a move to another machine left the place behind. `folder`: a folder with no
 * repository belongs to one Mac. `untrusted`: the Mac has the repository, and
 * the runner refuses a run in it. `unknown`: tiller knows none there.
 */
export type LostPlace = {
  label: string
  why: "folder" | "untrusted" | "unknown"
}

/** `options`: the places of the Mac where `samePlaceOn` found nothing. */
export function lostPlaceOf(
  place: ThreadPlace | null,
  options: readonly PlaceOption[],
): LostPlace | null {
  const label = repositoryLabel(place ?? undefined)
  if (place === null || label === null) return null
  const { repository } = place
  if (repository === undefined) return { label, why: "folder" }
  const there = options.some((one) => one.repository === repository)
  return { label, why: there ? "untrusted" : "unknown" }
}

/** "Opus 5.6", or "the default model of Claude". */
export function modelWords(
  providers: readonly ProviderInfo[],
  provider: string,
  model: string,
): string {
  const info = providers.find(({ id }) => id === provider)
  if (model === "") {
    return `the default model of ${info?.label ?? providerLabelOf(provider)}`
  }
  return (
    info?.models.find(({ value }) => value === model)?.label ??
    modelLabelOf(model)
  )
}
