// The Timeline view of a thread (thread family spec 5.4): one row for each
// thread and each subagent, with a bar on one axis.
import {
  familyTime,
  familyTimeText,
  type FamilyThread,
} from "@jrnxf/tiller/chat/client"
import * as React from "react"

import {
  FamilyButton,
  FamilyMark,
  useWidth,
  type FamilyPart,
  type FamilyViewProps,
} from "@/components/thread/family-parts"
import { Skeleton } from "@/components/ui/skeleton"
import { familyScale } from "@/lib/family-scale"
import { cn } from "@/lib/utils"

/** The sizes of the view in px. `after` is the room of the last work time. */
const WIDE = { pad: 20, name: 270, after: 72, ticks: 8 }
const NARROW = { pad: 16, name: 158, after: 64, ticks: 4 }
/** A view narrower than this one has the narrow sizes. */
const WIDE_FROM = 640
const THREAD = 26
const SUBAGENT = 22

type Row = {
  key: string
  height: number
  top: number
  /** The steps from the parent row. */
  level: 0 | 1 | 2
  /** Null: the row that counts the earlier subagents. */
  item: FamilyPart | null
  earlier: number
}

const NAME = [
  "pl-(--pad)",
  "pl-[calc(var(--pad)+20px)]",
  "pl-[calc(var(--pad)+38px)]",
]

/** The rows of a thread: its own, then its subagents, one step deeper. */
function rowsOf(thread: FamilyThread, level: 0 | 1): Omit<Row, "top">[] {
  const under = level === 0 ? 1 : 2
  return [
    { key: thread.key, height: THREAD, level, item: thread, earlier: 0 },
    ...(thread.earlier > 0
      ? [
          {
            key: `${thread.key} earlier`,
            height: SUBAGENT,
            level: under,
            item: null,
            earlier: thread.earlier,
          } as const,
        ]
      : []),
    ...thread.subagents.map(
      (item) =>
        ({
          key: item.key,
          height: SUBAGENT,
          level: under,
          item,
          earlier: 0,
        }) as const,
    ),
  ]
}

/** The lines of the tree at the names, as one path. */
function linesOf(rows: readonly Row[], pad: number): string {
  const path: string[] = []
  const elbow = (x: number, y: number, to: number) =>
    path.push(`M${x} ${y - 5}Q${x} ${y} ${x + 5} ${y}H${to}`)
  const rail = (x: number, from: number, under: readonly Row[], to: number) => {
    const last = under.at(-1)
    if (last === undefined) return
    path.push(`M${x} ${from}V${last.top + last.height / 2 - 5}`)
    for (const row of under) elbow(x, row.top + row.height / 2, to)
  }
  rail(
    pad + 7,
    THREAD / 2 + 10,
    rows.filter((row) => row.level === 1),
    pad + 17,
  )
  for (const [index, row] of rows.entries()) {
    if (row.level !== 1) continue
    const rest = rows.slice(index + 1)
    const end = rest.findIndex((each) => each.level !== 2)
    rail(
      pad + 27,
      row.top + row.height / 2 + 10,
      end === -1 ? rest : rest.slice(0, end),
      pad + 35,
    )
  }
  return path.join("")
}

function barTone({ kind, state }: FamilyPart): string {
  if (kind === "parent") return "bg-foreground/22"
  if (state === "needs") return "bg-attn"
  if (state === "working") return "bg-live"
  return state === "failed" ? "bg-fail" : "bg-foreground/32"
}

function timeTone({ kind, state }: FamilyPart): string {
  if (kind === "parent") return "text-muted-foreground"
  if (state === "needs") return "text-attn"
  return state === "working" ? "text-live" : "text-muted-foreground"
}

function Bar({
  item,
  box,
  now,
}: {
  item: FamilyPart
  box: { left: number; width: number } | null
  now: number
}) {
  if (box === null) return null
  return (
    <span
      className="absolute inset-y-0 left-(--x) flex items-center"
      style={
        {
          "--x": `${box.left}px`,
          "--w": `${box.width}px`,
        } as React.CSSProperties
      }
    >
      <span
        className={cn(
          // The page color under the tone hides the line of the grid.
          "w-(--w) shrink-0 overflow-hidden bg-background",
          item.kind === "child"
            ? "h-2.5 rounded-sm"
            : item.kind === "parent"
              ? "h-1 rounded-full"
              : "h-1.25 rounded-full",
        )}
      >
        <span className={cn("block size-full", barTone(item))} />
      </span>
      {/* The text covers the lines of the grid behind it. */}
      <span
        className={cn(
          "ml-0.5 bg-background px-1 whitespace-nowrap num group-hover/row:bg-muted group-aria-[current]/row:bg-accent",
          timeTone(item),
        )}
      >
        {familyTimeText(familyTime(item, now))}
      </span>
    </span>
  )
}

const ROW =
  "group/row relative flex h-(--h) w-full items-center text-left text-xs/4"

