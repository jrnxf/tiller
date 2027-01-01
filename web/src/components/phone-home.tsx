// The phone home list (thread screens spec 5.12, issue 09): the header row
// "Threads" with search and more, the Automations row, the usage line, then "Needs you",
// the other active threads, "Working", "Snoozed" and "Settled", and the bottom bar with Settings and compose. It
// reads the shared thread list, and passes the ids of its cards in view to
// it, so a card that scrolls into view gets its tail stream and answers in
// place. The phone has a push stack: each screen above this one has a back
// button (`thread-phone.tsx`, `page.tsx`).
import {
  isQuiet,
  phoneCardActions,
  phoneCardKind,
  phoneGroupsOf,
  repositoryLabel,
  shortAge,
  taskMark,
  titleOf,
  workLinesOf,
  bandIn,
  type ListThread,
  type OwnerLabel,
  type PhoneCardKind,
  type RunnerView,
  type ThreadListSnapshot,
  type WorkLine,
} from "@jrnxf/tiller/chat/client"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  CircleHelpIcon,
  CircleXIcon,
  ClockIcon,
  EllipsisIcon,
  GaugeIcon,
  InboxIcon,
  RotateCcwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldIcon,
  SquarePenIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { HOME, useOtherMachines } from "@/api/other-machines"
import { useOwnMachine } from "@/api/own-machine"
import { useHasUnsentThreads } from "@/api/unsent-threads"
import { useReportInView, useThreadListSnapshot } from "@/app/thread-list"
import { AutomationMark } from "@/components/automation-mark"
import { OwnerButtons, useRowCommands } from "@/components/full-list"
import { LostCommands } from "@/components/lost-commands"
import { screens } from "@/components/nav"
import { SidebarSheetContext } from "@/components/page"
import { PlaceLabel } from "@/components/place-chip"
import { RepoMark } from "@/components/repo-mark"
import { RowMenu } from "@/components/row-menu"
import {
  isAway,
  RunnerBanner,
  useRunnerView,
  useRunnerViews,
} from "@/components/runner-state"
import { useSettings } from "@/components/settings/use-settings"
import { TaskMark } from "@/components/task-mark"
import { RowStatus } from "@/components/thin-sidebar"
import { WaitingThreads } from "@/components/thread/waiting-threads"
import { Skeleton } from "@/components/ui/skeleton"
import { UnsentRows } from "@/components/unsent-rows"
import { QuotaMeta, useQuota } from "@/components/workspace/parts"
import { useClock } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { ThreadSection } from "@jrnxf/tiller/chat/protocol"

/** What the shell gives the home list: the palette for search. */
export const PhoneHomeContext = React.createContext<{
  openSearch: () => void
}>({ openSearch: () => undefined })

/** The percent of the week from which the usage line shows (question 7.1). */
const USAGE_LINE_AT = 80

/**
 * The usage line (spec 5.12): from 80% of the plan week, with the provider
 * and the reset time. It shows the same week as the quota of the bottom bar.
 */
function UsageLine() {
  const settings = useSettings()
  const quota = useQuota()
  if (quota === null || quota.percent < USAGE_LINE_AT) return null
  return (
    <button
      type="button"
      data-slot="phone-usage"
      onClick={() => settings.open("usage")}
      className="mt-1 flex min-h-9 shrink-0 items-center gap-2 rounded-lg bg-attn-soft px-3 py-2 text-left text-sm text-attn outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <GaugeIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 num">
        <b className="font-semibold">{quota.provider} week</b>
        {` · ${quota.percent}% used`}
        {quota.age !== null && `, ${quota.age}`}
        {" · "}
        <span className="whitespace-nowrap">resets {quota.resets}</span>
      </span>
    </button>
  )
}

/** The label of a group, with its count. */
function GroupLabel({
  children,
  count,
  attn = false,
}: {
  children: React.ReactNode
  count?: number
  attn?: boolean
}) {
  return (
    <h2
      data-slot="phone-group"
      className={cn(
        "flex h-7 shrink-0 items-center gap-2 text-xs font-semibold text-muted-foreground",
        attn && "text-attn",
      )}
    >
      {attn && <InboxIcon aria-hidden className="size-3.5" />}
      {children}
      {count !== undefined && (
        <span className="meta-size font-normal num">{count}</span>
      )}
    </h2>
  )
}

const kindIcon: Record<PhoneCardKind, LucideIcon> = {
  Approval: ShieldIcon,
  Question: CircleHelpIcon,
  "Check failed": CircleXIcon,
  Failed: CircleXIcon,
  Cut: RotateCcwIcon,
  Limit: ClockIcon,
  Waits: ClockIcon,
}

