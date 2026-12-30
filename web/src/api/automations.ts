// The automations of the machines that the app follows (no server spec 5.8):
// the reads, and what the owner does to one. `./automation-machines` finds the
// machine of each call.
//
// Each machine gives its own list and its own settings, and a screen joins
// them. So a machine that is off takes nothing from the others. At the door of
// a machine, the reads start from the saved copy of this device
// (`./saved-automations`), and a change goes through the outbox (`./outbox`),
// so it waits there while the machine is off.
import {
  CannotWait,
  NoAnswer,
  shortAge,
  type QueuedChange,
} from "@jrnxf/tiller/chat/client"
import {
  automationListSchema,
  automationRunPageSchema,
  automationSchema,
  automationSettingsSchema,
  type Automation,
  type AutomationCreate,
  type AutomationPatch,
  type AutomationSettings,
  type AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"
import {
  infiniteQueryOptions,
  queryOptions,
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query"
import * as React from "react"

import {
  automationMachines,
  automationPath,
  AUTOMATIONS_PATH,
  useAutomationMachines,
  type AutomationMachine,
} from "./automation-machines"
import { ApiRequestError } from "./client"
import { keys } from "./keys"
import { outboxAt, runnerAt } from "./outbox"
import { refresh } from "./refresh"
import { savedAutomations } from "./saved-automations"
import { useThreadListValue } from "@/app/thread-list"

/** The words for a machine that gives no answer. */
export const NO_ANSWER = "The machine did not answer. Try again."

/**
 * What the owner reads when an act did not work. A refusal has words of its
 * own. The bridge of the desktop app answers 502 and 504 for a runner that is
 * down.
 */
export function actProblem(error: unknown): string {
  if (error instanceof CannotWait || error instanceof NoAnswer) {
    return error.message
  }
  return error instanceof ApiRequestError &&
    (error.code === "not_connected" ||
      (error.status >= 400 && error.status < 500))
    ? error.message
    : NO_ANSWER
}

// The list stream of a machine tells of each change (`useAutomationChanges`),
// so a read that works does not poll.
const AWAY_POLL_MS = 10_000
/** No frame tells of a new read of GitHub (event triggers spec 5.13). */
const EVENT_POLL_MS = 60_000

/** Reads the list of one machine now. */
export async function readAutomations(
  machine: string,
  signal: AbortSignal,
): Promise<Automation[]> {
  const { automations } = automationListSchema.parse(
    await automationMachines.at(machine).get(AUTOMATIONS_PATH, signal),
  )
  automationMachines.learn(machine, automations)
  return automations
}

/** What the device kept of a machine, or null. */
function savedOf(machine: string) {
  const saved = savedAutomations(machine)
  if (saved === null) return null
  automationMachines.learn(machine, saved.automations)
  return saved
}

/** The list of one machine. `after`: see `keys.automationList`. */
export const automationsQuery = (
  machine: string,
  after: string | null = null,
) =>
  queryOptions({
    queryKey: keys.automationList(machine, after),
    queryFn: ({ signal }) => readAutomations(machine, signal),
    // A card asks for a list that is newer than its entry.
    initialData: () =>
      after === null ? savedOf(machine)?.automations.slice() : undefined,
    initialDataUpdatedAt: () => savedOf(machine)?.at,
    // The card falls back to its entry, so it says soon that nothing answers.
    retry: 1,
    retryDelay: 500,
    refetchInterval: ({ state }) =>
      state.status === "error" ? AWAY_POLL_MS : false,
  })

/** A screen waits this long for each machine, then shows those that answered. */
export const MACHINE_WAIT_MS = 1000

/** What one machine gave. */
export type MachineAutomations = {
  machine: AutomationMachine
  /** Undefined until its first answer. A machine that is off keeps them. */
  automations: readonly Automation[] | undefined
  /**
   * It did not answer the last read. An act on one of them works only when a
   * change can wait for it (`machine.keeps`).
   */
  away: boolean
  /** When the list was last in step with the machine. */
  inStepAt: number
}

/** It gives no list, or not the list of now. */
export const isSilent = ({ automations, away }: MachineAutomations) =>
  away || automations === undefined

/** "This is the copy on this device, last in step 2h ago." */
export function copyWords(inStepAt: number, now: number): string {
  const ms = now - inStepAt
  const age = ms < 60_000 ? "less than 1m" : shortAge(ms)
  return `This is the copy on this device, last in step ${age} ago.`
}

/**
 * One line for each machine that gives no list now. The news goes in a live
 * element. The rest can hold an age, so it stays out: each step of the age
 * would be read again.
 */
export const awayWords = (
  { machine, automations, inStepAt }: MachineAutomations,
  now: number,
): { news: string; rest: string } =>
  automations === undefined
    ? {
        news: `${machine.name} does not answer, so its automations do not show. The page tries again.`,
        rest: "",
      }
    : machine.keeps
      ? {
          news: `${machine.name} does not answer.`,
          rest: `${copyWords(inStepAt, now)} A change waits for it.`,
        }
      : {
          news: `${machine.name} does not answer, so its buttons do not work. The page tries again.`,
          rest: "",
        }

/** The words of an app that follows no machine. */
export const NO_MACHINE =
  "This app is connected to no machine, so it has no automations."

export type JoinedAutomations = {
  /** One for each machine. */
  parts: readonly MachineAutomations[]
  /** The automations of each machine that gave a list. */
  automations: readonly Automation[]
  /** A machine has no answer yet, good or bad. */
  pending: boolean
}

/** The automations of each machine, and the machine of each automation. */
export function useAutomations(): JoinedAutomations {
  const machines = useAutomationMachines()
  const combine = React.useCallback(
    (results: UseQueryResult<Automation[]>[]): JoinedAutomations => {
      const parts = machines.flatMap((machine, index): MachineAutomations[] => {
        const result = results[index]
        if (result === undefined) return []
        // `isError` falls back while the next try runs. This one stays.
        // The list stream of the door knows it before a read of the copy ends.
        const away =
          result.errorUpdatedAt > result.dataUpdatedAt ||
          (machine.keeps && machine.lost)
        return [
          {
            machine,
            automations: result.data,
            away,
            inStepAt: inStepAt(machine.key, result.dataUpdatedAt),
          },
        ]
      })
      return {
        parts,
        automations: parts.flatMap(({ automations }) => automations ?? []),
        pending: parts.some(
          ({ automations, away }) => automations === undefined && !away,
        ),
      }
    },
    [machines],
  )
  return useQueries({
    queries: machines.map(({ key }) => automationsQuery(key)),
    combine,
  })
}

/** The copy is in step after the read too, while no change came. */
export const inStepAt = (machine: string, readAt: number): number =>
  Math.max(readAt, savedOf(machine)?.at ?? 0)

/** The part of the machine that holds an automation, or null. */
export const partOf = (
  { parts }: JoinedAutomations,
  id: string,
): MachineAutomations | null =>
  parts.find(({ automations }) => automations?.some((one) => one.id === id)) ??
  null

type SourceChanges = {
  key: string
  changes: number
  version: string | null
  lost: boolean
}

/**
 * Reads the automations again after each change that a machine tells of, and
 * when a machine goes or comes back. One call for the app, at its root. The
 * first `live` of a stream is no change when each read is as new as it is.
 * `keep` takes each sign that the machine answers, or that it changed one.
 */
export function useAutomationChanges(
  keep: (client: QueryClient, key: string, holds: boolean) => void,
): void {
  const client = useQueryClient()
  const facts = useThreadListValue(({ sources }) =>
    JSON.stringify(
      sources.map(
        ({
          config,
          connection,
          automationChanges,
          automationVersion,
        }): SourceChanges => ({
          key: config.key,
          changes: automationChanges,
          version: automationVersion,
          lost: connection === "retrying" || connection === "refused",
        }),
      ),
    ),
  )
  const seen = React.useRef(new Map<string, SourceChanges>())
  React.useEffect(() => {
    const again = () => {
      automationMachines.forgetReads()
      void refresh(client, keys.automations)
    }
    for (const now of JSON.parse(facts) as SourceChanges[]) {
      const before = seen.current.get(now.key)
      seen.current.set(now.key, now)
      // A read after a lost connection finds out whether the machine is off.
      if (now.lost !== (before?.lost ?? false)) {
        again()
        if (!now.lost) keep(client, now.key, false)
      } else if (now.changes !== (before?.changes ?? 0)) {
        void automationMachines.hold(now.key, now.version).then((holds) => {
          if (!holds) again()
          keep(client, now.key, holds)
        })
      }
    }
  }, [client, facts, keep])
}

export const automationSettingsQuery = (machine: string) =>
  queryOptions({
    queryKey: keys.automationSettings(machine),
    queryFn: async ({ signal }) =>
      automationSettingsSchema.parse(
        await automationMachines
          .at(machine)
          .get(`${AUTOMATIONS_PATH}/settings`, signal),
      ),
    initialData: () => savedOf(machine)?.settings ?? undefined,
    initialDataUpdatedAt: () => savedOf(machine)?.at,
    refetchInterval: ({ state }) =>
      state.status === "error" ? AWAY_POLL_MS : false,
  })

/** The client of the machine that holds an automation. */
const homeOf = async (id: string, signal?: AbortSignal) => {
  const key = await automationMachines.ofAutomation(id, signal)
  return { key, client: automationMachines.at(key) }
}

/** An answer about one automation. The app learns its machine from it. */
function heldBy(key: string, answer: unknown): Automation {
  const automation = automationSchema.parse(answer)
  automationMachines.learn(key, [automation])
  return automation
}

/** One automation as the device kept it, and when. */
function savedOne(id: string): { one: Automation; at: number } | undefined {
  for (const key of automationMachines.keys()) {
    const saved = savedOf(key)
    const one = saved?.automations.find((each) => each.id === id)
    if (one !== undefined && saved) return { one, at: saved.at }
  }
  return undefined
}

/** One automation. Also a deleted one, while a restore can take it back. */
export const automationQuery = (id: string) =>
  queryOptions({
    queryKey: keys.automation(id),
    queryFn: async ({ signal }): Promise<Automation> => {
      const { key, client } = await homeOf(id, signal)
      return heldBy(key, await client.get(automationPath(id), signal))
    },
    initialData: () => savedOne(id)?.one,
    initialDataUpdatedAt: () => savedOne(id)?.at,
    refetchInterval: ({ state }) =>
      state.status === "error"
        ? AWAY_POLL_MS
        : state.data?.trigger.kind === "event"
          ? EVENT_POLL_MS
          : false,
  })

/** The history of an automation, newest first, in the pages of its machine. */
export const automationRunsQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: keys.automationRuns(id),
    queryFn: async ({ pageParam, signal }) =>
      automationRunPageSchema.parse(
        await (
          await homeOf(id, signal)
        ).client.get(
          `${automationPath(id)}/runs${pageParam === null ? "" : `?before=${encodeURIComponent(pageParam)}`}`,
          signal,
        ),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ next }) => next,
    refetchInterval: ({ state }) =>
      state.status === "error" ? AWAY_POLL_MS : false,
  })

