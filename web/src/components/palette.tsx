// The palette (desktop shell spec 5.11, issue 08): ⌘K and the search row
// open it. Groups "Go to", then threads, then the messages that hold the
// words. The thread search runs in the shared core over the summaries the
// window holds. The log search (thread protocol 5.22) asks each source a
// moment after the last key press, for the messages and the archived
// threads. ↑ and ↓ move, Enter opens, Esc closes.
//
// The palette also makes, runs and pauses automations (automations spec
// 5.15). A text that asks for one is read as on the Automations page: one
// row on top says what tiller understood, Enter creates it, and ⌘Enter opens
// the form.
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete"
import { Dialog } from "@base-ui/react/dialog"
import { searchWords } from "@jrnxf/tiller/chat/protocol"
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { BellIcon, BotIcon, PlayIcon } from "lucide-react"
import * as React from "react"

import { useAutomations } from "@/api/automations"
import { useOwnMachine } from "@/api/own-machine"
import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import {
  READING,
  SentenceKeys,
  SentenceSkeleton,
  type SentenceFoot,
} from "@/components/automations/palette-sentence-parts"
import { usePaletteActs } from "@/components/automations/use-palette-acts"
import { newThreadPage, newThreadTo } from "@/components/nav"
import {
  groupKey,
  holdPlace,
  moreLabel,
  paletteGroups,
  type PaletteAction,
  type PaletteGroup,
  type PaletteItem,
  type PaletteLogSearch,
} from "@/components/palette-view"
import { PlaceMark } from "@/components/repo-mark"
import { Badge } from "@/components/ui/badge"
import { Command, CommandDialog } from "@/components/ui/command"
import { Skeleton } from "@/components/ui/skeleton"
import { isPhoneNow } from "@/hooks/use-media-query"
import { keyLabel, keyRow, newThreadKey } from "@/lib/keys"
import { useNewThreadKey } from "@/lib/new-thread-key"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { AutomationFormStart } from "@/api/automation-form-start"
import type {
  PaletteSentenceHandle,
  SentencePress,
} from "@/components/automations/palette-sentence"

const PaletteSentence = React.lazy(() =>
  import("@/components/automations/palette-sentence").then((part) => ({
    default: part.PaletteSentence,
  })),
)

/**
 * The handlers of the "Go to" items that are not a route. A handler that
 * opens a layer or shows a row returns the element that takes the focus
 * when the palette closes, or false when that layer takes it by itself. With
 * none, the focus goes back where it was.
 */
export type PaletteActions = Partial<
  Record<PaletteAction, (from: HTMLElement | null) => FocusAfter | false | void>
>
/** `from` had the focus when the palette opened. */
type FocusAfter = (from: HTMLElement | null) => HTMLElement | null

/** The wait after the last key press before the log search asks. */
const LOG_SEARCH_WAIT_MS = 150

/** A skeleton row of the log search, in the shape of a hit row. */
function HitSkeleton({
  title,
  line,
}: {
  title: React.ReactNode
  line: React.ReactNode
}) {
  return (
    <div
      data-slot="palette-hit-skeleton"
      className="flex h-13 items-center gap-2.5 px-2.5"
    >
      <Skeleton shape="mark" className="size-3.5 shrink-0" />
      <div className="flex min-w-0 grow flex-col gap-2">
        {title}
        {line}
      </div>
      <Skeleton className="h-3 w-5 shrink-0" />
    </div>
  )
}

/**
 * The log search of a query (thread protocol 5.22): off for words that the
 * path refuses (`searchWords`), or when no source serves the path. One
 * letter finds the titles of archived threads. The answer of each source
 * shows as it comes, so a slow machine does not hold the others. It asks
 * a moment after the last key press. It is pending only until the first
 * answer: after it, the last answer stays while the next one runs, so the
 * list does not empty and fill again on each key press. The answer keeps
 * its words, so the palette shows only the hits that the new words find
 * too (`paletteGroups`). Words that the path refuses drop the last answer.
 */