/** The mark and the label of the repository of a thread. */
function RepoLabel({ thread }: { thread: ListThread }) {
  const { place } = thread.summary
  const label = repositoryLabel(place)
  if (label === null) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <RepoMark
        label={label}
        repository={place.repository}
        machine={thread.source}
        className="size-3.5"
      />
      <span className="truncate">{label}</span>
    </span>
  )
}

/**
 * A card of "Needs you": the kind, the repository and the age, the title
 * (or the question), and the actions in place. Retry and the choice of a
 * one-question card send their command from here, as the rows of the desktop
 * do. Each other action opens the thread, where the card of an approval is.
 */
function NeedCard({
  thread,
  owner,
  now,
}: {
  thread: ListThread
  owner: OwnerLabel
  now: number
}) {
  const navigate = useNavigate()
  const { summary } = thread
  const open = () =>
    void navigate({
      to: "/threads/$threadId",
      params: { threadId: summary.id },
    })
  const kind = phoneCardKind(owner)
  const Icon = kindIcon[kind]
  const commands = useRowCommands(
    thread,
    { ...owner, actions: phoneCardActions(owner) },
    open,
    Number.POSITIVE_INFINITY,
  )
  const text = owner.case === "question" ? owner.text : titleOf(summary)
  return (
    <article
      data-slot="phone-card"
      data-thread={summary.id}
      data-kind={kind}
      className="flex shrink-0 flex-col gap-1 rounded-lg border bg-card px-3 py-2.5 not-first-of-type:mt-1.5"
    >
      <div className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="flex shrink-0 items-center gap-1.25 font-semibold text-attn">
          <Icon aria-hidden className="size-3.5" />
          {kind}
        </span>
        <RepoLabel thread={thread} />
        <span className="ml-auto shrink-0 meta-size num">
          {shortAge(now - (summary.stateSince ?? summary.lastAt ?? now))}
        </span>
      </div>
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        data-slot="phone-card-title"
        className="line-clamp-2 text-base/5 font-medium outline-none focus-visible:underline"
      >
        <AutomationMark thread={thread} phone />
        {text}
      </Link>
      {/* A button takes taps in 44px. Buttons that can wrap take half of
          the 6px between two lines each: 38px. */}
      <div className="mt-1.5 flex flex-col items-start gap-1.5 [&_[data-slot=owner-actions]]:flex-wrap [&_[data-slot=owner-actions]>button]:relative [&_[data-slot=owner-actions]>button]:h-8 [&_[data-slot=owner-actions]>button]:px-3 [&_[data-slot=owner-actions]>button]:text-sm [&_[data-slot=owner-actions]>button]:pointer-coarse:after:absolute [&_[data-slot=owner-actions]>button]:pointer-coarse:after:inset-x-0 [&_[data-slot=owner-actions]>button]:pointer-coarse:after:-inset-y-1 [&_[data-slot=owner-actions][data-lines=one]>button]:pointer-coarse:after:-inset-y-1.75">
        <OwnerButtons commands={commands} />
      </div>
    </article>
  )
}

const chipText: Record<string, string> = {
  merged: "text-muted-foreground",
  failed: "text-fail",
  running: "text-live",
  ready: "text-pass",
  open: "text-soft-foreground",
}

/** "#421 Ready to merge", or "5 PRs · 2 merged · 1 failing". */
function PullRequestsText({ line }: { line: WorkLine | undefined }) {
  if (line?.kind === "pull-request") {
    return (
      <span className="min-w-0 truncate">
        <b className="font-semibold text-soft-foreground num">
          #{line.chip.number}
        </b>{" "}
        <span className={chipText[line.chip.state]}>{line.chip.text}</span>
      </span>
    )
  }
  if (line?.kind === "pull-requests") {
    return <span className="min-w-0 truncate num">{line.text}</span>
  }
  return null
}

const ownerFill: Record<OwnerLabel["who"], string> = {
  you: "bg-attn-soft text-attn",
  agent: "bg-live/11 text-live",
  ci: "bg-muted text-soft-foreground",
  ready: "bg-pass-soft text-pass",
  none: "bg-muted text-muted-foreground",
}

/**
 * The line under the title of a row: the owner label and the pull
 * requests, when the thread has a pull request or the agent owns it.
 */
