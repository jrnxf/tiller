// The full list (desktop shell spec 5.8 and 5.9, issue 06): the sidebar
// grows over the window, and each row grows into a card with its band in
// three parts. The thin sidebar draws the rows; this file holds the grow
// state, the keys of the list, the count line and the parts of the band.
// The motion lives in `index.css` ("The full list"), on the data attributes
// that the sidebar sets from `FullList`.
import {
  bandOf,
  countsOf,
  createCommandGate,
  rowCommandKey,
  type Band,
  type ListThread,
  type OpenCard,
  type OwnerAction,
  type OwnerCommand,
  type OwnerLabel,
  type PullRequestChip,
  type ThreadListSnapshot,
  type WorkLine,
} from "@jrnxf/tiller/chat/client"
import {
  ArrowUpIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleStopIcon,
  CircleXIcon,
  ClockIcon,
  FileIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  RotateCcwIcon,
  ShieldIcon,
} from "lucide-react"
import * as React from "react"

import { sourceClient } from "@/api/protocol-source"
import { ShownText } from "@/components/shown-text"
import { TaskMark } from "@/components/task-mark"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { reducedMotion } from "@/hooks/use-media-query"
import { useClock } from "@/lib/clock"
import { isKey } from "@/lib/keys"
import { shortcutKey } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

// --- The grow ----------------------------------------------------------------

/** The time of the width change (spec 5.8), plus a margin for its end. */
const SHRINK_MS = 280 + 100
const BANDS_MS = 300

/** The time the bands take to open: the cards have their height after it. */
export function bandsOpenMs(): number {
  return reducedMotion() ? 0 : BANDS_MS
}

/**
 * The state of the full list. `mounted`: the bands are in the page, while
 * the list is wide, grows or shrinks. `full`: the list is wide or grows. A
 * press in the middle of a grow or a shrink turns it back from where it is:
 * the CSS transitions reverse (spec 5.8, issue 06 item 13).
 */
export type FullList = {
  mounted: boolean
  full: boolean
  grow: () => void
  /** `then` runs when the shrink ends. A grow before that cancels it. */
  shrink: (then?: () => void) => void
  toggle: () => void
  /** The width of the sidebar stopped: a shrink that ended takes the bands out. */
  settle: () => void
}

export function useFullList(): FullList {
  const [mounted, setMounted] = React.useState(false)
  const [full, setFull] = React.useState(false)
  const [growing, setGrowing] = React.useState(false)
  const afterShrink = React.useRef<(() => void) | null>(null)
  // The element that had the focus at the grow: it gets it back at the
  // shrink, as a dialog gives it back when it closes.
  const returnFocus = React.useRef<HTMLElement | null>(null)
  const wasFull = React.useRef(false)

  // The bands mount closed. Once their closed style is computed, `full`
  // opens them, so each part moves from its closed place.
  React.useLayoutEffect(() => {
    if (!growing) return
    void document.body.offsetWidth
    // oxlint-disable-next-line react/set-state-in-effect -- the bands must be laid out closed before they open, so this state waits for that layout
    setGrowing(false)
    setFull(true)
  }, [growing])

  // A shrink ends at the end of the width transition (`settle`), or after
  // its time when no transition runs.
  React.useEffect(() => {
    if (!mounted || full || growing) return
    const timer = setTimeout(
      () => setMounted(false),
      reducedMotion() ? 0 : SHRINK_MS,
    )
    return () => clearTimeout(timer)
  }, [mounted, full, growing])

  React.useEffect(() => {
    if (mounted) return
    const then = afterShrink.current
    afterShrink.current = null
    then?.()
  }, [mounted])

  // The focus goes back after the page lost its `inert`. It stays where it
  // is when the owner put it on another control of the sidebar.
  React.useEffect(() => {
    if (full) {
      wasFull.current = true
      return
    }
    if (!wasFull.current) return
    wasFull.current = false
    const back = returnFocus.current
    returnFocus.current = null
    const active = document.activeElement
    const inList =
      active === null ||
      active === document.body ||
      (active instanceof HTMLElement &&
        active.closest('[data-slot="sidebar"] nav') !== null)
    if (back !== null && back.isConnected && inList) {
      back.focus({ preventScroll: true })
    }
  }, [full])

  const grow = React.useCallback(() => {
    afterShrink.current = null
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.closest('[data-slot="sidebar"] nav') === null
    ) {
      returnFocus.current = active
    }
    if (mounted) {
      setFull(true)
      return
    }
    setMounted(true)
    setGrowing(true)
  }, [mounted])
  const shrink = React.useCallback((then?: () => void) => {
    afterShrink.current = then ?? null
    setGrowing(false)
    setFull(false)
  }, [])
  const toggle = React.useCallback(() => {
    if (full || growing) shrink()
    else grow()
  }, [full, growing, grow, shrink])
  const settle = React.useCallback(() => {
    if (!full && !growing) setMounted(false)
  }, [full, growing])

  return React.useMemo(
    () => ({ mounted, full, grow, shrink, toggle, settle }),
    [mounted, full, grow, shrink, toggle, settle],
  )
}

