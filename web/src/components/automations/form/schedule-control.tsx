// When an automation runs, as controls (automations spec 5.15): once, each
// few hours in a window, each day, each weekday, some days of the week, or a
// cron rule.
import { Toggle } from "@base-ui/react/toggle"
import { ruleWords } from "@platform/automations/trigger"
import { CalendarClockIcon, ClockIcon } from "lucide-react"
import * as React from "react"

import { FieldProblem, FormButton, SmallInput } from "./form-parts"
import { useForm } from "./form-view"
import { dateIn, slowerRule } from "@/api/automation-form"
import { runTimes } from "@/api/automation-summary"
import {
  DAY_NAMES,
  daysOf,
  HOUR_STEPS,
  PRESETS,
  toggleDay,
  withHours,
  withPreset,
  type HourStep,
} from "@/api/schedule-parts"
import { ChoiceControl } from "@/components/settings-row"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

/** From Monday, as the owner's week starts. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const

function Line({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground max-md:gap-x-2.5">
      <span aria-hidden className="w-8.5 shrink-0">
        {label}
      </span>
      {children}
    </div>
  )
}

function Days({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const on = daysOf(value)
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap gap-1 max-md:w-full max-md:flex-nowrap"
    >
      {WEEK.map((day) => (
        <Toggle
          key={day}
          aria-label={DAY_NAMES[day]}
          data-day={day}
          pressed={on.includes(day)}
          onPressedChange={() => onChange(toggleDay(value, day))}
          className="h-7 min-w-10.5 rounded-md border border-input px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-pressed:border-primary data-pressed:bg-primary data-pressed:text-primary-foreground max-md:h-11 max-md:min-w-0 max-md:flex-1 max-md:px-0 pointer-coarse:h-11"
        >
          {DAY_NAMES[day]?.slice(0, 3)}
        </Toggle>
      ))}
    </div>
  )
}

function HourPick({
  label,
  value,
  minute,
  hours,
  onChange,
}: {
  label: string
  value: number
  minute: number
  hours: readonly number[]
  onChange: (hour: number) => void
}) {
  const items = hours.map((hour) => ({
    value: String(hour),
    label: new Date(2026, 0, 5, hour, minute).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    }),
  }))
  return (
    // The words of the line are muted, and the value is not.
    <div className="text-foreground">
      <Select
        items={items}
        value={String(value)}
        onValueChange={(next) => {
          if (next !== null) onChange(Number(next))
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={label}
          className="data-[size=sm]:max-md:h-11 data-[size=sm]:pointer-coarse:h-11"
        >
          <ClockIcon aria-hidden />
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          width="content"
          align="start"
          alignItemWithTrigger={false}
        >
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              className="pointer-coarse:min-h-11"
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index)

export function ScheduleControl() {
  const { values, change, now, problems, settings, applyRule } = useForm()
  const { schedule, timeZone, trigger } = values
  const set = (next: Partial<typeof schedule>) =>
    change({ schedule: { ...schedule, ...next } })
  const time = (
    <SmallInput
      type="time"
      aria-label="Time"
      value={schedule.time}
      onChange={(event) => set({ time: event.target.value })}
    />
  )
  const slower =
    problems.schedule?.tooOften === true && trigger !== null
      ? slowerRule(trigger, settings, now)
      : null
  return (
    <div className="flex w-full flex-col gap-2 max-md:gap-3">
      <div
        // The six picks share the width. A phone has no room for one row.
        className="*:w-full max-md:*:grid max-md:*:grid-cols-3 max-md:*:[&>button]:h-11 md:*:[&>button]:flex-1"
      >
        <ChoiceControl
          label="Repeats"
          value={schedule.preset ?? ""}
          choices={PRESETS}
          onChange={(preset) => {
            if (preset !== "")
              change({ schedule: withPreset(schedule, preset) })
          }}
        />
      </div>
      {schedule.preset === "once" && (
        <Line label="On">
          <SmallInput
            type="date"
            aria-label="Date"
            value={schedule.date}
            min={dateIn(now, timeZone)}
            max="2036-12-31"
            onChange={(event) => set({ date: event.target.value })}
          />
          <span aria-hidden>at</span>
          {time}
        </Line>
      )}
      {schedule.preset === "hourly" && (
        <>
          <Line label="Every">
            <div className="max-md:grow max-md:*:w-full max-md:*:[&>button]:h-11 max-md:*:[&>button]:flex-1">
              <ChoiceControl
                label="Hours between two runs"
                value={String(schedule.every)}
                choices={HOUR_STEPS.map((step) => ({
                  value: String(step),
                  label: String(step),
                }))}
                onChange={(every) =>
                  change({
                    schedule: withHours(schedule, {
                      every: Number(every) as HourStep,
                    }),
                  })
                }
              />
            </div>
            <span aria-hidden>{schedule.every === 1 ? "hour" : "hours"}</span>
          </Line>
          <Line label="From">
            <HourPick
              label="First hour"
              value={schedule.from}
              minute={schedule.minute}
              hours={range(0, schedule.to)}
              onChange={(from) => set({ from })}
            />
            <span aria-hidden>to</span>
            <HourPick
              label="Last hour"
              value={schedule.to}
              minute={schedule.minute}
              hours={range(schedule.from, 23)}
              onChange={(to) => set({ to })}
            />
          </Line>
          <Line label="On">
            <Days
              label="Days"
              value={schedule.hourDays}
              onChange={(hourDays) => set({ hourDays })}
            />
          </Line>
        </>
      )}
      {(schedule.preset === "daily" || schedule.preset === "weekdays") && (
        <Line label="At">{time}</Line>
      )}
      {schedule.preset === "weekly" && (
        <>
          <Line label="On">
            <Days
              label="Days"
              value={schedule.weekDays}
              onChange={(weekDays) => set({ weekDays })}
            />
          </Line>
          <Line label="At">{time}</Line>
        </>
      )}
      {schedule.preset === "custom" && <CustomRule />}
      <FieldProblem field="schedule" />
      {slower !== null && (
        <FormButton
          variant="outline"
          data-command="use-slower-rule"
          className="self-start"
          onClick={() => applyRule(slower.trigger)}
        >
          {slowerWords(slower.every)}
        </FormButton>
      )}
    </div>
  )
}

export const slowerWords = (every: HourStep | null) =>
  every === null
    ? "Make it one run an hour"
    : every === 1
      ? "Make it every hour"
      : `Make it every ${every} hours`

/** A cron rule, with its words and its next times under it. */
function CustomRule() {
  const { values, change, now, device } = useForm()
  const { schedule, trigger } = values
  const times = trigger === null ? [] : runTimes(trigger, now, device)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <SmallInput
          aria-label="Cron rule"
          value={schedule.cron}
          placeholder="0 9 * * 1-5"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={trigger === null}
          onChange={(event) =>
            change({
              schedule: {
                ...schedule,
                cron: event.target.value,
                written: true,
              },
            })
          }
          // oxlint-disable-next-line shadcn/no-restyle -- a cron rule reads by its columns, so it is in the mono font
          className="w-50 font-mono"
        />
        <span className="font-mono text-xs text-muted-foreground">
          minute hour day month weekday
        </span>
      </div>
      {trigger !== null && (
        <div
          data-part="rule-words"
          className="flex gap-2 rounded-lg bg-muted/70 px-3 py-2.5"
        >
          <CalendarClockIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          />
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-ui leading-4.5 font-medium">
              {ruleWords(trigger)}
            </p>
            {times.length > 0 && (
              <p className="text-xs leading-4.5 text-muted-foreground num">
                Next: {times.map(({ time }) => time).join(" · ")}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
