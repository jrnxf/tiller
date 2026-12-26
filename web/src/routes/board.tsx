// The board (a throwaway demo of the board review of 2026-12-26): the
// threads in five columns by who owes the next step. Ideas, Needs you,
// Working, In review, Landed. The agents move the cards: a card flies to
// its new column when its thread changes state (`useCardFlight`), and it
// holds still while the pointer is over the column it would leave or enter.
import {
  bandOf,
  providerLabelOf,
  modelLabel,
  repositoryLabel,
  seenSeqOf,
  titleOf,
  type Band,
  type ListThread,
} from "@jrnxf/tiller/chat/client"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  CircleCheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  ClockIcon,
  GitMergeIcon,
  GitForkIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadListSnapshot } from "@/app/thread-list"
import { AgentMark } from "@/components/agent-mark"
import { PromptInputButton } from "@/components/ai/prompt-input"
import {
  COLUMN_NAMES,
  columnOf,
  heldColumns,
  sameColumns,
  type BoardColumn,
} from "@/components/board/columns"
import { useCardFlight } from "@/components/board/flight"
import { useIdeas } from "@/components/board/ideas"
import {
  OwnerButtons,
  Ring,
  useRowCommands,
  WorkRow,
} from "@/components/full-list"
import { Chevron } from "@/components/new-thread/pickers"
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
import { Kbd } from "@/components/ui/kbd"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { useClock } from "@/lib/clock"
import { cn } from "@/lib/utils"
import { setNewThreadDraft } from "@/routes/protocol-new-thread"

const LANDED_SHOWN = 8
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
  landed: "bg-pass",
}

function engineOf(thread: ListThread): string {
  const { provider, model } = thread.summary
  return model === ""
    ? providerLabelOf(provider)
    : `${providerLabelOf(provider)} · ${modelLabel(model)}`
}

