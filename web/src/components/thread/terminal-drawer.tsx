// The terminal drawer of a thread of this Mac (thread screens 5.16, issue
// 17): login shells of the owner in the folder of the thread, under the
// composer. ⌃` and View > Terminal show and hide it (`terminal` of the key
// table). Hide keeps the shells and their screens. A tab's X ends its shell.
// A shell that exits with code 0 closes its tab.

import { TERMINALS_PER_THREAD } from "@jrnxf/tiller/chat/protocol"
import {
  ChevronDownIcon,
  PlusIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import {
  clampHeight,
  hideTerminal,
  readHeight,
  TERMINAL_HEIGHT_MIN,
  useTerminalHost,
  useTerminalOpen,
  writeHeight,
} from "@/lib/terminal"
import { cn } from "@/lib/utils"

import type * as TerminalViewModule from "./terminal-view"
import type { ProtocolClient, TerminalClient } from "@/api/protocol-client"
import type { Unreachable } from "@/lib/terminal"

/** The size of a new shell until the view fits it to the drawer. */
const START_SIZE = { cols: 80, rows: 24 }
/** The step of an arrow key on the edge. */
const HEIGHT_STEP = 16

type Tab = {
  id: string
  /** The number in its name: the lowest free one when it started. */
  n: number
  /** The exit code once the shell ended, else null. */
  exit: number | null
}

function lowestFree(tabs: readonly Tab[]): number {
  let n = 1
  while (tabs.some((tab) => tab.n === n)) n += 1
  return n
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The terminal did not start."
}

type TabsState = {
  tabs: Tab[]
  active: string | null
  /** A drop left no tab: the drawer closes. */
  empty: boolean
}

type TabsAction =
  | { type: "add"; id: string }
  | { type: "replace"; old: string; id: string }
  | { type: "pick"; id: string }
  | { type: "exit"; id: string; code: number }
  | { type: "drop"; id: string }

/** Takes a tab away, and shows the tab that takes its place. */
function dropTab(state: TabsState, id: string): TabsState {
  const at = state.tabs.findIndex((tab) => tab.id === id)
  if (at === -1) return state
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  const active =
    state.active === id
      ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null)
      : state.active
  return { tabs, active, empty: tabs.length === 0 }
}

/**
 * The tabs of the drawer. Each change starts from the state now, so two
 * shells that end at once, as on a stop of the runner, both go.
 */
function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case "add":
      return {
        ...state,
        tabs: [
          ...state.tabs,
          { id: action.id, n: lowestFree(state.tabs), exit: null },
        ],
        active: action.id,
      }
    case "replace":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === action.old ? { id: action.id, n: tab.n, exit: null } : tab,
        ),
        active: action.id,
      }
    case "pick":
      return { ...state, active: action.id }
    case "exit":
      // A shell that ended well closes its tab, as in Windows Terminal. A
      // failure keeps the tab, its last lines and Restart.
      if (action.code === 0) return dropTab(state, action.id)
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === action.id ? { ...tab, exit: action.code } : tab,
        ),
      }
    case "drop":
      return dropTab(state, action.id)
  }
}

