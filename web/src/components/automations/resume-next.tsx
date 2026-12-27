// What a resume gives: the next time of a paused automation. The service
// sends none while it is paused. This file brings the due times (croner), so
// a paused card loads it by itself.
import { nextDueTimes } from "@platform/automations/trigger"

import { nextTimes, triggerOf, zoneOf } from "@/api/receipt-view"

import type { ShownFields } from "@/api/receipt-view"

export function ResumeNext({
  shown,
  now,
}: {
  shown: ShownFields
  now: number
}) {
  const trigger = triggerOf(shown)
  if (trigger?.kind !== "time") return null
  const due = nextDueTimes(trigger, new Date(now), 1).map(({ at }) => at)
  const next = nextTimes(due, zoneOf(shown), now)
  if (next === null) return "Its time has passed. Edit gives it a new one."
  const time = `${next.time.slice(0, 1).toLowerCase()}${next.time.slice(1)}`
  const days = /^(today|tomorrow)/.test(time)
  return `If you resume now: ${days ? time : next.time}, ${next.zone}`
}