function WorkOwnerLine({
  thread,
  snapshot,
  now,
}: {
  thread: ListThread
  snapshot: ThreadListSnapshot
  now: number
}) {
  const { owner } = bandIn(snapshot, thread, now)
  const prs = workLinesOf(thread.summary).find(
    (line) => line.kind === "pull-request" || line.kind === "pull-requests",
  )
  const labeled = prs !== undefined || owner.who === "agent"
  // The task chip sits beside the owner label, as in the other thread lists
  // (thread screens issue 13). An idle thread with live tasks shows the
  // chip alone.
  const tasks = taskMark(thread.summary.tasks) !== null
  if (!labeled && !tasks) return null
  return (
    <span
      data-slot="phone-row-work"
      className="mt-1 flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
    >
      {labeled && <OwnerChip who={owner.who} label={owner.label} />}
      <TaskMark tasks={thread.summary.tasks} phone />
      <PullRequestsText line={prs} />
    </span>
  )
}

/** The owner label of a row: who acts next. */
function OwnerChip({ who, label }: { who: OwnerLabel["who"]; label: string }) {
  return (
    <span
      data-slot="owner-label"
      data-who={who}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm pr-1.75 pl-1.5 text-xs font-semibold whitespace-nowrap",
        ownerFill[who],
      )}
    >
      {(who === "agent" || who === "ci") && (
        <span
          aria-hidden
          className="size-2.75 shrink-0 animate-spin-slow status-ring motion-reduce:animate-none"
        />
      )}
      {label}
    </span>
  )
}

/**
 * A row of "Working" and "Recent": the place, the repository and the
 * state, then the title, then the owner line.
 */
function PhoneRow({
  thread,
  snapshot,
  now,
  soft,
}: {
  thread: ListThread
  snapshot: ThreadListSnapshot
  now: number
  soft: boolean
}) {
  const { summary } = thread
  return (
    <div
      data-slot="phone-row"
      data-thread={summary.id}
      className="relative shrink-0 border-b select-none [-webkit-touch-callout:none] last:border-b-0"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        draggable={false}
        className="flex flex-col gap-0.5 py-2.5 outline-none focus-visible:bg-muted active:bg-muted"
      >
        <span className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <PlaceLabel thread={thread} />
          <RepoLabel thread={thread} />
          <RowStatus
            thread={thread}
            openCard={snapshot.openCards.get(summary.id) ?? null}
          />
        </span>
        <span
          className={cn(
            "truncate text-base/5.5",
            isQuiet(summary)
              ? "text-muted-foreground"
              : soft
                ? "text-soft-foreground"
                : "text-foreground",
          )}
        >
          <AutomationMark thread={thread} phone />
          {titleOf(summary)}
        </span>
        <WorkOwnerLine thread={thread} snapshot={snapshot} now={now} />
      </Link>
      {/* A long press opens the menu. The button shows for the keys only. */}
      <div className="pointer-events-none absolute top-1.5 right-0 rounded-md opacity-0 has-focus-visible:opacity-100">
        <RowMenu thread={thread} pins={false} />
      </div>
    </div>
  )
}

/** A round button of the header row. */
// 32px, with taps in 44px. The two buttons share the 8px between them.
const roundButton =
  "relative inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:-inset-y-1.5 [&_svg]:size-4"

/**
 * The header row: "Threads", search and more. A line under it shows once
 * the list scrolls under it.
 */
function HomeHeader({ scrolled = false }: { scrolled?: boolean }) {
  const { openSearch } = React.use(PhoneHomeContext)
  const openMenu = React.use(SidebarSheetContext)
  return (
    <header
      data-slot="phone-home-header"
      data-scrolled={scrolled || undefined}
      className={cn(
        "flex h-13 shrink-0 items-center gap-2 border-b pr-3 pl-4",
        scrolled ? "border-border" : "border-transparent",
      )}
    >
      <h1 className="mr-auto text-2xl font-semibold tracking-tight">Threads</h1>
      <button
        type="button"
        aria-label="Search threads"
        data-slot="phone-search"
        className={cn(
          roundButton,
          "pointer-coarse:after:-right-1 pointer-coarse:after:-left-2",
        )}
        onClick={openSearch}
      >
        <SearchIcon aria-hidden />
      </button>
      <button
        type="button"
        aria-label="More"
        aria-haspopup="dialog"
        data-slot="phone-home-more"
        className={cn(
          roundButton,
          "pointer-coarse:after:-right-2 pointer-coarse:after:-left-1",
        )}
        disabled={openMenu === null}
        onClick={() => openMenu?.()}
      >
        <EllipsisIcon aria-hidden />
      </button>
    </header>
  )
}

