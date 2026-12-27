// The receipt of a reminder or an automation in a thread (automations spec
// 5.12 and 5.15), as the approved mock "Receipt" draws it: one labelled line
// for each fact, and the acts of the owner on the right. An older receipt of
// the same automation folds to one line that leads to the newest one.
//
// The view model is `web/src/api/receipt-view.ts`. The live state comes from
// `./thread-automations`, which reads it once for the thread.
import {
  repositoryLabel,
  type AutomationReceipt,
} from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import {
  BellIcon,
  BellOffIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import {
  Acts,
  FOOT,
  NOTE,
  ReceiptButton,
  ReceiptFrame,
  ReceiptHead,
  ReminderFrame,
  ReminderHead,
  Text,
} from "./receipt-parts"
import { useThreadAutomations } from "./thread-automations"
import {
  factsOf,
  foldedWords,
  hasTimes,
  isCurrent,
  nextTimes,
  oldTimes,
  waitOf,
  whenWords,
  wordOf,
  zoneOf,
  type Fact,
  type ShownFields,
} from "@/api/receipt-view"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { LiveState, ThreadAutomations } from "./thread-automations"
import type { AutomationAct } from "@/api/automations"

// The editor brings the words of the schedules (cronstrue) and their times
// (croner), so it loads at the first Edit.
const ReceiptEditor = React.lazy(() =>
  import("./receipt-editor").then((module) => ({
    default: module.ReceiptEditor,
  })),
)
const ResumeNext = React.lazy(() =>
  import("./resume-next").then((module) => ({ default: module.ResumeNext })),
)

const MINUTE = 60_000
/** A receipt this new came while the thread was open. */
const NEW_MS = 10_000

/** The start of the minute, so a card draws again once a minute. */
const useMinute = () =>
  useClockValue((now) => Math.floor(now / MINUTE)) * MINUTE

/** Each receipt of a turn, in the place of its tool step. */
export function Receipts({
  receipts,
}: {
  receipts: readonly AutomationReceipt[]
}) {
  const automations = useThreadAutomations()
  if (automations === null || receipts.length === 0) return null
  return (
    <div data-slot="thread-receipts" className="flex flex-col gap-2">
      {receipts.map((receipt) => (
        <Receipt
          key={receipt.seq}
          receipt={receipt}
          automations={automations}
        />
      ))}
    </div>
  )
}

type Focus = "edit" | "pause" | "resume" | "restore" | "delete"

function Receipt({
  receipt,
  automations,
}: {
  receipt: AutomationReceipt
  automations: ThreadAutomations
}) {
  const id = receipt.automation
  const root = React.useRef<HTMLDivElement>(null)
  const [isNew] = React.useState(() => Date.now() - (receipt.at ?? 0) < NEW_MS)
  const [editing, setEditing] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // The button that takes the focus once it shows: an act removes its own.
  const [focus, setFocus] = React.useState<Focus | null>(null)
  const current = isCurrent(receipt, automations.newest)
  const { register } = automations
  React.useLayoutEffect(() => {
    if (!current || root.current === null) return
    return register(id, root.current)
  }, [current, id, register])

  const act = async (what: AutomationAct, next: Focus) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await automations.act(id, what)
      setEditing(false)
      setFocus(next)
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem))
    } finally {
      setBusy(false)
    }
  }

  const found = automations.live(id)
  // A folded receipt says what the newest one says.
  const latest = automations.newest.get(id) ?? receipt
  // The entry of a receipt that just came is as new as the service, so the
  // card shows at once, and not a skeleton first.
  const live: LiveState =
    isNew && found.state === "loading" ? { state: "unknown" } : found
  const deleted =
    live.state === "deleted" ||
    (live.state === "unknown" && latest.act === "deleted")
  const shown = live.state === "live" ? live.automation : latest.after
  const props: CardProps = {
    receipt,
    shown,
    asOf: "at" in live ? live.at : latest.at,
    automations,
    loading: live.state === "loading",
    busy,
    error,
    focus,
    onFocused: () => setFocus(null),
    act: (what, next) => void act(what, next),
    onEdit: () => {
      // The end of an act draws the card again.
      if (busy) return
      setError(null)
      setEditing(true)
    },
  }
  return (
    <div
      ref={root}
      tabIndex={-1}
      data-slot="thread-receipt"
      data-panel="automation-receipt"
      className={cn(
        // The card takes its phone shape by its own width, so a narrow
        // window of the desktop gets it too.
        "@container/receipt rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        isNew &&
          "animate-in duration-200 ease-out-strong fade-in-0 slide-in-from-bottom-1 motion-reduce:slide-in-from-bottom-0",
      )}
    >
      {!current ? (
        <Folded
          shown={deleted ? "deleted" : shown}
          name={shown.name}
          kind={shown.kind}
          loading={live.state === "loading"}
          onGo={() => automations.goTo(id)}
        />
      ) : deleted ? (
        <Deleted {...props} />
      ) : editing && live.state === "live" ? (
        <React.Suspense
          fallback={<EditorSkeleton automation={live.automation} />}
        >
          <ReceiptEditor
            automation={live.automation}
            automations={automations}
            onClose={() => {
              setEditing(false)
              setFocus("edit")
            }}
          />
        </React.Suspense>
      ) : shown.kind === "reminder" ? (
        <ReminderCard {...props} />
      ) : (
        <AutomationCard {...props} />
      )}
    </div>
  )
}

