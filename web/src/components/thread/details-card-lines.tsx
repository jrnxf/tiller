// The lines of the details card of a thread (thread screens spec 5.18). The
// card draws them from the facts of the thread, and its edit mode draws the
// same lines with nothing to press in them.
import {
  titleOf,
  type PullRequestCheck,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { childStateWords } from "@shared/thread/turn-words"
import { Link } from "@tanstack/react-router"
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { childAge, useChildState } from "./child-mark"
import { OpenIn } from "./open-in-editor"
import { Counts } from "@/components/review/parts"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { ThreadServer } from "@jrnxf/tiller/chat/protocol"

import type { CardLine } from "@/lib/details-card"

export type CardMeter = {
  label: string
  value: string
  /** The filled part of the bar, from 0 to 1. Null: no bar fits the number. */
  share: number | null
  tone: "warn" | "full" | null
  /** What the tooltip says: the window size, or when the limit resets. */
  more: string
}

/** What the card knows of its thread. Null: the thread has no such fact. */
export type CardFacts = {
  branch: {
    name: string
    more: string
    /** Null with no branch to copy. */
    onCopy: (() => void) | null
    changes: {
      added: number
      removed: number
      more: string
      onOpen: () => void
    } | null
  } | null
  pr: {
    number: number
    title: string
    url: string | null
    word: string
    tone: "fail" | "pass" | null
    checks: readonly PullRequestCheck["state"][]
    /** The other pull requests of the thread. */
    others: number
  } | null
  machine: {
    /** Null until the info of the source loads. */
    name: string | null
    worktree: boolean
    /** The thread that "Open in" opens, in the shell of its own Mac. */
    openIn: string | null
    /** "Show folder" of a thread with no folder of its own. */
    folder: { text: string; slot: string; onShow: () => void } | null
  } | null
  /** `linked`: the address is of the machine of this window. */
  servers: { list: readonly ThreadServer[]; linked: boolean } | null
  folder: { text: string; path: string } | null
  kids: {
    needs: readonly ThreadRow[]
    all: readonly ThreadRow[]
    onAll: () => void
  } | null
  context: CardMeter | null
  limits: readonly CardMeter[]
  model: string | null
  spent: { money: string | null; steps: string | null } | null
}

/** The lines of one kind that show before "N more". */
const SERVERS_MAX = 3
const KIDS_MAX = 5

const PRESS =
  "rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
const STRONG = "font-medium text-foreground"

function Line({
  left,
  right,
  slot,
}: {
  left: React.ReactNode
  right?: React.ReactNode
  slot: CardLine
}) {
  return (
    <div
      data-slot={`card-${slot}`}
      className="flex h-6.5 min-w-0 items-center gap-2 whitespace-nowrap"
    >
      <span className="flex min-w-0 items-center gap-1.5">{left}</span>
      {Boolean(right) && (
        <span className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5">
          {right}
        </span>
      )}
    </div>
  )
}

/** A word of a line that does something, or the word alone in the edit mode. */
function Press({
  still,
  onPress,
  className,
  children,
  ...props
}: React.ComponentProps<"button"> & { still: boolean; onPress: () => void }) {
  if (still) return <span className={className}>{children}</span>
  return (
    <button
      type="button"
      onClick={(event) => {
        // Safari gives a pressed button no focus, and the focus comes back
        // here when what it opened closes.
        event.currentTarget.focus()
        onPress()
      }}
      className={cn(PRESS, className)}
      {...props}
    >
      {children}
    </button>
  )
}

function OutLink({
  still,
  href,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"a">, "href"> & {
  still: boolean
  href: string | null
}) {
  if (still || href === null) {
    return <span className={className}>{children}</span>
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(PRESS, className)}
      {...props}
    >
      {children}
    </a>
  )
}

const CHECKS = {
  failed: "bg-fail",
  running: "bg-fg10",
  unknown: "bg-fg10",
  passed: "bg-pass-fill",
} as const

/** The checks of a pull request: failed, then running, then passed. */
function CheckBar({ checks }: { checks: readonly (keyof typeof CHECKS)[] }) {
  return (
    <span aria-hidden className="flex w-8 gap-0.75">
      {(["failed", "running", "unknown", "passed"] as const).map((state) => {
        const count = checks.filter((check) => check === state).length
        // More pieces than that have no width in the bar.
        const pieces = checks.length > 5 ? Math.min(count, 1) : count
        return Array.from({ length: pieces }, (_, index) => (
          <span
            key={`${state}-${String(index)}`}
            className={cn(
              "h-0.75 min-w-0.75 grow-(--count) basis-0 rounded-full",
              CHECKS[state],
            )}
            style={{ "--count": count / pieces } as React.CSSProperties}
          />
        ))
      })}
    </span>
  )
}

function Meter({ meter, still }: { meter: CardMeter; still: boolean }) {
  const shape = (
    <>
      <span className="mb-1.25 flex justify-between gap-1 text-xs leading-4.5">
        <span className="truncate text-muted-foreground">{meter.label}</span>
        <span className={STRONG}>{meter.value}</span>
      </span>
      {meter.share !== null && (
        <span className="block h-0.75 overflow-hidden rounded-full bg-fg10">
          <span
            className={cn(
              "block h-full w-(--share) rounded-full",
              meter.tone === null && "bg-foreground/45",
              meter.tone === "warn" && "bg-attn-dot",
              meter.tone === "full" && "bg-fail",
            )}
            style={
              {
                "--share": `${Math.min(1, meter.share) * 100}%`,
              } as React.CSSProperties
            }
          />
        </span>
      )}
    </>
  )
  const box = "block min-w-0 flex-1 text-left"
  if (still) return <span className={box}>{shape}</span>
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          meter.share === null ? (
            <span className={box} />
          ) : (
            <span
              role="meter"
              aria-label={meter.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.min(1, meter.share) * 100)}
              aria-valuetext={`${meter.value}. ${meter.more}`}
              className={box}
            />
          )
        }
      >
        {shape}
      </TooltipTrigger>
      <TooltipContent side="bottom">{meter.more}</TooltipContent>
    </Tooltip>
  )
}

