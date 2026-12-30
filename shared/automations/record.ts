// An automation, as each store gives it to the rules.

import type {
  AutomationMaker,
  AutomationResult,
  AutomationTrigger,
  ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

export type AutomationKind = "reminder" | "run"
export type AutomationState = "active" | "paused" | "ended"

export type AutomationRecord = {
  id: string
  kind: AutomationKind
  name: string
  prompt: string
  trigger: AutomationTrigger
  state: AutomationState
  /**
   * The next due time. Null while paused, ended or deleted, and always null
   * for an event trigger.
   */
  nextAt: Date | null
  runner: string | null
  place: ThreadPlace | null
  result: AutomationResult | null
  thread: string | null
  provider: string | null
  model: string | null
  effort: string | null
  permissionMode: string | null
  quiet: boolean | null
  dailyCap: number | null
  note: string | null
  noteAt: Date | null
  madeBy: AutomationMaker
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  /** The last resume or change of the trigger. No older event starts it. */
  eventsSince: Date | null
}