/**
 * Makes one change on a machine. Null: the change waits on this device, and
 * goes when the machine answers. Only a page from a door has outboxes.
 */
async function write(
  key: string,
  change: QueuedChange,
): Promise<Automation | null> {
  const outbox = outboxAt(key)
  if (outbox === null) {
    const client = automationMachines.at(key)
    const { method, path, body } = change
    return heldBy(
      key,
      method === "POST"
        ? await client.post(path, body)
        : method === "PATCH"
          ? await client.patch(path, body)
          : await client.delete(path),
    )
  }
  const sent = await outbox.send({ kind: "change", change }, runnerAt(key))
  switch (sent.state) {
    case "accepted":
      return heldBy(key, sent.answer)
    case "waiting":
      return null
    case "refused": {
      const { code, message } = sent.reason
      throw new ApiRequestError(code, message, code === "not_found" ? 404 : 400)
    }
  }
}

/**
 * Makes an automation on the machine of its folder or its thread, which the
 * body names. A reminder with a push alone names none, so `runner` says which
 * machine keeps it. A machine with no connection refuses, and no other one
 * takes it. Null: it waits (`write`).
 */
export async function makeAutomation(
  body: AutomationCreate,
  runner: string | null,
): Promise<Automation | null> {
  const of =
    (body.kind === "reminder" ? body.line?.runner : undefined) ??
    body.runner ??
    runner
  if (of === null) {
    throw new ApiRequestError(
      "not_connected",
      "No machine is connected to keep this automation.",
      0,
    )
  }
  const key = await automationMachines.ofRunner(of)
  return write(key, {
    automation: null,
    method: "POST",
    path: AUTOMATIONS_PATH,
    body,
    does: "create",
  })
}

