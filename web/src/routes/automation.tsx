// The detail view of one automation (automations spec 5.15), with the stable
// id `automation`: what it is set to do on the left, and what each run did
// on the right. A run that waits on the owner comes first, with the one
// filled button of the page. The phone has a layout of its own.
//
// The reads and the acts are in `components/automations/use-automation-detail`.
import { providerLabelOf } from "@jrnxf/tiller/chat/client"
import {
  AUTOMATION_RESTORE_MS,
  zoneWords,
  type Automation,
  type AutomationRun,
} from "@jrnxf/tiller/chat/protocol"
import { Link } from "@tanstack/react-router"
import {
  ArrowRightIcon,
  ChevronRightIcon,
  EllipsisIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Settings2Icon,
  ShieldQuestionIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import {
  atStart,
  headLine,
  historyRow,
  inSentence,
  openRun,
  pastTime,
  runTimesOf,
  timesOf,
  waitingRun,
  type HistoryRow,
} from "@/api/automation-view"
import { copyWords } from "@/api/automations"
import {
  ageWords,
  dateOf,
  isEvent,
  nextTimes,
  ownZone,
  zoneOf,
} from "@/api/receipt-view"
import {
  DetailHistory,
  type DetailHistoryProps,
} from "@/components/automations/detail-history"
import {
  ActButton,
  type DetailButton,
} from "@/components/automations/detail-parts"
import {
  AskWords,
  CardTitle,
  DetailCard,
  NextTimes,
  Note,
  Prompt,
  Sentence,
  SettingsList,
  type DetailFacts,
  type NoteProps,
} from "@/components/automations/detail-settings"
import { GitHubRead } from "@/components/automations/github-state"
import {
  useAutomationDetail,
  type AutomationDetail,
} from "@/components/automations/use-automation-detail"
import {
  useHeldAutomations,
  WaitingChanges,
} from "@/components/automations/waiting-changes"
import { PageHeader } from "@/components/page"
import {
  PhoneHeader,
  PhoneHeaderSkeleton,
  PhoneSheet,
} from "@/components/thread/thread-phone"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useIsPhone } from "@/hooks/use-media-query"
import { useNearClock } from "@/lib/clock"
import { cn } from "@/lib/utils"

export function AutomationScreen({ id }: { id: string }) {
  const found = useAutomationDetail(id)
  const phone = useIsPhone()
  // The view fades in over its skeleton. With the data at hand, it does not.
  const [skeleton] = React.useState(found.state === "loading")
  return (
    <div
      data-screen="automation"
      data-automation={id}
      data-state={found.state}
      aria-busy={found.state === "loading" || undefined}
      className="flex h-full min-h-0 flex-col"
    >
      {found.state === "loading" ? (
        <DetailSkeleton phone={phone} />
      ) : found.state === "ready" ? (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            skeleton && "animate-in duration-150 fade-in-0",
          )}
        >
          <Detail detail={found.detail} phone={phone} />
        </div>
      ) : (
        <NoDetail state={found.state} phone={phone} />
      )}
    </div>
  )
}

const NO_DETAIL = {
  missing:
    "No automation has this id, or it was deleted more than 30 days ago.",
  error: "The machine does not answer. This page tries again.",
}

function NoDetail({
  state,
  phone,
}: {
  state: keyof typeof NO_DETAIL
  phone: boolean
}) {
  return (
    <>
      {phone ? (
        <PhoneHeader title="Automation" />
      ) : (
        <PageHeader title="Automation" />
      )}
      <div className="flex flex-col items-start gap-3 px-4 py-4 md:px-6">
        <p
          role={state === "error" ? "alert" : undefined}
          className="max-w-prose text-ui leading-5 text-pretty text-muted-foreground"
        >
          {NO_DETAIL[state]}
        </p>
        {state === "missing" && (
          <Button
            variant="outline"
            size={phone ? "touch" : "sm"}
            nativeButton={false}
            data-command="open-automations"
            render={<Link to="/automations" />}
          >
            See the automations
          </Button>
        )}
      </div>
    </>
  )
}

// --- The view -----------------------------------------------------------------

type Commands = {
  /** Makes the button of an act. */
  button: (what: Pressed) => DetailButton
  /** "Run now", or "Send now" for a reminder. */
  runLabel: string
  editId: string
}