/**
 * The bottom bar: "Settings" with a live mark while a thread runs, the
 * quota beside it, and the compose button (settings dialog spec 5.2).
 * "Settings" opens the section list, and the quota opens Usage. The count
 * of the agents that run waits on the gap of the agent of a thread (spec
 * 5.14), so it does not show.
 */
function BottomBar({ live }: { live: boolean }) {
  const settings = useSettings()
  return (
    <nav
      data-slot="phone-bottom"
      aria-label="Settings and new thread"
      className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 border-t bg-background/95 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] backdrop-blur-lg"
    >
      <div className="inline-flex h-10 items-center rounded-full bg-muted">
        <button
          type="button"
          data-slot="phone-settings"
          onClick={() => settings.go({ kind: "list" })}
          className="relative inline-flex h-10 items-center gap-2 rounded-full px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-0.5"
        >
          <Settings2Icon aria-hidden className="size-4 text-muted-foreground" />
          Settings
          {live && (
            <span
              data-slot="phone-live"
              aria-label="A thread runs"
              className="size-1.5 rounded-full bg-live-dot"
            />
          )}
        </button>
        <PhoneQuota />
      </div>
      <Link
        to="/threads/new"
        aria-label="New thread"
        data-slot="phone-compose"
        className="ml-auto inline-flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <SquarePenIcon aria-hidden className="size-5" />
      </Link>
    </nav>
  )
}

/** The quota in the bottom bar: a tap opens Usage. Nothing with no sample. */
function PhoneQuota() {
  const settings = useSettings()
  const quota = useQuota()
  if (quota === null) return null
  return (
    <button
      type="button"
      data-slot="phone-quota"
      aria-label={`Usage: ${quota.label}`}
      onClick={() => settings.open("usage")}
      className="-ml-1 inline-flex h-10 items-center rounded-full pr-3.5 pl-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <QuotaMeta quota={quota} />
    </button>
  )
}

/** The way to the Automations page, on top of the list (automations 5.15). */
function AutomationsRow() {
  const { id, to, label, icon: Icon } = screens.automations
  return (
    <Link
      to={to}
      data-slot="phone-automations"
      data-command={id}
      className="mt-1 mb-1.5 flex h-12 shrink-0 items-center gap-2.5 rounded-xl border bg-card px-3 text-base font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-muted"
    >
      <Icon aria-hidden className="size-4.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRightIcon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
    </Link>
  )
}

/** A card and rows in the shape of the list, while it loads. */
function ListSkeleton() {
  return (
    <div data-slot="phone-home-skeleton" aria-hidden className="flex flex-col">
      <div className="mt-0.5 flex h-7 items-center">
        <Skeleton className="h-3 w-20" />
      </div>
      <div className="flex flex-col gap-2 rounded-lg border bg-card px-3 py-2.5">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-4 w-64" />
        <div className="mt-1.5 flex gap-1.5">
          <Skeleton shape="chip" className="h-8 w-20" />
          <Skeleton shape="chip" className="h-8 w-16" />
        </div>
      </div>
      {[0, 1, 2].map((n) => (
        <div
          key={n}
          className="flex flex-col gap-1.5 border-b py-2.5 nth-3:mt-3"
        >
          <div className="flex h-4.5 items-center gap-1.5">
            <Skeleton className="size-3.5" />
            <Skeleton className="h-3 w-8" />
            <Skeleton className="h-3 w-24" />
            <Skeleton className="ml-auto h-3 w-8" />
          </div>
          <Skeleton className={cn("h-4", n % 2 === 0 ? "w-60" : "w-48")} />
        </div>
      ))}
    </div>
  )
}

/** The home list while the route loads, in the same shape. */
export function PhoneHomeSkeleton() {
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <HomeHeader />
      <div className="min-h-0 flex-1 overflow-hidden px-4">
        <AutomationsRow />
        <ListSkeleton />
      </div>
      <BottomBar live={false} />
    </div>
  )
}

/** The home list with no row: no threads, or a machine that is away. */
function EmptyHome({ view }: { view: RunnerView }) {
  const machine = useOwnMachine()
  const drafts = useHasUnsentThreads()
  if (isAway(view, HOME)) {
    return (
      <div
        data-slot="phone-home-away"
        role="status"
        className="flex flex-col gap-1 py-6 text-center"
      >
        <p className="text-sm text-foreground">
          {machine.label} does not answer.
        </p>
        <p className="text-xs text-muted-foreground">
          The threads show again when it answers.
        </p>
      </div>
    )
  }
  // Each other state has its words in the banner above.
  if (view.state !== "ok" && view.state !== "restarting") return null
  // The drafts are in the list, so it is not empty.
  if (drafts) return null
  return (
    <p className="py-6 text-center text-sm text-muted-foreground">
      No threads yet.
    </p>
  )
}

