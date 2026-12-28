// What a new automation takes where the owner names nothing, on a screen with
// no thread (automations spec 5.13): the Mac, the provider, the model and the
// repository that the owner used last. The Automations page reads a sentence
// with them, and the form opens on them.
import {
  lastModel,
  newThreadModelPick,
  type AppSettings,
} from "@jrnxf/tiller/chat/client"
import { readsSentences, type ProviderInfo } from "@jrnxf/tiller/chat/protocol"
import { useQuery, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { useAutomationMachines } from "./automation-machines"
import { useAppSettings } from "./new-thread-ports"
import { ownMachine } from "./own-machine"
import {
  hasProtocolSource,
  protocolInfoQuery,
  protocolProvidersQuery,
} from "./protocol-source"
import { useThreadListSnapshot } from "@/app/thread-list"

import type { ThreadPlace, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { DraftDefaults } from "./automation-draft-view"
import type { AutomationMachine } from "./automation-machines"

export type NewAutomationDefaults = {
  /** Null: no machine is known, so nothing reads and no agent can run. */
  defaults: Omit<DraftDefaults, "madeBy"> | null
  /** The app is connected to no machine. */
  noMac: boolean
  /** False: the provider reads no sentence, so the form opens instead. */
  reads: boolean
}

/** What the choice of a machine reads of each one. */
export type RunnerFact = {
  id: string
  name: string
  /** It answers now. */
  open: boolean
  removed: boolean
  /** When it was heard last, in ms. */
  heardAt: number
}

/** The names of the providers that read, where no provider list is at hand. */
const isReader = (provider: string) =>
  provider === "claude" || provider === "codex"

/**
 * The repository of the newest thread that has one. A worktree goes when its
 * thread is archived, so an automation works in the main checkout.
 */
function lastPlace(newest: readonly ThreadSummary[]): ThreadPlace | undefined {
  const place = newest.find((one) => Boolean(one.place.folder?.trim()))?.place
  if (place === undefined) return undefined
  const { repository, worktree } = place
  return {
    folder: worktree?.main ?? place.folder,
    ...(Boolean(repository?.trim()) && { repository }),
  }
}

/** The threads, with the one of the last work first. */
export const lastFirst = (threads: readonly ThreadSummary[]) =>
  threads.toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))

/**
 * The Mac of a new automation: this one, and in a browser the one of the last
 * thread. A Mac that is away reads no sentence, so one that is online goes
 * first.
 */
export function pickRunner(
  own: string | null,
  runners: readonly RunnerFact[] | undefined,
  newest: readonly ThreadSummary[],
): string | null {
  const paired = runners?.filter(({ removed }) => !removed)
  // Until the machines are known, this one is good.
  if (own !== null && (paired?.some(({ id }) => id === own) ?? true)) return own
  if (paired === undefined) return null
  const online = paired.filter(({ open }) => open)
  const from = online.length > 0 ? online : paired
  const used = newest.find((one) => from.some(({ id }) => id === one.runner))
  return (
    used?.runner ??
    from.toSorted((a, b) => b.heardAt - a.heardAt)[0]?.id ??
    null
  )
}

type ModelPick = Pick<DraftDefaults, "provider" | "model" | "effort"> & {
  reads: boolean
}

/** The model on this Mac, whose runner names its providers. */
function pickOfProviders(
  providers: readonly ProviderInfo[],
  own: readonly ThreadSummary[],
  settings: AppSettings,
): ModelPick | null {
  const ready = providers.filter((one) => one.ready)
  const readers = ready.filter(readsSentences)
  // The one that the owner used last, of those that read a sentence.
  const used = own.find((one) => readers.some(({ id }) => id === one.provider))
  const provider =
    readers.find(({ id }) => id === used?.provider) ??
    readers[0] ??
    ready[0] ??
    providers[0]
  if (provider === undefined) return null
  const model = lastModel(settings, provider)
  const effort = newThreadModelPick(
    provider,
    model,
    model === null ? undefined : settings.lastEfforts[provider.id],
  ).effort?.value
  return {
    provider: provider.id,
    model: model ?? provider.defaultModel,
    ...(Boolean(effort) && { effort }),
    reads: readsSentences(provider),
  }
}