// --- The keys of the list ---------------------------------------------------

/**
 * ↑ and ↓ (or k and j) move the keyboard mark, Enter opens the marked row,
 * S snoozes it, E settles it, and Esc shrinks the list (spec 5.8). The keys
 * work only while the list is wide, outside a field and with no open layer.
 * The list covers the page, so it takes each one-key shortcut first
 * (capture) and the page under it does not get it: a question card does not
 * take Esc or a number.
 */
export function useFullListKeys({
  active,
  rows,
  mark,
  setMark,
  open,
  shrink,
  snooze,
  settle,
}: {
  active: boolean
  /** The ids of the rows, in the order they show. */
  rows: readonly string[]
  mark: string | null
  setMark: (id: string) => void
  open: (id: string) => void
  shrink: () => void
  /** S: snoozes the marked thread until tomorrow (spec 5.17). */
  snooze?: (id: string) => void
  /** E: settles the marked thread, or takes a settled one back. */
  settle?: (id: string) => void
}) {
  React.useEffect(() => {
    if (!active) return
    // The keys come from the key table (spec 5.16).
    const onKey = (event: KeyboardEvent) => {
      const key = shortcutKey(event)
      if (key === null) return
      event.stopImmediatePropagation()
      if (isKey(key, "escape")) {
        event.preventDefault()
        shrink()
        return
      }
      const step = isKey(key, "list-down") ? 1 : isKey(key, "list-up") ? -1 : 0
      if (step !== 0) {
        event.preventDefault()
        if (rows.length === 0) return
        const at = mark === null ? -1 : rows.indexOf(mark)
        const next =
          at === -1
            ? step === 1
              ? 0
              : rows.length - 1
            : Math.min(rows.length - 1, Math.max(0, at + step))
        const id = rows[next]
        if (id !== undefined) setMark(id)
        return
      }
      if (isKey(key, "snooze") && mark !== null && snooze !== undefined) {
        event.preventDefault()
        snooze(mark)
        return
      }
      if (isKey(key, "settle") && mark !== null && settle !== undefined) {
        event.preventDefault()
        settle(mark)
        return
      }
      // Enter on a focused link or button clicks it by itself.
      const target = event.target
      const onControl =
        target instanceof HTMLElement && target.closest("a,button") !== null
      if (isKey(key, "list-open") && mark !== null && !onControl) {
        event.preventDefault()
        open(mark)
      }
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [active, rows, mark, setMark, open, shrink, snooze, settle])
}

// --- The top row --------------------------------------------------------------

/**
 * The count line after the lockup (spec 5.8): "4 open · 1 need you · 3
 * working". A count of 0 does not show. "New" waits on the seen mark in the
 * summary (spec 5.24), so it does not show yet. `threads` are the ones that the
 * list shows: with a project picked, the ones of that project.
 */
export function CountLine({
  threads,
  snapshot,
}: {
  threads: readonly ListThread[]
  snapshot: ThreadListSnapshot
}) {
  const { open, needYou, working } = countsOf(threads, snapshot)
  const parts: { key: string; text: string; tone?: string }[] = []
  if (open > 0) parts.push({ key: "open", text: `${open} open` })
  if (needYou > 0) {
    parts.push({ key: "need", text: `${needYou} need you`, tone: "text-attn" })
  }
  if (working > 0) {
    parts.push({
      key: "working",
      text: `${working} working`,
      tone: "text-live",
    })
  }
  return (
    <span
      data-slot="count-line"
      className="ml-3 truncate text-ui font-normal text-muted-foreground num"
    >
      {parts.map((part, at) => (
        <React.Fragment key={part.key}>
          {at > 0 && <span className="mx-1.5 opacity-60">·</span>}
          <span className={part.tone}>{part.text}</span>
        </React.Fragment>
      ))}
    </span>
  )
}

/** The keys of the full list, at the right of the search row. */
export function KeyHint() {
  return (
    <span
      data-slot="full-list-keys"
      aria-hidden
      className="ml-auto flex shrink-0 items-center gap-1 pr-2 pl-3 text-xs whitespace-nowrap text-muted-foreground"
    >
      <Kbd size="sm">↑</Kbd>
      <Kbd size="sm">↓</Kbd>
      move
      <Kbd size="sm" className="ml-2">
        ↵
      </Kbd>
      open
      <Kbd size="sm" className="ml-2">
        esc
      </Kbd>
      close
    </span>
  )
}

// --- Part 1 -----------------------------------------------------------------

export function Ring({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block shrink-0 animate-spin-slow status-ring motion-reduce:animate-none",
        className,
      )}
    />
  )
}

