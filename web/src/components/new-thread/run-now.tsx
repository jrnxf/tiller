// The chips under the new thread composer: the agents that start with no
// text, the one that ran last first. A chip starts a run at once. They fill
// one row at every width, and a "more" chip lists the rest, with a search.
// When the chips do not fit, the times go first, from the last chip back,
// then the chips move into "more". A chip with no time keeps it in its
// title, and the more list shows it too. The row stays one row, and it saves
// its chips once they fit: the skeleton of the next visit draws the same
// chips at the same width, so no chip moves when the agents load. It saves
// the next run of a chip, not its label, and the label is made when the row
// draws, so the skeleton never draws a past time. Only a fixed height keeps
// the heading of the centered column still when the chips come.
import { ChevronDownIcon, PlayIcon } from "lucide-react"
import * as React from "react"

import { type NextRun, upcomingAt } from "@/api/new-thread-view"
import { localDay, localTime, startedLabel } from "@/api/view"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { recall, remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

import type { StartAgent } from "@/api/new-thread-view"

/**
 * The time of a next run on a chip: "18:00" today, else "Fri 07:00". It is
 * never a past time: a past slot gives the one after it. Undefined when the
 * schedules have no slot to come.
 */
export function whenLabel(
  next: NextRun | undefined,
  nowMs: number,
): string | undefined {
  if (next === undefined) return undefined
  const at = upcomingAt(next, nowMs)
  if (at === null) return undefined
  const day = localDay(new Date(at))
  const today = localDay(new Date(nowMs))
  const time = localTime(new Date(at))
  return day === today ? time : startedLabel(day, time, today)
}

/**
 * The chips of the row at rest on the last visit, at the width it had. No
 * chips: the page had no row, at any width.
 */
const RUN_NOW_ROW = "new-thread-run-now-row"
type RunNowRow = {
  width: number
  /** `next`: the chip shows its time, made from it when the row draws. */
  chips: { name: string; next?: NextRun }[]
  /** The agents of the more chip. 0: no more chip. */
  more: number
}

/**
 * Saves that the page has no row, when no agent starts with no text. The
 * skeleton of the next visit then draws no chips that the page never shows.
 */
export function useNoRunNowRow(none: boolean) {
  React.useEffect(() => {
    if (none) remember(RUN_NOW_ROW, { width: 0, chips: [], more: 0 })
  }, [none])
}

/** True when the row cuts the text of this element short. */
function isCut(element: Element | null): boolean {
  return element !== null && element.scrollWidth > element.clientWidth
}

/** The row of the chips, in the page and in its skeleton. */
const runNowRow =
  "mx-auto flex w-full max-w-144 items-center justify-center gap-2"

/** The inside of a chip: the play mark, the name and the next run time. */
function ChipFace({
  name,
  at,
  pending = false,
}: {
  name: string
  at: string | undefined
  pending?: boolean
}) {
  return (
    <>
      <span className="flex text-muted-foreground">
        {pending ? (
          <Spinner className="size-2.5" />
        ) : (
          <PlayIcon aria-hidden className="size-2.5" />
        )}
      </span>
      <span data-agent-name className="truncate font-mono">
        {name}
      </span>
      {at !== undefined && (
        <span data-agent-time className="text-muted-foreground num">
          {at}
        </span>
      )}
    </>
  )
}

/** The inside of the more chip. */
function MoreFace({ more }: { more: number }) {
  return (
    <>
      {more} more
      <ChevronDownIcon aria-hidden className="size-3.5 opacity-60" />
    </>
  )
}

/**
 * One chip of the skeleton row: the real chip with its text hidden, under a
 * skeleton, so it has the width of the real one. It is inert: no focus, and
 * no screen reader reads it. A chip bar shrinks as a real chip does. The
 * more bar keeps its width, as the real more chip keeps the shrink-0 of
 * Button.
 */
function ChipBar({
  more = false,
  children,
}: {
  more?: boolean
  children: React.ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="chip"
      render={<span />}
      nativeButton={false}
      tabIndex={-1}
      inert
      className={cn("invisible relative", !more && "max-w-full min-w-0 shrink")}
    >
      {children}
      <span className="visible absolute -inset-px overflow-hidden rounded-full">
        <Skeleton className="size-full" />
      </span>
    </Button>
  )
}

/**
 * The row while the agents load. At the width of the last visit it draws
 * the chips of that visit, each as a ChipBar, so each bar has the place and
 * the width of the real chip. Else three bars that shrink to fit a narrow
 * row. The layout effect picks before the first paint, so no frame shows the
 * bars first. After a visit with no row it draws none.
 */
export function RunNowSkeleton() {
  const row = React.useRef<HTMLDivElement>(null)
  // The saved row, and the time at which the skeleton read it: the labels
  // are made for that time.
  const [saved, setSaved] = React.useState<
    (RunNowRow & { now: number }) | null
  >(null)
  React.useLayoutEffect(() => {
    const node = row.current
    const last = recall<RunNowRow>(RUN_NOW_ROW)
    if (
      node !== null &&
      last !== null &&
      Array.isArray(last.chips) &&
      // A row saved before the chips saved their next run holds a label,
      // which can be past: the default bars draw in its place, once.
      last.chips.every((chip) => !("at" in chip)) &&
      (last.chips.length === 0 || last.width === node.clientWidth)
    ) {
      setSaved({ ...last, now: Date.now() })
    }
  }, [])
  // The page had no row: no bars, and no gap for them in the column.
  if (saved !== null && saved.chips.length === 0) return null
  return (
    <div ref={row} aria-hidden className={cn(runNowRow, "flex-nowrap")}>
      {saved === null ? (
        ["w-26", "w-31", "w-21"].map((width) => (
          <div
            key={width}
            className={cn("h-7 min-w-0 overflow-hidden rounded-full", width)}
          >
            <Skeleton className="size-full" />
          </div>
        ))
      ) : (
        <>
          {saved.chips.map((chip) => (
            <ChipBar key={chip.name}>
              <ChipFace name={chip.name} at={whenLabel(chip.next, saved.now)} />
            </ChipBar>
          ))}
          {saved.more > 0 && (
            <ChipBar more>
              <MoreFace more={saved.more} />
            </ChipBar>
          )}
        </>
      )}
    </div>
  )
}

export function RunNow({
  agents,
  next,
  pending,
  onRun,
  inert = false,
}: {
  agents: readonly StartAgent[]
  /** The next scheduled run of each agent that has one. */
  next: ReadonlyMap<string, NextRun>
  /** The agent whose start is on its way. */
  pending: string | null
  onRun: (agent: StartAgent) => void
  /** A copy that only shows, as the one that fades out after a send. */
  inert?: boolean
}) {
  const now = useMinute()
  const row = React.useRef<HTMLDivElement>(null)
  // How many chips show, and how many of them, from the first, show their
  // time. All of them first. While the row does not fit, the last chip that
  // shows drops its time, and a chip with no time moves into more. It
  // counts again when the width changes. The
  // row is w-full for this: with mx-auto alone it is only as wide as its
  // chips, so a new width of the column does not reach the observer.
  // A new width makes a new object, so the count starts again even when all
  // the chips showed before.
  const [fit, setFit] = React.useState({
    shown: agents.length,
    timed: agents.length,
  })
  const label = (agent: StartAgent) => whenLabel(next.get(agent.id), now)
  // The count also starts again when the chips change after it: the agent
  // that ran last moves to the front, or a next run moves to another day
  // and its label grows. The reset happens in the render, so no frame shows
  // the old count with the new chips.
  const content = agents
    .map((agent) => `${agent.id} ${label(agent) ?? ""}`)
    .join("\n")
  const [fitFor, setFitFor] = React.useState(content)
  if (fitFor !== content) {
    setFitFor(content)
    setFit({ shown: agents.length, timed: agents.length })
  }
  const { shown, timed } = fit
  // The chips whose name the row cuts short, as on a phone at 200% zoom.
  // Each one gets its full name as a title.
  const [cut, setCut] = React.useState<ReadonlySet<string>>(new Set())
  React.useLayoutEffect(() => {
    const node = row.current
    if (node === null) return
    let known = -1
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0)
      if (next === known) return
      known = next
      setFit({ shown: agents.length, timed: agents.length })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [agents.length])
  // The row that this tab wrote or read last. It is first read at the first
  // settle. Two tabs at two widths then do not write over each other at each
  // minute.
  const written = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    const node = row.current
    if (node === null || fit.shown === 0) return
    // Only the buttons count: the chips and the more chip. The combobox also
    // puts a hidden input in the row, at the top 0, which is not a row.
    const buttons = Array.from(
      node.querySelectorAll<HTMLButtonElement>(":scope > button"),
    )
    const tops = new Set(buttons.map((button) => button.offsetTop))
    // A row of one chip does not wrap: the chip shrinks, and its name is
    // cut first. A cut name beside a time, or a face wider than its chip,
    // does not fit either.
    const squeezed = buttons.some(
      (button) =>
        button.scrollWidth > button.clientWidth ||
        (button.querySelector("[data-agent-time]") !== null &&
          isCut(button.querySelector("[data-agent-name]"))),
    )
    // The last chip that shows drops its time first, then moves into more.
    // One chip with no time stays, and its name is cut.
    const last = fit.shown - 1
    const lastAgent = agents[last]
    const dropTime =
      fit.timed > last &&
      lastAgent !== undefined &&
      whenLabel(next.get(lastAgent.id), now) !== undefined
    if ((tops.size > 1 || squeezed) && (dropTime || last > 0)) {
      setFit(
        dropTime
          ? { shown: fit.shown, timed: last }
          : { shown: last, timed: Math.min(fit.timed, last) },
      )
      return
    }
    // The skeleton of the next visit draws this row. Only a row that differs
    // from the last one this tab wrote or read is written, not the same row at
    // each minute.
    const rest = agents.length - fit.shown
    const settled: RunNowRow = {
      width: node.clientWidth,
      chips: agents.slice(0, fit.shown).map((agent, index) => {
        const run = next.get(agent.id)
        return run === undefined ||
          index >= fit.timed ||
          whenLabel(run, now) === undefined
          ? { name: agent.id }
          : { name: agent.id, next: run }
      }),
      more: rest,
    }
    written.current ??= JSON.stringify(recall(RUN_NOW_ROW))
    const text = JSON.stringify(settled)
    if (written.current !== text) {
      written.current = text
      remember(RUN_NOW_ROW, settled)
    }
    const names = Array.from(
      node.querySelectorAll<HTMLElement>("[data-agent-name]"),
      (name) => (isCut(name) ? (name.textContent ?? "") : ""),
    ).filter((name) => name !== "")
    setCut((was) =>
      names.length === was.size && names.every((name) => was.has(name))
        ? was
        : new Set(names),
    )
  }, [fit, agents, next, now])

  if (agents.length === 0) return null
  const rest = agents.slice(shown)
  const chip = (agent: StartAgent, index: number) => {
    const at = label(agent)
    const hidden = at !== undefined && index >= timed
    return (
      <Button
        key={agent.id}
        type="button"
        variant="outline"
        size="chip"
        data-slot="run-now-chip"
        className="max-w-full min-w-0 shrink"
        aria-label={
          at === undefined
            ? `Run ${agent.id} now`
            : `Run ${agent.id} now, next run ${at}`
        }
        title={
          hidden
            ? `${agent.id}, next run ${at}`
            : cut.has(agent.id)
              ? agent.id
              : undefined
        }
        disabled={pending !== null}
        onClick={() => onRun(agent)}
      >
        <ChipFace
          name={agent.id}
          at={hidden ? undefined : at}
          pending={pending === agent.id}
        />
      </Button>
    )
  }
  return (
    <div
      ref={row}
      data-slot="run-now"
      inert={inert}
      // One chip or none: the row does not wrap, so a long first name
      // truncates beside the more chip. With wrap, the more chip goes to a
      // second row when the first chip fills the row, and no chip fits.
      className={cn(runNowRow, shown <= 1 ? "flex-nowrap" : "flex-wrap")}
    >
      {agents.slice(0, shown).map(chip)}
      {rest.length > 0 && (
        <Combobox<StartAgent>
          items={rest}
          value={null}
          onValueChange={(agent) => {
            if (agent !== null) onRun(agent)
          }}
          itemToStringLabel={(agent) => agent.id}
          isItemEqualToValue={(a, b) => a.id === b.id}
          autoHighlight
        >
          <ComboboxTrigger
            aria-label={`${rest.length} more agents`}
            render={
              <Button
                type="button"
                variant="outline"
                size="chip"
                disabled={pending !== null}
              />
            }
          >
            <MoreFace more={rest.length} />
          </ComboboxTrigger>
          <ComboboxPopup
            side="bottom"
            align="end"
            sideOffset={8}
            className="w-80"
          >
            <ComboboxSearch
              placeholder="Search agents"
              aria-label="Search agents"
            />
            <ComboboxEmpty>No agent has this name.</ComboboxEmpty>
            <ComboboxList>
              {(agent: StartAgent) => {
                const at = label(agent)
                return (
                  <ComboboxItem key={agent.id} value={agent}>
                    <span className="font-mono text-xs">{agent.id}</span>
                    {at !== undefined && (
                      <span className="text-xs text-muted-foreground num">
                        next {at}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                      <PlayIcon aria-hidden className="size-2.5" />
                      Run
                    </span>
                  </ComboboxItem>
                )
              }}
            </ComboboxList>
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">
              Or type <Kbd>@</Kbd> in the box to name an agent that takes a
              text.
            </p>
          </ComboboxPopup>
        </Combobox>
      )}
    </div>
  )
}