/** The model on another Mac, of which only its threads are known. */
function pickOfThreads(own: readonly ThreadSummary[]): ModelPick {
  const last = own.find((one) => isReader(one.provider)) ?? own[0]
  const provider = last?.provider ?? "claude"
  // "" is the default model of the provider.
  return { provider, model: last?.model ?? "", reads: isReader(provider) }
}

/** The page and the form both take their defaults from here. */
export function newAutomationDefaults({
  own,
  ownName,
  runners,
  providers,
  threads,
  settings,
}: {
  /** The runner of the page, or null while it is not known. */
  own: string | null
  /** "This Mac", or its name at the door. */
  ownName: string
  /** The machines. Undefined until one says who it is. */
  runners: readonly RunnerFact[] | undefined
  /** What the runner of this Mac named, or null when it did not. */
  providers: readonly ProviderInfo[] | null
  threads: readonly ThreadSummary[]
  settings: AppSettings
}): NewAutomationDefaults {
  const newest = lastFirst(threads)
  const runner = pickRunner(own, runners, newest)
  if (runner === null) {
    return {
      defaults: null,
      noMac: runners !== undefined,
      reads: true,
    }
  }
  const used = newest.filter((one) => one.runner === runner)
  const { reads, ...model } =
    (runner === own && providers !== null
      ? pickOfProviders(providers, used, settings)
      : null) ?? pickOfThreads(used)
  const place = lastPlace(used)
  return {
    defaults: {
      runner,
      runnerName:
        runner === own
          ? ownName
          : (runners?.find(({ id }) => id === runner)?.name ??
            "Another machine"),
      ...model,
      ...(place !== undefined && { place }),
    },
    noMac: false,
    reads,
  }
}

const SLOW_MS = 3000

/**
 * The reads of the hook, for the loader of a route. A runner can take long to
 * name its providers, so the page waits 3s for them and no longer.
 */
export async function loadNewAutomationDefaults(
  client: QueryClient,
): Promise<void> {
  if (!hasProtocolSource()) return
  await Promise.race([
    Promise.allSettled([
      client.ensureQueryData(protocolInfoQuery),
      client.ensureQueryData(protocolProvidersQuery),
    ]),
    new Promise((resolve) => setTimeout(resolve, SLOW_MS)),
  ])
}

/** The machines, as the defaults and the form read them. */
export function runnerFacts(
  machines: readonly AutomationMachine[],
): RunnerFact[] | undefined {
  const known = machines.flatMap(({ runner, name, open }) =>
    runner === null
      ? []
      : [{ id: runner, name, open, removed: false, heardAt: 0 }],
  )
  // A machine that did not answer yet has no id.
  return known.length === 0 && machines.length > 0 ? undefined : known
}

export function useNewAutomationDefaults(): NewAutomationDefaults & {
  /** The threads came, so the place that the owner used last is known. */
  settled: boolean
  /** The name of a machine, for the owner: "This Mac". */
  runnerName: (id: string | null) => string
} {
  const here = hasProtocolSource()
  const info = useQuery({ ...protocolInfoQuery, enabled: here })
  const providers = useQuery({ ...protocolProvidersQuery, enabled: here })
  const machines = useAutomationMachines()
  const runners = React.useMemo(() => runnerFacts(machines), [machines])
  const settings = useAppSettings()
  const { all, loaded } = useThreadListSnapshot()
  const own = info.data?.id ?? null
  const ownName = ownMachine(info.data?.name).label
  const known = providers.data ?? null
  // The runner can be down. Then what its threads tell is enough.
  const waits =
    here && (info.isPending || (own !== null && providers.isPending))
  const made = React.useMemo((): NewAutomationDefaults => {
    if (waits) {
      return { defaults: null, noMac: false, reads: true }
    }
    return newAutomationDefaults({
      own,
      ownName,
      runners,
      providers: known,
      threads: all.map(({ summary }) => summary),
      settings,
    })
  }, [waits, own, ownName, runners, known, all, settings])
  const runnerName = (id: string | null) =>
    id !== null && id === own
      ? ownName
      : (runners?.find((one) => one.id === id)?.name ?? "Another machine")
  return { ...made, settled: loaded, runnerName }
}
