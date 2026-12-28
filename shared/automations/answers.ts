// An automation and its runs as the API answers them (automations spec 5.14).
import { describeTrigger } from "./trigger"

import type { Automation, AutomationRun } from "@jrnxf/tiller/chat/protocol"

import type { AutomationRecord } from "./record"
import type { AutomationRunRecord } from "./run"

export function runAnswer(row: AutomationRunRecord, now: Date): AutomationRun {
  return {
    id: row.id,
    dueAt: row.dueAt.getTime(),
    dueTo: row.dueTo?.getTime() ?? null,
    count: row.count,
    outcome: row.outcome,
    reason: row.reason,
    detail: row.detail,
    startedAt: row.startedAt?.getTime() ?? null,
    endedAt: row.endedAt?.getTime() ?? null,
    lateMs: row.lateMs,
    // The clock that wrote it can be ahead.
    waitsSince:
      row.waitsSince === null
        ? null
        : Math.min(row.waitsSince.getTime(), now.getTime()),
    waitedMs: row.waitedMs,
    thread: row.thread,
    by: row.by === "owner" ? "owner" : "trigger",
    events: row.events,
    eventWords: row.eventWords,
    catchUp: row.catchUp,
  }
}

export function automationAnswer(
  record: AutomationRecord,
  lastRun: AutomationRunRecord | undefined,
  github: { eventTrouble: string | null; eventReadAt: number | null },
  now: Date,
): Automation {
  // Only the rules of the events read this time.
  const { eventsSince: _, ...fields } = record
  const { words, next } = describeTrigger(record.trigger, now)
  return {
    ...fields,
    words,
    nextAt: record.nextAt?.getTime() ?? null,
    next: record.nextAt === null ? [] : next.map((slot) => slot.at),
    noteAt: record.noteAt?.getTime() ?? null,
    createdAt: record.createdAt.getTime(),
    updatedAt: record.updatedAt.getTime(),
    deletedAt: record.deletedAt?.getTime() ?? null,
    ...github,
    lastRun: lastRun === undefined ? null : runAnswer(lastRun, now),
  }
}
