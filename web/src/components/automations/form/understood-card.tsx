import { zoneWords, type AutomationTrigger } from "@jrnxf/tiller/chat/protocol"
// "What tiller understood" (automations spec 5.15): the automation in one
// text with the source of each part, its next times, and why a save would not
// work. It reads the values of the form, so it changes with each field.
import {
  CalendarIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  InfoIcon,
  Settings2Icon,
} from "lucide-react"
import * as React from "react"

import { FormButton, sentences } from "./form-parts"
import { useForm } from "./form-view"
import { slowerWords } from "./schedule-control"
import { slowerRule, type FormField } from "@/api/automation-form"
import {
  lookOf,
  runTimes,
  summaryOf,
  type PartLook,
  type RunTime,
} from "@/api/automation-summary"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const DOTTED =
  "underline decoration-dotted decoration-1 underline-offset-3 decoration-muted-foreground"
const LOOKS: Record<PartLook, string> = {
  bold: "font-medium text-foreground",
  dotted: DOTTED,
  guess:
    "underline decoration-dashed decoration-1 underline-offset-3 decoration-attn",
  plain: "text-foreground",
}

/** The rows of the card. */
const BODY = "flex flex-col gap-3"

export function UnderstoodCard({
  children,
}: {
  /** What the owner must know about the state of the automation. */
  children?: React.ReactNode
}) {
  const view = useForm()
  const { values, problems, names, edit, mark, now, device } = view
  const parts = summaryOf(values, names)
  const looks = new Set(
    parts.flatMap(({ field }) =>
      field === undefined ? [] : [lookOf(mark(field))],
    ),
  )
  const { trigger } = values
  const late = problems.schedule !== undefined
  const times = trigger === null || late ? [] : runTimes(trigger, now, device)
  // The limit message has a way out of its own.
  const lines = Object.entries(problems).filter(
    ([, problem]) => problem.tooOften !== true,
  )
  return (
    <Card size="sm" data-part="summary" aria-live="polite">
      <CardContent>
        <div className={BODY}>
          <Head>
            <Badge variant="secondary">
              {values.kind === "run" ? "Automation" : "Reminder"}
            </Badge>
          </Head>
          {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the summary of the phone mock, between two steps of the scale */}
          <p className="text-sm/5.5 text-pretty wrap-break-word text-muted-foreground max-md:text-[15px]/5.75">
            {parts.map(({ text, field }, index) => (
              <span
                // The parts keep their order.
                key={index}
                data-field={field}
                className={cn(
                  field !== undefined && LOOKS[lookOf(mark(field))],
                  field !== undefined &&
                    problems[field] !== undefined &&
                    "text-destructive decoration-destructive",
                )}
              >
                {text}
              </span>
            ))}
          </p>
          {times.length > 0 && trigger?.kind === "time" && (
            <Times
              label={
                values.kind === "reminder" || times.length === 1
                  ? "Next"
                  : "Next runs"
              }
              zone={trigger.rule.timeZone}
              times={times}
            />
          )}
          {problems.schedule?.tooOften === true && trigger !== null && (
            <LimitMessage text={problems.schedule.text} trigger={trigger} />
          )}
          {lines.map(([field, problem]) => (
            <ProblemLine
              key={field}
              field={field as FormField}
              text={problem.text}
            />
          ))}
          {children}
          {(looks.has("bold") || looks.has("dotted") || looks.has("guess")) && (
            <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs leading-4.5 text-muted-foreground max-md:flex-col">
              {looks.has("bold") && (
                <span>
                  <b className={LOOKS.bold}>Bold</b>{" "}
                  {edit ? "is new" : "came from your sentence"}
                </span>
              )}
              {looks.has("guess") && (
                <span>
                  <span className={LOOKS.guess}>Dashed</span> is a guess
                </span>
              )}
              {looks.has("dotted") && (
                <span>
                  <span className={DOTTED}>Dotted</span> is a default to check
                </span>
              )}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function Head({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-5 items-center justify-between gap-2">
      <span className="text-xs leading-4.5 font-medium text-muted-foreground">
        What tiller understood
      </span>
      {children}
    </div>
  )
}

function Times({
  label,
  zone,
  times,
}: {
  label: string
  zone: string
  times: readonly RunTime[]
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
        <span className="font-medium">{label}</span>
        <span>{zoneWords(zone)}</span>
      </div>
      <ol
        aria-label={label}
        className="flex flex-wrap gap-x-5 gap-y-1 text-ui leading-5 num max-md:flex-col max-md:text-sm/5.5"
      >
        {times.map(({ at, time, note }) => (
          <li key={at} className="flex items-start gap-1.5">
            <CalendarIcon
              aria-hidden
              className="mt-0.75 size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="flex min-w-0 flex-col">
              <time dateTime={new Date(at).toISOString()}>{time}</time>
              {note !== null && (
                <span className="max-w-64 text-xs leading-4.5 text-pretty text-muted-foreground max-md:max-w-none">
                  {note}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** The refusal of a rule that runs too often, with the two ways out. */
function LimitMessage({
  text,
  trigger,
}: {
  text: string
  trigger: AutomationTrigger
}) {
  const { settings, now, device, applyRule, openSettings } = useForm()
  const [what, why] = sentences(text)
  const slower = slowerRule(trigger, settings, now)
  return (
    <div
      role="alert"
      data-part="limit"
      className="flex flex-col gap-3 rounded-lg bg-muted/70 px-3 py-2.5"
    >
      <div className="flex gap-2.5">
        <CircleAlertIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-destructive"
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-ui leading-5 font-medium">{what}</p>
          <p className="text-xs leading-4.5 text-pretty text-muted-foreground">
            {why}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2 max-md:flex-col">
        <FormButton
          variant="outline"
          data-command="change-limits"
          onClick={openSettings}
        >
          <Settings2Icon aria-hidden />
          Change your limits
        </FormButton>
        {slower !== null && (
          <FormButton
            data-command="use-slower-rule"
            onClick={() => applyRule(slower.trigger)}
          >
            {slowerWords(slower.every)}
          </FormButton>
        )}
      </div>
      {slower !== null && (
        <Times
          label="After the fix"
          zone={slower.trigger.rule.timeZone}
          times={runTimes(slower.trigger, now, device)}
        />
      )}
    </div>
  )
}

function ProblemLine({ field, text }: { field: FormField; text: string }) {
  const { goTo } = useForm()
  return (
    <div className="flex items-center justify-between gap-3 text-ui leading-5">
      <p className="flex min-w-0 items-start gap-1.5 text-pretty text-destructive">
        <CircleAlertIcon aria-hidden className="mt-0.75 size-3.5 shrink-0" />
        {text}
      </p>
      <FormButton
        size="xs"
        variant="outline"
        aria-label={`Show the field: ${text}`}
        data-command={`show-${field}`}
        onClick={() => goTo(field)}
      >
        Show
      </FormButton>
    </div>
  )
}

/** A calm line under the card, with one thing to do about it. */
export function NoteRow({
  kind = "info",
  children,
  action,
}: {
  kind?: "info" | "unread"
  children: React.ReactNode
  action?: { label: string; command: string; onClick: () => void }
}) {
  const Icon = kind === "unread" ? CircleHelpIcon : InfoIcon
  return (
    <div
      role="status"
      data-note={kind}
      className="flex min-h-10 items-center gap-2.5 rounded-lg bg-muted/70 px-3 py-2 text-ui leading-5"
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-pretty wrap-break-word">
        {children}
      </span>
      {action !== undefined && (
        <FormButton
          size="xs"
          variant="outline"
          data-command={action.command}
          onClick={action.onClick}
        >
          {action.label}
        </FormButton>
      )}
    </div>
  )
}

/** The card while tiller reads, in the shape of what comes. */
export function UnderstoodSkeleton() {
  return (
    <Card size="sm" data-part="summary-skeleton" aria-busy>
      <CardContent>
        <div className={BODY}>
          <Head>
            <Skeleton className="h-5 w-20" />
          </Head>
          <div className="flex flex-col" aria-hidden>
            {["w-full", "w-11/12", "w-2/3"].map((width) => (
              <div
                key={width}
                className="flex h-5.5 items-center max-md:h-5.75"
              >
                <div className={width}>
                  <Skeleton className="h-3.5" />
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-1.5" aria-hidden>
            <div className="flex h-4.5 items-center justify-between">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-24" />
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 max-md:flex-col">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex h-5 items-center max-md:h-5.5">
                  <Skeleton className="h-3.5 w-32" />
                </div>
              ))}
            </div>
          </div>
          <div className="flex h-4.5 items-center" aria-hidden>
            <Skeleton className="h-3 w-64" />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
