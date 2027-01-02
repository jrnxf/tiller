// The details card of a thread (thread screens spec 5.18): a card over the
// conversation, with the facts that the owner looks up most. It reads the log
// of the view, so it opens no stream of its own.
import {
  branchLines,
  changesPanel,
  changesSum,
  contextUse,
  familyChildrenOf,
  formatTokens,
  formatUsd,
  modelIdOf,
  modelNameIn,
  pullRequestPanel,
  pullRequestRowWord,
  runningTurnStart,
  stepsText,
  threadSpent,
  threadStartOf,
  type PullRequestItem,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { limitMeters, type LimitMeter } from "@shared/limits/limits-view"
import { childStateOf } from "@shared/thread/turn-words"
import { queryOptions, useQuery } from "@tanstack/react-query"
import { SlidersHorizontalIcon } from "lucide-react"
import * as React from "react"

import { DetailsCardEditor } from "./details-card-editor"
import {
  CardLineView,
  showsLine,
  type CardFacts,
  type CardMeter,
} from "./details-card-lines"
import { useThreadView } from "./thread-context"
import { NO_MODELS, openPullRequestWord, pullRequestUrl } from "./thread-panel"
import { usePlanLimitsRead } from "@/api/limits"
import { HOME } from "@/api/other-machines"
import { useMachineKey } from "@/app/machine"
import {
  filesText,
  SHOW_FOLDER,
  useShowFolder,
  useThreadHome,
} from "@/components/thread-home"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useIsPhone } from "@/hooks/use-media-query"
import { useClockValue } from "@/lib/clock"
import {
  cardKeptOpen,
  lineOf,
  useCardLayout,
  type CardLayout,
  type CardPlace,
} from "@/lib/details-card"
import { useReviewRoute } from "@/lib/review-route"
import { atDoor } from "@/lib/shell"
import { openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

import type { ProtocolClient } from "@/api/protocol-client"

/** What the thread view tells its card. */
export type CardView = {
  /** The card covers the conversation: Escape closes it. */
  over: boolean
  /** Whether the keys of this part are for the view under the card. */
  holds: (target: Node) => boolean
  onClose: () => void
  /** The thread that "Open in" opens, or null. */
  openIn: string | null
  /** "This Mac", or null until the info of the source loads. */
  place: string | null
}

/** The time between two reads of the ports while the card shows. */
const SERVERS_EVERY_MS = 5_000

/** The dev servers of a thread. */
const threadServersQuery = (
  client: ProtocolClient,
  machine: string,
  threadId: string,
) =>
  queryOptions({
    queryKey: ["thread-servers", machine, threadId],
    queryFn: ({ signal }) => client.threadServers(threadId, signal),
    retry: false,
  })

/**
 * Reads the servers before the log loads, so that the first frame of the card
 * has them. With no card to show, it reads nothing.
 */
export function useServersAhead(
  client: ProtocolClient,
  machine: string,
  threadId: string,
): void {
  const phone = useIsPhone()
  const [wanted] = React.useState(cardKeptOpen)
  useQuery({
    ...threadServersQuery(client, machine, threadId),
    enabled: wanted && !phone,
    // The card draws them, so the page does not render again.
    notifyOnChangeProps: [],
  })
}

/** A limit at this percent or more has the warning color, as the context. */
const LIMIT_WARN = 80

function meterOf(limit: LimitMeter): CardMeter {
  const window = limit.key.slice(limit.key.indexOf(":") + 1)
  const age = limit.age === null ? "" : `, read ${limit.age}`
  return {
    label:
      window === "five_hour"
        ? "5h"
        : window === "seven_day"
          ? "Week"
          : (limit.title
              .split(" · ")
              .at(-1)
              ?.replace(/ window$/, "") ?? "Limit"),
    value: `${String(limit.percent)}%`,
    share: limit.percent / 100,
    tone: limit.reached ? "full" : limit.percent >= LIMIT_WARN ? "warn" : null,
    more: `${limit.title}. ${limit.reset}${age}`,
  }
}

/** The color of the word of an open pull request, in the order of the word. */
function openTone({ pr, state }: PullRequestItem): "fail" | "pass" | null {
  if (pr.draft) return null
  if (pr.merge === "conflicts") return "fail"
  if (state === "running") return null
  if (pr.checks.some((check) => check.state === "failed")) return "fail"
  return state === "ready" ? "pass" : null
}

function copyBranch(name: string): void {
  navigator.clipboard.writeText(name).then(
    () => toast.add({ title: "Branch name copied", timeout: 3_000 }),
    () =>
      toast.add({
        title: "Could not copy the branch name",
        description: name,
        timeout: 8_000,
      }),
  )
}

function useCardFacts({
  client,
  threadId,
  summaries,
  onFamily,
  openIn,
  place,
}: {
  client: ProtocolClient
  threadId: string
  summaries: readonly ThreadRow[]
  onFamily: () => void
  openIn: string | null
  place: string | null
}): { facts: CardFacts; dialog: React.ReactNode } {
  const view = useThreadView()
  const machine = useMachineKey()
  const review = useReviewRoute(threadId)
  const limits = usePlanLimitsRead()
  const log = view?.log
  const entries = log?.entries
  const session = log?.state ?? null
  const start = React.useMemo(
    () => (entries === undefined ? null : threadStartOf(entries)),
    [entries],
  )
  const running = React.useMemo(
    () => (entries === undefined ? null : runningTurnStart(entries)),
    [entries],
  )
  const summary = summaries.find(({ id }) => id === threadId)
  const threadPlace = start?.place ?? summary?.place
  const folder = threadPlace?.folder

  const changes = session === null ? null : session.changes
  const branch = React.useMemo((): CardFacts["branch"] => {
    const lines = branchLines(changes, threadPlace)
    if (lines === null) return null
    const { name, none = "No branch checked out", detail } = lines
    const panel = changesPanel(changes ?? undefined)
    const files = panel.reading ? 0 : panel.list.files.length
    return {
      name: name ?? none,
      more: detail,
      onCopy: name === null ? null : () => copyBranch(name),
      changes:
        panel.reading || files === 0
          ? null
          : {
              ...changesSum(panel.list),
              more: `${String(files)}${panel.list.more > 0 ? "+" : ""} changed ${files === 1 ? "file" : "files"}. Open the review`,
              onOpen: () => review.open({ changes: panel.view }),
            },
    }
  }, [changes, threadPlace, review])

  const prs = summary?.pullRequests
  const repository = threadPlace?.repository ?? summary?.place.repository
  const pr = React.useMemo((): CardFacts["pr"] => {
    const panel = pullRequestPanel(prs ?? [], { picked: null, running })
    const item = panel.open ?? panel.items[0] ?? panel.merged.at(-1)
    if (item === undefined) return null
    const ended = item.state === "merged" || item.state === "closed"
    return {
      number: item.pr.number,
      title: item.pr.title,
      url: pullRequestUrl(item.pr.repository ?? repository, item.pr.number),
      word: ended
        ? pullRequestRowWord(item.state)
        : openPullRequestWord(item.pr, item.state),
      tone: ended ? null : openTone(item),
      checks: ended ? [] : item.pr.checks.map((check) => check.state),
      others: panel.count - 1,
    }
  }, [prs, running, repository])

  const { data: servers } = useQuery({
    ...threadServersQuery(client, machine, threadId),
    refetchInterval: SERVERS_EVERY_MS,
  })

  const thisMac = place === "This Mac" && machine === HOME
  const { home } = useThreadHome({
    thread: threadId,
    place: threadPlace,
    client: () => Promise.resolve(client),
    part: "panel",
    state: session?.state,
  })
  const showFolder = useShowFolder({ thread: threadId, home, thisMac })

  const kids = React.useMemo(
    () => familyChildrenOf(summaries, threadId),
    [summaries, threadId],
  )
  // A limit of a child ends by the clock, with no new summary.
  const needIds = useClockValue((now) =>
    (["waiting", "failed"] as const)
      .flatMap((state) =>
        kids.filter((kid) => childStateOf(kid, now) === state),
      )
      .map(({ id }) => id)
      .join(" "),
  )

  const option = session?.options.find(({ id }) => id === "model")
  const model =
    typeof option?.value === "string"
      ? option.value
      : (start?.model ?? summary?.model ?? null)
  const models = option?.choices ?? NO_MODELS
  const context = React.useMemo((): CardMeter | null => {
    const use = contextUse(
      entries ?? [],
      model === null ? null : modelIdOf(models, model),
    )
    if (use === null) return null
    const { used, window, share, warn } = use
    return {
      label: "Context",
      value:
        share === null ? formatTokens(used) : `${Math.round(share * 100)}%`,
      share,
      tone: warn ? "warn" : null,
      more:
        window === null
          ? `${formatTokens(used)} tokens in the context`
          : `${formatTokens(used)} of ${formatTokens(window)} tokens in the context`,
    }
  }, [entries, model, models])

  const tail = log !== undefined && log.before !== null
  const spent = React.useMemo(
    () => threadSpent(summary?.spent, entries ?? [], tail),
    [summary?.spent, entries, tail],
  )
  const provider = start?.provider ?? summary?.provider

  return {
    dialog: showFolder.dialog,
    facts: {
      branch,
      pr,
      machine: {
        name: place,
        worktree:
          threadPlace?.worktree !== undefined ||
          (typeof changes === "object" && changes?.linked === true),
        openIn,
        folder:
          home === null
            ? null
            : {
                text: `Show folder · ${filesText(home)}`,
                slot: SHOW_FOLDER,
                onShow: showFolder.show,
              },
      },
      servers:
        servers === undefined
          ? null
          : { list: servers, linked: thisMac && !atDoor },
      folder:
        folder === undefined
          ? null
          : { text: folder.split("/").slice(-2).join("/"), path: folder },
      kids: {
        needs: needIds
          .split(" ")
          .flatMap((need) => kids.filter(({ id }) => id === need)),
        all: kids,
        onAll: onFamily,
      },
      context,
      limits: limitMeters(limits.limits ?? [], limits.now)
        .filter(({ key }) => key.startsWith(`${provider ?? ""}:`))
        .slice(0, 2)
        .map(meterOf),
      model: model === null ? null : modelNameIn(models, model),
      spent:
        spent === null
          ? null
          : {
              money: spent.usd === null ? null : formatUsd(spent.usd),
              steps: stepsText(spent.steps),
            },
    },
  }
}

const FRAME =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the picked mock of the card sets its text here, as the panel has it
  "pointer-events-auto max-h-full w-72 [scrollbar-width:none] overflow-y-auto overscroll-contain rounded-lg border bg-card text-[12.5px] leading-4.5 text-card-foreground shadow-float num"

/** The place of the card: the top right corner of the conversation. */
function CardPlaceBox({ children }: { children: React.ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-y-3 right-3 z-10 flex flex-col">
      {children}
    </div>
  )
}

/** The lines of a place that have something to say. */
const shownLines = (layout: CardLayout, place: CardPlace, facts: CardFacts) =>
  layout.lines[place].filter((line) =>
    showsLine(line, layout.forms[line] ?? 0, facts),
  )

export function DetailsCard({
  client,
  threadId,
  summaries,
  onFamily,
  over,
  holds,
  onClose,
  openIn,
  place,
}: CardView & {
  client: ProtocolClient
  threadId: string
  /** The summaries of the source, for the pull requests and the children. */
  summaries: readonly ThreadRow[]
  /** Shows each child thread. */
  onFamily: () => void
}) {
  const { facts, dialog } = useCardFacts({
    client,
    threadId,
    summaries,
    onFamily,
    openIn,
    place,
  })
  const [layout, setLayout] = useCardLayout()
  const [editing, setEditing] = React.useState(false)
  const customize = React.useRef<HTMLButtonElement>(null)
  const edited = React.useRef(false)
  React.useLayoutEffect(() => {
    if (edited.current && !editing) customize.current?.focus()
    edited.current = editing
  }, [editing])

  // On the way down, before the composer stops the turn on the same key.
  const onEscape = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return
    if (event.isComposing) return
    if (event.target instanceof Node && !holds(event.target)) return
    if (document.querySelector(openLayer) !== null) return
    event.preventDefault()
    event.stopPropagation()
    onClose()
  })
  const closes = over && !editing
  React.useEffect(() => {
    if (!closes) return
    const onKey = (event: KeyboardEvent) => onEscape(event)
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [closes])

  const parts = layout.order.flatMap((part) => {
    const lines = shownLines(layout, part, facts)
    return lines.length === 0 ? [] : [{ part, lines }]
  })
  const view = (place: CardPlace) =>
    shownLines(layout, place, facts).map((line) => (
      <CardLineView
        key={line}
        line={line}
        form={layout.forms[line] ?? 0}
        facts={facts}
      />
    ))
  return (
    <CardPlaceBox>
      <section
        aria-label="Thread details"
        data-slot="details-card"
        data-editing={editing ? "" : undefined}
        className={FRAME}
      >
        {editing ? (
          <DetailsCardEditor
            layout={layout}
            facts={facts}
            onLayout={setLayout}
            onDone={() => setEditing(false)}
          />
        ) : (
          <>
            {parts.map(({ part }) => (
              <div
                key={part}
                data-part={part}
                className="border-b px-3.5 py-2.5"
              >
                {view(part)}
              </div>
            ))}
            <div className="flex items-center gap-2 py-1.25 pr-2 pl-3.5">
              <div className="min-w-0 flex-1">{view("foot")}</div>
              <Button
                ref={customize}
                variant="quiet"
                size="icon-xs"
                title="Customize"
                aria-label="Customize the card"
                data-command="customize-details-card"
                onClick={() => setEditing(true)}
              >
                <SlidersHorizontalIcon />
              </Button>
            </div>
          </>
        )}
        {dialog}
      </section>
    </CardPlaceBox>
  )
}

/** The lines that a thread has most often, for the shape of the card. */
const USUAL = new Set<string>(["branch", "machine", "meters", "spent"])

/** The shape of the card while the log loads, in the layout of the owner. */
export function DetailsCardSkeleton() {
  const [layout] = useCardLayout()
  return (
    <CardPlaceBox>
      <div aria-hidden data-slot="details-card-skeleton" className={FRAME}>
        {layout.order.map((part) => {
          const lines = layout.lines[part].filter((line) => USUAL.has(line))
          return (
            lines.length > 0 && (
              <div key={part} className="border-b px-3.5 py-2.5">
                {lines.map((line) => (
                  <div key={line} className="flex h-6.5 items-center">
                    <Skeleton
                      className={cn(
                        "h-3.5",
                        lineOf(line).place === "work" ? "w-40" : "w-full",
                      )}
                    />
                  </div>
                ))}
              </div>
            )
          )
        })}
        <div className="flex h-8.5 items-center pl-3.5">
          <Skeleton className="h-3 w-28" />
        </div>
      </div>
    </CardPlaceBox>
  )
}
