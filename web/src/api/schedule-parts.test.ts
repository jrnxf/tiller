// The controls of a time rule (automations spec 5.15).
import {
  cronProblem,
  type AutomationTrigger,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import {
  HOUR_STEPS,
  partsOf,
  triggerOfParts,
  withRepeat,
} from "./schedule-parts"

const timeZone = "America/New_York"
const cron = (rule: string): AutomationTrigger => ({
  kind: "time",
  rule: { type: "cron", cron: rule, timeZone },
})

test("a save of the editor with no change makes another schedule", () => {
  const same = [
    "0 9 * * 1-5",
    "30 8-18/2 * * 1-5",
    "0 * * * *",
    "15 */4 * * 0,6",
    "0 0 * * *",
    "5 7 * * 1,3,5",
    // No control shows these, so they stay as they are.
    "*/30 * * * *",
    "0 9 1 * *",
    "0 9,17 * * *",
    "0 9 * * 1-5/2",
    "0 */5 * * *",
  ]
  for (const rule of same) {
    expect(triggerOfParts(partsOf(cron(rule)))).toEqual(cron(rule))
  }
  // The same days in another form.
  expect(partsOf(cron("0 9 * * 1,2,3,4,5"))).toMatchObject({ days: "1-5" })
  expect(partsOf(cron("0 9 * * 6-7"))).toMatchObject({ days: "0,6" })
  expect(partsOf(cron("0 9 * * 7"))).toMatchObject({ days: "0" })
  const once: AutomationTrigger = {
    kind: "time",
    rule: { type: "once", at: "2027-03-01T09:00", timeZone },
  }
  expect(triggerOfParts(partsOf(once))).toEqual(once)
})

test("a date with a year of 6 digits ends the page with an error", () => {
  const parts = { repeat: "once", date: "20275-03-01", time: "09:00" } as const
  expect(triggerOfParts({ ...parts, timeZone })).toBeNull()
})

test("a change of the repeat moves the time, the days or the zone", () => {
  const daily = partsOf(cron("30 7 * * 1-5"))
  const hours = withRepeat(daily, "every-2", "2027-03-01")
  expect(triggerOfParts(hours)).toEqual(cron("30 7-18/2 * * 1-5"))
  expect(withRepeat(hours, "daily", "2027-03-01")).toEqual(daily)
  const late = withRepeat(partsOf(cron("0 20 * * *")), "every-1", "2027-03-01")
  const { rule } = triggerOfParts(late) ?? cron("bad")
  expect(rule.type === "cron" && cronProblem(rule.cron)).toBeNull()
})

test("every 12 hours runs once a day", () => {
  for (const every of HOUR_STEPS) {
    for (let hour = 0; hour < 24; hour += 1) {
      const daily = partsOf(cron(`0 ${hour} * * *`))
      const parts = withRepeat(daily, `every-${every}`, "2027-03-01")
      if (parts.repeat !== "hours") throw new Error("not hours")
      expect(parts.from + every).toBeLessThanOrEqual(parts.to)
      // The hour of before is still one of its hours.
      expect((hour - parts.from) % every).toBe(0)
    }
  }
})