const DOTS = {
  waiting: "bg-attn-dot",
  failed: "bg-fail",
  running: "bg-live",
} as const

function ChildLine({ child, still }: { child: ThreadRow; still: boolean }) {
  const state = useChildState(child)
  const age = useClockValue((now) => childAge(child, now))
  const dot =
    state !== null && state in DOTS
      ? DOTS[state as keyof typeof DOTS]
      : "bg-muted-foreground/50"
  const words = (
    <>
      <span aria-hidden className={cn("size-1.75 rounded-full", dot)} />
      <span className="min-w-0 truncate">{titleOf(child)}</span>
      {state !== null && (
        <span className="sr-only">, {childStateWords[state]}</span>
      )}
      <span
        className={cn(
          "ml-auto pl-1",
          state === "waiting"
            ? "font-medium text-attn"
            : "text-muted-foreground",
        )}
      >
        {age}
      </span>
    </>
  )
  const row = "flex h-6.5 min-w-0 items-center gap-2 whitespace-nowrap"
  if (still) return <div className={row}>{words}</div>
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: child.id }}
      data-slot="card-kid"
      className={cn(
        row,
        "-mx-1.5 rounded-md px-1.5 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      {words}
    </Link>
  )
}

/** The dev servers: the first ones, and the others at a press. */
function Servers({
  list,
  linked,
  named,
  still,
}: NonNullable<CardFacts["servers"]> & {
  /** With the command that started each one. */
  named: boolean
  still: boolean
}) {
  const [all, setAll] = React.useState(false)
  const more = all ? 0 : list.length - SERVERS_MAX
  return (
    <>
      {list
        .slice(0, all ? undefined : SERVERS_MAX)
        .map(({ port, https, command }) => (
          <Line
            key={port}
            slot="server"
            left={
              <OutLink
                still={still}
                href={
                  linked
                    ? `${https === true ? "https" : "http"}://localhost:${String(port)}`
                    : null
                }
                className={cn(STRONG, "inline-flex items-center gap-1.5")}
              >
                localhost:{port}
                {linked && (
                  <ArrowUpRightIcon
                    aria-hidden
                    className="size-3 text-muted-foreground"
                  />
                )}
              </OutLink>
            }
            right={
              named &&
              command !== undefined && (
                <span
                  title={command}
                  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the picked mock of the card: mono one step under its lines, so the two look the same size
                  className="max-w-32 truncate font-mono text-[11.5px] text-muted-foreground"
                >
                  {command}
                </span>
              )
            }
          />
        ))}
      {more > 0 && (
        <div className="flex h-6.5 items-center text-muted-foreground">
          <Press
            still={still}
            onPress={() => setAll(true)}
            data-command="show-all-servers"
          >
            {more} more
          </Press>
        </div>
      )}
    </>
  )
}

/** Whether a line has something to say in its form. */
export function showsLine(
  line: CardLine,
  form: number,
  facts: CardFacts,
): boolean {
  switch (line) {
    case "branch":
      return facts.branch !== null
    case "pr":
      return facts.pr !== null
    case "machine":
      return facts.machine !== null
    case "server":
      return (facts.servers?.list.length ?? 0) > 0
    case "folder":
      return facts.folder !== null
    case "kids":
      return (
        ((form === 0 ? facts.kids?.needs : facts.kids?.all)?.length ?? 0) > 0
      )
    case "meters":
      return metersOf(form, facts).length > 0
    case "model":
      return facts.model !== null
    case "spent":
      return spentWords(form, facts) !== ""
  }
}

const metersOf = (form: number, facts: CardFacts): readonly CardMeter[] => [
  ...(form === 2 || facts.context === null ? [] : [facts.context]),
  ...(form === 1 ? [] : facts.limits),
]

