// The Tree view of a thread (thread family spec 5.3): the parent card on
// top, a card for each child thread, and a line for each subagent.
import {
  familyTime,
  familyTimeText,
  type FamilyState,
  type FamilySubagent,
  type FamilyThread,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import { PullRequestBadge } from "@/components/pull-request-icon"
import { PlaceMark } from "@/components/repo-mark"
import {
  FamilyButton,
  FamilyMark,
  type FamilyPart,
  type FamilyViewProps,
} from "@/components/thread/family-parts"
import { Skeleton } from "@/components/ui/skeleton"
import { familyLayout, type Box } from "@/lib/family-layout"
import { cn } from "@/lib/utils"

/** The width of an element, before the first paint and at each change. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = React.useState<number | null>(null)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    const read = () => setWidth(element.clientWidth)
    read()
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** Puts a part at its place in the layout. */
function Placed({ box, children }: { box: Box; children: React.ReactNode }) {
  return (
    <div
      className="absolute top-(--y) left-(--x) flex h-(--h) w-(--w)"
      style={
        {
          "--x": `${box.left}px`,
          "--y": `${box.top}px`,
          "--w": `${box.width}px`,
          "--h": `${box.height}px`,
        } as React.CSSProperties
      }
    >
      {children}
    </div>
  )
}

const CARD =
  "flex w-full min-w-0 cursor-pointer rounded-lg border bg-background px-2.5 py-1.75 text-left text-xs/4 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current]:border-muted-foreground aria-[current]:bg-accent"

const stateTone: Record<FamilyState, string> = {
  needs: "text-attn",
  working: "text-live",
  failed: "text-fail",
  finished: "text-muted-foreground",
  stopped: "text-muted-foreground",
}

/** The lines of a thread: the count of the earlier subagents, then each one. */
const lineCount = ({ subagents, earlier }: FamilyThread) =>
  subagents.length + (earlier > 0 ? 1 : 0)

const lineTotal = ({ subagents, earlier }: FamilyThread) =>
  subagents.length + earlier

const LINE =
  "flex w-full min-w-0 items-center gap-1.25 rounded-md pr-1.5 pl-1 text-left text-xs/4"

type TreeProps = FamilyViewProps & {
  onMove: (from: string, key: string) => string | null
}

function SubagentLines({
  thread,
  boxes,
  view,
}: {
  thread: FamilyThread
  boxes: readonly Box[]
  view: TreeProps
}) {
  if (boxes.length === 0) return null
  const { family: _, ...item } = view
  const [first] = boxes
  const own = thread.earlier > 0 ? boxes.slice(1) : boxes
  return (
    <ul aria-label={`Subagents of ${thread.title}`}>
      {thread.earlier > 0 && first !== undefined && (
        <li>
          <Placed box={first}>
            <span className={cn(LINE, "text-muted-foreground")}>
              <span className="truncate pl-4.25">
                {thread.earlier} earlier{" "}
                {thread.earlier === 1 ? "subagent" : "subagents"}
              </span>
            </span>
          </Placed>
        </li>
      )}
      {thread.subagents.map((each, index) => {
        const box = own[index]
        if (box === undefined) return null
        return (
          <li key={each.key}>
            <Placed box={box}>
              <FamilyButton
                {...item}
                item={each}
                className={cn(
                  LINE,
                  "cursor-pointer outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current]:bg-accent aria-[current]:text-foreground",
                  each.state === "working"
                    ? "text-foreground"
                    : "text-muted-foreground",
                )}
              >
                <FamilyMark state={each.state} small />
                <span className="min-w-0 flex-1 truncate">{each.title}</span>
                <span className="shrink-0 num">
                  {familyTimeText(familyTime(each, view.now))}
                </span>
              </FamilyButton>
            </Placed>
          </li>
        )
      })}
    </ul>
  )
}

/** The second line of a child card: its state, its time, its pull request. */
function CardState({ child, now }: { child: FamilyThread; now: number }) {
  return (
    <span className="flex h-4 items-center gap-1.25 whitespace-nowrap">
      <FamilyMark state={child.state} />
      <span className={cn("truncate num", stateTone[child.state])}>
        {child.state === "needs"
          ? "Needs you"
          : child.state === "failed"
            ? "Failed"
            : familyTimeText(familyTime(child, now))}
      </span>
      <span className="ml-auto shrink-0">
        <PullRequestBadge pullRequests={child.pullRequests} />
      </span>
    </span>
  )
}

type Place = { child: number | null; line: number | null }

/** Every place of the tree that takes the focus. */
function treeMoves(
  { parent, children }: FamilyViewProps["family"],
  { columns, parentLines }: { columns: number; parentLines: boolean },
) {
  const linesOf = (child: number | null): readonly FamilySubagent[] =>
    child === null
      ? parentLines
        ? parent.subagents
        : []
      : (children[child]?.subagents ?? [])
  const itemAt = ({ child, line }: Place): FamilyPart | undefined =>
    line === null
      ? child === null
        ? parent
        : children[child]
      : linesOf(child)[line]
  const placeOf = (key: string): Place => {
    for (const child of [null, ...children.keys()]) {
      if (itemAt({ child, line: null })?.key === key) {
        return { child, line: null }
      }
      const line = linesOf(child).findIndex((each) => each.key === key)
      if (line !== -1) return { child, line }
    }
    return { child: null, line: null }
  }
  const lastLine = (child: number): Place => ({
    child,
    line: linesOf(child).length > 0 ? linesOf(child).length - 1 : null,
  })
  /** The card under one of `row`, or the last one of a short row. */
  const cardIn = (row: number, column: number): number =>
    Math.min(row * columns + column, children.length - 1)

  const next = ({ child, line }: Place, key: string): Place | null => {
    const lines = linesOf(child).length
    if (child === null) {
      // The lines of the parent are at the right of its card.
      if (line === null) {
        if (key === "ArrowRight" && lines > 0) return { child, line: 0 }
        return key === "ArrowDown" ? { child: 0, line: null } : null
      }
      if (key === "ArrowLeft") return { child, line: null }
      if (key === "ArrowUp" && line > 0) return { child, line: line - 1 }
      if (key !== "ArrowDown") return null
      return line + 1 < lines
        ? { child, line: line + 1 }
        : { child: 0, line: null }
    }
    const row = Math.floor(child / columns)
    const column = child % columns
    switch (key) {
      case "ArrowLeft":
        return column > 0 ? { child: child - 1, line: null } : null
      case "ArrowRight":
        return column + 1 < columns && child + 1 < children.length
          ? { child: child + 1, line: null }
          : null
      case "ArrowUp":
        if (line !== null) return { child, line: line === 0 ? null : line - 1 }
        return row === 0
          ? { child: null, line: null }
          : lastLine(cardIn(row - 1, column))
      case "ArrowDown": {
        const below = line === null ? 0 : line + 1
        if (below < lines) return { child, line: below }
        return (row + 1) * columns < children.length
          ? { child: cardIn(row + 1, column), line: null }
          : null
      }
    }
    return null
  }
  return (from: string, key: string): string | null => {
    if (key === "Home") return parent.key
    const to = next(placeOf(from), key)
    return to === null ? null : (itemAt(to)?.key ?? null)
  }
}

export function FamilyTree(props: FamilyViewProps) {
  const { family, now } = props
  const { parent, children } = family
  const ref = React.useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  // The height comes with the width, before the first paint.
  if (width === null) return <div ref={ref} />
  const layout = familyLayout({
    width,
    parentLines: lineCount(parent),
    childLines: children.map(lineCount),
  })
  const onMove = treeMoves(family, {
    columns: layout.columns,
    parentLines: layout.parentLines !== null,
  })
  const { family: _, ...item } = { ...props, onMove }
  const view = { ...props, onMove }
  const hidden = layout.parentLines === null ? lineTotal(parent) : 0
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Tree of the thread"
      data-family
      data-panel="family-tree"
      className="relative h-(--tree-height)"
      style={{ "--tree-height": `${layout.height}px` } as React.CSSProperties}
    >
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full overflow-visible fill-none stroke-foreground/25"
      >
        <path d={layout.path} />
      </svg>
      <ul>
        <li>
          <Placed box={layout.parent}>
            <FamilyButton
              {...item}
              item={parent}
              className={cn(CARD, "items-center gap-2.25")}
            >
              <PlaceMark place={parent.place} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{parent.title}</span>
                <span className="truncate text-muted-foreground num">
                  {[
                    `${children.length} child ${children.length === 1 ? "thread" : "threads"}`,
                    ...(hidden > 0
                      ? [`${hidden} ${hidden === 1 ? "subagent" : "subagents"}`]
                      : []),
                    familyTimeText(familyTime(parent, now)),
                  ].join(", ")}
                </span>
              </span>
            </FamilyButton>
          </Placed>
          <SubagentLines
            thread={parent}
            boxes={layout.parentLines ?? []}
            view={view}
          />
        </li>
        {children.map((child, index) => {
          const place = layout.children[index]
          if (place === undefined) return null
          return (
            <li key={child.key}>
              <Placed box={place.card}>
                <FamilyButton
                  {...item}
                  item={child}
                  className={cn(
                    CARD,
                    "flex-col justify-between",
                    child.state === "needs" &&
                      "border-attn aria-[current]:border-attn",
                  )}
                >
                  <span className="line-clamp-2">{child.title}</span>
                  <CardState child={child} now={now} />
                </FamilyButton>
              </Placed>
              <SubagentLines thread={child} boxes={place.lines} view={view} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The parent card and one row of three cards, while the list comes. */
export function FamilyTreeSkeleton() {
  return (
    <div className="flex flex-col items-center gap-8">
      <Skeleton className="h-13 w-full max-w-65" />
      <div className="flex w-full justify-center gap-3.5">
        {[0, 1, 2].map((card) => (
          <Skeleton key={card} className="h-16.5 w-full max-w-62.5" />
        ))}
      </div>
    </div>
  )
}