type CardProps = {
  receipt: AutomationReceipt
  shown: ShownFields
  /** When the shown state was true, in ms. */
  asOf: number | null
  automations: ThreadAutomations
  loading: boolean
  busy: boolean
  error: string | null
  focus: Focus | null
  onFocused: () => void
  act: (what: AutomationAct, next: Focus) => void
  onEdit: () => void
}

/** Why the buttons do not work, with the time of the shown state. */
function useProblemLine({
  asOf: at,
  automations: { problem },
}: Pick<CardProps, "asOf" | "automations">): string | null {
  const day = useClockValue((now) => new Date(now).toDateString())
  if (problem === null) return null
  if (problem === "no_hub") {
    return "This Mac has no hub, so these buttons do not work."
  }
  if (at === null) {
    return "The hub does not answer, so these buttons do not work."
  }
  const when = new Date(at).toLocaleString([], {
    ...(new Date(at).toDateString() !== day && {
      month: "short",
      day: "numeric",
    }),
    hour: "numeric",
    minute: "2-digit",
  })
  return `The hub does not answer, so these buttons do not work. The card shows the state of ${when}.`
}

/**
 * One act of the card. It keeps the focus while it is off, so a press with
 * the keyboard does not lose its place.
 */
function ActButton({
  name,
  id,
  icon: Icon,
  variant = "outline",
  card,
  onPress,
  children,
}: {
  name: Focus
  id: string
  icon?: LucideIcon
  variant?: "default" | "outline" | "ghost"
  card: CardProps
  onPress: () => void
  children: string
}) {
  const reminder = card.shown.kind === "reminder"
  const ref = React.useRef<HTMLButtonElement>(null)
  const { focus, onFocused } = card
  const takes = focus === name
  React.useLayoutEffect(() => {
    if (!takes) return
    // Only when the act removed the button that had the focus.
    if (
      document.activeElement === null ||
      document.activeElement === document.body
    ) {
      ref.current?.focus({ preventScroll: true })
    }
    onFocused()
  }, [takes, onFocused])
  return (
    <ReceiptButton
      ref={ref}
      size={reminder ? "xs" : "sm"}
      variant={variant}
      data-command={id}
      disabled={card.loading || card.automations.problem !== null}
      focusableWhenDisabled
      aria-busy={card.busy || undefined}
      onClick={onPress}
    >
      {Icon !== undefined && !reminder && (
        <Icon aria-hidden className="@max-md/receipt:hidden" />
      )}
      {children}
    </ReceiptButton>
  )
}

/** Delete, Pause and Edit. While paused, Resume leads. */
function MainActs({ card }: { card: CardProps }) {
  const { state } = card.shown
  const paused = state === "paused"
  return (
    <>
      <ActButton
        name="delete"
        id="delete-automation"
        variant="ghost"
        card={card}
        onPress={() => card.act("delete", "restore")}
      >
        Delete
      </ActButton>
      {state === "active" && (
        <ActButton
          name="pause"
          id="pause-automation"
          icon={PauseIcon}
          card={card}
          onPress={() => card.act("pause", "resume")}
        >
          Pause
        </ActButton>
      )}
      <ActButton
        name="edit"
        id="edit-automation"
        icon={PencilIcon}
        card={card}
        onPress={card.onEdit}
      >
        Edit
      </ActButton>
      {paused && <ResumeButton card={card} />}
    </>
  )
}

function ResumeButton({ card }: { card: CardProps }) {
  return (
    <ActButton
      name="resume"
      id="resume-automation"
      icon={PlayIcon}
      variant="default"
      card={card}
      onPress={() => card.act("resume", "pause")}
    >
      Resume
    </ActButton>
  )
}