function spentWords(form: number, { spent }: CardFacts): string {
  if (spent === null) return ""
  const money = spent.money === null ? null : `${spent.money} spent`
  return [money, form === 0 || money === null ? spent.steps : null]
    .filter((part) => part !== null)
    .join(" · ")
}

/**
 * One line of the card. `still`: in the edit mode the line is itself a
 * button, so nothing in it takes a press.
 */
export function CardLineView({
  line,
  form,
  facts,
  still = false,
}: {
  line: CardLine
  form: number
  facts: CardFacts
  still?: boolean
}) {
  switch (line) {
    case "branch": {
      if (facts.branch === null) return null
      const { name, more, onCopy, changes } = facts.branch
      return (
        <Line
          slot={line}
          left={
            <Press
              still={still || onCopy === null}
              onPress={() => onCopy?.()}
              data-command="copy-branch"
              title={`${name}\n${more}\nClick to copy`}
              aria-label={`Copy the branch name ${name}`}
              // oxlint-disable-next-line shadcn/no-arbitrary-values -- the picked mock of the card sets the branch one step over its lines
              className={cn(STRONG, "min-w-0 truncate text-[13.5px]")}
            >
              {name}
            </Press>
          }
          right={
            form === 0 &&
            changes !== null && (
              <Press
                still={still}
                onPress={changes.onOpen}
                data-command="review-changes"
                title={changes.more}
                aria-label={`Review the changes: ${String(changes.added)} added, ${String(changes.removed)} removed`}
              >
                <Counts
                  added={changes.added}
                  removed={changes.removed}
                  className="font-sans font-medium"
                />
              </Press>
            )
          }
        />
      )
    }
    case "pr": {
      if (facts.pr === null) return null
      const { number, title, url, word, tone, checks, others } = facts.pr
      return (
        <Line
          slot={line}
          left={
            <>
              <OutLink
                still={still}
                href={url}
                title={title}
                className={STRONG}
              >
                #{number}
              </OutLink>
              <span
                className={cn(
                  "truncate",
                  tone === null && "text-muted-foreground",
                  tone === "fail" && "text-fail",
                  tone === "pass" && "text-pass",
                )}
              >
                {word}
              </span>
              {others > 0 && (
                <span
                  className="text-muted-foreground"
                  title={`${String(others)} more in the panel`}
                >
                  +{others}
                </span>
              )}
            </>
          }
          right={
            form === 0 && checks.length > 0 && <CheckBar checks={checks} />
          }
        />
      )
    }
    case "machine": {
      if (facts.machine === null) return null
      const { name, worktree, openIn, folder } = facts.machine
      return (
        <Line
          slot={line}
          left={
            <>
              {name === null ? (
                <Skeleton className="h-3.5 w-14" />
              ) : (
                <span className={cn(STRONG, "truncate")} title={name}>
                  {name}
                </span>
              )}
              {worktree && (
                <span className="text-muted-foreground">worktree</span>
              )}
            </>
          }
          right={
            form === 0 &&
            (folder !== null ? (
              <Press
                still={still}
                onPress={folder.onShow}
                data-slot={folder.slot}
              >
                {folder.text}
              </Press>
            ) : (
              openIn !== null &&
              (still ? (
                <>
                  Open in Finder
                  <ChevronDownIcon
                    aria-hidden
                    className="size-3 text-muted-foreground"
                  />
                </>
              ) : (
                <OpenIn thread={openIn} />
              ))
            ))
          }
        />
      )
    }
    case "server":
      return (
        facts.servers !== null && (
          <Servers {...facts.servers} named={form === 0} still={still} />
        )
      )
    case "folder":
      return (
        facts.folder !== null && (
          <Line
            slot={line}
            left={
              <span
                className="truncate text-muted-foreground"
                title={facts.folder.path}
              >
                {facts.folder.text}
              </span>
            }
          />
        )
      )
    case "kids": {
      if (facts.kids === null) return null
      const { needs, all, onAll } = facts.kids
      const list = form === 0 ? needs : all
      const more = list.length - KIDS_MAX
      return (
        <>
          {list.slice(0, KIDS_MAX).map((child) => (
            <ChildLine key={child.id} child={child} still={still} />
          ))}
          {more > 0 && (
            <div className="flex h-6.5 items-center pl-3.75 text-muted-foreground">
              <Press
                still={still}
                onPress={onAll}
                data-command="show-all-children"
              >
                {more} more
              </Press>
            </div>
          )}
        </>
      )
    }
    case "meters":
      return (
        <div data-slot="card-meters" className="flex gap-4 pt-1 pb-1.25">
          {metersOf(form, facts).map((meter) => (
            <Meter key={meter.label} meter={meter} still={still} />
          ))}
        </div>
      )
    case "model":
      return (
        <Line
          slot={line}
          left={<span className="text-muted-foreground">Model</span>}
          right={<span className="font-medium">{facts.model}</span>}
        />
      )
    case "spent":
      return (
        <div
          data-slot="card-spent"
          className="flex h-6 items-center truncate text-xs text-muted-foreground"
        >
          {spentWords(form, facts)}
        </div>
      )
  }
}
