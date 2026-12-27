// The form of an automation (automations spec 5.15).
import {
  automationSettingsSchema,
  type AutomationDraft,
  type AutomationTrigger,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import {
  emptyForm,
  patchOf,
  problemsOf,
  slowerRule,
  valuesOf,
  withDraft,
  withHand,
  withRunner,
  withText,
  type FormBase,
  type FormHand,
  type FormState,
} from "./automation-form"
import { lostPlaceOf } from "./automation-options"
import { runTimes, summaryOf } from "./automation-summary"
import { formOfTrigger, withPreset } from "./schedule-parts"

const timeZone = "America/New_York"
const now = Date.parse("2027-01-04T15:00Z")
const cron = (rule: string): AutomationTrigger => ({
  kind: "time",
  rule: { type: "cron", cron: rule, timeZone },
})
const settings = automationSettingsSchema.parse({
  limits: { minGapMs: 3_600_000, runsPerDay: 24, active: 20 },
  defaults: { result: "fresh_session", quiet: true },
  modes: { claude: "acceptEdits" },
})
const base: FormBase = {
  kind: "run",
  name: "Write my standup",
  prompt: "Write my standup from the commits of yesterday.",
  trigger: cron("0 9 * * 1-5"),
  timeZone,
  place: { folder: "/home/user/web", repository: "acme/web" },
  runner: "runner-1",
  model: { provider: "claude", model: "", effort: null },
  result: "fresh_session",
  quiet: true,
  mode: "acceptEdits",
  cap: 24,
}
const draft: AutomationDraft = {
  fields: { kind: "run", name: "Tidy up", trigger: cron("0 18 * * *") },
  guesses: [],
  unread: [],
}
const values = (form: FormState, over = base) =>
  valuesOf(over, form, settings, now, true)
const changed = (hand: FormHand) => withHand(emptyForm, hand, base, true)
const names = {
  runner: () => "This Mac",
  model: () => "Opus",
  thread: null,
}
const summary = (form: FormState) =>
  summaryOf(values(form), names)
    .map(({ text }) => text)
    .join("")

test("a change of a field leaves the old summary in view", () => {
  const before = summary(emptyForm)
  const every = formOfTrigger(base.trigger, "2027-01-05")
  const changes: FormHand[] = [
    { name: "Another name" },
    { schedule: { ...every, time: "07:30" } },
    { timeZone: "Asia/Tokyo" },
    { place: null },
    { model: { provider: "codex", model: "", effort: null } },
    { result: "new_thread" },
    { quiet: false },
    { mode: "plan" },
  ]
  for (const change of changes) {
    expect(summary(changed(change))).not.toBe(before)
  }
  const trigger = values(
    changed({ schedule: { ...every, time: "07:30" } }),
  ).trigger
  expect(trigger).toEqual(cron("30 7 * * 1-5"))
})

test("a new sentence drops a change by hand with no word", () => {
  const form = withDraft(
    changed({ name: "Mine", quiet: false }),
    draft,
    base,
    false,
  )
  expect(values(form)).toMatchObject({
    name: "Mine",
    quiet: false,
    trigger: cron("0 18 * * *"),
  })
  // The sentence says nothing about quiet runs, so only the name differs.
  expect(form.clash).toEqual(["name"])
})

test("a deleted sentence still changes the automation", () => {
  const read = withDraft({ ...emptyForm, text: "at 6" }, draft, base, true)
  expect(patchOf(values(read), base)).not.toEqual({})
  expect(patchOf(values(withText(read, "")), base)).toEqual({})
})

test("a save puts back what another device changed", () => {
  const form = changed({ name: "Mine" })
  const live = { ...base, quiet: false, trigger: cron("0 7 * * *") }
  expect(patchOf(values(form, live), live)).toEqual({ name: "Mine" })
})

test("a rule that no control shows changes with another field", () => {
  const odd = { ...base, trigger: cron("*/45 9-17 1,15 * *") }
  const form = changed({ name: "Mine" })
  expect(values(form, odd)).toMatchObject({
    trigger: odd.trigger,
    schedule: { preset: "custom", cron: "*/45 9-17 1,15 * *" },
  })
  const custom = formOfTrigger(odd.trigger, "2027-01-05")
  // A look at another preset does not lose the rule.
  const back = withPreset(withPreset(custom, "daily"), "custom")
  expect(patchOf(values(changed({ schedule: back }), odd), odd)).toEqual({})
})

test("the limit message gives no rule that the limits allow", () => {
  const often = cron("*/15 8-18 * * 1-5")
  const problems = problemsOf(
    { ...values(emptyForm), trigger: often },
    settings,
    base,
    now,
  )
  expect(problems.schedule).toMatchObject({ tooOften: true })
  expect(slowerRule(often, settings, now)?.trigger).toEqual(
    cron("0 8-18 * * 1-5"),
  )
  const strict = { limits: { ...settings.limits, minGapMs: 7_200_000 } }
  expect(slowerRule(often, strict, now)?.every).toBe(2)
})

test("the way out of the limit adds hours to the rule", () => {
  const out = (rule: string) => slowerRule(cron(rule), settings, now)?.trigger
  expect(out("*/15 9 * * *")).toEqual(cron("0 9 * * *"))
  expect(out("*/15 9,12 * * 1")).toEqual(cron("0 9,12 * * 1"))
  expect(out("*/15 */2 * * *")).toEqual(cron("0 */2 * * *"))
})

test("a new time of a one-time rule moves its date", () => {
  const once: AutomationTrigger = {
    kind: "time",
    rule: { type: "once", at: "2027-03-01T09:00", timeZone },
  }
  const schedule = formOfTrigger(once, "2027-01-05")
  expect(
    values(changed({ schedule: { ...schedule, time: "10:00" } })).trigger,
  ).toEqual({ ...once, rule: { ...once.rule, at: "2027-03-01T10:00" } })
})

test("a second look at Custom brings back an old time", () => {
  const daily = formOfTrigger(cron("0 9 * * *"), "2027-01-05")
  const seen = withPreset(withPreset(daily, "custom"), "daily")
  expect(withPreset({ ...seen, time: "10:00" }, "custom").cron).toBe(
    "0 10 * * *",
  )
})

test("a look at another Mac and back loses the repository", () => {
  const away = withRunner(
    emptyForm,
    "runner-2",
    values(emptyForm),
    () => null,
    base,
    true,
  )
  expect(values(away).place).toBeNull()
  const home = withRunner(
    away,
    "runner-1",
    values(away),
    () => null,
    base,
    true,
  )
  expect(patchOf(values(home), base)).toEqual({})
})

test("a Mac with an untrusted copy of the repository reads as one with none", () => {
  const place = { repository: "acme/web", folder: "/home/user/web" }
  const there = { folder: place.folder, label: "web", trusted: false }
  const why = (repository: string) =>
    lostPlaceOf(place, [{ ...there, repository }])?.why
  expect(why("acme/web")).toBe("untrusted")
  // The same path on another Mac says nothing about the repository.
  expect(why("acme/api")).toBe("unknown")
})

test("a zone in a new sentence goes away with no word", () => {
  const form = withDraft(
    changed({ timeZone: "Asia/Tokyo" }),
    draft,
    base,
    false,
  )
  expect(form.clash).toEqual(["timeZone"])
})

test("a time that a clock change skips shows as if it were there", () => {
  const spring = Date.parse("2027-03-13T12:00Z")
  const [skipped, after] = runTimes(cron("30 2 * * *"), spring, timeZone)
  expect(skipped).toMatchObject({ time: "Tomorrow, 3:00 AM" })
  expect(skipped?.note).toContain("2:30 AM")
  expect(after?.note).toBeNull()
  // A zone other than the one of the device shows both clocks.
  const [there] = runTimes(cron("0 9 * * *"), now, "Europe/Paris")
  expect(there?.note).toContain("3:00 PM")
})