const STATE_WORDS: Record<string, string> = {
  active: "Active",
  paused: "Paused",
  ended: "Ended",
}

function AutomationCard(card: CardProps) {
  const { receipt, shown, automations, loading, error } = card
  const wait = loading ? null : waitOf(shown)
  const problem = useProblemLine(card)
  const facts = factsOf(receipt, shown, {
    thread: automations.threadId,
    runner: automations.runnerName,
  })
  const here = wait !== null && wait.thread === automations.threadId
  const line = error ?? problem
  const note =
    line ??
    (wait !== null
      ? here
        ? "The question is at the end of the thread."
        : "The question is in the thread of the run."
      : shown.state === "paused"
        ? "No run starts while it is paused."
        : "You get a push when a run waits on you.")
  return (
    <ReceiptFrame loading={loading}>
      <ReceiptHead
        icon={shown.state === "paused" ? PauseIcon : CalendarClockIcon}
        name={shown.name}
        repository={shown.place?.repository}
        label={repositoryLabel(shown.place ?? undefined)}
        state={
          wait === null
            ? (STATE_WORDS[shown.state] ?? shown.state)
            : "Waits on you"
        }
        attention={wait !== null}
        muted={shown.state === "paused"}
        changed={receipt.act === "changed"}
      />
      <dl className="grid grid-cols-[minmax(3.5rem,max-content)_1fr] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-ui leading-5">
        {wait !== null && (
          <Row label="Now" className="text-attn">
            {wait.text}
            <Age since={wait.since} />
          </Row>
        )}
        <Times card={card} waits={wait !== null} />
        <Facts facts={facts} />
      </dl>
      <div className={FOOT}>
        <p
          role={error === null ? undefined : "alert"}
          className={cn(
            NOTE,
            // A phone has no room for a hint, and a problem must show.
            line === null
              ? "@max-md/receipt:hidden"
              : "@max-md/receipt:basis-full @max-md/receipt:px-1.5 @max-md/receipt:pt-1",
            error !== null && "text-destructive",
          )}
        >
          <Text>{note}</Text>
        </p>
        <Acts busy={card.busy}>
          {wait === null ? (
            <MainActs card={card} />
          ) : (
            <>
              {shown.state === "paused" && <ResumeButton card={card} />}
              {shown.state === "active" && (
                <ActButton
                  name="pause"
                  id="pause-automation"
                  card={card}
                  onPress={() => card.act("pause", "resume")}
                >
                  Pause
                </ActButton>
              )}
              <Answer
                thread={here ? null : wait.thread}
                toEnd={automations.toEnd}
              />
            </>
          )}
        </Acts>
      </div>
    </ReceiptFrame>
  )
}

/** Leads to the question: the end of this thread, or the thread of the run. */
function Answer({
  thread,
  toEnd,
}: {
  /** Null: the question is in this thread. */
  thread: string | null
  toEnd: () => void
}) {
  return thread === null ? (
    <ReceiptButton data-command="answer-automation" onClick={toEnd}>
      Answer
      <ChevronDownIcon aria-hidden className="@max-md/receipt:hidden" />
    </ReceiptButton>
  ) : (
    <ReceiptButton
      data-command="answer-automation"
      nativeButton={false}
      render={<Link to="/threads/$threadId" params={{ threadId: thread }} />}
    >
      Answer
    </ReceiptButton>
  )
}

