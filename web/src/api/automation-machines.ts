// The machines that keep automations (no server spec 5.8): each runner that
// the thread list follows. Each one has its own list and its own settings, and
// an automation never moves to another one. So each call finds the machine of
// its automation first, and no call falls back to another machine.
import { readInfo, type Fetch } from "@jrnxf/tiller/chat/client"
import {
  automationSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type Automation,
} from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

import { automationReads, type AutomationReads } from "./automation-versions"
import { ApiRequestError, createClient, type ApiClient } from "./client"
import { HOME, useOtherMachines } from "./other-machines"
import { outboxAt } from "./outbox"
import { useOwnMachine } from "./own-machine"
import { machineClient } from "./protocol-source"
import { appThreadList, windowFetch } from "./thread-sources"
import { useThreadListValue } from "@/app/thread-list"

import type { SourceState } from "@jrnxf/tiller/chat/client"

import type { ProtocolClient } from "./protocol-client"

export const AUTOMATIONS_PATH = "/v1/automations"

export const automationPath = (id: string) =>
  `${AUTOMATIONS_PATH}/${encodeURIComponent(id)}`

// A machine can take a request and never answer. The caller then gets the same
// error as for a machine that is off.
const READ_LIMIT_MS = 10_000
/** A write can wait for the work of the runner. */
const WRITE_LIMIT_MS = 30_000

type Source = Pick<SourceState, "config" | "info">

/** The sources that are a runner. The first one is the runner of the page. */
const runnersOf = <T extends Pick<Source, "config">>(sources: readonly T[]) =>
  sources.filter(({ config }) => config.kind === "runner")

const notConnected = () =>
  new ApiRequestError(
    "not_connected",
    "This app is not connected to the machine of this automation.",
    0,
  )

const isMissing = (error: unknown) =>
  error instanceof ApiRequestError && error.status === 404

/** The first machine that says yes, or why none did. */
async function firstOf(asks: readonly Promise<string>[]): Promise<string> {
  try {
    return await Promise.any(asks)
  } catch (error) {
    const failures: unknown[] =
      error instanceof AggregateError ? error.errors : [error]
    // "Not here" of one machine says less than no answer of another.
    throw failures.find((one) => !isMissing(one)) ?? failures[0]
  }
}

export type AutomationMachines = ReturnType<typeof createAutomationMachines>