export function TerminalDrawer({
  client,
  threadId,
}: {
  client: ProtocolClient
  threadId: string
}) {
  const open = useTerminalOpen(threadId)
  const [height, setHeight] = React.useState(readHeight)
  // The shells and the xterm code load on an open of a drawer with no
  // shell. After that the drawer stays: a hide keeps the screens.
  const [first, setFirst] = React.useState<Promise<First> | null>(null)
  const loading = React.useRef<Promise<First> | null>(null)
  const onOpen = React.useCallback(() => {
    if (loading.current !== null) return
    loading.current = loadFirst(client.terminals, threadId)
    setFirst(loading.current)
  }, [client, threadId])
  const field = useThreadActions()?.field
  useTerminalHost(threadId, onOpen, field)
  // The last tab ended: the drawer closes, and the next open starts again.
  const onEmpty = React.useCallback(() => {
    loading.current = null
    setFirst(null)
    hideTerminal(threadId)
  }, [threadId])
  // A hide gives the focus to the composer, as VS Code gives it to the
  // editor when its panel hides. A focus outside the drawer, such as in a
  // dialog, stays where it is.
  const section = React.useRef<HTMLElement>(null)
  const wasOpen = React.useRef(open)
  React.useLayoutEffect(() => {
    const now = document.activeElement
    const lost =
      now === null ||
      now === document.body ||
      section.current?.contains(now) === true
    if (wasOpen.current && !open && lost) field?.current?.focus()
    wasOpen.current = open
  }, [open, field])
  if (first === null) return null
  return (
    <section
      ref={section}
      data-slot="terminal-drawer"
      aria-label="Terminal"
      hidden={!open}
      className="relative flex h-(--terminal-height) max-h-[75%] shrink-0 flex-col border-t bg-background"
      style={{ "--terminal-height": `${height}px` } as React.CSSProperties}
    >
      <HeightEdge height={height} onHeight={setHeight} />
      <TerminalBoundary
        onRetry={() => {
          loading.current = null
          onOpen()
        }}
      >
        <React.Suspense fallback={<DrawerSkeleton />}>
          <DrawerBody
            client={client.terminals}
            thread={threadId}
            open={open}
            first={first}
            onEmpty={onEmpty}
          />
        </React.Suspense>
      </TerminalBoundary>
    </section>
  )
}

/** The top edge of the drawer: a drag or an arrow key sets the height. */
function HeightEdge({
  height,
  onHeight,
}: {
  height: number
  onHeight: (height: number) => void
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const start = React.useRef({ y: 0, height: 0 })
  const [dragging, setDragging] = React.useState(false)
  // The height of the column that holds the drawer: the drawer takes at
  // most 75% of it.
  const [room, setRoom] = React.useState(0)
  React.useEffect(() => {
    const column = ref.current?.parentElement?.parentElement
    if (column === null || column === undefined) return
    const sized = new ResizeObserver(() => setRoom(column.clientHeight))
    sized.observe(column)
    return () => sized.disconnect()
  }, [])
  const endDrag = () => {
    if (!dragging) return
    setDragging(false)
    writeHeight(height)
  }
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Height of the terminal"
      aria-valuemin={TERMINAL_HEIGHT_MIN}
      aria-valuemax={clampHeight(Number.POSITIVE_INFINITY, room)}
      aria-valuenow={Math.round(height)}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a focusable separator with a value is the ARIA window splitter, and the arrow keys move it
      tabIndex={0}
      data-dragging={dragging ? "" : undefined}
      className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize outline-none after:absolute after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2 hover:after:bg-ring focus-visible:after:bg-ring data-dragging:after:bg-ring"
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { y: event.clientY, height }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        if (!dragging) return
        const { y, height: from } = start.current
        onHeight(clampHeight(from + y - event.clientY, room))
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowUp"
            ? HEIGHT_STEP
            : event.key === "ArrowDown"
              ? -HEIGHT_STEP
              : 0
        if (step === 0) return
        event.preventDefault()
        const next = clampHeight(height + step, room)
        onHeight(next)
        writeHeight(next)
      }}
    />
  )
}

/**
 * The drawer when its code did not load, as on a lost connection: the thread
 * page stays, and Try again loads it once more.
 */
class TerminalBoundary extends React.Component<
  { onRetry: () => void; children: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div
        data-slot="terminal-error"
        role="alert"
        className="flex items-center gap-3 px-3 py-2 text-ui text-muted-foreground"
      >
        <span className="me-auto">The terminal did not load.</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            this.props.onRetry()
            this.setState({ failed: false })
          }}
        >
          Try again
        </Button>
      </div>
    )
  }
}

/** The shape of the drawer while its shells and xterm load. */
function DrawerSkeleton() {
  return (
    <div
      data-slot="terminal-drawer-skeleton"
      aria-busy
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 px-2">
        <Skeleton className="h-6.5 w-28" />
      </div>
      <div className="min-h-0 flex-1 px-3 pt-1">
        <Skeleton className="h-3 w-40" />
      </div>
    </div>
  )
}

type First = {
  view: typeof TerminalViewModule
  rows: Tab[]
  /** The list or the start failed: the drawer says why. */
  error: string | null
}