function ReminderCard(card: CardProps) {
  const { receipt, shown, automations, loading, error } = card
  const paused = shown.state === "paused"
  const problem = useProblemLine(card)
  const line = error ?? problem
  const facts = factsOf(receipt, shown, {
    thread: automations.threadId,
    runner: automations.runnerName,
  })
  const where =
    shown.thread === null
      ? "A push"
      : shown.thread === automations.threadId
        ? "A line here, and a push"
        : "A line in another thread, and a push"
  return (
    <ReminderFrame loading={loading}>
      <ReminderHead
        icon={paused ? BellOffIcon : BellIcon}
        name={shown.name}
        muted={paused}
      >
        <Badge variant="secondary" size="sm">
          <Text>
            {shown.state === "active"
              ? "Reminder"
              : (STATE_WORDS[shown.state] ?? shown.state)}
          </Text>
        </Badge>
        {receipt.act === "changed" && (
          <Badge variant="outline" size="sm">
            <Text>Changed</Text>
          </Badge>
        )}
      </ReminderHead>
      <dl
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the receipt sets this size, between two steps of the scale
        className="col-span-2 grid grid-cols-[minmax(2.75rem,max-content)_1fr] gap-x-3 gap-y-0.5 text-[12.5px]/[18px]"
      >
        <Times card={card} waits={false} />
        <Facts facts={facts} />
      </dl>
      {(line !== null || !paused) && (
        <p
          role={error === null ? undefined : "alert"}
          className={cn(
            "col-span-2 text-xs text-pretty text-muted-foreground",
            error !== null && "text-destructive",
          )}
        >
          <Text>{line ?? `${where} · No model runs`}</Text>
        </p>
      )}
      <Acts
        busy={card.busy}
        className="col-start-2 row-start-1 @max-md/receipt:col-span-2 @max-md/receipt:col-start-1 @max-md/receipt:row-start-auto @max-md/receipt:pt-1"
      >
        <MainActs card={card} />
      </Acts>
    </ReminderFrame>
  )
}

/** The When line and the Next line. */
function Times({ card, waits }: { card: CardProps; waits: boolean }) {
  const { receipt, shown, automations, loading } = card
  const now = useMinute()
  const old = oldTimes(receipt, shown)
  const zone = zoneOf(shown)
  const next = nextTimes(shown.next, zone, now)
  const paused = shown.state === "paused"
  return (
    <>
      <Row label="When" part="when">
        <Text>{whenWords(shown)}</Text>
        <Was value={old.when} />
      </Row>
      {hasTimes(shown) && (
        <Row
          label="Next"
          part="next"
          className={
            next !== null
              ? "font-medium"
              : shown.kind === "reminder"
                ? "text-muted-foreground"
                : undefined
          }
        >
          {next !== null ? (
            <>
              <Text>
                <time
                  className="mr-0.5"
                  dateTime={new Date(next.at).toISOString()}
                >
                  {next.time}, {next.zone}
                </time>
              </Text>
              <Was value={old.zone} />{" "}
              <span className="font-normal whitespace-nowrap text-muted-foreground">
                <Text>
                  {waits ? "skipped if this run still waits" : next.until}
                </Text>
              </span>
              {next.later !== null && (
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground num">
                  <Text>{next.later}</Text>
                </span>
              )}
            </>
          ) : paused ? (
            <>
              <Text>None while paused</Text>
              {shown.kind !== "reminder" && !loading && (
                <span className="block text-muted-foreground">
                  <React.Suspense
                    fallback={
                      <Skeleton
                        render={<span />}
                        className="inline-block h-3 w-3/4 align-middle"
                      />
                    }
                  >
                    <ResumeNext shown={shown} now={now} />
                  </React.Suspense>
                </span>
              )}
            </>
          ) : shown.state === "ended" ? (
            <Text>None. It was set for one time.</Text>
          ) : automations.problem === null ? (
            <Text>Now</Text>
          ) : (
            <Text>Not known while the hub does not answer</Text>
          )}
        </Row>
      )}
    </>
  )
}

function Facts({ facts }: { facts: readonly Fact[] }) {
  return facts.map(({ key, label, value, was, long }) => (
    <Row key={key} label={label} part={key}>
      {long === true ? (
        <>
          <span className="line-clamp-3 whitespace-pre-line">
            <Text>{value}</Text>
          </span>
          {was !== null && (
            <s className="line-clamp-2 text-muted-foreground">
              <Text>{was}</Text>
            </s>
          )}
        </>
      ) : (
        <>
          <Text>{value}</Text>
          <Was value={was} />
        </>
      )}
    </Row>
  ))
}

function Row({
  label,
  part,
  className,
  children,
}: {
  label: string
  part?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <>
      <dt className="text-muted-foreground">
        <Text>{label}</Text>
      </dt>
      <dd
        data-part={part}
        className={cn("min-w-0 text-pretty wrap-break-word", className)}
      >
        {children}
      </dd>
    </>
  )
}

/** A value before the act, struck out. */
function Was({ value }: { value: string | null }) {
  return value === null ? null : (
    <>
      {" "}
      <s className="font-normal text-muted-foreground group-aria-busy/receipt:no-underline">
        <span className="sr-only">It was </span>
        <Text>{value}</Text>
      </s>
    </>
  )
}

