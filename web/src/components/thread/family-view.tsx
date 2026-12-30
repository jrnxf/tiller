// The family of a thread in place of its chat (thread family spec 5.2 to
// 5.6): the summary line, one of the views, and the footer that names the
// selected item and opens it. The switch of the views is here too.
import {
  familyLine,
  familyOf,
  type FamilyCounts,
  type FamilyThread,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { useNavigate } from "@tanstack/react-router"
import * as React from "react"

import { ChoiceControl } from "@/components/settings-row"
import { FamilyMark, type FamilyPart } from "@/components/thread/family-parts"
import {
  FamilyTimeline,
  FamilyTimelineSkeleton,
} from "@/components/thread/family-timeline"
import { FamilyTree, FamilyTreeSkeleton } from "@/components/thread/family-tree"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Toggle } from "@/components/ui/toggle"
import { useClock } from "@/lib/clock"
import {
  threadViews,
  toggleFamilySubagents,
  useFamilySubagents,
  type FamilyViewId,
  type ThreadViewId,
} from "@/lib/thread-views"
import { cn } from "@/lib/utils"

/** The view that shows, and the way to another one. */
export type ThreadViewPick = {
  view: ThreadViewId
  onChange: (view: ThreadViewId) => void
}

/** The switch of the header, or a row of its own at phone width. */
export function ThreadViewSwitch({
  view,
  onChange,
  wide = false,
}: ThreadViewPick & { wide?: boolean }) {
  return (
    <div data-control="thread-view-switch">
      <ChoiceControl
        label="View"
        value={view}
        choices={threadViews}
        onChange={onChange}
        wide={wide}
      />
    </div>
  )
}

const countParts = [
  { state: "needs", words: "needs you", always: false },
  { state: "working", words: "working", always: true },
  { state: "failed", words: "failed", always: false },
  { state: "finished", words: "finished", always: true },
] as const

function Counts({ counts }: { counts: FamilyCounts }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3.5">
      {countParts
        .filter(({ state, always }) => always || counts[state] > 0)
        .map(({ state, words }) => (
          <span key={state} className="flex items-center gap-1.5 num">
            <FamilyMark state={state} />
            {counts[state]} {words}
          </span>
        ))}
    </div>
  )
}

const SUMMARY =
  "flex min-h-11 shrink-0 items-center gap-3.5 border-b px-4 py-2 text-xs/4 text-muted-foreground md:px-5"
const SCROLLER = "min-h-0 flex-1 overflow-y-auto"
/** The Timeline has rows of the full width, so it holds its own room. */
const TREE_ROOM = "px-4 py-4 [scrollbar-gutter:stable] md:px-5"
const FOOTER =
  "flex min-h-15 shrink-0 items-center gap-3 border-t px-4 py-2.5 mb-[env(safe-area-inset-bottom)] md:px-5"

const withoutSubagents = (thread: FamilyThread): FamilyThread => ({
  ...thread,
  subagents: [],
  earlier: 0,
})

export function FamilyView({
  view,
  threadId,
  summaries,
  needsYou,
  onChat,
}: {
  view: FamilyViewId
  threadId: string
  /** The threads of the machine of the thread. */
  summaries: readonly ThreadRow[]
  needsYou: ReadonlySet<string>
  /** Shows the chat of this thread, at an entry when `seq` names one. */
  onChat: (seq?: number) => void
}) {
  const now = useClock()
  const navigate = useNavigate()
  const shown = useFamilySubagents()
  const family = familyOf(summaries, threadId, { needsYou, now })
  const [picked, setPicked] = React.useState(
    () =>
      family?.children.find((child) => child.state === "needs")?.key ??
      threadId,
  )
  if (family === null) return <FamilySkeleton view={view} />
  const { parent, children } = shown
    ? family
    : {
        parent: withoutSubagents(family.parent),
        children: family.children.map(withoutSubagents),
      }
  const parts: FamilyPart[] = [parent, ...children].flatMap((thread) => [
    thread,
    ...thread.subagents,
  ])
  // A hidden subagent leaves the selection to its thread.
  const selected =
    parts.find((part) => part.key === picked) ??
    parts.find((part) => picked.startsWith(`${part.key} `)) ??
    parent
  const open = (part: FamilyPart) => {
    const seq = part.kind === "subagent" ? part.seq : undefined
    if (part.thread === threadId) {
      onChat(seq)
      return
    }
    void navigate({
      to: "/threads/$threadId",
      params: { threadId: part.thread },
      search: ({ machine }) => (machine === undefined ? {} : { machine }),
      ...(seq === undefined
        ? {}
        : { state: { openAt: { seq, key: crypto.randomUUID() } } }),
    })
  }
  const Drawing = view === "tree" ? FamilyTree : FamilyTimeline
  return (
    <div data-slot="family-view" className="flex min-h-0 flex-1 flex-col">
      <div className={SUMMARY}>
        <Counts counts={family.counts} />
        {family.subagents > 0 && (
          <Toggle
            data-control="family-subagents"
            variant="outline"
            size="sm"
            pressed={shown}
            onPressedChange={toggleFamilySubagents}
            className="ml-auto shrink-0"
          >
            <span className="num">
              {family.subagents}{" "}
              {family.subagents === 1 ? "subagent" : "subagents"}
            </span>
          </Toggle>
        )}
      </div>
      <div className={cn(SCROLLER, view === "tree" && TREE_ROOM)}>
        <Drawing
          family={{ parent, children }}
          now={now}
          selected={selected.key}
          onSelect={setPicked}
          onOpen={open}
        />
      </div>
      <div data-slot="family-footer" className={FOOTER}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm/5 font-medium">{selected.title}</p>
          <p className="truncate text-xs/4 text-muted-foreground num">
            {familyLine(selected, now)}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => open(selected)}>
          {selected.kind === "subagent" ? "Show in its chat" : "Open thread"}
        </Button>
      </div>
    </div>
  )
}

/** The shape of the view while the thread list has not come. */
export function FamilySkeleton({ view }: { view: FamilyViewId }) {
  return (
    <div aria-hidden className="flex min-h-0 flex-1 flex-col">
      <div className={SUMMARY}>
        <Skeleton className="h-3 w-52" />
        <Skeleton className="ml-auto h-7 w-24" />
      </div>
      <div className={cn(SCROLLER, view === "tree" && TREE_ROOM)}>
        {view === "tree" ? <FamilyTreeSkeleton /> : <FamilyTimelineSkeleton />}
      </div>
      <div className={FOOTER}>
        <div className="flex flex-1 flex-col gap-1.5">
          <Skeleton className="h-3.5 w-44" />
          <Skeleton className="h-3 w-64" />
        </div>
        <Skeleton className="h-7 w-24" />
      </div>
    </div>
  )
}
