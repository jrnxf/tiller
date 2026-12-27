// The receipts of a thread (automations spec 5.12): each `automation.link`
// entry as plain data, for the card in the thread view.
import {
  automationLinkEventSchema,
  type AutomationFields,
  type AutomationLinkEvent,
} from "../protocol"

import type { ThreadEntry } from "./thread-log"

/** What a tool call of the thread did to one automation. */
export type AutomationReceipt = {
  /** The `seq` of its entry. */
  seq: number
  at: number | null
  /** The id of the automation. */
  automation: string
  act: AutomationLinkEvent["act"]
  after: AutomationFields
  /** The fields before the act. Null when nothing was before it. */
  before: AutomationFields | null
  /** The tool call that did it. The card takes the place of its step. */
  toolUseId: string | null
}

/** The receipt of an entry, or null for an entry that is none. */
export function automationReceiptOf({
  seq,
  at,
  event,
}: ThreadEntry): AutomationReceipt | null {
  if ((event.type as string) !== "automation.link") return null
  const parsed = automationLinkEventSchema.safeParse(event)
  if (!parsed.success) return null
  const { automation, act, after, before, toolUseId } = parsed.data
  return {
    seq,
    at,
    automation,
    act,
    after,
    before: before ?? null,
    toolUseId: toolUseId ?? null,
  }
}

/**
 * The newest receipt of each automation, by its id. Only that one shows as a
 * card: each one before it folds and points at it.
 */
export function newestReceipts(
  entries: readonly ThreadEntry[],
): Map<string, AutomationReceipt> {
  const newest = new Map<string, AutomationReceipt>()
  for (const entry of entries) {
    const receipt = automationReceiptOf(entry)
    if (receipt !== null) newest.set(receipt.automation, receipt)
  }
  return newest
}
