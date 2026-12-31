// The editor in the place of a receipt (automations spec 5.15): the sentence
// first, then what tiller reads, with a control for each part of it. A save
// sends only what changed.
//
// It brings `cronstrue` and `croner`, so the card loads it at the first Edit.
import { modeName } from "@jrnxf/tiller/chat/client"
import {
  automationDraftAnswerSchema,
  isWiderMode,
  noDraft,
  NO_EVENT_REPOSITORY_LINE,
  rankedModesOf,
  readsSentences,
  zoneWords,
  type Automation,
  type AutomationDraftAnswer,
  type AutomationPatch,
  type AutomationResult,
  type AutomationTrigger,
} from "@jrnxf/tiller/chat/protocol"
import {
  AutomationError,
  checkRunRule,
  dueAfter,
} from "@shared/automations/limits"
import { ownerModeOf } from "@shared/automations/modes"
import { describeTrigger, dueTimesUntil } from "@shared/automations/trigger"
import { useQuery } from "@tanstack/react-query"
import { CalendarClockIcon, PencilIcon } from "lucide-react"
import * as React from "react"

import {
  Acts,
  FOOT,
  NOTE,
  ReceiptFrame,
  ReceiptHead,
  ReceiptButton,
} from "./receipt-parts"
import { automationSettingsQuery } from "@/api/automations"
import { nextTimes, ownZone } from "@/api/receipt-view"
import {
  DAY_PICKS,
  daysLabel,
  HOUR_STEPS,
  partsOf,
  repeatOf,
  triggerOfParts,
  withRepeat,
  type Repeat,
  type ScheduleParts,
} from "@/api/schedule-parts"
import { readSentence, useSentenceDraft } from "@/api/use-sentence-draft"
import { usePlaceName } from "@/app/thread-list"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { useClockValue, useNearClock } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { ThreadAutomations } from "./thread-automations"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const RESULTS: readonly AutomationResult[] = [
  "new_thread",
  "continue",
  "fresh_session",
]

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** `2027-03-01` in a zone. */
function dateIn(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

const scheduleOf = (trigger: AutomationTrigger) => ({
  // No control shows an event yet: the card shows its words.
  parts: trigger.kind === "time" ? partsOf(trigger) : null,
  trigger,
})

const hourLabel = (hour: number) =>
  new Date(2026, 0, 5, hour).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })

/** The most runs in one day of the rule, over the next 8 days. */
function runsADay(trigger: AutomationTrigger, now: number): number {
  const days = new Map<string, number>()
  const due = dueTimesUntil(trigger, new Date(now), new Date(now + 8 * DAY))
  for (const { key } of due) {
    const day = key.slice(0, 10)
    days.set(day, (days.get(day) ?? 0) + 1)
  }
  return Math.max(0, ...days.values())
}