/** How long the run waits: "18m". */
function Age({ since }: { since: number }) {
  const minutes = useClockValue((now) =>
    Math.max(0, Math.floor((now - since) / MINUTE)),
  )
  const age =
    minutes < 60
      ? `${Math.max(1, minutes)}m`
      : minutes < 24 * 60
        ? `${Math.floor(minutes / 60)}h`
        : `${Math.floor(minutes / (24 * 60))}d`
  return <span className="whitespace-nowrap num"> · {age}</span>
}

/** The dashed line in the place of a card. */
const STUB =
  "relative flex min-h-8.5 items-center gap-2 rounded-md border border-dashed border-border-strong py-0.75 pr-1 pl-3 text-xs @max-md/receipt:min-h-11 @max-md/receipt:py-1.5 @max-md/receipt:pr-3 @max-md/receipt:text-ui @max-md/receipt:leading-4.5"

/** An older receipt of the automation: the state of now, and the way to it. */
function Folded({
  shown,
  name,
  kind,
  loading,
  onGo,
}: {
  shown: ShownFields | "deleted"
  name: string
  kind: string
  loading: boolean
  onGo: () => void
}) {
  const Icon = kind === "reminder" ? BellIcon : CalendarClockIcon
  return (
    <div
      data-state="folded"
      aria-busy={loading}
      className={cn("group/receipt", STUB)}
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 wrap-break-word text-muted-foreground">
        <Text>
          <b className="font-medium text-foreground group-aria-busy/receipt:text-transparent">
            {name}
          </b>{" "}
          {foldedWords(shown)}
        </Text>
      </span>
      <Button
        size="xs"
        variant="ghost"
        data-command="go-to-automation"
        // oxlint-disable-next-line shadcn/no-restyle -- on a phone the whole line is the button, so the button has no box of its own
        className="@max-md/receipt:static @max-md/receipt:h-auto @max-md/receipt:px-1 @max-md/receipt:after:absolute @max-md/receipt:after:inset-0 @max-md/receipt:hover:bg-transparent"
        onClick={onGo}
      >
        <span className="@max-md/receipt:sr-only">
          Go to the {wordOf({ kind })}
        </span>
        <ChevronDownIcon
          aria-hidden
          className="size-3 @max-md/receipt:size-3.5 @max-md/receipt:text-muted-foreground"
        />
      </Button>
    </div>
  )
}

/** The line in the place of a deleted one, with Undo. */
function Deleted(card: CardProps) {
  const { receipt, shown, automations, error } = card
  const problem = useProblemLine(card)
  const line = error ?? (problem === null ? null : problem)
  const name = <b className="font-medium text-foreground">{shown.name}</b>
  return (
    <div data-state="deleted" className={STUB}>
      <Trash2Icon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 py-0.5 wrap-break-word text-muted-foreground">
        {automations.deleted.has(receipt.automation) ? (
          <>You deleted {name}.</>
        ) : receipt.act === "deleted" ? (
          <>The agent deleted {name}.</>
        ) : (
          <>{name} is deleted.</>
        )}
        {shown.kind !== "reminder" &&
          shown.thread !== null &&
          shown.thread === automations.threadId &&
          " Its runs stay in this thread."}
        {line !== null && (
          <span
            role={error === null ? undefined : "alert"}
            className={cn("block", error !== null && "text-destructive")}
          >
            {line}
          </span>
        )}
      </span>
      <ActButton
        name="restore"
        id="restore-automation"
        card={{ ...card, shown: { ...shown, kind: "reminder" } }}
        onPress={() => card.act("restore", "edit")}
      >
        Undo
      </ActButton>
    </div>
  )
}

/** The shape of the editor while its code loads. */
function EditorSkeleton({ automation }: { automation: ShownFields }) {
  return (
    <ReceiptFrame loading={false}>
      <ReceiptHead
        icon={PencilIcon}
        name={automation.name}
        repository={automation.place?.repository}
        label={repositoryLabel(automation.place ?? undefined)}
        kind={automation.kind}
        state="Editing"
      />
      <div aria-hidden className="flex flex-col gap-3.5 border-t p-3.5">
        <Skeleton className="h-19 w-full" />
        <Skeleton className="h-38 w-full" />
        {automation.kind !== "reminder" && <Skeleton className="h-12 w-full" />}
      </div>
      <div className={FOOT}>
        <Skeleton className="ml-auto h-7 w-16 @max-md/receipt:h-11 pointer-coarse:h-11" />
        <Skeleton className="h-7 w-14 @max-md/receipt:h-11 @max-md/receipt:w-16 pointer-coarse:h-11" />
      </div>
    </ReceiptFrame>
  )
}
