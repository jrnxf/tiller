// "When" of the automation form, in two parts: at a time, or on a GitHub
// event (event triggers spec 5.14). An event shows only the fields that it
// uses, and what the poll of GitHub cannot do.
import { RadioGroup } from "@base-ui/react/radio-group"
import {
  CircleDotIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  TagIcon,
} from "lucide-react"
import * as React from "react"

import { FieldProblem, FormInput, PlainOption } from "./form-parts"
import { useForm } from "./form-view"
import { ScheduleControl } from "./schedule-control"
import { macInSentence, pollWords, startWords } from "@/api/automation-summary"
import {
  asksFrom,
  asksMine,
  EVENTS,
  type EventForm,
  type EventInput,
} from "@/api/event-parts"
import { ChoiceControl } from "@/components/settings-row"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

const STARTS = [
  { value: "time", label: "At a time" },
  { value: "event", label: "On a GitHub event" },
] as const

/** The stable ids of the fields of an event. */
type EventRowId =
  | "event-name"
  | "event-repository"
  | "event-label"
  | "event-check"
  | "event-from"
  | "event-mine"

const ICONS: Record<EventForm["event"], React.ReactNode> = {
  "pull_request.opened": <GitPullRequestIcon />,
  "issue.opened": <CircleDotIcon />,
  "label.added": <TagIcon />,
  "check.failed": <GitBranchIcon />,
}

export function StartControl() {
  const { values, change } = useForm()
  const { schedule } = values
  return (
    <div className="flex w-full flex-col gap-3">
      <div
        data-control="automation-start"
        className="max-md:*:w-full max-md:*:[&>button]:h-11 max-md:*:[&>button]:flex-1 pointer-coarse:*:[&>button]:h-11"
      >
        <ChoiceControl
          label="Starts"
          value={schedule.start}
          choices={STARTS}
          onChange={(start) => change({ schedule: { ...schedule, start } })}
        />
      </div>
      {schedule.start === "time" ? <ScheduleControl /> : <EventControl />}
    </div>
  )
}

/** A field of the event: its name, and its control beside or under it. */
function Row({
  id,
  title,
  children,
}: {
  id: EventRowId
  title: string
  children: React.ReactNode
}) {
  return (
    <div
      data-field-row={id}
      className="flex min-h-13 items-start gap-4 px-3.5 py-2.5 not-first:border-t max-md:flex-col max-md:gap-1.5 max-md:py-3"
    >
      <p className="flex-1 pt-1.5 text-ui leading-5 font-medium max-md:pt-0">
        {title}
      </p>
      <div className="flex w-66 flex-col gap-1.5 max-md:w-full">{children}</div>
    </div>
  )
}

function EventControl() {
  const { values, change, problems, names } = useForm()
  const mineId = React.useId()
  const { schedule, home, kind, runner } = values
  const { event } = schedule
  const set = (next: Partial<EventForm>) =>
    change({ schedule: { ...schedule, event: { ...event, ...next } } })
  const name = runner === null ? null : names.runner(runner)
  /** The input that the problem is about, with the words under it. */
  const wrong = (at: EventInput) => problems.schedule?.at === at
  const problem = (at: EventInput) =>
    wrong(at) && <FieldProblem field="schedule" />
  return (
    <div
      data-control="automation-event"
      className="overflow-hidden rounded-lg border bg-background"
    >
      <Row id="event-name" title="Event">
        <Select
          items={EVENTS}
          value={event.event}
          onValueChange={(next) => {
            if (next !== null) set({ event: next })
          }}
        >
          <SelectTrigger
            aria-label="Event"
            className="w-full data-[size=default]:max-md:h-11 data-[size=default]:pointer-coarse:h-11"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            {EVENTS.map(({ value, label }) => (
              <SelectItem
                key={value}
                value={value}
                className="max-md:min-h-11 pointer-coarse:min-h-11"
              >
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row id="event-repository" title="Repository">
        <FormInput
          aria-label="Repository of the event"
          value={event.repository ?? home ?? ""}
          placeholder="owner/name"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={wrong("repository")}
          onChange={({ target }) => set({ repository: target.value })}
        />
        {problem("repository")}
      </Row>
      {event.event === "label.added" && (
        <Row id="event-label" title="Label">
          <FormInput
            aria-label="Label"
            value={event.label}
            placeholder="bug"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={wrong("label")}
            onChange={({ target }) => set({ label: target.value })}
          />
          {problem("label")}
        </Row>
      )}
      {event.event === "check.failed" && (
        <Row id="event-check" title="On">
          <RadioGroup
            aria-label="What the check is on"
            value={event.on}
            onValueChange={(on: EventForm["on"]) => set({ on })}
            className="flex flex-col"
          >
            <PlainOption value="branch" title="A branch" />
            {event.on === "branch" && (
              <div className="flex flex-col gap-1.5 pb-1.5 pl-6">
                <FormInput
                  aria-label="Branch"
                  value={event.branch}
                  placeholder="The default branch"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={wrong("branch")}
                  onChange={({ target }) => set({ branch: target.value })}
                />
                {problem("branch")}
              </div>
            )}
            <PlainOption value="pullRequests" title="Pull requests" />
          </RadioGroup>
        </Row>
      )}
      {asksFrom(event) && (
        <Row id="event-from" title="From">
          <RadioGroup
            aria-label="Who can start it"
            value={event.from}
            onValueChange={(from: EventForm["from"]) => set({ from })}
            className="flex flex-col"
          >
            <PlainOption value="writers" title="People with write access" />
            <PlainOption
              value="anyone"
              title="Anyone"
              line={
                kind === "run"
                  ? `On a public repository, a stranger can then start a run on ${name === null ? "your Mac" : macInSentence(name)}.`
                  : "On a public repository, a stranger can then send you a push."
              }
            />
          </RadioGroup>
        </Row>
      )}
      {asksMine(event) && (
        <label
          htmlFor={mineId}
          data-field-row="event-mine"
          className="flex min-h-13 items-center justify-between gap-4 border-t px-3.5 py-2 text-ui leading-5 font-medium"
        >
          Skip what I open myself
          <Switch
            id={mineId}
            checked={!event.mine}
            onCheckedChange={(skip) => set({ mine: !skip })}
          />
        </label>
      )}
      <div
        data-part="event-summary"
        className="flex gap-2.5 border-t bg-muted/50 px-3.5 py-3 text-ui leading-5"
      >
        <span
          aria-hidden
          className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4"
        >
          {ICONS[event.event]}
        </span>
        <div className="min-w-0 wrap-break-word">
          <p className="font-medium">{startWords(values)}</p>
          <p className="text-pretty text-muted-foreground">
            {pollWords(kind, name)}
          </p>
        </div>
      </div>
    </div>
  )
}