/** The icon and the tone of part 1, by the state of the thread. */
function leadLook(band: Band, openCard: OpenCard | null) {
  switch (band.label.state) {
    case "running":
      return {
        icon: <Ring className="size-3.5 text-live" />,
        tone: "text-live",
      }
    case "waiting": {
      const Icon = openCard?.kind === "question" ? CircleHelpIcon : ShieldIcon
      return { icon: <Icon className="text-attn" />, tone: "text-attn" }
    }
    case "failed":
      return { icon: <CircleXIcon className="text-attn" />, tone: "text-attn" }
    case "idle":
      // A turn that the owner stopped is no success: no green check.
      if (band.label.word === "Stopped") {
        return {
          icon: <CircleStopIcon className="text-muted-foreground" />,
          tone: "text-foreground",
        }
      }
      // The mark of a cut turn on the Board.
      if (band.label.word === "Cut") {
        return {
          icon: <RotateCcwIcon className="text-muted-foreground" />,
          tone: "text-foreground",
        }
      }
      // The mark of a limit on the Board.
      if (band.label.word === "Limit") {
        return {
          icon: <ClockIcon className="text-muted-foreground" />,
          tone: "text-foreground",
        }
      }
      if (band.label.word === "Quiet") {
        return {
          icon: <CircleCheckIcon className="text-muted-foreground" />,
          tone: "text-muted-foreground",
        }
      }
      return {
        icon: <CircleCheckIcon className="text-pass" />,
        tone: "text-foreground",
      }
    case "ended":
      return {
        icon: <CircleCheckIcon className="text-muted-foreground" />,
        tone: "text-foreground",
      }
  }
}

/**
 * The band of a row at the time of the clock, while the bands are in the
 * page (`on`). Else null, and the row does not follow the clock.
 */
export function useRowBand(
  thread: ListThread,
  seenSeq: number,
  openCard: OpenCard | null,
  on: boolean,
): Band | null {
  const now = useClock(on)
  return on ? bandOf({ summary: thread.summary, seenSeq, openCard, now }) : null
}

/**
 * Part 1, under the two lines of a row: the icon, the label with its age,
 * and the latest event on at most 2 lines. It opens from 0fr to 1fr.
 */
export function BandLead({
  openCard,
  band,
}: {
  /** The open card of the thread, or null. */
  openCard: OpenCard | null
  band: Band
}) {
  const look = leadLook(band, openCard)
  return (
    <span data-slot="band-lead" className="grid">
      <span className="min-h-0 overflow-hidden">
        <span
          data-slot="band-fade"
          className="flex min-w-[calc(var(--band-lead-min)+10px-var(--row-start,10px))] items-start gap-1.75 pt-1.5 text-ui leading-4.5 [&>span:first-child]:mt-0.5 [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0"
        >
          {look.icon}
          <span className="line-clamp-2 min-w-0 text-soft-foreground">
            <b
              data-slot="band-label"
              className={cn("mr-2 font-semibold num", look.tone)}
            >
              {band.label.text}
            </b>
            {band.latest.text}
          </span>
        </span>
      </span>
    </span>
  )
}

