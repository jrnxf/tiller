// The board: the threads in five columns by who owes the next step. Needs
// you, Working, In review, Done, Landed. The agents move the cards: a card flies to
// its new column when its thread changes state (`useCardFlight`), and it
// holds still while the pointer is over the column it would leave or enter.
import {
  bandOf,
  finishOf,
  providerLabelOf,
  modelLabel,
  placeLabel,
  isQuiet,
  seenSeqOf,
  titleOf,
  type Band,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { isSettled, isSnoozeHeld } from "@jrnxf/tiller/chat/protocol"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  ClockIcon,
  GitMergeIcon,
  GitForkIcon,
  RotateCcwIcon,
  ShieldIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { PromptInputButton } from "@/components/ai/prompt-input"
import {
  COLUMN_NAMES,
  columnOf,
  foldsIntoParent,
  heldColumns,
  sameColumns,
  type BoardColumn,
} from "@/components/board/columns"
import { useCardFlight } from "@/components/board/flight"
import {
  OwnerButtons,
  Ring,
  useRowCommands,
  WorkRow,
} from "@/components/full-list"
import { PageHeader } from "@/components/page"
import { PlaceLabel } from "@/components/place-chip"
import { RepoMark } from "@/components/repo-mark"
import { TaskMark } from "@/components/task-mark"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { useClock } from "@/lib/clock"
import { inPhoneApp } from "@/lib/shell"
import { cn } from "@/lib/utils"

/** The rows that Done and Landed show before "more". */
const FINISHED_SHOWN = 8
const ALL = "__all__"

type Card = {
  thread: ListThread
  band: Band
  children: number
}

const dotTone: Record<BoardColumn, string> = {
  need: "bg-attn-dot",
  work: "bg-live-dot animate-[live-pulse_2s_ease-in-out_infinite] motion-reduce:animate-none",
  review: "bg-merged",
  done: "bg-muted-foreground",
  landed: "bg-pass",
}

function engineOf(thread: ListThread): string {
  const { provider, model } = thread.summary
  return model === ""
    ? providerLabelOf(provider)
    : `${providerLabelOf(provider)} · ${modelLabel(model)}`
}

function repoOf(thread: ListThread): string {
  return placeLabel(thread.summary.place)
}

/** The order inside a column: the oldest wait first, else the newest first. */
function sortCards(column: BoardColumn, cards: Card[]): Card[] {
  const since = (card: Card) =>
    card.thread.summary.stateSince ?? card.thread.summary.lastAt ?? 0
  const last = (card: Card) => card.thread.summary.lastAt ?? 0
  if (column === "need") return cards.toSorted((a, b) => since(a) - since(b))
  if (column === "review") {
    const ready = (card: Card) => (card.band.owner.who === "ready" ? 0 : 1)
    return cards.toSorted((a, b) => ready(a) - ready(b) || last(b) - last(a))
  }
  return cards.toSorted((a, b) => last(b) - last(a))
}

export function BoardScreen() {
  const snapshot = useThreadListSnapshot()
  const now = useClock()
  const navigate = useNavigate()
  const [repo, setRepo] = React.useState<string>(ALL)
  const [hovered, setHovered] = React.useState<BoardColumn | null>(null)

  const cards = React.useMemo(() => {
    const ids = new Set(snapshot.threads.map((t) => t.summary.id))
    const childCount = new Map<string, number>()
    const made: { card: Card; column: BoardColumn }[] = []
    for (const thread of snapshot.threads) {
      const { summary } = thread
      if (repo !== ALL && repoOf(thread) !== repo) continue
      // The owner put it away: a snooze or a settle holds it.
      if (isSnoozeHeld(summary, now) || isSettled(summary)) continue
      const band = bandOf({
        summary,
        seenSeq: seenSeqOf(summary, snapshot.marks),
        openCard: snapshot.openCards.get(summary.id) ?? null,
        now,
      })
      const column = columnOf(thread, band, snapshot.needsYou)
      if (summary.parent !== undefined && ids.has(summary.parent)) {
        childCount.set(
          summary.parent,
          (childCount.get(summary.parent) ?? 0) + 1,
        )
        if (foldsIntoParent(thread, column)) continue
      }
      made.push({ card: { thread, band, children: 0 }, column })
    }
    for (const { card } of made) {
      card.children = childCount.get(card.thread.summary.id) ?? 0
    }
    return made
  }, [snapshot, now, repo])

  const wanted = React.useMemo(
    () =>
      new Map(
        cards.map(({ card, column }) => [card.thread.summary.id, column]),
      ),
    [cards],
  )
  const [shown, setShown] = React.useState(wanted)
  const next = heldColumns(shown, wanted, hovered)
  // The hold changes the shown columns as the pointer moves (React: state
  // from a change of props).
  if (!sameColumns(shown, next)) setShown(next)

  const columns: Record<BoardColumn, Card[]> = {
    need: [],
    work: [],
    review: [],
    done: [],
    landed: [],
  }
  for (const { card } of cards) {
    columns[next.get(card.thread.summary.id) ?? "done"].push(card)
  }
  for (const key of Object.keys(columns) as BoardColumn[]) {
    columns[key] = sortCards(key, columns[key])
  }
  const manyPlaces =
    new Set(snapshot.threads.map((thread) => thread.place)).size > 1

  const repos = React.useMemo(() => {
    const names = new Map<
      string,
      { name: string; machine: string; repository?: string }
    >()
    for (const thread of snapshot.threads) {
      const name = repoOf(thread)
      names.set(name, {
        name,
        machine: thread.source,
        ...(thread.summary.place.repository === undefined
          ? {}
          : { repository: thread.summary.place.repository }),
      })
    }
    return [...names.values()]
  }, [snapshot.threads])

  const board = React.useRef<HTMLDivElement>(null)
  useCardFlight(board)

  const open = (thread: ListThread) =>
    void navigate({
      to: "/threads/$threadId",
      params: { threadId: thread.summary.id },
    })

  const columnProps = (column: BoardColumn) => ({
    onPointerEnter: () => setHovered(column),
    onPointerLeave: () => setHovered(null),
  })

  return (
    <div ref={board} data-slot="board" className="flex h-full min-h-0 flex-col">
      <PageHeader title={inPhoneApp ? null : "Board"}>
        <DropdownMenu>
          <DropdownMenuTrigger
            data-slot="board-repository"
            // 28px, with taps in 44px on a touch screen.
            className="relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2.25"
            render={<PromptInputButton size="pick" />}
          >
            {repo === ALL ? "All repositories" : repo}
            <ChevronDownIcon aria-hidden className="size-3.5 opacity-60" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="end" className="w-60">
            <DropdownMenuRadioGroup
              value={repo}
              onValueChange={(value: string) => setRepo(value)}
            >
              <DropdownMenuRadioItem value={ALL}>
                All repositories
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {repos.map((item) => (
                <DropdownMenuRadioItem key={item.name} value={item.name}>
                  <RepoMark
                    label={item.name}
                    repository={item.repository}
                    machine={item.machine}
                  />
                  <span className="truncate">{item.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>
      {/* The board scrolls sideways; each column scrolls by itself. */}
      <div className="min-h-0 flex-1 bg-page">
        <ScrollArea scrollbars="scroll" fill clampContentMinWidth={false}>
          <div className="relative grid h-full min-w-[1176px] grid-cols-[minmax(262px,1.3fr)_minmax(222px,1fr)_minmax(222px,1fr)_minmax(200px,0.9fr)_minmax(200px,0.9fr)] grid-rows-[minmax(0,1fr)] gap-3 p-4 pb-0">
            {!snapshot.loaded ? (
              <>
                <SkeletonColumn column="need" />
                <SkeletonColumn column="work" />
                <SkeletonColumn column="review" />
                <SkeletonColumn column="done" />
                <SkeletonColumn column="landed" />
              </>
            ) : (
              <>
                <section
                  className="flex min-h-0 min-w-0 flex-col gap-2"
                  {...columnProps("need")}
                >
                  <ColumnHead
                    column="need"
                    count={columns.need.length}
                    hint="oldest first"
                  />
                  <ColumnBody gap="gap-2">
                    {columns.need.map((card) => (
                      <NeedCard
                        key={card.thread.summary.id}
                        card={card}
                        manyPlaces={manyPlaces}
                        onOpen={() => open(card.thread)}
                      />
                    ))}
                    {columns.need.length === 0 && (
                      <Empty text="Nothing waits on you." />
                    )}
                  </ColumnBody>
                </section>
                <section
                  className="flex min-h-0 min-w-0 flex-col gap-2"
                  {...columnProps("work")}
                >
                  <ColumnHead column="work" count={columns.work.length} />
                  <ColumnBody gap="gap-2">
                    {columns.work.map((card) => (
                      <WorkCard
                        key={card.thread.summary.id}
                        card={card}
                        manyPlaces={manyPlaces}
                      />
                    ))}
                    {columns.work.length === 0 && (
                      <Empty text="No agent works now." />
                    )}
                  </ColumnBody>
                </section>
                <section
                  className="flex min-h-0 min-w-0 flex-col gap-2"
                  {...columnProps("review")}
                >
                  <ColumnHead
                    column="review"
                    count={columns.review.length}
                    hint={(() => {
                      const ready = columns.review.filter(
                        (c) => c.band.owner.who === "ready",
                      ).length
                      return ready > 0 ? `${ready} ready` : undefined
                    })()}
                  />
                  <ColumnBody gap="gap-2">
                    {columns.review.map((card) => (
                      <ReviewCard
                        key={card.thread.summary.id}
                        card={card}
                        manyPlaces={manyPlaces}
                        onOpen={() => open(card.thread)}
                      />
                    ))}
                    {columns.review.length === 0 && (
                      <Empty text="Nothing to review." />
                    )}
                  </ColumnBody>
                </section>
                {(["done", "landed"] as const).map((column) => (
                  <section
                    key={column}
                    className="flex min-h-0 min-w-0 flex-col gap-0.5"
                    {...columnProps(column)}
                  >
                    <ColumnHead
                      column={column}
                      count={columns[column].length}
                    />
                    <ColumnBody gap="gap-0.5">
                      <FinishedRows column={column} cards={columns[column]} />
                    </ColumnBody>
                  </section>
                ))}
              </>
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

// --- Parts ------------------------------------------------------------------

function ColumnHead({
  column,
  count,
  hint,
}: {
  column: BoardColumn
  count: number
  hint?: string | undefined
}) {
  return (
    <div className="flex h-7 items-center gap-1.75 px-1 text-xs font-semibold text-soft-foreground">
      <i aria-hidden className={cn("size-1.5 rounded-full", dotTone[column])} />
      {COLUMN_NAMES[column]}
      <span className="font-normal text-muted-foreground num">{count}</span>
      {hint !== undefined && (
        <span className="ml-auto font-normal text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  )
}

/**
 * The cards of a column, which scroll by themselves. The body is the offset
 * parent of its cards, so the flight measures them in it.
 */
function ColumnBody({
  gap,
  children,
}: {
  gap: string
  children: React.ReactNode
}) {
  // The area reaches into the gap on the right, so its bar shows in the gap
  // and each card keeps the width of its column.
  return (
    <div className="-mr-3 -ml-1 min-h-0 flex-1">
      <ScrollArea scrollbars="scroll">
        <div
          data-slot="board-column-body"
          className={cn(
            "relative flex min-w-0 flex-col pt-0.5 pr-3 pb-4 pl-1",
            gap,
          )}
        >
          {children}
        </div>
      </ScrollArea>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return (
    <p className="rounded-(--r-xl) border border-dashed px-3 py-2.5 text-xs text-muted-foreground">
      {text}
    </p>
  )
}

function SkeletonColumn({ column }: { column: BoardColumn }) {
  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2">
      <ColumnHead column={column} count={0} />
      {[0, 1].map((at) => (
        <div
          key={at}
          className="flex flex-col gap-2 rounded-(--r-xl) border bg-card p-2.75"
        >
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      ))}
    </section>
  )
}

const cardBase =
  "group/card relative flex min-w-0 flex-col gap-1.75 rounded-(--r-xl) border bg-card px-2.75 py-2.5 transition-colors hover:border-border-strong"

/**
 * The buttons of a card. On a touch screen a button takes taps in 44px.
 * Buttons that can wrap take half of the 6px between two lines each: 30px.
 */
const cardButtons =
  "relative z-10 flex flex-wrap items-center gap-1.5 [&_[data-slot=owner-actions]>button]:relative [&_[data-slot=owner-actions]>button]:pointer-coarse:after:absolute [&_[data-slot=owner-actions]>button]:pointer-coarse:after:inset-x-0 [&_[data-slot=owner-actions]>button]:pointer-coarse:after:-inset-y-1 [&_[data-slot=owner-actions][data-lines=one]>button]:pointer-coarse:after:-inset-y-2.75"

/** The repository line of a card, with a slot at its right. */
function CardTop({
  thread,
  children,
}: {
  thread: ListThread
  children?: React.ReactNode
}) {
  const label = repoOf(thread)
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <RepoMark
        label={label}
        repository={thread.summary.place.repository}
        machine={thread.source}
      />
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {children}
      </span>
    </div>
  )
}

/** The title, as the link of the whole card. */
function CardTitle({ thread }: { thread: ListThread }) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread.summary.id }}
      className="text-sm leading-snug font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-(--r-xl) focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
    >
      {titleOf(thread.summary)}
    </Link>
  )
}

function CardFoot({ card, manyPlaces }: { card: Card; manyPlaces: boolean }) {
  const { thread, children } = card
  if (!manyPlaces && children === 0) return null
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {manyPlaces && <PlaceLabel thread={thread} />}
      {children > 0 && (
        <span className="inline-flex items-center gap-1 num">
          <GitForkIcon aria-hidden className="size-3" />
          {children}
        </span>
      )}
    </div>
  )
}

function needLook(card: Card) {
  switch (card.band.owner.case) {
    case "approval":
      return { Icon: ShieldIcon, tone: "text-attn", word: "Allow", quote: true }
    case "question":
      return {
        Icon: CircleHelpIcon,
        tone: "text-attn",
        word: "Answer",
        quote: true,
      }
    case "limit":
      return {
        Icon: ClockIcon,
        tone: "text-muted-foreground",
        word: "Limit",
        quote: false,
      }
    case "cut-turn":
      return {
        Icon: RotateCcwIcon,
        tone: "text-muted-foreground",
        word: "Cut",
        quote: false,
      }
    case "failed-check":
    case "failed-check-unseen":
      return {
        Icon: CircleXIcon,
        tone: "text-fail",
        word: "Check failed",
        quote: false,
      }
    case "failed-unseen":
      return {
        Icon: CircleXIcon,
        tone: "text-fail",
        word: "Failed",
        quote: false,
      }
    default:
      return {
        Icon: CircleHelpIcon,
        tone: "text-attn",
        word: "Waits",
        quote: false,
      }
  }
}

function NeedCard({
  card,
  manyPlaces,
  onOpen,
}: {
  card: Card
  manyPlaces: boolean
  onOpen: () => void
}) {
  const { thread, band } = card
  const commands = useRowCommands(thread, band.owner, onOpen)
  const look = needLook(card)
  const failed = look.tone === "text-fail"
  return (
    <article
      data-card={thread.summary.id}
      data-column="need"
      className={cn(
        cardBase,
        failed
          ? "border-fail/40"
          : look.tone === "text-attn" && "border-attn-dot/45",
      )}
    >
      <CardTop thread={thread}>
        <span className={cn("inline-flex items-center gap-1 num", look.tone)}>
          <look.Icon aria-hidden className="size-3" />
          {look.word}
          {band.label.age !== null && ` · ${band.label.age}`}
        </span>
      </CardTop>
      <CardTitle thread={thread} />
      {band.owner.text !== "" && band.owner.case !== "waiting" && (
        <p
          className={cn(
            "line-clamp-3 text-xs leading-normal text-soft-foreground",
            look.quote && "border-l-2 border-attn-dot pl-2.25",
          )}
        >
          {band.owner.text}
        </p>
      )}
      <div className={cardButtons}>
        <OwnerButtons commands={commands} wrap />
      </div>
      <CardFoot card={card} manyPlaces={manyPlaces} />
    </article>
  )
}

function WorkCard({ card, manyPlaces }: { card: Card; manyPlaces: boolean }) {
  const { thread, band } = card
  const pr = band.work.find((line) => line.kind === "pull-request")
  return (
    <article
      data-card={thread.summary.id}
      data-column="work"
      className={cardBase}
    >
      <CardTop thread={thread}>
        {pr?.kind === "pull-request" && (
          <span className="num">#{pr.chip.number}</span>
        )}
        <TaskMark tasks={thread.summary.tasks} />
        <AgentMark
          provider={thread.summary.provider}
          title={engineOf(thread)}
        />
      </CardTop>
      <CardTitle thread={thread} />
      <div className="flex min-w-0 items-center gap-1.5 rounded-md bg-fg7 px-1.75 py-1.25 text-xs text-soft-foreground">
        <Ring className="size-3 text-live" />
        <span className="min-w-0 truncate">
          {band.latest.isTitle ? "Working" : band.latest.text}
        </span>
        {band.label.age !== null && (
          <span className="ml-auto shrink-0 text-muted-foreground num">
            {band.label.age}
          </span>
        )}
      </div>
      <CardFoot card={card} manyPlaces={manyPlaces} />
    </article>
  )
}

function ReviewCard({
  card,
  manyPlaces,
  onOpen,
}: {
  card: Card
  manyPlaces: boolean
  onOpen: () => void
}) {
  const { thread, band } = card
  const commands = useRowCommands(thread, band.owner, onOpen)
  return (
    <article
      data-card={thread.summary.id}
      data-column="review"
      className={cardBase}
    >
      <CardTop thread={thread} />
      <CardTitle thread={thread} />
      <div className="flex min-w-0 flex-col gap-1">
        {band.work
          .filter((line) => line.kind !== "none")
          .map((line) => (
            <WorkRow key={line.kind} line={line} />
          ))}
      </div>
      {band.owner.actions.length > 0 && (
        <div className={cardButtons}>
          <OwnerButtons commands={commands} wrap />
        </div>
      )}
      <CardFoot card={card} manyPlaces={manyPlaces} />
    </article>
  )
}

/** The rows of Done or Landed: the newest ones, and the rest on a press. */
function FinishedRows({
  column,
  cards,
}: {
  column: "done" | "landed"
  cards: Card[]
}) {
  const [all, setAll] = React.useState(false)
  return (
    <>
      {(all ? cards : cards.slice(0, FINISHED_SHOWN)).map((card) => (
        <FinishedRow key={card.thread.summary.id} card={card} column={column} />
      ))}
      {cards.length > FINISHED_SHOWN && (
        <button
          type="button"
          onClick={() => setAll((was) => !was)}
          className="h-7 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted"
        >
          {all ? "Show fewer" : `${cards.length - FINISHED_SHOWN} more`}
        </button>
      )}
    </>
  )
}

/** A finished thread: its title, and what is left or where the work went. */
function FinishedRow({
  card,
  column,
}: {
  card: Card
  column: "done" | "landed"
}) {
  const { thread, band } = card
  const failed = band.owner.case === "failed"
  const quiet = isQuiet(thread.summary)
  const { left } = finishOf(thread.summary)
  const merged = thread.summary.pullRequests?.some(
    (pr) => pr.state === "merged",
  )
  const Icon = failed ? CircleXIcon : merged ? GitMergeIcon : CircleCheckIcon
  return (
    <Link
      data-card={thread.summary.id}
      data-column={column}
      to="/threads/$threadId"
      params={{ threadId: thread.summary.id }}
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.75 gap-y-0.5 rounded-md px-2 py-1.5 text-xs text-soft-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          failed
            ? "text-fail"
            : column === "done"
              ? "text-muted-foreground"
              : merged
                ? "text-merged"
                : "text-pass",
        )}
      />
      <span className="truncate">{titleOf(thread.summary)}</span>
      <span className="shrink-0 text-muted-foreground num">
        {failed ? "Failed" : quiet ? "Quiet" : (band.label.age ?? "")}
      </span>
      <span
        data-slot="finish-line"
        className={cn(
          "col-span-2 col-start-2 num",
          left === null ? "text-muted-foreground" : "text-attn",
        )}
      >
        {left ?? band.owner.text}
      </span>
    </Link>
  )
}