export type AutomationAct =
  | "pause"
  | "resume"
  | "restore"
  | "delete"
  // "Run now". It answers before the history has its row.
  | "run"
  | "clear-note"

/**
 * Does one act of the owner, and gives the automation after it. "run" answers
 * before the run starts, so its history row comes later. It never waits: a run
 * that starts hours late can do harm. Null: another act waits (`write`).
 */
export async function actOnAutomation(
  id: string,
  act: AutomationAct,
): Promise<Automation | null> {
  const { key, client } = await homeOf(id)
  const path = automationPath(id)
  if (act === "run") return heldBy(key, await client.post(`${path}/run`))
  return write(key, {
    automation: id,
    does: act,
    ...(act === "delete"
      ? { method: "DELETE", path }
      : act === "clear-note"
        ? { method: "DELETE", path: `${path}/note` }
        : { method: "POST", path: `${path}/${act}` }),
  })
}

export async function changeAutomation(
  id: string,
  patch: AutomationPatch,
): Promise<Automation | null> {
  const { key } = await homeOf(id)
  return write(key, {
    automation: id,
    method: "PATCH",
    path: automationPath(id),
    body: patch,
    does: "change",
  })
}

/**
 * Puts the answer of a write in each read that the page holds, so the screen
 * changes with the answer and not with the next read. A deleted one leaves.
 */
export function putAutomation(client: QueryClient, automation: Automation) {
  client.setQueryData(keys.automation(automation.id), automation)
  const machine = automationMachines.homeOf(automation.id)
  if (machine === null) return
  client.setQueriesData<Automation[]>(
    { queryKey: keys.automationListsOf(machine) },
    (list) => {
      if (list === undefined) return list
      const others = list.filter(({ id }) => id !== automation.id)
      if (automation.deletedAt !== null) return others
      return others.length === list.length
        ? [...list, automation]
        : list.map((held) => (held.id === automation.id ? automation : held))
    },
  )
}

/** Changes the settings that the patch names, and gives all of them. */
export async function patchAutomationSettings(
  machine: string,
  patch: AutomationSettingsPatch,
): Promise<AutomationSettings> {
  return automationSettingsSchema.parse(
    await automationMachines
      .at(machine)
      .patch(`${AUTOMATIONS_PATH}/settings`, patch),
  )
}