// --- Part 2 -----------------------------------------------------------------

const chipTone: Record<PullRequestChip["state"], string> = {
  merged: "text-muted-foreground",
  failed: "text-fail",
  running: "text-live",
  ready: "text-pass",
}

const chipFill: Record<PullRequestChip["state"], string> = {
  merged: "bg-muted text-muted-foreground",
  failed: "bg-fail-soft text-fail",
  running: "bg-live/10 text-live",
  ready: "bg-pass-soft text-pass",
}

function ChipIcon({ state }: { state: PullRequestChip["state"] }) {
  if (state === "running") return <Ring className="size-[11px]" />
  if (state === "merged") return <GitMergeIcon />
  if (state === "failed") return <CircleXIcon />
  return <GitPullRequestIcon />
}

const workLine =
  "flex h-5 min-w-0 items-center gap-1.75 text-ui whitespace-nowrap text-soft-foreground [&>svg]:size-[13px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground"

/** The summary of 2 or more pull requests, with the failing and ready counts in color. */
function PullRequestsSummary({ text }: { text: string }) {
  const parts = text.split(" · ")
  return (
    <span className="min-w-0 truncate">
      {parts.map((part, at) => (
        <React.Fragment key={part}>
          {at > 0 && <span className="mx-1.5 opacity-60">·</span>}
          {at === 0 ? (
            <b className="font-semibold text-foreground num">{part}</b>
          ) : (
            <span
              className={cn(
                part.endsWith("failing") && "text-fail",
                part.endsWith("ready") && "text-pass",
              )}
            >
              {part}
            </span>
          )}
        </React.Fragment>
      ))}
    </span>
  )
}

export function WorkRow({ line }: { line: WorkLine }) {
  switch (line.kind) {
    case "uncommitted":
      return (
        <span className={workLine}>
          <FileIcon aria-hidden />
          <span className="min-w-0 truncate">{line.text}</span>
          <span className="shrink-0 text-xs num">
            <span className="text-pass">+{line.added}</span>{" "}
            <span className="text-fail">−{line.removed}</span>
          </span>
        </span>
      )
    case "push":
      return (
        <span className={workLine}>
          <ArrowUpIcon aria-hidden />
          <span className="min-w-0 truncate">{line.text}</span>
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {line.branch}
          </span>
        </span>
      )
    case "pull-request": {
      const { chip } = line
      const tone = chip.fixing ? "text-live" : chipTone[chip.state]
      return (
        <span className={cn(workLine, "[&>svg]:text-current")}>
          <span className={cn("flex", chipTone[chip.state])}>
            {chip.state === "running" ? (
              <Ring className="size-[13px]" />
            ) : (
              <span className="flex [&>svg]:size-[13px]">
                <ChipIcon state={chip.state} />
              </span>
            )}
          </span>
          <span className={cn("min-w-0 truncate", tone)}>
            <b className="mr-1.5 font-semibold text-foreground num">
              #{chip.number}
            </b>
            {chip.text}
          </span>
        </span>
      )
    }
    case "pull-requests":
      return (
        <>
          <span className={workLine}>
            <GitPullRequestIcon aria-hidden />
            <PullRequestsSummary text={line.text} />
          </span>
          <span
            data-slot="band-chips"
            className="flex gap-1 overflow-hidden pl-5"
          >
            {line.chips.map((chip) => (
              <span
                key={chip.number}
                title={`#${chip.number} · ${chip.text}`}
                className={cn(
                  "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs whitespace-nowrap num [&_svg]:size-[11px]",
                  chipFill[chip.state],
                )}
              >
                <ChipIcon state={chip.state} />#{chip.number}
                {chip.fixing && (
                  <Ring className="ml-0.5 size-[11px] text-live" />
                )}
              </span>
            ))}
          </span>
        </>
      )
    case "none":
      return (
        <span className={cn(workLine, "text-muted-foreground")}>
          <FileIcon aria-hidden />
          <span>{line.text}</span>
        </span>
      )
  }
}

// --- Part 3 -----------------------------------------------------------------