/**
 * The shells that run for the thread, and the xterm code of the view. With
 * no shell, it starts one, as VS Code and T3 Code do on an open.
 */
async function loadFirst(
  client: TerminalClient,
  thread: string,
): Promise<First> {
  const view = import("./terminal-view")
  let rows: Tab[] = []
  let error: string | null = null
  try {
    const listed = await client.list(thread)
    // A shell that exited with code 0 while no view read it: its tab is
    // closed, so the runner ends it too, and it frees its place.
    await Promise.all(
      listed
        .filter((row) => row.exit === 0)
        .map((row) => client.end(thread, row.id).catch(() => undefined)),
    )
    rows = listed
      .filter((row) => row.exit !== 0)
      .map((row, index) => ({ id: row.id, n: index + 1, exit: row.exit }))
    if (rows.length === 0) {
      const id = await client.create(thread, START_SIZE)
      rows = [{ id, n: 1, exit: null }]
    }
  } catch (failure) {
    error = messageOf(failure)
  }
  return { view: await view, rows, error }
}

function DrawerBody({
  client,
  thread,
  open,
  first: firstPromise,
  onEmpty,
}: {
  client: TerminalClient
  thread: string
  open: boolean
  first: Promise<First>
  onEmpty: () => void
}) {
  const first = React.use(firstPromise)
  const { TerminalView } = first.view
  const [{ tabs, active, empty }, dispatch] = React.useReducer(tabsReducer, {
    tabs: first.rows,
    active: first.rows.at(-1)?.id ?? null,
    empty: false,
  })
  React.useLayoutEffect(() => {
    if (empty) onEmpty()
  }, [empty, onEmpty])
  const [error, setError] = React.useState<string | null>(first.error)
  const [starting, setStarting] = React.useState(false)
  // The tabs whose stream broke, each with its next try.
  const [unreachable, setUnreachable] = React.useState<
    ReadonlyMap<string, Unreachable>
  >(new Map())
  const reach = React.useCallback((id: string, row: Unreachable | null) => {
    setUnreachable((map) => {
      if (row === null && !map.has(id)) return map
      const next = new Map(map)
      if (row === null) next.delete(id)
      else next.set(id, row)
      return next
    })
  }, [])
  const shownUnreachable = active === null ? undefined : unreachable.get(active)
  // One status region that stays mounted: its text changes when the line
  // comes and goes, so a screen reader hears each change once. "Reachable
  // again" is only for the shown tab that gets its first frame after a failed
  // read. A change of the shown tab clears the text.
  const [back, setBack] = React.useState<string | null>(null)
  const [saidFor, setSaidFor] = React.useState(active)
  if (saidFor !== active) {
    setSaidFor(active)
    setBack(null)
  }
  const said =
    shownUnreachable !== undefined
      ? "The runner is not reachable. The terminal tries again by itself."
      : back !== null && back === active
        ? "The runner is reachable again."
        : ""

  /** Starts a shell in a new tab, or in place of an ended one. */
  const start = async (replace?: Tab) => {
    if (starting) return
    setStarting(true)
    setError(null)
    try {
      if (replace !== undefined) {
        await client.end(thread, replace.id).catch(() => undefined)
      }
      const id = await client.create(thread, START_SIZE)
      dispatch(
        replace === undefined
          ? { type: "add", id }
          : { type: "replace", old: replace.id, id },
      )
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setStarting(false)
    }
  }

  const end = (id: string) => {
    client.end(thread, id).catch(() => undefined)
    reach(id, null)
    dispatch({ type: "drop", id })
  }

  const full = tabs.length >= TERMINALS_PER_THREAD
  const hideChord = keyRow("terminal").chord

  return (
    <Tabs
      value={active}
      onValueChange={(value: string) => dispatch({ type: "pick", id: value })}
      className="min-h-0 flex-1"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="@container/terminal-head flex h-10 shrink-0 items-center gap-1 px-2">
          {/* The tabs give way to the line of an unreachable runner, so the
              count, Try now and hide stay in the drawer. */}
          <TabsList size="sm" className="min-w-0 overflow-clip">
            {tabs.map((tab) => {
              const shown = tab.id === active
              return (
                // Each tab is a container of a fixed width that shrinks, so
                // its label follows its width, not its own text. A tab too
                // narrow for its whole name shows only its number, and only
                // the shown tab keeps its X, as Chrome does with narrow tabs.
                // The shown tab drops its X too below 2.875rem, the room for
                // its padding, its number, the gap and the X. Its floor leaves
                // the list the gaps of the other tabs (3 × 0.125rem).
                // A tab clips its own content, so it never covers its
                // neighbors. The list clips last, so no tab covers + and the
                // line. Below 1rem a tab paints nothing and takes no clicks,
                // so no cut piece of its number shows. It stays visible to
                // the keyboard: the arrow keys reach it, and Enter picks it.
                <div
                  key={tab.id}
                  className={cn(
                    "@container/terminal-tab relative flex w-28 shrink items-center overflow-clip [overflow-clip-margin:2px]",
                    shown ? "min-w-[min(3rem,100%-0.375rem)]" : "min-w-0",
                  )}
                >
                  <Tooltip
                    onOpenChange={(open, details) => {
                      // The name only when the tab shows its number.
                      const name =
                        details.trigger?.querySelector("[data-tab-name]")
                      if (open && name && name.getClientRects().length > 0) {
                        details.cancel()
                      }
                    }}
                  >
                    <TabsTab
                      value={tab.id}
                      className="min-w-0 shrink @max-[1rem]/terminal-tab:pointer-events-none"
                      aria-label={`Terminal ${tab.n}`}
                      render={<TooltipTrigger />}
                    >
                      <span
                        data-tab-name
                        className="truncate @max-[6.75rem]/terminal-tab:hidden"
                      >
                        Terminal {tab.n}
                      </span>
                      <span className="hidden num @max-[6.75rem]/terminal-tab:inline @max-[1rem]/terminal-tab:opacity-0">
                        {tab.n}
                      </span>
                      {/* Room for the X, which sits over the end of the tab. */}
                      <span
                        aria-hidden
                        className={
                          shown
                            ? "w-4 @max-[2.875rem]/terminal-tab:hidden"
                            : "w-4 @max-[6.75rem]/terminal-tab:hidden"
                        }
                      />
                    </TabsTab>
                    <TooltipContent side="top">Terminal {tab.n}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className={
                            shown
                              ? "absolute end-0.5 @max-[2.875rem]/terminal-tab:hidden"
                              : "absolute end-0.5 @max-[6.75rem]/terminal-tab:hidden"
                          }
                          aria-label={`End Terminal ${tab.n}`}
                          onClick={() => end(tab.id)}
                        />
                      }
                    >
                      <XIcon />
                    </TooltipTrigger>
                    <TooltipContent side="top">End the shell</TooltipContent>
                  </Tooltip>
                </div>
              )
            })}
          </TabsList>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="New terminal"
                  disabled={full || starting}
                  onClick={() => void start()}
                />
              }
            >
              <PlusIcon />
            </TooltipTrigger>
            <TooltipContent side="top">
              {full
                ? `A thread holds at most ${TERMINALS_PER_THREAD} terminals`
                : "New terminal"}
            </TooltipContent>
          </Tooltip>
          {/* In the header row, not under the screen: a line under the
              screen takes rows from xterm, and a full screen scrolls up. */}
          {shownUnreachable !== undefined && (
            <UnreachableLine
              at={shownUnreachable.at}
              tryNow={shownUnreachable.tryNow}
            />
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ms-auto shrink-0"
                  aria-label="Hide the terminal"
                  aria-keyshortcuts={keyAria(hideChord)}
                  onClick={() => hideTerminal(thread)}
                />
              }
            >
              <ChevronDownIcon />
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              Hide the terminal
              <Kbd>{keyLabel(hideChord)}</Kbd>
            </TooltipContent>
          </Tooltip>
        </div>
        <span role="status" className="sr-only">
          {said}
        </span>
        <div className="relative min-h-0 flex-1">
          {tabs.map((tab) => (
            <TabsPanel
              key={tab.id}
              value={tab.id}
              keepMounted
              className="absolute inset-0"
            >
              <div className="flex size-full flex-col">
                <TerminalView
                  client={client}
                  thread={thread}
                  id={tab.id}
                  active={open && tab.id === active}
                  onExit={(code) => {
                    // The runner keeps an ended shell, and counts it toward
                    // the limit, until a DELETE.
                    if (code === 0) {
                      client.end(thread, tab.id).catch(() => undefined)
                    }
                    dispatch({ type: "exit", id: tab.id, code })
                  }}
                  onGone={() => {
                    reach(tab.id, null)
                    dispatch({ type: "drop", id: tab.id })
                  }}
                  onReach={(row) => {
                    if (row === null && tab.id === active) setBack(tab.id)
                    if (row !== null) setBack((b) => (b === tab.id ? null : b))
                    reach(tab.id, row)
                  }}
                />
                {tab.exit !== null && (
                  <div
                    data-slot="terminal-ended"
                    className="flex shrink-0 items-center gap-3 border-t bg-background px-3 py-2 text-ui text-muted-foreground"
                  >
                    <span className="me-auto">Exited with code {tab.exit}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={starting}
                      onClick={() => void start(tab)}
                    >
                      <RotateCcwIcon />
                      Restart
                    </Button>
                  </div>
                )}
              </div>
            </TabsPanel>
          ))}
          {error !== null && (
            <div
              data-slot="terminal-error"
              role="alert"
              className="absolute inset-x-0 top-0 flex items-center gap-3 bg-background px-3 py-2 text-ui text-muted-foreground"
            >
              <span className="me-auto">{error}</span>
              {!full && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={starting}
                  onClick={() => void start()}
                >
                  Try again
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </Tabs>
  )
}

/**
 * The line of a terminal whose reads fail: the runner does not answer, and
 * the view reads again after a wait that grows to 5s. VS Code says
 * "Attempting to reconnect in N seconds..." with "Reconnect Now". It stays
 * mounted from one failed read to the next, so Try now keeps the focus. A
 * narrow drawer shows a short text, and the title holds the whole sentence.
 * Screen readers hear the status region of the drawer, not this line.
 */
function UnreachableLine({ at, tryNow }: { at: number; tryNow: () => void }) {
  const [seconds, setSeconds] = React.useState(() => secondsTo(at))
  // A new wait starts its count in the same render, not a tick later.
  const [countAt, setCountAt] = React.useState(at)
  if (countAt !== at) {
    setCountAt(at)
    setSeconds(secondsTo(at))
  }
  React.useEffect(() => {
    const timer = setInterval(() => setSeconds(secondsTo(at)), 250)
    return () => clearInterval(timer)
  }, [at])
  const again = seconds > 0 ? `Trying again in ${seconds}s.` : "Trying again."
  return (
    <div
      data-slot="terminal-unreachable"
      title={`The runner is not reachable. ${again}`}
      // The words go first (a 0 least width), then the tabs: the line never
      // gets narrower than its icon, its count and Try now.
      className="grid shrink-[100] grid-cols-[auto_minmax(0,auto)_auto_auto] items-center gap-1.5 ps-1.5 text-ui text-muted-foreground"
    >
      <TriangleAlertIcon aria-hidden className="size-3.5 text-attn" />
      <span aria-hidden className="truncate">
        <span className="@min-[57rem]/terminal-head:hidden">
          Not reachable ·
        </span>
        <span className="hidden @min-[57rem]/terminal-head:inline">
          The runner is not reachable.
        </span>
      </span>
      <span aria-hidden className="whitespace-nowrap num">
        <span className="@min-[57rem]/terminal-head:hidden">
          {seconds > 0 ? `${seconds}s` : "now"}
        </span>
        <span className="hidden @min-[57rem]/terminal-head:inline">
          {again}
        </span>
      </span>
      <Button variant="outline" size="sm" onClick={tryNow}>
        Try now
      </Button>
    </div>
  )
}

/** The whole seconds until `at` (`performance.now()` ms), at least 0. */
function secondsTo(at: number): number {
  return Math.max(0, Math.ceil((at - performance.now()) / 1000))
}