export function ReceiptEditor({
  automation,
  automations,
  onClose,
}: {
  automation: Automation
  automations: ThreadAutomations
  onClose: () => void
}) {
  // The values when the editor opened. A save of this card changes them, and
  // a change of another device must not move the controls under the owner.
  const [base] = React.useState(automation)
  const run = base.kind === "run"
  const { data: settings, isPending } = useQuery({
    ...automationSettingsQuery(automations.machine.key ?? ""),
    enabled: automations.machine.key !== null,
  })
  // The trigger stays as it is until a control or a sentence gives another
  // one: the controls can write the same days in another form.
  const [{ parts, trigger }, setSchedule] = React.useState<{
    parts: ScheduleParts | null
    trigger: AutomationTrigger | null
  }>(() => scheduleOf(base.trigger))
  const [result, setResult] = React.useState(base.result)
  const [mode, setMode] = React.useState(base.permissionMode)
  const [text, setText] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // A control gave the time after the text did, so the text does not count.
  const [picked, setPicked] = React.useState(false)
  const now = useClockValue((at) => Math.floor(at / MINUTE)) * MINUTE

  const refusal = React.useMemo(() => {
    if (trigger === null) return "Choose a date and a time."
    // The rule of now is good, also when the limits changed since.
    if (same(trigger, base.trigger)) return null
    try {
      dueAfter(trigger, new Date(now))
      if (run && settings !== undefined) {
        checkRunRule(trigger, settings.limits, new Date(now))
      }
      return null
    } catch (problem) {
      if (problem instanceof AutomationError) return problem.message
      throw problem
    }
  }, [trigger, base.trigger, now, run, settings])

  const save = async (): Promise<Automation> => {
    if (trigger === null || refusal !== null) {
      throw new Error(refusal ?? "Choose a date and a time.")
    }
    const patch: AutomationPatch = {
      ...(!same(trigger, base.trigger) && { trigger }),
      ...(result !== null && result !== base.result && { result }),
      ...(mode !== null &&
        mode !== base.permissionMode && { permissionMode: mode }),
    }
    if (Object.keys(patch).length > 0) {
      setSaving(true)
      try {
        await automations.change(base.id, patch)
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : String(problem))
        throw problem
      } finally {
        setSaving(false)
      }
    }
    onClose()
    return base
  }

  const placeName = usePlaceName()
  const { reader } = automations
  const provider = base.provider ?? reader.provider ?? ""
  const runner = base.runner ?? reader.runner ?? ""
  const field = useSentenceDraft({
    placeName,
    defaults: {
      runner,
      runnerName: automations.runnerName(runner),
      provider,
      model: base.model ?? "",
      place: base.place ?? undefined,
      madeBy: { kind: "page" },
    },
    limits: settings?.limits ?? null,
    read: async (said, signal) =>
      overBase(
        base,
        await readSentence(
          // A time with no zone keeps the zone of the automation.
          // An event with no repository keeps the one of the trigger.
          {
            runner,
            provider,
            timeZone: parts?.timeZone ?? ownZone(),
            place:
              base.trigger.kind === "event"
                ? { repository: base.trigger.filter.repository }
                : (base.place ?? undefined),
          },
          said,
          signal,
        ),
      ),
    create: save,
    openForm: () => {},
    created: () => {},
    failed: () => {},
  })
  // What the sentence says goes into the controls, once for each read.
  const [taken, setTaken] = React.useState(field.draft)
  if (field.draft !== taken) {
    setTaken(field.draft)
    const read = field.draft?.fields
    if (read?.trigger !== undefined) setSchedule(scheduleOf(read.trigger))
    if (run && read?.result !== undefined) setResult(read.result)
    setError(null)
  }

  // A provider with no reader has no field: the controls do each change.
  const reads = readsSentences({
    kind: provider === "claude" || provider === "codex" ? provider : "acp",
  })
  const reading = field.state.phase === "reading"
  const unread = field.state.phase === "idle" && text.trim() !== ""
  // The notes of a sentence go once a control changed what it read.
  const notes =
    field.draft !== null &&
    (field.draft.fields.trigger === undefined ||
      trigger === field.draft.fields.trigger)
      ? (field.preview?.notes ?? []).filter(
          ({ kind }) => kind === "guess" || kind === "unread",
        )
      : []
  const pickParts = (next: ScheduleParts) => {
    setSchedule({ parts: next, trigger: triggerOfParts(next) })
    setPicked(true)
    setError(null)
  }
  const start = React.useRef<HTMLInputElement>(null)
  const form = React.useRef<HTMLFormElement>(null)
  // Edit took itself away, so the focus goes to the first control.
  React.useLayoutEffect(() => {
    const first =
      start.current ?? form.current?.querySelector<HTMLElement>("button")
    first?.focus({ preventScroll: true })
  }, [])
  const ids = React.useId()
  const most =
    trigger?.kind !== "time" || !run || trigger.rule.type === "once"
      ? 0
      : runsADay(trigger, now)
  const cap = base.dailyCap
  const capNote =
    most === 0 || cap === null
      ? null
      : most > cap
        ? `${most} runs a day are due, and only ${cap} of them start.`
        : `${most} ${most === 1 ? "run" : "runs"} a day, ${most === cap ? "at" : "under"} the cap of ${cap}.`
  const line = error ?? refusal

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape in any field of the form closes it
    <form
      ref={form}
      data-panel="automation-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (saving || reading) return
        // A text of one or two words is not read by itself.
        if (unread) field.submit()
        // The text was not read, and no control took its place: a save would
        // drop it with no word.
        else if (field.state.phase === "none" && !picked) {
          setError(
            "No time was read. Write it again, clear it, or use the controls.",
          )
        } else void save().catch(() => {})
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return
        event.stopPropagation()
        if (!saving) onClose()
      }}
    >
      <ReceiptFrame loading={false}>
        <ReceiptHead
          icon={PencilIcon}
          name={base.name}
          repository={base.place?.repository}
          label={placeName(base.place)}
          kind={base.kind}
          state="Editing"
        />
        <div className="flex animate-in flex-col gap-3.5 border-t p-3.5 duration-150 fade-in-0">
          {reads && (
            <div className="flex flex-col gap-2">
              <label
                htmlFor={`${ids}-when`}
                className="text-ui leading-snug font-medium"
              >
                When should it run?
              </label>
              <Input
                ref={start}
                id={`${ids}-when`}
                value={text}
                placeholder="Every weekday at 9"
                autoComplete="off"
                aria-describedby={`${ids}-help`}
                className="@max-md/receipt:h-11"
                onChange={(event) => {
                  setText(event.target.value)
                  setError(null)
                  setPicked(false)
                  field.setText(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) {
                    return
                  }
                  if (saving) {
                    event.preventDefault()
                    return
                  }
                  // An Enter reads the text first, and the next one saves
                  // what shows. After a change of a control, the form saves
                  // the controls.
                  const asRead =
                    field.state.phase === "shown" &&
                    field.preview?.create !== null &&
                    trigger === field.draft?.fields.trigger
                  if (!unread && !reading && !asRead) return
                  event.preventDefault()
                  field.submit()
                }}
              />
              <p
                id={`${ids}-help`}
                role={field.state.phase === "none" ? "status" : undefined}
                className="text-xs text-muted-foreground"
              >
                {field.state.phase === "none"
                  ? field.state.message
                  : "Write it in words, or paste a cron rule."}
              </p>
            </div>
          )}
          <div
            data-part="summary"
            aria-busy={reading}
            className="relative flex flex-col gap-2.5 rounded-lg border bg-subtle px-3 py-2.5"
          >
            <div
              className={cn("flex flex-col gap-2.5", reading && "invisible")}
            >
              {/* The times count seconds, so they stay out of the live parts. */}
              <p
                aria-live="polite"
                className="text-sm leading-5 font-medium text-pretty"
              >
                {trigger === null
                  ? "No time yet"
                  : describeTrigger(trigger, new Date(now)).words}
              </p>
              {trigger !== null && <Times trigger={trigger} now={now} />}
              <div
                aria-live="polite"
                className="flex flex-col gap-2.5 empty:absolute"
              >
                {notes.map((note) => (
                  <p
                    key={note.key}
                    className="text-xs text-pretty text-muted-foreground"
                  >
                    {note.text}
                  </p>
                ))}
              </div>
            </div>
            {parts !== null && (
              <Controls
                parts={parts}
                base={base.trigger}
                now={now}
                hidden={reading}
                onChange={pickParts}
              />
            )}
            {reading && <ReadingSkeleton text={text} />}
          </div>
          {run && (
            <div className="grid grid-cols-2 gap-3 @max-md/receipt:grid-cols-1">
              {result !== null && (
                <Pick
                  label="Result"
                  value={result}
                  options={RESULTS.map((value) => ({
                    value,
                    label: resultPick(value, base, automations.threadId),
                  }))}
                  onChange={(value) => {
                    setResult(value)
                    setError(null)
                  }}
                />
              )}
              <ModePick
                provider={provider}
                mode={mode}
                limit={
                  settings === undefined
                    ? null
                    : ownerModeOf(settings, provider)
                }
                disabled={isPending}
                onChange={(value) => {
                  setMode(value)
                  setError(null)
                }}
              />
            </div>
          )}
        </div>
        <div className={FOOT}>
          <p
            role={line === null ? undefined : "alert"}
            className={cn(
              NOTE,
              line === null
                ? "num @max-md/receipt:hidden"
                : "text-destructive @max-md/receipt:basis-full @max-md/receipt:px-1.5 @max-md/receipt:pt-1",
              reading && "invisible",
            )}
          >
            {line ?? capNote}
          </p>
          <Acts busy={saving}>
            <ReceiptButton
              type="button"
              variant="outline"
              data-command="cancel-automation-edit"
              // The save cannot be taken back once it is on its way.
              disabled={saving}
              focusableWhenDisabled
              onClick={onClose}
            >
              Cancel
            </ReceiptButton>
            <ReceiptButton
              type="submit"
              data-command="save-automation"
              // What the read gives must show before it is saved.
              disabled={reading || refusal !== null}
              focusableWhenDisabled
            >
              Save
            </ReceiptButton>
          </Acts>
        </div>
      </ReceiptFrame>
    </form>
  )
}