export function FamilyTimeline(props: FamilyViewProps) {
  const { family, now } = props
  const { parent, children } = family
  const ref = React.useRef<HTMLDivElement>(null)
  const width = useWidth(ref)
  if (width === null) return <div ref={ref} />
  const size = width < WIDE_FROM ? NARROW : WIDE
  const parts = [
    ...parent.subagents,
    ...children,
    ...children.flatMap((child) => child.subagents),
  ]
  const scale = familyScale({
    parent,
    parts,
    now,
    width: Math.max(0, width - size.name - size.after),
    most: size.ticks,
  })
  let height = 0
  const rows = [
    ...rowsOf(parent, 0),
    ...children.flatMap((child) => rowsOf(child, 1)),
  ].map((row): Row => {
    const top = height
    height += row.height
    return { ...row, top }
  })
  const items = rows.flatMap(({ item }) => item?.key ?? [])
  const onMove = (from: string, key: string): string | null => {
    if (key === "Home") return parent.key
    const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0
    return step === 0 ? null : (items[items.indexOf(from) + step] ?? null)
  }
  const { family: _, ...button } = { ...props, onMove }
  const rowOf = (row: Row) => {
    const { item } = row
    const style = { "--h": `${row.height}px` } as React.CSSProperties
    const name = cn(
      "flex w-(--name) shrink-0 items-center gap-1.5 pr-2",
      NAME[row.level],
    )
    if (item === null) {
      return (
        <div className={cn(ROW, "text-muted-foreground")} style={style}>
          <span className={name}>
            <span className="truncate pl-4.5">
              {row.earlier} earlier{" "}
              {row.earlier === 1 ? "subagent" : "subagents"}
            </span>
          </span>
        </div>
      )
    }
    const quiet =
      item.kind === "subagent" ||
      item.state === "finished" ||
      item.state === "stopped"
    return (
      <FamilyButton
        {...button}
        item={item}
        style={style}
        className={cn(
          ROW,
          "cursor-pointer scroll-mt-8 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current]:bg-accent aria-[current]:text-foreground",
          quiet && item.kind !== "parent" && "text-muted-foreground",
          item.kind === "parent" && "font-medium",
        )}
      >
        <span className={name}>
          <span
            className={cn(
              "flex shrink-0 justify-center",
              row.level < 2 && "w-3.5",
            )}
          >
            <FamilyMark state={item.state} small={item.kind === "subagent"} />
          </span>
          <span className="truncate">{item.title}</span>
        </span>
        <span className="relative h-full min-w-0 flex-1 font-normal">
          <Bar item={item} box={scale.bar(item)} now={now} />
        </span>
      </FamilyButton>
    )
  }
  const own = rows.filter(({ level }) => level < 2)
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Timeline of the thread"
      data-family
      data-panel="family-timeline"
      className="pb-4"
      style={
        {
          "--pad": `${size.pad}px`,
          "--name": `${size.name}px`,
        } as React.CSSProperties
      }
    >
      <div
        aria-hidden
        className="sticky top-0 z-10 h-7 border-b bg-background text-xs/4 text-muted-foreground"
      >
        <div className="absolute inset-y-0 left-(--name)">
          {scale.ticks.map(({ left, label }) => (
            <span
              key={label}
              className="absolute top-1.5 left-(--x) -translate-x-1/2 whitespace-nowrap num"
              style={{ "--x": `${left}px` } as React.CSSProperties}
            >
              {label}
            </span>
          ))}
        </div>
      </div>
      <div className="relative">
        <div aria-hidden className="absolute inset-y-0 left-(--name)">
          {scale.ticks.map(({ left, label }) => (
            <span
              key={label}
              className="absolute inset-y-0 left-(--x) w-px bg-border"
              style={{ "--x": `${left}px` } as React.CSSProperties}
            />
          ))}
          {scale.live && (
            <span
              className="absolute inset-y-0 left-(--x) w-px bg-live"
              style={
                {
                  "--x": `${Math.max(0, width - size.name - size.after)}px`,
                } as React.CSSProperties
              }
            />
          )}
        </div>
        <ul>
          {own.map((row) => {
            const from = rows.indexOf(row) + 1
            const next = rows.findIndex(
              (each, index) => index >= from && each.level < 2,
            )
            const under = rows.slice(from, next === -1 ? undefined : next)
            return (
              <li key={row.key}>
                {rowOf(row)}
                {under.length > 0 && (
                  <ul aria-label={`Subagents of ${row.item?.title ?? ""}`}>
                    {under.map((each) => (
                      <li key={each.key}>{rowOf(each)}</li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full fill-none stroke-foreground/25"
        >
          <path d={linesOf(rows, size.pad)} />
        </svg>
      </div>
    </div>
  )
}

/** The axis and a few rows, while the list comes. */
export function FamilyTimelineSkeleton() {
  return (
    <div>
      <div className="h-7 border-b" />
      {[0, 1, 2, 3, 4, 5].map((row) => (
        <div
          key={row}
          className="flex h-6.5 items-center gap-6 px-4 md:gap-12 md:px-5"
        >
          <Skeleton className="h-3 w-28 shrink-0 md:w-52" />
          <Skeleton className="h-2.5 w-full" />
        </div>
      ))}
    </div>
  )
}