type Pressed = "run" | "pause" | "resume" | "delete" | "restore"

const COMMANDS: Record<Pressed, string> = {
  run: "run-automation",
  pause: "pause-automation",
  resume: "resume-automation",
  delete: "delete-automation",
  restore: "restore-automation",
}

/** The act whose button takes the focus of one that the act removed. */
const NEXT_FOCUS: Partial<Record<Pressed, Pressed>> = {
  pause: "resume",
  resume: "pause",
  delete: "restore",
  restore: "run",
}

type LayoutProps = {
  detail: AutomationDetail
  facts: DetailFacts
  commands: Commands
  /** The run that waits on the owner. */
  wait: AutomationRun | null
  note: NoteProps
  history: DetailHistoryProps
  /** What the owner must read about an act, or about the machine. */
  /** `rest`: words with an age, which a screen reader does not hear move. */
  line: { text: string; rest?: string; failed: boolean } | null
}

function Detail({
  detail,
  phone,
}: {
  detail: AutomationDetail
  phone: boolean
}) {
  const { automation, away, keeps, history, starting, busy, act } = detail
  const held = useHeldAutomations().has(automation.id)
  const now = useNearClock([
    ...timesOf(automation),
    ...(history.runs ?? []).flatMap(runTimesOf),
  ])
  const [openedAt] = React.useState(() => Date.now())
  const [focus, setFocus] = React.useState<Pressed | null>(null)
  const onFocused = React.useCallback(() => setFocus(null), [])

  const reminder = automation.kind === "reminder"
  const deleted = automation.deletedAt !== null
  const wait = deleted ? null : waitingRun(automation)
  const works =
    openRun(automation) !== null ||
    history.runs?.some(({ outcome }) => outcome === null) === true
  const noAnswer = `${atStart(detail.runner)} does not answer`
  /** Why an act cannot go, and cannot wait. */
  const noAct = (run: boolean) =>
    away && (run || !keeps)
      ? noAnswer
      : held && !run
        ? "Another change waits for the machine"
        : false
  const button = (what: Pressed): DetailButton => ({
    command: COMMANDS[what],
    off:
      noAct(what === "run") ||
      (what !== "run"
        ? false
        : starting
          ? "It starts now"
          : history.runs === null && history.error === null
            ? "The history is on its way"
            : wait !== null
              ? "No new run starts while one waits on you"
              : works
                ? "A run works now"
                : false),
    busy: busy === what,
    takesFocus: focus === what,
    onFocused,
    onPress: () =>
      void act(what).then((done) => {
        if (done) setFocus(NEXT_FOCUS[what] ?? null)
      }),
  })

  const zone = zoneOf(automation)
  const names = {
    kind: automation.kind,
    timeZone: zone,
    runner: detail.runner,
    provider:
      automation.provider === null
        ? "the agent"
        : providerLabelOf(automation.provider),
  }
  const rows = history.runs?.map((run) => historyRow(run, names, now)) ?? null
  const facts: DetailFacts = {
    automation,
    now,
    runner: detail.runner,
    threadTitle: detail.threadTitle,
    settings: detail.settings,
    history:
      history.runs === null
        ? null
        : { runs: history.runs, whole: !history.more },
  }
  const layout: LayoutProps = {
    detail,
    facts,
    wait,
    commands: {
      button,
      runLabel: reminder ? "Send now" : "Run now",
      editId: automation.id,
    },
    note: {
      automation,
      now,
      off: noAct(false),
      onClear: async () => {
        await act("clear-note")
      },
      phone,
    },
    history: {
      title: reminder ? "Alerts" : "Runs",
      rows: starting && rows !== null ? [startingRow(reminder), ...rows] : rows,
      empty: emptyWords(automation),
      zone: zone === ownZone() ? null : zoneWords(zone),
      ...(isEvent(automation) && {
        status: <GitHubRead automation={automation} runner={detail.runner} />,
      }),
      // The rows of an event stay after a change to a time.
      events:
        isEvent(automation) ||
        history.runs?.some(({ events }) => typeof events === "number") === true,
      more: history.more,
      loadingMore: history.loadingMore,
      error: history.error,
      onMore: history.loadMore,
      isNew: ({ id }) =>
        id === STARTING ||
        (id !== detail.arrived &&
          history.runs?.some((run) => run.id === id && run.dueAt > openedAt) ===
            true),
      phone,
    },
    line:
      detail.problem !== null
        ? { text: detail.problem, failed: true }
        : away
          ? keeps
            ? {
                text: `${noAnswer}.`,
                rest: `${copyWords(detail.inStepAt, now)} A change waits for it.`,
                failed: false,
              }
            : {
                text: `${noAnswer}, so these buttons do not work. This page shows the last state that it gave.`,
                failed: false,
              }
          : detail.late
            ? {
                text: reminder
                  ? "The alert did not go out yet. It goes out when the machine can send it, and then shows in the history."
                  : "The run did not start yet. It starts when the machine can start it, and then shows in the history.",
                failed: false,
              }
            : null,
  }
  return phone ? <PhoneLayout {...layout} /> : <WideLayout {...layout} />
}

