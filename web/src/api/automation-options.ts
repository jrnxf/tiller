// What the form of an automation offers for its run place (automations spec
// 5.15): the runners, and the folders and the models of one runner. The
// runner of this Mac answers for itself. For another one, the threads that
// it ran tell what it has.
import {
  CLAUDE_PROVIDER,
  lastModel,
  modelLabelOf,
  needsTrust,
  providerLabelOf,
  repositoryItems,
  repositoryLabel,
  trustedFolders,
  type AppSettings,
  type RepositoryItem,
} from "@jrnxf/tiller/chat/client"

import type {
  HubRunner,
  ProviderInfo,
  Repository,
  ThreadPlace,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { FormModel } from "./automation-form"

/** A Mac or a host that can run an automation. */
export type RunnerOption = {
  id: string
  name: string
  own: boolean
  state: "online" | "offline" | "unpaired" | "removed"
}

/** An SSH machine of the shell (`remoteMachinesQuery`). */
type Machine = { id: string; host: string; runnerId: string | null }

export function runnerOptions({
  runners,
  machines,
  own,
  current,
  nameOf,
}: {
  runners: readonly HubRunner[]
  machines: readonly Machine[]
  /** The runner of this Mac, or null in a browser. */
  own: string | null
  /** The runner of the automation. It always shows. */
  current: string | null
  nameOf: (id: string) => string
}): RunnerOption[] {
  const live = runners.filter(({ removed }) => !removed)
  const options = live
    .map((runner): RunnerOption => ({
      id: runner.id,
      name: runner.id === own ? "This Mac" : runner.name,
      own: runner.id === own,
      state: runner.open ? "online" : "offline",
    }))
    .toSorted(
      (a, b) =>
        Number(b.own) - Number(a.own) ||
        Number(b.state === "online") - Number(a.state === "online"),
    )
  const listed = new Set(options.map(({ id }) => id))
  for (const { id, host, runnerId } of machines) {
    const key = runnerId ?? id
    if (listed.has(key)) continue
    listed.add(key)
    options.push({ id: key, name: host, own: false, state: "unpaired" })
  }
  if (current !== null && !listed.has(current)) {
    options.push({
      id: current,
      name: nameOf(current),
      own: current === own,
      state: "removed",
    })
  }
  return options
}

export type PlaceOption = RepositoryItem & {
  /** False: the runner refuses a run in a folder with no trust. */
  trusted: boolean
}

/** The threads of a runner, each at the checkout that outlives its worktree. */
const atHome = (threads: readonly ThreadSummary[]): ThreadSummary[] =>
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
    modes: [],
    defaultMode: "",
  }))
}

/** The model of a new automation, as the new thread page picks it. */
export function defaultModel(
  threads: readonly ThreadSummary[],
  known: readonly ProviderInfo[] | null,
  settings: AppSettings,
): FormModel {
  const provider = known?.find(({ ready }) => ready) ?? known?.[0]
  if (provider !== undefined) {
    const model = lastModel(settings, provider)
    const effort =
      model === null ? undefined : settings.lastEfforts[provider.id]
    return {
      provider: provider.id,
      model: model ?? provider.defaultModel,
      effort: effort === undefined || effort === "" ? null : effort,
    }
  }
  const newest = threads.toSorted(
    (a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0),
  )[0]
  return {
    provider: newest?.provider ?? CLAUDE_PROVIDER.id,
    model: newest?.model ?? "",
    effort: null,
  }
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
 * Why a move to another Mac left the place behind. `folder`: a folder with no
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