/** The most rows of "Settled" before "Show more". */
const SETTLED_MAX = 10
/** What "Show more" adds. */
const SETTLED_STEP = 25

const sectionNames: Record<ThreadSection, string | null> = {
  active: null,
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
}

/** The rows of one section. The active threads have no name over them. */
function PhoneSection({
  section,
  threads,
  count,
  snapshot,
  now,
  onMore,
}: {
  section: ThreadSection
  /** The threads that show: `count` can be larger. */
  threads: readonly ListThread[]
  count: number
  snapshot: ThreadListSnapshot
  now: number
  onMore: () => void
}) {
  if (threads.length === 0) return null
  const name = sectionNames[section]
  return (
    <section
      data-slot={`phone-${section}`}
      className="mt-3 flex flex-col first-of-type:mt-0.5"
    >
      {name !== null && <GroupLabel count={count}>{name}</GroupLabel>}
      {threads.map((thread) => (
        <PhoneRow
          key={thread.summary.id}
          thread={thread}
          snapshot={snapshot}
          now={now}
          soft={section === "snoozed" || section === "settled"}
        />
      ))}
      {count > threads.length && (
        <button
          type="button"
          data-command="more-settled"
          onClick={onMore}
          className="h-11 shrink-0 text-left text-sm text-muted-foreground outline-none focus-visible:bg-muted active:bg-muted"
        >
          Show more
        </button>
      )}
    </section>
  )
}

/** The phone home list. */
export function PhoneHome() {
  const snapshot = useThreadListSnapshot()
  const now = useClock()
  const runner = useRunnerView()
  const views = useRunnerViews()
  // With one machine, an empty list says in its place that it is away. With
  // more, the lines above name each one.
  const alone = useOtherMachines().length === 0
  const settled = [...views.values()].every(({ state }) => state === "ok")
  const [settledMax, setSettledMax] = React.useState(SETTLED_MAX)
  const groups = phoneGroupsOf(snapshot.threads, snapshot.needsYou, now)
  const shown = {
    ...groups,
    settled: groups.settled.slice(0, settledMax),
  }
  const scroller = React.useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = React.useState(false)
  const ids = Object.values(shown)
    .flat()
    .map((thread) => thread.summary.id)
  // The cards in view get their tail stream first (desktop shell 5.10).
  useReportInView(scroller, ids)
  const empty = ids.length === 0
  return (
    <div
      data-slot="phone-home"
      className="relative flex h-full min-h-0 flex-col"
    >
      <HomeHeader scrolled={scrolled} />
      {!(alone && empty && isAway(runner, HOME)) && <RunnerBanner />}
      <div
        ref={scroller}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
        data-slot="phone-home-list"
        className="flex min-h-0 flex-1 [scrollbar-width:none] flex-col overflow-y-auto px-4 pb-24"
      >
        <AutomationsRow />
        <UsageLine />
        <WaitingThreads phone />
        <LostCommands phone />
        <UnsentRows phone />
        {!snapshot.loaded ? (
          <ListSkeleton />
        ) : empty ? (
          (alone || settled) && <EmptyHome view={runner} />
        ) : (
          <>
            {groups.needsYou.length > 0 && (
              <section
                data-slot="phone-needs-you"
                className="mt-3 flex flex-col first-of-type:mt-0.5"
              >
                <GroupLabel count={groups.needsYou.length} attn>
                  Needs you
                </GroupLabel>
                {groups.needsYou.map((thread) => (
                  <NeedCard
                    key={thread.summary.id}
                    thread={thread}
                    owner={bandIn(snapshot, thread, now).owner}
                    now={now}
                  />
                ))}
              </section>
            )}
            {(["active", "working", "snoozed", "settled"] as const).map(
              (section) => (
                <PhoneSection
                  key={section}
                  section={section}
                  threads={shown[section]}
                  count={groups[section].length}
                  snapshot={snapshot}
                  now={now}
                  onMore={() => setSettledMax((max) => max + SETTLED_STEP)}
                />
              ),
            )}
          </>
        )}
      </div>
      <BottomBar
        live={snapshot.threads.some(
          (thread) => thread.summary.state === "running",
        )}
      />
    </div>
  )
}