/**
 * The draft over the automation of now: only the time and the place of the
 * result count here, and each other field stays as it is.
 */
function overBase(
  base: Automation,
  answer: AutomationDraftAnswer,
): AutomationDraftAnswer {
  if (answer.state !== "read") return answer
  const { guesses, unread } = answer.draft
  const { trigger, event } = answer.draft.fields
  // A reminder has no result to put in a place.
  const result = base.kind === "run" ? answer.draft.fields.result : undefined
  const counts = (field: string | undefined) =>
    field === undefined ||
    field === "trigger" ||
    (field === "result" && base.kind === "run")
  if (trigger === undefined && result === undefined) {
    // Such as the mistake in a pasted cron rule.
    const problem = unread.find((part) => part.problem !== undefined)?.problem
    const none =
      event === undefined
        ? "No time was read. Use the controls."
        : NO_EVENT_REPOSITORY_LINE
    return noDraft("failed", problem ?? none)
  }
  return automationDraftAnswerSchema.parse({
    state: "read",
    draft: {
      fields: {
        kind: base.kind,
        name: base.name,
        prompt: base.prompt,
        ...(trigger !== undefined && { trigger }),
        ...(base.place !== null && { place: base.place }),
        ...(result !== undefined && { result }),
      },
      guesses: guesses.filter(({ field }) => counts(field)),
      unread: unread.filter(({ field }) => counts(field)),
    },
  })
}