function repoOf(thread: ListThread): string {
  return repositoryLabel(thread.summary.place) ?? "No folder"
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
  const [allLanded, setAllLanded] = React.useState(false)

  const cards = React.useMemo(() => {
    const ids = new Set(snapshot.threads.map((t) => t.summary.id))
    const childCount = new Map<string, number>()
    const made: { card: Card; column: BoardColumn }[] = []
    for (const thread of snapshot.threads) {
      const { summary } = thread
      if (repo !== ALL && repoOf(thread) !== repo) continue
      const band = bandOf({
        summary,
        seenSeq: seenSeqOf(summary, snapshot.marks),
        openCard: snapshot.openCards.get(summary.id) ?? null,
        now,
      })
      const column = columnOf(thread, band, snapshot.needsYou)
      // A child folds into its parent, unless it needs you.
      if (summary.parent !== undefined && ids.has(summary.parent)) {
        childCount.set(
          summary.parent,
          (childCount.get(summary.parent) ?? 0) + 1,
        )
        if (column !== "need") continue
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
    landed: [],
  }
  for (const { card } of cards) {
    columns[next.get(card.thread.summary.id) ?? "landed"].push(card)
  }
  for (const key of Object.keys(columns) as BoardColumn[]) {
    columns[key] = sortCards(key, columns[key])
  }
  const landed = allLanded
    ? columns.landed
    : columns.landed.slice(0, LANDED_SHOWN)
  const manyPlaces =
    new Set(snapshot.threads.map((thread) => thread.place)).size > 1

  const repos = React.useMemo(() => {
    const names = new Map<string, { name: string; repository?: string }>()
    for (const thread of snapshot.threads) {
      const name = repoOf(thread)
      names.set(name, {
        name,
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
      <PageHeader title="Board">
        <DropdownMenu>
          <DropdownMenuTrigger
            data-slot="board-repository"
            render={<PromptInputButton size="pick" />}
          >
            {repo === ALL ? "All repositories" : repo}
            <Chevron />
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
                  <RepoMark label={item.name} repository={item.repository} />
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
          <div className="relative grid h-full min-w-[1180px] grid-cols-[minmax(200px,0.85fr)_minmax(270px,1.4fr)_minmax(230px,1fr)_minmax(230px,1fr)_minmax(190px,0.8fr)] grid-rows-[minmax(0,1fr)] gap-3 p-4 pb-0">
            <IdeasColumn />
            {!snapshot.loaded ? (
              <>
                <SkeletonColumn column="need" />
                <SkeletonColumn column="work" />
                <SkeletonColumn column="review" />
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
                <section
                  className="flex min-h-0 min-w-0 flex-col gap-0.5"
                  {...columnProps("landed")}
                >
                  <ColumnHead column="landed" count={columns.landed.length} />
                  <ColumnBody gap="gap-0.5">
                    {landed.map((card) => (
                      <LandedRow key={card.thread.summary.id} card={card} />
                    ))}
                    {columns.landed.length > LANDED_SHOWN && (
                      <button
                        type="button"
                        onClick={() => setAllLanded((all) => !all)}
                        className="h-7 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted"
                      >
                        {allLanded
                          ? "Show fewer"
                          : `${columns.landed.length - LANDED_SHOWN} more`}
                      </button>
                    )}
                  </ColumnBody>
                </section>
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
      <RepoMark label={label} repository={thread.summary.place.repository} />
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
      <div className="relative z-10 flex flex-wrap items-center gap-1.5">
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
        <div className="relative z-10 flex flex-wrap items-center gap-1.5">
          <OwnerButtons commands={commands} wrap />
        </div>
      )}
      <CardFoot card={card} manyPlaces={manyPlaces} />
    </article>
  )
}

function LandedRow({ card }: { card: Card }) {
  const { thread, band } = card
  const failed = band.owner.case === "failed"
  const merged = band.work.some(
    (line) =>
      (line.kind === "pull-request" && line.chip.state === "merged") ||
      (line.kind === "pull-requests" &&
        line.chips.some((c) => c.state === "merged")),
  )
  const Icon = failed ? CircleXIcon : merged ? GitMergeIcon : CircleCheckIcon
  return (
    <Link
      data-card={thread.summary.id}
      data-column="landed"
      to="/threads/$threadId"
      params={{ threadId: thread.summary.id }}
      className="flex h-8 min-w-0 items-center gap-1.75 rounded-md px-2 text-xs text-soft-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          failed ? "text-fail" : merged ? "text-merged" : "text-pass",
        )}
      />
      <span className="min-w-0 flex-1 truncate">{titleOf(thread.summary)}</span>
      <span className="shrink-0 text-muted-foreground num">
        {failed ? "Failed" : (band.label.age ?? "")}
      </span>
    </Link>
  )
}

// --- Ideas ------------------------------------------------------------------

function IdeasColumn() {
  const { ideas, add, remove } = useIdeas()
  const [text, setText] = React.useState("")
  const navigate = useNavigate()
  const start = (value: string) => {
    setNewThreadDraft(value)
    void navigate({ to: "/", state: { startFocus: true } })
  }
  return (
    <section
      data-slot="board-ideas"
      className="flex min-h-0 min-w-0 flex-col gap-2"
    >
      <div className="flex h-7 items-center gap-1.75 px-1 text-xs font-semibold text-soft-foreground">
        Ideas
        <span className="font-normal text-muted-foreground num">
          {ideas.length}
        </span>
      </div>
      <label className="flex min-w-0 items-center gap-1.75 rounded-(--r-xl) border border-dashed border-border-strong px-2.5 focus-within:border-solid focus-within:bg-card">
        <PlusIcon
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground"
        />
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return
            const value = text.trim()
            if (value === "") return
            event.preventDefault()
            setText("")
            if (event.metaKey || event.ctrlKey) start(value)
            else add(value)
          }}
          placeholder="Add an idea"
          aria-label="Add an idea"
          className="h-8.5 min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground"
        />
      </label>
      {text !== "" && (
        <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span>
            <Kbd>Enter</Kbd> save
          </span>
          <span>
            <Kbd>⌘ Enter</Kbd> start now
          </span>
        </p>
      )}
      <ColumnBody gap="gap-2">
        {ideas.map((idea) => (
          <article
            key={idea.id}
            className="group/idea flex min-w-0 flex-col gap-2 rounded-(--r-xl) border border-dashed px-2.75 py-2.5"
          >
            <p className="text-ui leading-snug break-words text-soft-foreground">
              {idea.text}
            </p>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  remove(idea.id)
                  start(idea.text)
                }}
                className="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs hover:bg-muted"
              >
                <PlayIcon aria-hidden className="size-3" />
                Start
              </button>
              <button
                type="button"
                aria-label="Remove the idea"
                onClick={() => remove(idea.id)}
                className="ml-auto inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover/idea:opacity-100 hover:bg-muted focus-visible:opacity-100"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </div>
          </article>
        ))}
      </ColumnBody>
    </section>
  )
}
