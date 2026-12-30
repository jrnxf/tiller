// The rail of the review (review screen spec 3.2): the files as a tree, in
// the order of the scroll. The tree is one Tab stop, and the arrow keys move
// in it (spec 3.11).
//
// The filter and "Hide viewed" (issue 06) go in a row above the tree, and
// its list then holds `shownFiles`. The check mark of a viewed file goes at
// the end of its row. The "Updated" dot stands in the padding after it, so
// it moves nothing.
import { ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { Fading, FileFacts } from "./parts"
import { cn } from "@/lib/utils"

import type { ReviewFile, ReviewNode } from "@/api/review"

type Row = { id: string; name: string; depth: number } & (
  | { kind: "folder"; path: string; shut: boolean }
  | { kind: "file"; file: ReviewFile }
)

/** The rows of the tree that show: a shut folder hides its own. */
function rowsOf(
  tree: readonly ReviewNode[],
  shut: ReadonlySet<string>,
): readonly Row[] {
  const rows: Row[] = []
  const walk = (nodes: readonly ReviewNode[], depth: number) => {
    for (const node of nodes) {
      const { id, name } = node
      if (node.kind === "file") {
        rows.push({ kind: "file", id, name, depth, file: node.file })
        continue
      }
      const closed = shut.has(id)
      rows.push({
        kind: "folder",
        id,
        name,
        depth,
        path: node.path,
        shut: closed,
      })
      if (!closed) walk(node.children, depth + 1)
    }
  }
  walk(tree, 0)
  return rows
}

/** The room that stays above and below the row of the current file. */
const MARGIN = 28

const ROW =
  "flex h-7 w-full items-center rounded-md pr-2 pl-(--indent) text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset hover:bg-sidebar-accent/60"

const RailRow = React.memo(
  function RailRow({
    row,
    current,
    updated,
    tab,
    onPick,
  }: {
    row: Row
    current: boolean
    /** The diff changed, and the owner has not looked at it yet. */
    updated: boolean
    /** The one row that Tab reaches. */
    tab: boolean
    onPick: (row: Row) => void
  }) {
    const shared = {
      type: "button",
      role: "treeitem",
      "data-row": row.id,
      "aria-level": row.depth + 1,
      tabIndex: tab ? 0 : -1,
      style: {
        "--indent": `${8 + row.depth * 12}px`,
      } as React.CSSProperties,
      onClick: () => onPick(row),
    } as const
    if (row.kind === "folder") {
      return (
        <button
          {...shared}
          aria-expanded={!row.shut}
          title={row.path}
          className={cn(
            ROW,
            "gap-1.5 text-muted-foreground hover:text-foreground",
          )}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0", row.shut && "-rotate-90")}
          />
          <span className="truncate">{row.name}</span>
        </button>
      )
    }
    return (
      <button
        {...shared}
        aria-current={current || undefined}
        title={
          row.file.from === undefined
            ? row.file.path
            : `${row.file.from} → ${row.file.path}`
        }
        className={cn(
          ROW,
          "relative gap-2 text-soft-foreground aria-[current=true]:bg-sidebar-accent aria-[current=true]:text-foreground",
        )}
      >
        <span className="min-w-0 truncate font-mono">{row.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <FileFacts file={row.file} />
        </span>
        {/* Under the chevron of the folder, where a file has free room. */}
        <Fading
          on={updated}
          className="absolute left-[max(1px,calc(var(--indent)-9px))]"
        >
          <span
            role="img"
            aria-label="updated"
            title="Updated"
            className="size-1.5 rounded-full bg-live-dot"
          />
        </Fading>
      </button>
    )
  },
  // The nodes of the tree are new objects on each list.
  (a, b) =>
    a.current === b.current &&
    a.updated === b.updated &&
    a.tab === b.tab &&
    a.onPick === b.onPick &&
    a.row.id === b.row.id &&
    a.row.name === b.row.name &&
    a.row.depth === b.row.depth &&
    (a.row.kind === "file"
      ? b.row.kind === "file" && a.row.file === b.row.file
      : b.row.kind === "folder" && a.row.shut === b.row.shut),
)

export function RailTree({
  tree,
  more,
  current,
  updated,
  onPick,
}: {
  tree: readonly ReviewNode[]
  /** The files past the limit of the list. */
  more: number
  current: string | null
  updated: ReadonlyMap<string, number>
  onPick: (path: string) => void
}) {
  const [shut, setShut] = React.useState<ReadonlySet<string>>(new Set())
  const rows = React.useMemo(() => rowsOf(tree, shut), [tree, shut])
  const box = React.useRef<HTMLDivElement>(null)
  // The row that the arrow keys reached. With no focus in the tree, Tab goes
  // to the current file.
  const [reached, setReached] = React.useState<string | null>(null)
  const at = rows.findIndex((row) => row.id === reached)
  const now = rows.findIndex(
    (row) => row.kind === "file" && row.file.path === current,
  )
  const stop = at >= 0 ? at : Math.max(0, now)

  const turn = React.useCallback((id: string, close: boolean) => {
    setShut((before) => {
      const next = new Set(before)
      if (close) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const pick = React.useCallback(
    (row: Row) => {
      if (row.kind === "folder") turn(row.id, !row.shut)
      else onPick(row.file.path)
    },
    [turn, onPick],
  )

  // The row of the current file stays in view.
  React.useLayoutEffect(() => {
    const list = box.current
    if (list === null || now < 0) return
    const row = list.querySelectorAll<HTMLElement>("[data-row]")[now]
    if (row === undefined) return
    const top = row.offsetTop - MARGIN
    const bottom = row.offsetTop + row.offsetHeight + MARGIN
    if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight
  }, [now])

  const go = (index: number) => {
    const row = rows[index]
    if (row === undefined) return
    setReached(row.id)
    box.current?.querySelectorAll<HTMLElement>("[data-row]")[index]?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const row = rows[stop]
    if (row === undefined) return
    let to: number | null = null
    if (event.key === "ArrowDown") to = Math.min(rows.length - 1, stop + 1)
    else if (event.key === "ArrowUp") to = Math.max(0, stop - 1)
    else if (event.key === "Home") to = 0
    else if (event.key === "End") to = rows.length - 1
    else if (event.key === "ArrowRight") {
      if (row.kind !== "folder") return
      if (row.shut) turn(row.id, false)
      else to = stop + 1
    } else if (event.key === "ArrowLeft") {
      if (row.kind === "folder" && !row.shut) turn(row.id, true)
      else to = rows.findLastIndex((r, i) => i < stop && r.depth < row.depth)
    } else return
    event.preventDefault()
    if (to !== null) go(to)
  }

  return (
    <div
      ref={box}
      className="relative min-h-0 flex-1 scrollbar-thin overflow-y-auto px-2 pt-2.5 pb-3"
    >
      <div
        role="tree"
        tabIndex={-1}
        aria-label="Changed files"
        className="outline-none"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          const id = (event.target as HTMLElement).dataset.row
          if (id !== undefined) setReached(id)
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setReached(null)
        }}
      >
        {rows.map((row, index) => (
          <RailRow
            key={row.id}
            row={row}
            current={index === now}
            updated={row.kind === "file" && updated.has(row.file.path)}
            tab={index === stop}
            onPick={pick}
          />
        ))}
      </div>
      {more > 0 && (
        <p className="px-2 pt-2 text-xs text-muted-foreground num">
          and {more} more {more === 1 ? "file" : "files"}, not listed
        </p>
      )}
    </div>
  )
}
