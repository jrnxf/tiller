// What a new automation takes where the owner names nothing, on a screen with
// no thread (automations spec 5.13): the Mac, the provider, the model and the
// repository that the owner used last. The Automations page reads a sentence
// with them, and the form opens on them.
import {
  lastModel,
  newThreadModelPick,
  type AppSettings,
} from "@jrnxf/tiller/chat/client"
import {
  readsSentences,
  type HubRunner,
  type ProviderInfo,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { hubRunnersQuery } from "./access"
import { useAppSettings } from "./new-thread-ports"
import {
  hasProtocolSource,
  protocolInfoQuery,
  protocolProvidersQuery,
} from "./protocol-source"
import { useThreadListSnapshot } from "@/app/thread-list"

import type { ThreadPlace, ThreadSummary } from "@jrnxf/tiller/chat/protocol"

import type { DraftDefaults } from "./automation-draft-view"

export type NewAutomationDefaults = {
  /** Null: no Mac is known, so nothing reads and no agent can run. */
  defaults: Omit<DraftDefaults, "madeBy"> | null
  /** Who reads a sentence: the runner of this Mac, or a Mac over the hub. */
  source: "runner" | "hub"
  /** The hub says that no Mac is paired with it. */
  noMac: boolean
  /** False: the provider reads no sentence, so the form opens instead. */
  reads: boolean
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

const lastFirst = (threads: readonly ThreadSummary[]) =>
  threads.toSorted((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))

/** In a window with a runner of its own: the desktop app. */
export function defaultsOfRunner({
  runner,
  providers,
  threads,
  settings,
}: {
  runner: string | null
  providers: readonly ProviderInfo[]
  threads: readonly ThreadSummary[]
  settings: AppSettings
}): NewAutomationDefaults {
  const ready = providers.filter((one) => one.ready)
  const own = lastFirst(threads).filter((one) => one.runner === runner)
  const readers = ready.filter(readsSentences)
  // The one that the owner used last, of those that read a sentence.
  const used = own.find((one) => readers.some(({ id }) => id === one.provider))
  const provider =
    readers.find(({ id }) => id === used?.provider) ??
    readers[0] ??
    ready[0] ??
    providers[0]
  const place = lastPlace(own)
  const reads = provider === undefined || readsSentences(provider)
  if (runner === null || provider === undefined) {
    return { defaults: null, source: "runner", noMac: false, reads }
  }
  const model = lastModel(settings, provider)
  const effort = newThreadModelPick(
    provider,
    model,
    model === null ? undefined : settings.lastEfforts[provider.id],
  ).effort?.value
  return {
    defaults: {
      runner,
      runnerName: "This Mac",
      provider: provider.id,
      model: model ?? provider.defaultModel,
      ...(Boolean(effort) && { effort }),
      ...(place !== undefined && { place }),
    },
    source: "runner",
    noMac: false,
    reads,
  }
}

/** In a browser: a Mac that is paired with the hub. */
export function defaultsOfHub(
  /** Undefined until the hub names them. */
  runners: readonly HubRunner[] | undefined,
  threads: readonly ThreadSummary[],
): NewAutomationDefaults {
  const paired = (runners ?? []).filter(({ removed }) => !removed)
  const newest = lastFirst(threads)
  const used = newest.find((one) =>
    paired.some(({ id }) => id === one.runner),
  )?.runner
  const runner =
    paired.find(({ id }) => id === used) ??
    paired.toSorted(
      (a, b) => Number(b.open) - Number(a.open) || b.heardAt - a.heardAt,
    )[0]
  if (runner === undefined) {
    return {
      defaults: null,
      source: "hub",
      noMac: runners !== undefined,
      reads: true,
    }
  }
  const own = newest.filter((one) => one.runner === runner.id)
  const last = own.find((one) => isReader(one.provider)) ?? own[0]
  const provider = last?.provider ?? "claude"
  const place = lastPlace(own)
  return {
    defaults: {
      runner: runner.id,
      runnerName: runner.name,
      provider,
      // "" is the default model of the provider.
      model: last?.model ?? "",
      ...(place !== undefined && { place }),
    },
    source: "hub",
    noMac: false,
    reads: isReader(provider),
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
  const reads = hasProtocolSource()
    ? [
        client.ensureQueryData(protocolInfoQuery),
        client.ensureQueryData(protocolProvidersQuery),
      ]
    : [client.ensureQueryData(hubRunnersQuery)]
  await Promise.race([
    Promise.allSettled(reads),
    new Promise((resolve) => setTimeout(resolve, SLOW_MS)),
  ])
}

export function useNewAutomationDefaults(): NewAutomationDefaults & {
  /** The threads came, so the place that the owner used last is known. */
  settled: boolean
  /** The name of a Mac, for the owner: "This Mac". */
  runnerName: (id: string | null) => string
} {
  const own = hasProtocolSource()
  const { data: info } = useQuery({ ...protocolInfoQuery, enabled: own })
  const { data: providers } = useQuery({
    ...protocolProvidersQuery,
    enabled: own,
  })
  const { data: hub } = useQuery({
    ...hubRunnersQuery,
    enabled: !own,
    refetchInterval: false,
  })
  const settings = useAppSettings()
  const { all, loaded: settled } = useThreadListSnapshot()
  const made = React.useMemo(() => {
    const threads = all.map(({ summary }) => summary)
    return own
      ? defaultsOfRunner({
          runner: info?.id ?? null,
          providers: providers ?? [],
          threads,
          settings,
        })
      : defaultsOfHub(hub?.runners, threads)
  }, [own, info, providers, hub, all, settings])
  const runnerName = (id: string | null) =>
    own && id !== null && id === info?.id
      ? "This Mac"
      : (hub?.runners.find((one) => one.id === id)?.name ?? "Another Mac")
  return { ...made, settled, runnerName }
}