const STARTING = "starting"

/** The row of a press of "Run now", until the history has the real one. */
const startingRow = (reminder: boolean): HistoryRow => ({
  id: STARTING,
  state: "Starting",
  tone: "plain",
  catchUp: false,
  events: null,
  passed: false,
  times: null,
  detail: reminder ? "The alert is on its way." : "The run is on its way.",
  todo: null,
  when: "Now",
  took: null,
  facts: [reminder ? "Sent by you" : "Run now by you"],
  late: null,
  thread: null,
})

function emptyWords(automation: Automation): string {
  const [none, starts] =
    automation.kind === "reminder"
      ? ["No alert yet.", "comes"]
      : ["No runs yet.", "starts"]
  if (automation.deletedAt !== null) return none
  if (automation.state === "paused") {
    return `${none} None ${starts} while it is paused.`
  }
  return isEvent(automation)
    ? `${none} The first one ${starts} with the next event.`
    : none
}

/** "Active · Next in 1h" */
function StateLine({ facts }: { facts: DetailFacts }) {
  const { state, attention, more } = headLine(facts.automation, facts.now)
  return (
    <>
      <span
        className={cn(
          "font-medium text-foreground",
          attention && "font-semibold text-attn",
        )}
      >
        {state}
      </span>
      {more.map((part) => (
        <React.Fragment key={part}> · {part}</React.Fragment>
      ))}
    </>
  )
}

/** What the owner must read, and the changes that wait for the machine. */
function Lines({ layout: { line, detail } }: { layout: LayoutProps }) {
  return (
    <>
      <Line line={line} />
      {detail.keeps && (
        <WaitingChanges
          automation={detail.automation.id}
          machine={{ key: detail.machine, name: detail.runner }}
          away={detail.away}
        />
      )}
    </>
  )
}

