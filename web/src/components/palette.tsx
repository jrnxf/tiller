// The palette (desktop shell spec 5.11, issue 08): ⌘K and the search row
// open it. Groups "Go to", then threads, then agents, then the hits of the
// log search. The thread search runs in the shared core over the
// summaries the window holds. The log search (thread protocol 5.22) asks
// each source a moment after the last key press. ↑ and ↓ move, Enter
// opens, Esc closes.
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete"
import { Dialog } from "@base-ui/react/dialog"
import { searchWords } from "@jrnxf/tiller/chat/protocol"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { BotIcon } from "lucide-react"
import * as React from "react"

import { agentsQuery } from "@/api/queries"
import {
  useHasHub,
  useThreadList,
  useThreadListSnapshot,
} from "@/app/thread-list"
import { newThreadPage, newThreadTo } from "@/components/nav"
import {
  moreLabel,
  paletteGroups,
  type PaletteAction,
  type PaletteAgent,
  type PaletteGroup,
  type PaletteItem,
  type PaletteLogSearch,
} from "@/components/palette-view"
import { PlaceMark } from "@/components/repo-mark"
import { Command, CommandDialog } from "@/components/ui/command"
import { Skeleton } from "@/components/ui/skeleton"
import { isPhoneNow } from "@/hooks/use-media-query"
import { keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

/**
 * The handlers of the "Go to" items that are not a route. A handler that
 * opens a layer or shows a row returns the element that takes the focus
 * when the palette closes. With none, the focus goes back where it was.
 */
export type PaletteActions = Partial<
  Record<PaletteAction, () => (() => HTMLElement | null) | void>
>

const NO_AGENTS: readonly PaletteAgent[] = []

/** The wait after the last key press before the log search asks. */
const LOG_SEARCH_WAIT_MS = 150

/** A skeleton row of the log search, in the shape of a hit row. */
function HitSkeleton({ text }: { text: React.ReactNode }) {
  return (
    <div
      data-slot="palette-hit-skeleton"
      className="flex h-8.5 items-center gap-2.5 px-2.5"
    >
      <Skeleton shape="mark" className="size-4 shrink-0" />
      {text}
      <Skeleton className="ml-auto h-3 w-20 shrink-0" />
    </div>
  )
}

/**
 * The log search of a query (thread protocol 5.22): off for words that the
 * path refuses (`searchWords`), or when no source serves the path. It asks
 * a moment after the last key press. It is pending only until the first
 * answer: after it, the last answer stays while the next one runs, so the
 * list does not empty and fill again on each key press. The answer keeps
 * its words, so the palette shows only the hits that the new words find
 * too (`paletteGroups`). Words that the path refuses drop the last answer.
 */
function useLogSearch(query: string): PaletteLogSearch {
  const list = useThreadList()
  const q = searchWords(query)
  const [asked, setAsked] = React.useState(q)
  React.useEffect(() => {
    const timer = setTimeout(() => setAsked(q), LOG_SEARCH_WAIT_MS)
    return () => clearTimeout(timer)
  }, [q])
  const { data } = useQuery({
    queryKey: ["log-search", asked],
    queryFn: async ({ signal }) => {
      const words = asked ?? ""
      const search = await list.searchLog(words, signal)
      return search === null ? null : { words, search }
    },
    enabled: q !== null && asked !== null,
    placeholderData:
      q === null || asked === null ? undefined : keepPreviousData,
    staleTime: 0,
    gcTime: 30_000,
  })
  // One object for each state, so the groups do not change on each render.
  return React.useMemo((): PaletteLogSearch => {
    if (q === null || data === null) return { state: "off" }
    if (data === undefined) return { state: "pending" }
    return { state: "done", words: data.words, search: data.search }
  }, [q, data])
}

/**
 * The rows of the log search when it has no hit to draw: skeleton rows
 * before the first answer, or "Refine your search". Base UI draws no group
 * with no items, so they sit below the list, after the group of hits, and
 * draw the label of the group too.
 */
function LogSearchTail({
  group,
  afterList,
}: {
  group: PaletteGroup
  /** The list draws rows above: its end padding is the gap already. */
  afterList: boolean
}) {
  return (
    <div
      data-slot="palette-log-tail"
      className={cn("px-1.5 pb-1.5", afterList ? "-mt-1.5" : "pt-1.5")}
    >
      <div className="px-2.5 pt-2 pb-1 text-xs leading-4 font-semibold text-muted-foreground">
        {group.value}
      </div>
      {group.pending === true && (
        <div aria-hidden>
          <HitSkeleton text={<Skeleton className="h-3 w-3/5 min-w-0" />} />
          <HitSkeleton text={<Skeleton className="h-3 w-1/2 min-w-0" />} />
          <HitSkeleton text={<Skeleton className="h-3 w-2/3 min-w-0" />} />
        </div>
      )}
      {group.refine === true && <MoreRow>Refine your search</MoreRow>}
    </div>
  )
}

/** The last row of a group that does not draw each match. */
function MoreRow({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-slot="palette-more"
      className="flex h-8.5 items-center px-2.5 text-xs text-muted-foreground"
    >
      {children}
    </div>
  )
}

function ItemBody({ item }: { item: PaletteItem }) {
  let lead: React.ReactNode
  let hint = item.hint
  if (item.kind === "go") {
    lead = <item.goTo.icon aria-hidden />
    if (hint === null && item.goTo.key !== undefined) {
      hint = keyLabel(keyRow(item.goTo.key).chord)
    }
  } else if (item.kind === "thread" || item.kind === "hit") {
    lead = <PlaceMark place={item.thread.summary.place} />
  } else {
    lead = <BotIcon aria-hidden />
  }
  return (
    <>
      {lead}
      <span data-slot="palette-label" className="min-w-0 truncate">
        {item.label}
      </span>
      {hint !== null && (
        <span className="ml-auto max-w-60 shrink-0 truncate text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </>
  )
}

function PaletteBody({
  actions,
  onPick,
}: {
  actions: PaletteActions
  /** Closes the palette, then does the item. */
  onPick: (item: PaletteItem) => void
}) {
  const snapshot = useThreadListSnapshot()
  const hub = useHasHub()
  // Only a hub has agents. With no hub, no request.
  const agents = useQuery({ ...agentsQuery, enabled: hub }).data
  const [query, setQuery] = React.useState("")
  // The palette mounts on each open, so the ages count from then.
  const [now] = React.useState(() => Date.now())
  const logSearch = useLogSearch(query)
  const handled = React.useMemo(
    () =>
      new Set(
        (Object.keys(actions) as PaletteAction[]).filter(
          (action) => actions[action] !== undefined,
        ),
      ),
    [actions],
  )
  const groups = React.useMemo(
    () =>
      paletteGroups({
        query,
        threads: snapshot.all,
        agents: hub ? (agents ?? NO_AGENTS) : NO_AGENTS,
        needsCount: snapshot.counts.needYou,
        actions: handled,
        now,
        logSearch,
      }),
    [
      query,
      snapshot.all,
      snapshot.counts.needYou,
      agents,
      hub,
      handled,
      now,
      logSearch,
    ],
  )
  // Base UI draws no group with no items: the rows of the log search with
  // no hit go below the list.
  const listed = React.useMemo(
    () => groups.filter((group) => group.items.length > 0),
    [groups],
  )
  const tail = groups.find(
    (group) =>
      group.value === "Messages" &&
      group.items.length === 0 &&
      (group.pending === true || group.refine === true),
  )
  return (
    <Command
      items={listed}
      mode="none"
      // A pick fills the field with the label while the palette fades out,
      // so the list keeps the picked row (the value stays the React key).
      itemToStringValue={(item) => (item as PaletteItem).label}
      value={query}
      onValueChange={(value) => setQuery(value)}
    >
      <AutocompletePrimitive.Input
        autoFocus
        aria-label="Search"
        placeholder="Go to a thread, an agent or a view"
        data-slot="palette-input"
        className="block h-12 w-full shrink-0 border-b bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <AutocompletePrimitive.Empty className="px-4 text-ui text-muted-foreground not-empty:py-4">
        {tail === undefined ? "No match." : null}
      </AutocompletePrimitive.Empty>
      <AutocompletePrimitive.List
        data-slot="palette-list"
        className="max-h-105 scroll-py-1.5 overflow-y-auto overscroll-contain not-empty:p-1.5"
      >
        {(group: PaletteGroup) => (
          <AutocompletePrimitive.Group
            key={group.value}
            items={group.items}
            data-group={group.value}
          >
            <AutocompletePrimitive.GroupLabel className="px-2.5 pt-2 pb-1 text-xs leading-4 font-semibold text-muted-foreground">
              {group.value}
            </AutocompletePrimitive.GroupLabel>
            <AutocompletePrimitive.Collection>
              {(item: PaletteItem) => (
                <AutocompletePrimitive.Item
                  key={item.value}
                  value={item}
                  data-item={item.value}
                  onClick={() => onPick(item)}
                  className="flex h-8.5 cursor-default items-center gap-2.5 rounded-(--r) px-2.5 text-ui text-foreground outline-none select-none data-highlighted:bg-muted [&>svg]:size-3.5 [&>svg]:shrink-0"
                >
                  <ItemBody item={item} />
                </AutocompletePrimitive.Item>
              )}
            </AutocompletePrimitive.Collection>
            {group.more > 0 && <MoreRow>{moreLabel(group.more)}</MoreRow>}
            {group.refine === true && <MoreRow>Refine your search</MoreRow>}
          </AutocompletePrimitive.Group>
        )}
      </AutocompletePrimitive.List>
      {tail !== undefined && (
        <LogSearchTail group={tail} afterList={listed.length > 0} />
      )}
    </Command>
  )
}

/** The ⌘K palette. */
export function Palette({
  open,
  onOpenChange,
  actions,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  actions: PaletteActions
}) {
  const navigate = useNavigate()
  const router = useRouter()
  // Nothing in the page is the trigger of the palette, so it keeps the
  // element that had the focus, and gives the focus back when it closes. An
  // item that moves the page gives nothing back: the new page takes it. An
  // action that opens a layer or shows a row names the element instead.
  const from = React.useRef<HTMLElement | null>(null)
  const picked = React.useRef(false)
  const focusTo = React.useRef<(() => HTMLElement | null) | null>(null)
  React.useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      from.current = document.activeElement
      picked.current = false
      focusTo.current = null
    }
  }, [open])

  // A pick of the screen already open moves nothing, so the focus goes back
  // where it was.
  const moves = (pathname: string) =>
    pathname !== router.state.location.pathname

  const pick = (item: PaletteItem) => {
    onOpenChange(false)
    if (item.kind === "thread") {
      const to = {
        to: "/threads/$threadId",
        params: { threadId: item.thread.summary.id },
      } as const
      picked.current = moves(router.buildLocation(to).pathname)
      void navigate(to)
    } else if (item.kind === "hit") {
      // The thread opens at the entry of the hit (thread protocol 5.22).
      const to = {
        to: "/threads/$threadId",
        params: { threadId: item.thread.summary.id },
      } as const
      picked.current = moves(router.buildLocation(to).pathname)
      void navigate({
        ...to,
        state: { openAt: { seq: item.seq, key: crypto.randomUUID() } },
      })
    } else if (item.kind === "agent") {
      const to = {
        to: "/agents/$agentId",
        params: { agentId: item.agentId },
      } as const
      picked.current = moves(router.buildLocation(to).pathname)
      void navigate(to)
    } else if ("action" in item.goTo) {
      focusTo.current = actions[item.goTo.action]?.() ?? null
    } else if (item.goTo.to === newThreadPage.to) {
      // The phone opens the new thread above its home list (issue 09).
      const to = newThreadTo(isPhoneNow())
      picked.current = moves(to)
      void navigate({ to, state: { startFocus: true } })
    } else {
      picked.current = moves(item.goTo.to)
      void navigate({ to: item.goTo.to })
    }
  }

  const finalFocus = () => {
    const named = focusTo.current?.()
    if (named) return named
    if (picked.current) return false
    return from.current?.isConnected && from.current !== document.body
      ? from.current
      : true
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-slot="palette-backdrop"
          className="fixed inset-0 z-50 bg-black/30 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <Dialog.Viewport className="fixed inset-0 z-50 flex flex-col items-center px-4 pt-27.5 pb-4">
          <Dialog.Popup
            aria-label="Palette"
            data-slot="palette"
            finalFocus={finalFocus}
            className="flex max-h-full w-full max-w-140 min-w-0 flex-col overflow-hidden rounded-(--r-lg) border bg-card text-card-foreground shadow-(--float-shadow) transition duration-150 ease-out outline-none data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 motion-reduce:transition-none"
          >
            <PaletteBody actions={actions} onPick={pick} />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </CommandDialog>
  )
}