function resultPick(
  value: AutomationResult,
  { thread }: Automation,
  here: string | undefined,
): string {
  if (value === "new_thread") return "A new thread"
  const where =
    thread === null
      ? "One thread"
      : thread === here
        ? "This thread"
        : "Its thread"
  return value === "continue"
    ? `${where}, continued`
    : `${where}, fresh session`
}

/** The next three times of a rule. */
function Times({ trigger, now }: { trigger: AutomationTrigger; now: number }) {
  const times = describeTrigger(trigger, new Date(now)).next.map(({ at }) => at)
  const clock = useNearClock(times)
  const timeZone = trigger.kind === "time" ? trigger.rule.timeZone : ownZone()
  if (times.length === 0) return null
  return (
    <ol
      aria-label={times.length === 1 ? "Next time" : "Next times"}
      className="flex flex-col gap-0.5 text-ui leading-5 text-muted-foreground num"
    >
      {times.map((at, index) => {
        const next = nextTimes([at], timeZone, clock)
        return next === null ? null : (
          <li
            key={at}
            className={cn(index === 0 && "font-medium text-foreground")}
          >
            <time dateTime={new Date(at).toISOString()}>{next.time}</time>
            {index === 0 && (
              <span className="ml-1.5 font-normal text-muted-foreground">
                {next.until}
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** Over the summary, so the card keeps its height while the read runs. */
function ReadingSkeleton({ text }: { text: string }) {
  return (
    <div
      role="status"
      className="absolute inset-0 flex animate-in flex-col gap-2.5 px-3 py-2.5 duration-150 fade-in-0"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">Reading “{text.trim()}”</span>
      </span>
      <Skeleton className="h-3.5 w-3/4" />
      <div className="flex flex-col gap-2 pt-1">
        <Skeleton className="h-3 w-1/3" />
        <Skeleton className="h-3 w-1/4" />
        <Skeleton className="h-3 w-1/4" />
      </div>
    </div>
  )
}

const REPEATS: readonly { value: Repeat; label: string }[] = [
  { value: "once", label: "Once" },
  ...HOUR_STEPS.map((step) => ({
    value: `every-${step}` as const,
    label: step === 1 ? "Every hour" : `Every ${step} hours`,
  })),
  { value: "daily", label: "Once a day" },
]

const HOURS = Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  label: hourLabel(hour),
}))

/** Each part that was read, as a control. */
function Controls({
  parts,
  base,
  now,
  hidden,
  onChange,
}: {
  parts: ScheduleParts
  base: AutomationTrigger
  now: number
  hidden: boolean
  onChange: (parts: ScheduleParts) => void
}) {
  const device = ownZone()
  const old = base.kind === "time" ? [base.rule.timeZone] : []
  const zones = [...new Set([parts.timeZone, ...old, device])]
  const repeats =
    parts.repeat === "custom"
      ? [...REPEATS, { value: "custom" as const, label: "A cron rule" }]
      : REPEATS
  return (
    <div
      role="group"
      aria-label="Read as"
      className={cn(
        "flex flex-wrap items-center gap-1.5 border-t pt-2.5",
        hidden && "invisible",
      )}
    >
      <span aria-hidden className="mr-0.5 text-xs text-muted-foreground">
        Read as
      </span>
      <Small
        label="Repeat"
        value={repeatOf(parts)}
        options={repeats}
        onChange={(repeat) =>
          onChange(withRepeat(parts, repeat, dateIn(now + DAY, parts.timeZone)))
        }
      />
      {(parts.repeat === "daily" || parts.repeat === "hours") && (
        <Small
          label="Days"
          value={parts.days}
          options={
            DAY_PICKS.some(({ value }) => value === parts.days)
              ? DAY_PICKS
              : [
                  { value: parts.days, label: daysLabel(parts.days) },
                  ...DAY_PICKS,
                ]
          }
          onChange={(days) => onChange({ ...parts, days })}
        />
      )}
      {parts.repeat === "once" && (
        <SmallInput
          type="date"
          aria-label="Date"
          value={parts.date}
          min={dateIn(now, parts.timeZone)}
          max="2036-12-31"
          onChange={(event) => onChange({ ...parts, date: event.target.value })}
        />
      )}
      {(parts.repeat === "daily" || parts.repeat === "once") && (
        <SmallInput
          type="time"
          aria-label="Time"
          value={parts.time}
          onChange={(event) => onChange({ ...parts, time: event.target.value })}
        />
      )}
      {parts.repeat === "hours" && (
        <>
          <Small
            label="First hour"
            value={String(parts.from)}
            options={HOURS.slice(0, parts.to + 1)}
            onChange={(value) => onChange({ ...parts, from: Number(value) })}
          />
          <span aria-hidden className="text-xs text-muted-foreground">
            to
          </span>
          <Small
            label="Last hour"
            value={String(parts.to)}
            options={HOURS.slice(parts.from)}
            onChange={(value) => onChange({ ...parts, to: Number(value) })}
          />
        </>
      )}
      {parts.repeat === "custom" && (
        <code className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs">
          {parts.cron}
        </code>
      )}
      <Small
        label="Time zone"
        value={parts.timeZone}
        options={zones.map((value) => ({ value, label: zoneWords(value) }))}
        onChange={(timeZone) => onChange({ ...parts, timeZone })}
      />
    </div>
  )
}

function SmallInput(props: React.ComponentProps<typeof Input>) {
  return (
    <Input
      // oxlint-disable-next-line shadcn/no-restyle -- it stands in a row of small selects, so it has their box
      className="h-7 w-auto rounded-md px-2 @max-md/receipt:h-11 pointer-coarse:h-11"
      {...props}
    />
  )
}

type Option<Value extends string> = {
  value: Value
  label: string
  disabled?: boolean
}

function Small<Value extends string>({
  label,
  value,
  options,
  disabled = false,
  className,
  onChange,
}: {
  label: string
  value: Value
  options: readonly Option<Value>[]
  disabled?: boolean
  className?: string
  onChange: (value: Value) => void
}) {
  return (
    <Select
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next)
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={label}
        className={cn(
          "data-[size=sm]:@max-md/receipt:h-11 data-[size=sm]:pointer-coarse:h-11",
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent width="content" align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className="pointer-coarse:min-h-11"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** A control with its label above it. */
function Pick<Value extends string>({
  label,
  ...props
}: Omit<React.ComponentProps<typeof Small<Value>>, "className">) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span aria-hidden className="text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <Small label={label} className="w-full min-w-0" {...props} />
    </div>
  )
}

/**
 * The permission mode. A mode wider than the default of the owner shows, and
 * cannot be picked. An agent whose modes have no rank keeps its own.
 */
function ModePick({
  provider,
  mode,
  limit,
  disabled,
  onChange,
}: {
  provider: string
  mode: string | null
  /** The default mode of the owner. Null while it is not known. */
  limit: string | null
  disabled: boolean
  onChange: (mode: string) => void
}) {
  const modes = rankedModesOf(provider)
  if (modes === null || mode === null) return null
  const options = (modes.includes(mode) ? modes : [mode, ...modes]).map(
    (value) => {
      const wide =
        limit !== null &&
        isWiderMode({ provider, mode: value }, { provider, mode: limit })
      return {
        value,
        label: wide
          ? `${modeName(value)} · wider than your default`
          : modeName(value),
        disabled: wide,
      }
    },
  )
  return (
    <Pick
      label="Mode"
      value={mode}
      options={options}
      disabled={disabled}
      onChange={onChange}
    />
  )
}