function Line({ line }: Pick<LayoutProps, "line">) {
  return line === null ? null : (
    <p
      className={cn(
        "text-ui leading-5 text-pretty",
        line.failed ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span role={line.failed ? "alert" : "status"}>{line.text}</span>{" "}
      {line.rest}
    </p>
  )
}

/** The icon of an act, or a spinner while it runs. */
function ActIcon({
  icon: Icon,
  busy,
}: {
  icon: typeof PlayIcon
  busy: boolean
}) {
  return busy ? <Spinner /> : <Icon aria-hidden />
}

function RunButton({
  layout: { commands, detail, wait },
  phone,
}: {
  layout: LayoutProps
  phone?: boolean
}) {
  // While it waits, the ask has the one filled button. While paused, Resume.
  const leads = wait === null && detail.automation.state !== "paused"
  return (
    <ActButton
      act={commands.button("run")}
      phone={phone}
      variant={leads ? "default" : "outline"}
    >
      <ActIcon icon={PlayIcon} busy={detail.starting} />
      {commands.runLabel}
    </ActButton>
  )
}

/** Pause or Resume. An ended one has neither. */
function PauseButton({
  layout: { commands, detail, wait },
  phone,
}: {
  layout: LayoutProps
  phone?: boolean
}) {
  const { state } = detail.automation
  if (state === "ended") return null
  return state === "paused" ? (
    <ActButton
      act={commands.button("resume")}
      phone={phone}
      variant={wait === null ? "default" : "outline"}
    >
      <PlayIcon aria-hidden />
      Resume
    </ActButton>
  ) : (
    <ActButton act={commands.button("pause")} phone={phone} variant="outline">
      <PauseIcon aria-hidden />
      Pause
    </ActButton>
  )
}

function MoreMenu({
  layout: { commands },
  phone = false,
}: {
  layout: LayoutProps
  phone?: boolean
}) {
  const remove = commands.button("delete")
  const item = phone ? "min-h-11" : undefined
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={phone ? "ghost" : "outline"}
            size={phone ? "icon-lg" : "icon-sm"}
            aria-label="More"
            data-command="automation-menu"
            className={cn(phone && "-mr-1 size-11")}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {phone && (
          <DropdownMenuItem
            className={item}
            data-command="edit-automation"
            render={
              <Link
                to="/automations/$id/edit"
                params={{ id: commands.editId }}
              />
            }
          >
            <PencilIcon aria-hidden />
            Edit
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          className={item}
          data-command={remove.command}
          disabled={remove.off !== false}
          onClick={remove.onPress}
        >
          <Trash2Icon aria-hidden />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The question of a run that waits, and the way to it. */
function Ask({
  layout: { facts, wait },
  phone = false,
}: {
  layout: LayoutProps
  phone?: boolean
}) {
  if (wait === null) return null
  const { automation, now } = facts
  const zone = zoneOf(automation)
  const age = ageWords(now - (wait.waitsSince ?? now))
  const which =
    wait.by === "owner"
      ? "in the run that you started"
      : typeof wait.eventWords === "string"
        ? `in the run for ${wait.eventWords}`
        : `in the run of ${inSentence(pastTime(wait.dueAt, now, zone))}`
  const next = nextTimes(automation.next, zone, now)
  const open =
    wait.thread === null ? null : (
      <Button
        size={phone ? "touch" : "sm"}
        nativeButton={false}
        data-command="answer-automation"
        render={
          <Link to="/threads/$threadId" params={{ threadId: wait.thread }} />
        }
        className={cn(phone && "mt-1 h-11 w-full")}
      >
        Open the thread
        <ArrowRightIcon aria-hidden />
      </Button>
    )
  return (
    <section
      data-panel="automation-ask"
      aria-label="Waits on you"
      className={cn(
        "rounded-xl border border-attn/35 bg-attn-soft/60",
        phone
          ? "flex flex-col gap-1.5 p-3"
          : "flex items-center gap-3 px-3.5 py-3",
      )}
    >
      {!phone && (
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-attn-soft text-attn">
          <ShieldQuestionIcon aria-hidden className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-5 font-semibold wrap-break-word text-attn [&_code]:bg-transparent [&_code]:px-0 [&_code]:font-semibold">
          {phone && (
            <ShieldQuestionIcon
              aria-hidden
              className="mr-1.5 inline size-3.5 align-[-2px]"
            />
          )}
          <AskWords run={wait} />
        </p>
        <p className="mt-0.5 text-ui leading-5 text-pretty">
          Asked {age} ago, {which}. No new run starts while it waits
          {next !== null && <>, so {inSentence(next.time)} is skipped too</>}
          {isEvent(automation) && ", and new events wait for the next one"}.
        </p>
      </div>
      {open}
    </section>
  )
}

/** The line in the place of the settings of a deleted one, with Undo. */
function Deleted({
  layout: { facts, commands },
  phone = false,
}: {
  layout: LayoutProps
  phone?: boolean
}) {
  const { automation, now } = facts
  const at = automation.deletedAt ?? now
  const zone = ownZone()
  return (
    <div
      data-panel="automation-deleted"
      className={cn(
        "flex gap-3 rounded-xl border border-dashed border-border-strong p-3",
        phone ? "flex-col" : "items-center pl-3.5",
      )}
    >
      <p className="min-w-0 flex-1 text-ui leading-5 text-pretty wrap-break-word text-muted-foreground">
        <b className="font-medium text-foreground">{automation.name}</b> was
        deleted {inSentence(pastTime(at, now, zone))}. Undo works until{" "}
        {dateOf(at + AUTOMATION_RESTORE_MS, now, zone, false)}.
      </p>
      <ActButton act={commands.button("restore")} phone={phone}>
        Undo
      </ActButton>
    </div>
  )
}

// --- The wide layout ----------------------------------------------------------

const SCROLLER = "min-h-0 flex-1 overflow-y-auto"
const COLUMNS =
  "grid grid-cols-1 items-start gap-5 @2xl/detail:grid-cols-[288px_minmax(0,1fr)] @4xl/detail:grid-cols-[352px_minmax(0,1fr)]"

function WideLayout(layout: LayoutProps) {
  const { facts, note, history } = layout
  const { automation } = facts
  const deleted = automation.deletedAt !== null
  return (
    <>
      <PageHeader title={automation.name} sub={<StateLine facts={facts} />}>
        {!deleted && (
          <>
            <MoreMenu layout={layout} />
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              data-command="edit-automation"
              render={
                <Link
                  to="/automations/$id/edit"
                  params={{ id: automation.id }}
                />
              }
            >
              <PencilIcon aria-hidden />
              Edit
            </Button>
            {automation.state === "paused" ? (
              <>
                <RunButton layout={layout} />
                <PauseButton layout={layout} />
              </>
            ) : (
              <>
                <PauseButton layout={layout} />
                <RunButton layout={layout} />
              </>
            )}
          </>
        )}
      </PageHeader>
      <div className={cn("@container/detail", SCROLLER)}>
        <div className="flex max-w-7xl flex-col gap-4 px-6 pt-4 pb-6">
          <Lines layout={layout} />
          <Ask layout={layout} />
          {deleted ? (
            <>
              <Deleted layout={layout} />
              <DetailHistory {...history} />
            </>
          ) : (
            <div className={COLUMNS}>
              <div className="flex min-w-0 flex-col gap-3">
                <DetailCard panel="automation-settings">
                  <div className="flex flex-col gap-2.5 border-b p-3">
                    <CardTitle>Settings</CardTitle>
                    <Sentence facts={facts} />
                    <NextTimes facts={facts} />
                  </div>
                  <div className="p-3">
                    <SettingsList facts={facts} />
                  </div>
                </DetailCard>
                <DetailCard panel="automation-prompt" className="p-3">
                  <Prompt automation={automation} />
                </DetailCard>
                {automation.kind !== "reminder" && (
                  <DetailCard panel="automation-note" className="p-3">
                    <Note {...note} />
                  </DetailCard>
                )}
              </div>
              <DetailHistory {...history} />
            </div>
          )}
        </div>
      </div>
    </>
  )
}

// --- The phone ----------------------------------------------------------------

function PhoneLayout(layout: LayoutProps) {
  const { facts, note, history } = layout
  const { automation } = facts
  const [open, setOpen] = React.useState(false)
  const opener = React.useRef<HTMLButtonElement>(null)
  const deleted = automation.deletedAt !== null
  const paused = automation.state === "paused"
  return (
    <>
      <PhoneHeader
        title={automation.name}
        line={
          <span className="truncate num">
            <StateLine facts={facts} />
          </span>
        }
        action={deleted ? undefined : <MoreMenu layout={layout} phone />}
      />
      <div className={SCROLLER}>
        <div className="flex flex-col gap-3 px-4 pt-1.5 pb-3">
          <Lines layout={layout} />
          {deleted ? (
            <Deleted layout={layout} phone />
          ) : (
            <>
              <Ask layout={layout} phone />
              <div className="grid auto-cols-fr grid-flow-col gap-2.5">
                {paused ? (
                  <>
                    <RunButton layout={layout} phone />
                    <PauseButton layout={layout} phone />
                  </>
                ) : (
                  <>
                    <PauseButton layout={layout} phone />
                    <RunButton layout={layout} phone />
                  </>
                )}
              </div>
              <div className="divide-y rounded-xl border bg-card">
                <div className="flex flex-col gap-2 px-3.5 py-3">
                  <Sentence facts={facts} />
                  <NextTimes facts={facts} />
                </div>
                <button
                  ref={opener}
                  type="button"
                  aria-haspopup="dialog"
                  data-command="automation-settings"
                  onClick={() => setOpen(true)}
                  className="flex h-12 w-full items-center gap-3 px-3.5 text-left text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <Settings2Icon
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                  <span className="flex-1">
                    {automation.kind === "reminder"
                      ? "All settings and the text"
                      : "All settings and the prompt"}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                </button>
                {automation.kind !== "reminder" && (
                  <div data-panel="automation-note" className="px-3.5 py-3">
                    <Note {...note} />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
        {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- the inset of the phone has no step on the scale */}
        <div className="pb-[max(1rem,env(safe-area-inset-bottom))]">
          <DetailHistory {...history} />
        </div>
      </div>
      <PhoneSheet
        open={open}
        onOpenChange={setOpen}
        title="Settings"
        description="The settings and the prompt of the automation."
        slot="automation-settings-sheet"
        opener={opener}
      >
        <div data-panel="automation-settings">
          <SettingsList facts={facts} when />
        </div>
        <div data-panel="automation-prompt" className="border-t pt-3">
          <Prompt automation={automation} />
        </div>
      </PhoneSheet>
    </>
  )
}

// --- The skeleton -------------------------------------------------------------

const NO_ROWS: DetailHistoryProps = {
  title: "Runs",
  rows: null,
  empty: "",
  zone: null,
  more: false,
  loadingMore: false,
  error: null,
  onMore: () => {},
  isNew: () => false,
  phone: false,
}

/** The view while its first answer is on the way, in the same shape. */
function DetailSkeleton({ phone }: { phone: boolean }) {
  if (phone) {
    return (
      <>
        <PhoneHeaderSkeleton />
        <div aria-hidden className="flex flex-col gap-3 px-4 pt-1.5 pb-3">
          <div className="grid grid-cols-2 gap-2.5">
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
          <div className="divide-y rounded-xl border bg-card">
            <div className="px-3.5 py-3">
              <Bars
                widths={["w-full", "w-11/12", "w-full", "w-2/3", "w-3/4"]}
              />
            </div>
            <div className="flex h-12 items-center px-3.5">
              <Skeleton className="h-3.5 w-48" />
            </div>
            <div className="px-3.5 py-3">
              <Bars widths={["w-1/2", "w-full", "w-2/3"]} />
            </div>
          </div>
        </div>
        <DetailHistory {...NO_ROWS} phone />
      </>
    )
  }
  return (
    <>
      <PageHeader
        title={<Skeleton className="h-4 w-56 max-w-full" />}
        sub={<Skeleton render={<span />} className="inline-block h-3 w-28" />}
      >
        <Skeleton className="size-7" />
        <Skeleton className="h-7 w-16" />
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-23" />
      </PageHeader>
      <div className={cn("@container/detail", SCROLLER)}>
        <div className="max-w-7xl px-6 pt-4 pb-6">
          <div className={COLUMNS}>
            <div aria-hidden className="flex min-w-0 flex-col gap-3">
              <div className="rounded-xl border bg-card">
                <div className="border-b p-3">
                  <Bars
                    widths={[
                      "w-16",
                      "w-full",
                      "w-11/12",
                      "w-full",
                      "w-1/3",
                      "w-2/3",
                    ]}
                  />
                </div>
                <div className="p-3">
                  <Bars
                    rows
                    widths={[
                      "w-11/12",
                      "w-1/2",
                      "w-3/5",
                      "w-1/2",
                      "w-2/3",
                      "w-1/2",
                      "w-4/5",
                      "w-3/4",
                    ]}
                  />
                </div>
              </div>
              <div className="rounded-xl border bg-card p-3">
                <Bars widths={["w-14", "w-full", "w-11/12", "w-3/4"]} />
              </div>
              <div className="rounded-xl border bg-card p-3">
                <Bars widths={["w-10", "w-full", "w-1/2"]} />
              </div>
            </div>
            <DetailHistory {...NO_ROWS} />
          </div>
        </div>
      </div>
    </>
  )
}

/** Lines of text, each in the height of a line of 13px. */
function Bars({
  widths,
  rows = false,
}: {
  widths: readonly string[]
  /** The lines have the space of the settings between them. */
  rows?: boolean
}) {
  return (
    <div className={cn("flex flex-col", rows && "gap-2")}>
      {widths.map((width, index) => (
        // Fixed bars, so a place is a good key.
        <div key={index} className={cn("py-1", width)}>
          <Skeleton className="h-3" />
        </div>
      ))}
    </div>
  )
}
