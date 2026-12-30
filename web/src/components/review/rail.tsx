// The rail of the review (review screen spec 3.2): the files as a tree, in
// the order of the scroll. The tree is one Tab stop, and the arrow keys move
// in it (spec 3.11).
//
// The filter and "Hide viewed" are in the row above it (`rail-filter.tsx`).
// The check mark of a viewed file is at the end of its row. The "Updated"
// dot is left of the name, so it moves nothing.
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import * as React from "react"

import { countsWord, Fading, FileCounts, FileMarks } from "./parts"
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

const NONE: ReadonlySet<string> = new Set()

/** The room that stays above and below the row of the current file. */
const MARGIN = 28

const ROW =
  "flex h-7 w-full items-center rounded-md pr-2 pl-(--indent) text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset hover:bg-sidebar-accent/60"

/** The letters of a name that show before its marks do. */
const NAME_LEAST = 9
/** The width of a letter of the code font. */
const MONO_EM = 0.6

const RailRow = React.memo(
  function RailRow({
    row,
    current,
    updated,
    viewed,
    tab,
    onPick,
  }: {
    row: Row
    current: boolean
    /** The diff changed, and the owner has not looked at it yet. */
    updated: boolean
    viewed: boolean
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
          "relative gap-2 aria-[current=true]:bg-sidebar-accent aria-[current=true]:text-foreground",
          viewed ? "text-muted-foreground" : "text-soft-foreground",
        )}
      >
        {/* The box shows its first line. A mark that leaves the name less
            than its least width wraps out of sight, the last one first, and
            the name takes its room. */}
        <span
          style={
            {
              "--least": `${Math.min(row.name.length, NAME_LEAST) * MONO_EM}em`,
            } as React.CSSProperties
          }
          className="flex h-5 min-w-0 flex-[1_1_var(--least)] flex-wrap content-start items-center gap-x-2 overflow-hidden"
        >
          <span className="min-w-0 grow basis-(--least) truncate font-mono leading-5">
            {row.name}
          </span>
          <FileMarks file={row.file} />
        </span>
        {/* A word, as "folder not readable", shortens before the name does.
            The counts do not. */}
        <span
          className={cn(
            "flex items-center gap-2",
            countsWord(row.file) === null ? "shrink-0" : "min-w-0 shrink-[999]",
          )}
        >
          <FileCounts says shortens file={row.file} />
          {/* Each row holds the room, so a mark moves no counts. */}
          <span className="-mr-0.5 flex size-3.5 shrink-0 items-center">
            {viewed && (
              <CheckIcon
                role="img"
                aria-label="viewed"
                className="size-3.5 text-muted-foreground"
              />
            )}
          </span>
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
    a.viewed === b.viewed &&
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
  viewed,
  filtered,
  empty,
  entry,
  onPick,
}: {
  tree: readonly ReviewNode[]
  viewed: ReadonlySet<string>
  filtered: boolean
  /** What stands for a tree with no row. */
  empty: string | null
  /** Takes the way into the tree from the filter. */
  entry: React.RefObject<(() => void) | null>
  /** The files past the limit of the list. */
  more: number
  current: string | null
  updated: ReadonlyMap<string, number>
  onPick: (path: string) => void
}) {
  // A filter opens each folder, so no hit hides in a shut one.
  const [folders, setShut] = React.useState<ReadonlySet<string>>(NONE)
  const [found, setFound] = React.useState<ReadonlySet<string>>(NONE)
  if (!filtered && found !== NONE) setFound(NONE)
  const shut = filtered ? found : folders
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

  const turn = React.useCallback(
    (id: string, close: boolean) => {
      const set = filtered ? setFound : setShut
      set((before) => {
        const next = new Set(before)
        if (close) next.add(id)
        else next.delete(id)
        return next
      })
    },
    [filtered],
  )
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

  React.useImperativeHandle(entry, () => () => go(stop))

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
      className="relative min-h-0 flex-1 scrollbar-thin overflow-y-auto px-2 pb-3"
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
            viewed={row.kind === "file" && viewed.has(row.file.path)}
            tab={index === stop}
            onPick={pick}
          />
        ))}
      </div>
      {empty !== null && (
        <p className="px-2 py-3 text-xs text-muted-foreground">{empty}</p>
      )}
      {more > 0 && (
        <p className="px-2 pt-2 text-xs text-muted-foreground num">
          and {more} more {more === 1 ? "file" : "files"}, not listed
        </p>
      )}
    </div>
  )
}