function useLogSearch(query: string): PaletteLogSearch {
  const list = useThreadList()
  const queryClient = useQueryClient()
  const q = searchWords(query, 1)
  const [asked, setAsked] = React.useState(q)
  React.useEffect(() => {
    const timer = setTimeout(() => setAsked(q), LOG_SEARCH_WAIT_MS)
    return () => clearTimeout(timer)
  }, [q])
  const { data } = useQuery({
    queryKey: ["log-search", asked],
    queryFn: async ({ signal, queryKey }) => {
      const words = asked ?? ""
      // A full answer of a moment ago is better than a part of the new one.
      const isFirst = queryClient.getQueryData(queryKey) === undefined
      const search = await list.searchLog(words, signal, (part) => {
        if (!isFirst || signal.aborted) return
        queryClient.setQueryData(queryKey, { words, search: part })
      })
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
          <HitSkeleton
            title={<Skeleton className="h-3 w-2/5" />}
            line={<Skeleton className="h-3 w-4/5" />}
          />
          <HitSkeleton
            title={<Skeleton className="h-3 w-1/2" />}
            line={<Skeleton className="h-3 w-3/5" />}
          />
          <HitSkeleton
            title={<Skeleton className="h-3 w-1/3" />}
            line={<Skeleton className="h-3 w-3/4" />}
          />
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

/** Says that a machine did not answer the log search: it can have a match. */
function SilentMachine({ machine }: { machine: string }) {
  return <>{useOwnMachine(machine).label} did not answer.</>
}

function ItemBody({ item }: { item: PaletteItem }) {
  const newKey = useNewThreadKey()
  let lead: React.ReactNode
  const { hint } = item
  let key: string | null = null
  if (item.kind === "go") {
    lead = <item.goTo.icon aria-hidden />
    const id = item.goTo.key === newThreadKey ? newKey : item.goTo.key
    if (id !== undefined && id !== null) key = keyLabel(keyRow(id).chord)
  } else if (item.kind === "thread" || item.kind === "hit") {
    lead = (
      <PlaceMark
        place={item.thread.summary.place}
        machine={item.thread.source}
      />
    )
  } else if (item.kind === "command") {
    lead = <item.icon aria-hidden />
  } else if (item.kind === "run") {
    lead = item.automation.kind === "reminder" ? <BellIcon /> : <PlayIcon />
  } else {
    lead = <BotIcon aria-hidden />
  }
  return (
    <>
      {lead}
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span data-slot="palette-label" className="min-w-0 truncate">
            {item.label}
          </span>
          {"thread" in item && item.thread.summary.archived && (
            <Badge variant="outline" size="sm">
              <span className="text-muted-foreground">Archived</span>
            </Badge>
          )}
        </span>
        {item.kind === "hit" && (
          <span
            data-slot="palette-line"
            className="truncate text-xs text-muted-foreground"
          >
            {item.line.map((part, index) =>
              part.marked ? (
                <mark
                  key={index}
                  className="rounded-xs bg-search-mark text-foreground"
                >
                  {part.text}
                </mark>
              ) : (
                part.text
              ),
            )}
          </span>
        )}
      </span>
      {(hint !== null || key !== null) && (
        <span className="ml-auto flex max-w-60 shrink-0 gap-2.5 text-xs text-muted-foreground">
          {hint !== null && <span className="truncate">{hint}</span>}
          {key !== null && <span>{key}</span>}
        </span>
      )}
    </>
  )
}

function PaletteBody({
  actions,
  onPick,
  onCreated,
  onFailed,
  openForm,
}: {
  actions: PaletteActions
  /** Closes the palette, then does the item. */
  onPick: (item: PaletteItem) => void
  /** The sentence made an automation. `done`: the palette can close. */
  onCreated: (automation: Automation | null, done: boolean) => void
  onFailed: (message: string) => void
  /** Closes the palette, then opens the form with what was read. */
  openForm: (start: AutomationFormStart) => void
}) {
  const snapshot = useThreadListSnapshot()
  const { parts, automations } = useAutomations()
  const hasMachine = parts.length > 0
  const [query, setQuery] = React.useState("")
  const sentence = React.useRef<PaletteSentenceHandle>(null)
  // A key that came before the row was there. The row takes it on its mount.
  const earlyRef = React.useRef<SentencePress | null>(null)
  const press = (key: SentencePress) => {
    if (sentence.current === null) earlyRef.current = key
    else sentence.current[key]()
  }
  const [foot, setFoot] = React.useState<SentenceFoot>(READING)
  // The marked row, which a late answer must not move.
  const [marked, setMarked] = React.useState<PaletteItem | undefined>()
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
  const next = React.useMemo(
    () =>
      paletteGroups({
        query,
        threads: snapshot.all,
        needsCount: snapshot.counts.needYou,
        actions: handled,
        now,
        logSearch,
        hasAutomations: hasMachine,
        automations,
      }),
    [
      query,
      snapshot.all,
      snapshot.counts.needYou,
      handled,
      now,
      logSearch,
      hasMachine,
      automations,
    ],
  )
  const [shown, setShown] = React.useState({ query, next, groups: next })
  if (shown.next !== next) {
    const groups =
      shown.query === query
        ? [...holdPlace(shown.groups, next, marked?.value)]
        : next
    setShown({ query, next, groups })
  }
  const { groups } = shown
  // Base UI draws no group with no items: the rows of the log search with
  // no hit go below the list.
  const listed = React.useMemo(
    () => groups.filter((group) => group.items.length > 0),
    [groups],
  )
  const hasSentence = groups[0]?.value === "Sentence"
  // A next sentence starts with the foot of a read.
  if (!hasSentence && foot !== READING) setFoot(READING)
  const tail = groups.find(
    (group) =>
      group.value === "Messages" &&
      group.items.length === 0 &&
      (group.pending === true || group.refine === true),
  )
  // In the place of a sentence it would read as an answer to the sentence.
  const silent =
    logSearch.state === "done" && !hasSentence && tail?.pending !== true
      ? logSearch.search.silent
      : []
  const silentRows = silent.map((machine) => (
    <SilentMachine key={machine} machine={machine} />
  ))
  return (
    <Command
      items={listed}
      mode="none"
      // A pick fills the field with the label while the palette fades out,
      // so the list keeps the picked row (the value stays the React key).
      itemToStringValue={(item) => (item as PaletteItem).label}
      value={query}
      onValueChange={(value) => {
        earlyRef.current = null
        setQuery(value)
      }}
      onItemHighlighted={(item) => {
        setMarked(item as PaletteItem | undefined)
      }}
    >
      <AutocompletePrimitive.Input
        autoFocus
        aria-label="Search"
        placeholder="Go to a thread or a view"
        data-slot="palette-input"
        onKeyDown={(event) => {
          if (
            !hasSentence ||
            event.key !== "Enter" ||
            event.nativeEvent.isComposing
          ) {
            return
          }
          const form = event.metaKey || event.ctrlKey
          if (!form && marked?.kind !== "sentence") return
          event.preventDefault()
          event.preventBaseUIHandler()
          // A held key must not create what nobody read.
          if (event.repeat) return
          press(form ? "customize" : "enter")
        }}
        className="block h-12 w-full shrink-0 border-b bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <AutocompletePrimitive.Empty className="px-4 text-ui text-muted-foreground not-empty:py-4">
        {tail === undefined && logSearch.state !== "pending"
          ? silent.length > 0
            ? silentRows.map((row) => <div key={row.key}>{row}</div>)
            : "No match."
          : null}
      </AutocompletePrimitive.Empty>
      <AutocompletePrimitive.List
        data-slot="palette-list"
        className="max-h-105 scroll-py-1.5 overflow-y-auto overscroll-contain not-empty:p-1.5"
      >
        {(group: PaletteGroup) => (
          <AutocompletePrimitive.Group
            key={groupKey(group)}
            items={group.items}
            data-group={group.value}
            aria-label={
              group.value === "Sentence" ? "New automation" : undefined
            }
          >
            {group.value !== "Sentence" && (
              <AutocompletePrimitive.GroupLabel className="px-2.5 pt-2 pb-1 text-xs leading-4 font-semibold text-muted-foreground">
                {group.value}
              </AutocompletePrimitive.GroupLabel>
            )}
            <AutocompletePrimitive.Collection>
              {(item: PaletteItem) =>
                item.kind === "sentence" ? (
                  <AutocompletePrimitive.Item
                    key={item.value}
                    value={item}
                    data-item={item.value}
                    data-command="new-automation-from-text"
                    aria-busy={foot.busy || undefined}
                    onClick={() => press("enter")}
                    className="flex cursor-default items-start gap-3 rounded-(--r) p-2.5 text-ui text-foreground outline-none select-none data-highlighted:bg-muted"
                  >
                    <React.Suspense fallback={<SentenceSkeleton />}>
                      <PaletteSentence
                        ref={sentence}
                        text={query}
                        earlyRef={earlyRef}
                        onFoot={setFoot}
                        onCreated={onCreated}
                        onFailed={onFailed}
                        openForm={openForm}
                      />
                    </React.Suspense>
                  </AutocompletePrimitive.Item>
                ) : (
                  <AutocompletePrimitive.Item
                    key={item.value}
                    value={item}
                    data-item={item.value}
                    data-command={commandOf(item)}
                    disabled={item.kind === "run" && item.off !== null}
                    onClick={() => onPick(item)}
                    className={cn(
                      "flex cursor-default items-center gap-2.5 rounded-(--r) px-2.5 text-ui text-foreground outline-none select-none data-highlighted:bg-muted data-disabled:text-muted-foreground [&>svg]:size-3.5 [&>svg]:shrink-0",
                      // A message has two lines.
                      item.kind === "hit"
                        ? "h-13"
                        : "h-8.5 max-md:h-11 pointer-coarse:h-11",
                    )}
                  >
                    <ItemBody item={item} />
                  </AutocompletePrimitive.Item>
                )
              }
            </AutocompletePrimitive.Collection>
            {group.more > 0 && <MoreRow>{moreLabel(group.more)}</MoreRow>}
            {group.refine === true && <MoreRow>Refine your search</MoreRow>}
          </AutocompletePrimitive.Group>
        )}
      </AutocompletePrimitive.List>
      {tail !== undefined && (
        <LogSearchTail group={tail} afterList={listed.length > 0} />
      )}
      {silent.length > 0 && (listed.length > 0 || tail !== undefined) && (
        <div data-slot="palette-silent" className="-mt-1.5 px-1.5 pb-1.5">
          {silentRows.map((row) => (
            <MoreRow key={row.key}>{row}</MoreRow>
          ))}
        </div>
      )}
      {hasSentence && (
        <SentenceKeys
          foot={foot}
          onEnter={() => press("enter")}
          onCustomize={() => press("customize")}
        />
      )}
    </Command>
  )
}

/** The stable id of what an item does to the automations. */
function commandOf(item: PaletteItem): string | undefined {
  if (item.kind === "command") return item.command
  return item.kind === "run" ? "run-automation" : undefined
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
  const focusTo = React.useRef<FocusAfter | null>(null)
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

  const automations = usePaletteActs()
  const openForm = (start?: AutomationFormStart) => {
    onOpenChange(false)
    // The form takes the focus, also when it is open already.
    picked.current = true
    void navigate({
      to: "/automations/new",
      ...(start !== undefined && { state: { automationForm: start } }),
    })
  }

  const pick = (item: PaletteItem) => {
    // The row of the sentence does its own acts, with the palette open.
    if (item.kind === "sentence") return
    onOpenChange(false)
    if (item.kind === "command") {
      if (item.command === "new-automation") openForm()
      else void automations.pauseAll()
    } else if (item.kind === "run") {
      void automations.run(item.automation)
    } else if (item.kind === "thread") {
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
        state: {
          openAt: {
            seq: item.seq,
            words: item.words,
            key: crypto.randomUUID(),
          },
        },
      })
    } else if ("action" in item.goTo) {
      const focus = actions[item.goTo.action]?.(from.current)
      if (focus === false) picked.current = true
      else focusTo.current = focus ?? null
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
    const named = focusTo.current?.(from.current)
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
            <PaletteBody
              actions={actions}
              onPick={pick}
              onCreated={(automation, done) => {
                if (done) onOpenChange(false)
                automations.created(automation)
              }}
              onFailed={automations.failed}
              openForm={openForm}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </CommandDialog>
  )
}