const ownerFill: Record<OwnerLabel["who"], string> = {
  you: "bg-attn-soft text-attn",
  agent: "bg-live/11 text-live",
  ci: "bg-muted text-soft-foreground",
  ready: "bg-pass-soft text-pass",
  none: "bg-muted text-muted-foreground",
}

function OwnerMark({ who }: { who: OwnerLabel["who"] }) {
  if (who === "you") {
    return (
      <i aria-hidden className="size-1.5 shrink-0 rounded-full bg-attn-dot" />
    )
  }
  if (who === "agent" || who === "ci") return <Ring className="size-[11px]" />
  if (who === "ready")
    return <CircleCheckIcon aria-hidden className="size-[11px]" />
  return null
}

/**
 * The command that an action sends from the list: only a retry and the
 * choice of a one-question card, which need nothing more. Every other action
 * opens the thread: one with no command (an approval is one), a message (it
 * needs a draft) and a stop (it needs the id of the turn).
 */
type ListCommand = Extract<
  OwnerCommand,
  { type: "turn.retry" | "question.answer" }
>

function listCommand(action: OwnerAction): ListCommand | null {
  const { command } = action
  if (command === null) return null
  if (command.type === "turn.retry" || command.type === "question.answer") {
    return command
  }
  return null
}

/** The reason of a failed command, for the owner. */
function failure(cause: unknown): string {
  return cause instanceof Error && cause.message !== ""
    ? cause.message
    : "The command did not go."
}

/** One command of a row at a time, for each question or thread (spec 5.10). */
const rowCommands = createCommandGate()

/** What a sent command gave: the row shows it under its buttons. */
type Sent =
  | { key: string; state: "pending" | "accepted" }
  | { key: string; state: "refused"; reason: string }

export type RowCommands = {
  /** At most 2 actions of the owner label, as the row shows them. */
  actions: OwnerAction[]
  /** The key of each action, for React. */
  keys: string[]
  /** The last command of these actions, or null. */
  sent: Sent | null
  run: (action: OwnerAction) => void
}

/**
 * The actions of part 3 of a row and what they sent (spec 5.10). A retry
 * and the answer of a question go from the row. Each other action opens the
 * thread, where the card of an approval is. A sent command keeps the buttons off until its receipt. An
 * accepted one keeps them off until the actions change: the thread moved
 * on. A refused one says why in the row. The thread view does the same
 * (`thread-lines.tsx`, `thread-cards.tsx`).
 */
export function useRowCommands(
  thread: ListThread,
  owner: OwnerLabel,
  onOpen: () => void,
  // The phone card shows each choice of a question (spec 5.12).
  max = 2,
): RowCommands {
  const actions = owner.actions.slice(0, max)
  const keys = actions.map((action) => `${action.kind}:${action.label}`)
  // The card that the buttons answer, with the buttons: a second question
  // of the thread can have the same choices, and a second failure has the
  // same Retry, but not the same card. The question has its id, and each
  // other card the `seq` of the summary that shows it.
  const answer = actions.find(
    (action) => action.command?.type === "question.answer",
  )?.command
  const card =
    answer?.type === "question.answer"
      ? `question:${answer.question}`
      : `seq:${thread.summary.seq}`
  const shownKey = `${card}|${keys.join("|")}`
  const [sent, setSent] = React.useState<Sent | null>(null)
  // A new card starts with no receipt (React: state from a change of props).
  if (sent !== null && sent.key !== shownKey) setSent(null)
  const current = sent !== null && sent.key === shownKey ? sent : null

  const run = (action: OwnerAction) => {
    const command = listCommand(action)
    if (command === null) {
      onOpen()
      return
    }
    const id = thread.summary.id
    // A second click before the receipt sends nothing: a click on another
    // choice too, because both answer the one question.
    void rowCommands.once(rowCommandKey(id, command), async () => {
      setSent({ key: shownKey, state: "pending" })
      try {
        // The machine of the row takes its command.
        const client = await sourceClient(thread)
        if (client === null) {
          setSent(null)
          onOpen()
          return
        }
        const receipt = await client.command({
          ...command,
          id: crypto.randomUUID(),
          thread: id,
        })
        setSent(
          receipt.state === "refused"
            ? {
                key: shownKey,
                state: "refused",
                reason: receipt.reason.message,
              }
            : { key: shownKey, state: "accepted" },
        )
      } catch (cause) {
        setSent({ key: shownKey, state: "refused", reason: failure(cause) })
      }
    })
  }
  return { actions, keys, sent: current, run }
}

