// The pushes of automations. The channel of the caller sends them.

import type { AutomationRecord } from "./record"

export type AutomationPush = {
  title: string
  body: string
  /** The page that opens on a tap: a path of the UI. */
  url: string
}

/** The detail view of an automation. A route of web/src/router.tsx. */
export const automationUrl = (id: string) => `/automations/${id}`

/** The push of due times or events that started no run. */
export function missedPush(
  automation: Pick<AutomationRecord, "id" | "name">,
  why: string,
): AutomationPush {
  return {
    title: automation.name,
    body: `Missed. ${why}`,
    url: automationUrl(automation.id),
  }
}