export function createAutomationMachines({
  sources,
  fetch,
}: {
  sources: () => readonly Source[]
  fetch: Fetch
}) {
  const clients = new Map<string, ApiClient>()
  const reads = new Map<string, AutomationReads>()
  /** The machine of each automation that an answer named. */
  const homes = new Map<string, string>()
  const all = () => runnersOf(sources())

  const readsOf = (base: string): AutomationReads => {
    const held = reads.get(base) ?? automationReads()
    reads.set(base, held)
    return held
  }

  const clientOf = ({ key, baseUrl: base }: Source["config"]): ApiClient => {
    const held = clients.get(base)
    if (held !== undefined) return held
    const client = createClient(
      (path, init) => {
        const headers = new Headers(init.headers)
        headers.set(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION))
        const isRead = init.method === "GET"
        const limit = AbortSignal.timeout(
          isRead ? READ_LIMIT_MS : WRITE_LIMIT_MS,
        )
        const answer = fetch(`${base}${path}`, {
          ...init,
          headers,
          signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
        })
        return isRead ? readsOf(base).follow(path, answer) : answer
        // The fetch of another machine ends the pairing with that machine.
      },
      key === HOME ? undefined : () => undefined,
    )
    clients.set(base, client)
    return client
  }

  const learn = (key: string, automations: readonly Automation[]) => {
    for (const { id } of automations) homes.set(id, key)
  }

  /** The client of a machine, by the key of its source. */
  const at = (key: string): ApiClient => {
    const source = all().find(({ config }) => config.key === key)
    if (source === undefined) throw notConnected()
    return clientOf(source.config)
  }

  /** The machine of a runner. Its id is not known until it answered once. */
  const ofRunner = async (runner: string): Promise<string> => {
    const found = all().find(
      ({ config, info }) => (config.runner ?? info?.id) === runner,
    )
    if (found !== undefined) return found.config.key
    const limit = AbortSignal.timeout(READ_LIMIT_MS)
    return firstOf(
      all()
        .filter(({ config, info }) => info === null && !config.runner)
        .map(async ({ config }) => {
          const { id } = await readInfo(fetch, config.baseUrl, limit)
          if (id !== runner) throw notConnected()
          return config.key
        }),
    ).catch(() => {
      throw notConnected()
    })
  }

  /**
   * The machine of an automation. A link can name one that no list gave yet,
   * so each machine then says whether it holds it. The first one that does is
   * enough: another one can be slow, or give no answer.
   */
  const ofAutomation = async (
    id: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const machines = all()
    const home = homes.get(id)
    if (machines.some(({ config }) => config.key === home) && home) return home
    const [only] = machines
    if (only === undefined) throw notConnected()
    if (machines.length === 1) return only.config.key
    return firstOf(
      machines.map(async ({ config }) => {
        const held = automationSchema.parse(
          await clientOf(config).get(automationPath(id), signal),
        )
        learn(config.key, [held])
        return config.key
      }),
    )
  }

  return {
    keys: () => all().map(({ config }) => config.key),
    at,
    ofRunner,
    ofAutomation,
    learn,
    homeOf: (id: string): string | null => homes.get(id) ?? null,
    /** Each read of a machine holds the changes up to a version. */
    hold: (key: string, version: string | null): Promise<boolean> => {
      const source = all().find(({ config }) => config.key === key)
      return source === undefined
        ? Promise.resolve(false)
        : readsOf(source.config.baseUrl).hold(version)
    },
    /** Each read of each machine starts again. */
    forgetReads: () => {
      for (const one of reads.values()) one.forget()
    },
  }
}

/** The machines of the window. */
export const automationMachines = createAutomationMachines({
  sources: () => appThreadList().snapshot().sources,
  fetch: windowFetch,
})

/** Who reads a sentence for a runner, or null for one with no connection. */
export async function sentenceReader(
  runner: string,
): Promise<ProtocolClient | null> {
  const key = await automationMachines.ofRunner(runner).catch(() => null)
  if (key === null) return null
  return machineClient(key)
}

/** A machine that keeps automations, for a screen. */
export type AutomationMachine = {
  /** The key of its source. */
  key: string
  /** The id of its runner. Null until it answered once. */
  runner: string | null
  /** "This Mac", or its name. */
  name: string
  /** The machine that the page reads. */
  own: boolean
  /** It answers now. */
  open: boolean
  /** It answered, or it was asked, and it does not answer now. */
  lost: boolean
  /** A change for it waits on this device while it does not answer. */
  keeps: boolean
}

/** The machines, with the one of the page first. The value is stable. */
export function useAutomationMachines(): readonly AutomationMachine[] {
  const { label } = useOwnMachine(HOME)
  const others = useOtherMachines()
  const facts = useThreadListValue(({ sources }) =>
    JSON.stringify(
      runnersOf(sources).map(({ config, info, connection }, index) => ({
        key: config.key,
        runner: config.runner ?? info?.id ?? null,
        name: info?.name ?? null,
        own: index === 0,
        open: connection === "open",
        lost: connection === "retrying" || connection === "refused",
        keeps: outboxAt(config.key) !== null,
      })),
    ),
  )
  return React.useMemo(
    () =>
      (
        JSON.parse(facts) as (Omit<AutomationMachine, "name"> & {
          name: string | null
        })[]
      ).map((machine) => ({
        ...machine,
        name: machine.own
          ? label
          : (others.find(({ key }) => key === machine.key)?.name ??
            machine.name ??
            "Another machine"),
      })),
    [facts, label, others],
  )
}