/** The buttons of part 3 and the receipt of the last command. */
export function OwnerButtons({
  commands,
  wrap = false,
}: {
  commands: RowCommands
  /** The buttons wrap and cut their label, for a narrow card (the board). */
  wrap?: boolean
}) {
  const { actions, keys, sent, run } = commands
  // Off from the click to the receipt, and after it until the thread moves
  // on. A refusal turns them on again.
  const off = sent !== null && sent.state !== "refused"
  // The choices of a question can be long, and three buttons can wrap.
  const oneLine =
    actions.length === 1 ||
    (actions.length === 2 && actions.every(({ kind }) => kind !== "answer"))
  return (
    <>
      {actions.length > 0 && (
        <div
          data-slot="owner-actions"
          data-lines={oneLine ? "one" : "more"}
          className={cn(
            "pointer-events-auto flex max-w-full min-w-0 gap-1.5",
            wrap && "flex-wrap",
          )}
        >
          {actions.map((action, at) => (
            <Button
              key={keys[at]}
              size="xs"
              variant={action.primary ? "default" : "outline"}
              disabled={off}
              onClick={() => run(action)}
              className={cn(
                wrap
                  ? "max-w-full min-w-0 justify-start"
                  : "last:min-w-0 last:shrink",
              )}
            >
              <span className="truncate">{action.label}</span>
            </Button>
          ))}
        </div>
      )}
      {sent?.state === "accepted" && (
        <span
          data-slot="owner-receipt"
          data-state="accepted"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <CheckIcon aria-hidden className="size-3 shrink-0" />
          Sent
        </span>
      )}
      {sent?.state === "refused" && (
        <span
          data-slot="owner-receipt"
          data-state="refused"
          role="alert"
          className="max-w-full text-xs text-fail"
        >
          {sent.reason}
        </span>
      )}
    </>
  )
}

// --- The side column ----------------------------------------------------------

/**
 * Parts 2 and 3 of a row, at its right: 55% of the card, in two columns of
 * 1.75fr and 1fr. The column opens with part 1, and its buttons take clicks
 * over the row link.
 */
export function BandSide({
  thread,
  band,
  onOpen,
}: {
  thread: ListThread
  band: Band
  /** Opens the thread, as a click on the card does. */
  onOpen: () => void
}) {
  const { owner } = band
  const commands = useRowCommands(thread, owner, onOpen)
  return (
    <div
      data-slot="band-side"
      className="pointer-events-none relative z-10 col-span-full row-start-1 grid self-start justify-self-end"
    >
      <div className="min-h-0 overflow-hidden">
        <div
          data-slot="band-fade"
          className="grid grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] gap-6"
        >
          <div data-slot="band-work" className="flex min-w-0 flex-col gap-1.25">
            {band.work.map((line) => (
              <WorkRow key={line.kind} line={line} />
            ))}
          </div>
          <div
            data-slot="band-owner"
            className="flex min-w-0 flex-col items-start gap-2"
          >
            <div className="flex max-w-full min-w-0 flex-col items-start gap-1">
              <span className="flex max-w-full items-center gap-1.5">
                <span
                  data-slot="owner-label"
                  data-who={owner.who}
                  data-case={owner.case}
                  className={cn(
                    "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm pr-1.75 pl-1.5 text-xs font-semibold whitespace-nowrap",
                    ownerFill[owner.who],
                  )}
                >
                  <OwnerMark who={owner.who} />
                  {owner.label}
                </span>
                <TaskMark tasks={thread.summary.tasks} />
              </span>
              <span
                data-slot="owner-text"
                className="max-w-full truncate text-ui leading-4.25 text-soft-foreground"
              >
                <ShownText
                  text={owner.text}
                  parts={owner.textParts}
                  interactive={false}
                />
              </span>
            </div>
            <OwnerButtons commands={commands} />
          </div>
        </div>
      </div>
    </div>
  )
}
