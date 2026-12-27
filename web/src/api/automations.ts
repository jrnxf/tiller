// The automations of the hub (automations spec 5.14): the reads, and what the
// owner does to one. The browser calls its own origin. The shell calls the
// hub through the main process, and a shell with no hub has none to call.
import {
  automationListSchema,
  automationSchema,
  automationSettingsSchema,
  type Automation,
  type AutomationPatch,
} from "@jrnxf/tiller/chat/protocol"
import { queryOptions, type QueryClient } from "@tanstack/react-query"

import { shell } from "../lib/shell"
import { ApiRequestError, createClient } from "./client"
import { keys } from "./keys"
import { hubBase } from "./protocol-source"

const PATH = "/v1/automations"

const NO_HUB = "This Mac has no hub."

const hub = createClient(async (path, init) => {
  const base = await hubBase()
  if (base === null) throw new Error(NO_HUB)
  return fetch(`${base}${path}`, init)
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
const POLL_MS = shell === undefined ? false : 30_000
const AWAY_POLL_MS = 10_000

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

const one = (id: string) => `${PATH}/${encodeURIComponent(id)}`

export type AutomationAct = "pause" | "resume" | "restore" | "delete"

/** Does one act of the owner, and gives the automation after it. */
export async function actOnAutomation(
  id: string,
  act: AutomationAct,
): Promise<Automation> {
  return automationSchema.parse(
    act === "delete"
      ? await hub.delete(one(id))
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
 * Puts the answer of a write in each list that the page holds, so the screen
 * changes with the answer and not with the next read. A deleted one leaves.
 */
export function putAutomation(client: QueryClient, automation: Automation) {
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
