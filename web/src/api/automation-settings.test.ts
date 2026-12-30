// The settings of automations in the settings dialog (automations spec 5.10).
import {
  automationSettingsSchema,
  type Automation,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { brokenLimits } from "./automation-settings"

const NOW = Date.UTC(2026, 11, 25, 15, 18)

const automation = (
  name: string,
  cron: string,
  more: Partial<Automation> = {},
) =>
  ({
    kind: "run",
    name,
    trigger: { kind: "time", rule: { type: "cron", cron, timeZone: "UTC" } },
    state: "active",
    provider: "claude",
    permissionMode: "acceptEdits",
    dailyCap: 96,
    ...more,
  }) as Automation

test("a lower limit leaves an automation that breaks it with no notice", () => {
  const all = [
    automation("quarters", "*/15 * * * *"),
    automation("halves of an hour", "0,30 9 * * *"),
    automation("hourly", "0 * * * *"),
    // Its own cap skipped the same times before the limit went down.
    automation("hourly, capped", "0 * * * *", { dailyCap: 6 }),
    automation("daily", "0 9 * * *", { permissionMode: "auto" }),
    automation("on an event", "", {
      trigger: {
        kind: "event",
        source: "github",
        event: "issue.opened",
        filter: { repository: "acme/web" },
      } as Automation["trigger"],
    }),
    automation("paused", "*/15 * * * *", { state: "paused" }),
    automation("a reminder", "* * * * *", { kind: "reminder" }),
  ]
  const broken = (
    minGapMs: number,
    runsPerDay: number,
    active: number,
  ): Record<string, unknown> => {
    const settings = automationSettingsSchema.parse({
      limits: { minGapMs, runsPerDay, active },
      defaults: { result: "fresh_session", quiet: true },
      modes: { claude: "acceptEdits" },
    })
    const { over, ...lists } = brokenLimits(all, settings, NOW)
    return {
      over,
      ...Object.fromEntries(
        Object.entries(lists).map(([key, of]) => [
          key,
          of.map(({ name }) => name),
        ]),
      ),
    }
  }

  expect(broken(15 * 60_000, 96, 6)).toEqual({
    tooClose: [],
    tooMany: [],
    over: 0,
    tooWide: ["daily"],
  })
  expect(broken(60 * 60_000, 12, 4)).toEqual({
    tooClose: ["quarters", "halves of an hour"],
    tooMany: ["quarters", "hourly"],
    over: 2,
    tooWide: ["daily"],
  })
})
