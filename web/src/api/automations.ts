// The automations of the hub (automations spec 5.14): the reads, and what the
// owner does to one. The browser calls its own origin. The shell calls the
// hub through the main process, and a shell with no hub has none to call.
import {
  automationListSchema,
  automationRunPageSchema,
  automationSchema,
  automationSettingsSchema,
  hubRunnerListSchema,
  type Automation,
  type AutomationCreate,
  type AutomationPatch,
  type AutomationSettings,
  type AutomationSettingsPatch,
} from "@jrnxf/tiller/chat/protocol"
import {
  infiniteQueryOptions,
  queryOptions,
  type QueryClient,
} from "@tanstack/react-query"

import { atDoor, readsHost } from "../lib/shell"
import { ApiRequestError, createClient } from "./client"
import { readHubClock } from "./hub-clock"
import { keys } from "./keys"
import { hubBase } from "./protocol-source"

const PATH = "/v1/automations"

const NO_HUB = "This Mac has no hub."
/**
 * Whether this app has a hub. A browser is on one, but not in a page from the
 * door of a runner.
 */
export const automationHubQuery = queryOptions({
  queryKey: keys.automationHub,
  queryFn: async () => (await hubBase()) !== null,
  ...(readsHost && { initialData: true }),
})

/** What a screen says in a shell with no hub, or at the door of a runner. */
export const NEEDS_HUB = atDoor
  ? "This page has no automations yet."
  : "Automations need a hub. The hub keeps the clock while this Mac sleeps."

const hub = createClient(async (path, init) => {
  const base = await hubBase()
  if (base === null) throw new Error(NO_HUB)
  const answer = await fetch(`${base}${path}`, init)
  readHubClock(answer)
  return answer
})

/**
 * What the owner reads when an act did not work. A refusal has words of its
 * own. The bridge of the shell answers 502 and 504 for a hub that is away.
 */
export function actProblem(error: unknown): string {
  return error instanceof ApiRequestError &&
    error.status >= 400 &&
    error.status < 500
    ? error.message
    : "The hub did not answer. Try again."
}

/** The stream of the hub tells of a change. The shell reads no stream. */
const POLL_MS = readsHost ? false : 30_000
const AWAY_POLL_MS = 10_000
/** No frame tells of a new read of GitHub (event triggers spec 5.13). */
const EVENT_POLL_MS = 60_000

/**
 * The list of the hub, or null in a shell with no hub. `after`: see
 * `keys.automationList`.
 */
export const automationsQuery = (after: string | null = null) =>
  queryOptions({
    queryKey: keys.automationList(after),
    queryFn: async ({ signal }): Promise<Automation[] | null> =>
      (await hubBase()) === null
        ? null
        : automationListSchema.parse(await hub.get(PATH, signal)).automations,
    // The card falls back to its entry, so it says soon that the hub is away.
    retry: 1,
    retryDelay: 500,
    refetchInterval: ({ state }) =>
      state.status === "error" ? AWAY_POLL_MS : POLL_MS,
  })

export const automationSettingsQuery = queryOptions({
  queryKey: keys.automationSettings,
  queryFn: async ({ signal }) =>
    automationSettingsSchema.parse(await hub.get(`${PATH}/settings`, signal)),
})

/** The Macs that the hub knows: the name of each, and whether it is online. */
export const automationRunnersQuery = queryOptions({
  queryKey: keys.automationRunners,
  queryFn: async ({ signal }) =>
    hubRunnerListSchema.parse(await hub.get("/v1/runners", signal)).runners,
})

const one = (id: string) => `${PATH}/${encodeURIComponent(id)}`

/**
 * One automation, or null in a shell with no hub. The hub also gives a
 * deleted one while a restore can take it back.
 */
export const automationQuery = (id: string) =>
  queryOptions({
    queryKey: keys.automation(id),
    queryFn: async ({ signal }): Promise<Automation | null> =>
      (await hubBase()) === null
        ? null
        : automationSchema.parse(await hub.get(one(id), signal)),
    refetchInterval: ({ state }) =>
      state.status === "error"
        ? AWAY_POLL_MS
        : POLL_MS === false && state.data?.trigger.kind === "event"
          ? EVENT_POLL_MS
          : POLL_MS,
  })

/** The history of an automation, newest first, in the pages of the hub. */
export const automationRunsQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: keys.automationRuns(id),
    queryFn: async ({ pageParam, signal }) =>
      automationRunPageSchema.parse(
        await hub.get(
          `${one(id)}/runs${pageParam === null ? "" : `?before=${encodeURIComponent(pageParam)}`}`,
          signal,
        ),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ next }) => next,
    refetchInterval: ({ state }) =>
      state.status === "error" ? AWAY_POLL_MS : POLL_MS,
  })

export async function makeAutomation(
  body: AutomationCreate,
): Promise<Automation> {
  return automationSchema.parse(await hub.post(PATH, body))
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
 * before the run starts, so its history row comes later.
 */
export async function actOnAutomation(
  id: string,
  act: AutomationAct,
): Promise<Automation> {
  return automationSchema.parse(
    act === "delete"
      ? await hub.delete(one(id))
      : act === "clear-note"
        ? await hub.delete(`${one(id)}/note`)
        : await hub.post(`${one(id)}/${act}`),
  )
}

export async function changeAutomation(
  id: string,
  patch: AutomationPatch,
): Promise<Automation> {
  return automationSchema.parse(await hub.patch(one(id), patch))
}

/**
 * Puts the answer of a write in each read that the page holds, so the screen
 * changes with the answer and not with the next read. A deleted one leaves.
 */
export function putAutomation(client: QueryClient, automation: Automation) {
  client.setQueryData(keys.automation(automation.id), automation)
  client.setQueriesData<Automation[] | null>(
    { queryKey: keys.automationLists },
    (list) => {
      if (list === undefined || list === null) return list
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
  patch: AutomationSettingsPatch,
): Promise<AutomationSettings> {
  return automationSettingsSchema.parse(
    await hub.patch(`${PATH}/settings`, patch),
  )
}
