// What an automation is set to do, on its detail view (automations spec
// 5.15): the rule read back as a sentence with its next times, each setting
// with its label, the prompt, and the note that a run leaves for the next.
import { modeName } from "@jrnxf/tiller/chat/client"
import {
  effortName,
  zoneWords,
  type Automation,
  type AutomationRun,
  type AutomationSettings,
} from "@jrnxf/tiller/chat/protocol"
import { CalendarClockIcon, LaptopIcon, ShieldIcon } from "lucide-react"
import * as React from "react"

import { AgentLine, ThreadLink } from "./detail-parts"
import {
  atStart,
  limitWords,
  lowerFirst,
  nextChips,
  noteSize,
  todayWords,
  waitingRun,
} from "@/api/automation-view"
import { paceWords, sleepWords } from "@/api/event-state"
import {
  ageWords,
  factValue,
  hasTimes,
  isEvent,
  triggerOf,
  whenValue,
  whenWords,
  zoneOf,
} from "@/api/receipt-view"
import { usePlaceName } from "@/app/thread-list"
import { RepoMark } from "@/components/repo-mark"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { CodeBlockCopyButton } from "@/components/ui/code-block"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const ResumeNext = React.lazy(() =>
  import("./resume-next").then((module) => ({ default: module.ResumeNext })),
)

export type DetailFacts = {
  automation: Automation
  /** The time now, in ms. */
  now: number
  /** The name of the Mac that it runs on: "This Mac". */
  runner: string
  /** The title of its thread, when the thread list of the page holds it. */
  threadTitle: string | null
  /** The limits of the owner. Undefined while they load, null for none. */
  settings: AutomationSettings | null | undefined
  /** The part of the history that the page holds. Null while it loads. */
  history: { runs: readonly AutomationRun[]; whole: boolean } | null
}

/** A box of the left column. */
export function DetailCard({
  panel,
  className,
  ...props
}: { panel: string } & React.ComponentProps<"section">) {
  return (
    <section
      data-panel={panel}
      className={cn("rounded-xl border bg-card", className)}
      {...props}
    />
  )
}

export function CardTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-ui leading-5 font-semibold">{children}</h2>
}

// --- The sentence -------------------------------------------------------------

/** What it does, in one sentence. The words of the rule come from its machine. */
export function Sentence({ facts }: { facts: DetailFacts }) {
  const placeName = usePlaceName()
  const { automation, runner, threadTitle } = facts
  const { kind, place, permissionMode: mode, result, thread } = automation
  const rule = (
    <>
      <b className="font-medium text-foreground">{whenWords(automation)}</b>,{" "}
      {hasTimes(automation) && <>{zoneWords(zoneOf(automation))}, </>}
    </>
  )
  const named =
    thread !== null && threadTitle !== null ? (
      <ThreadLink id={thread} title={threadTitle} />
    ) : null
  if (kind === "reminder") {
    return (
      <p className={SENTENCE}>
        {rule}tiller sends you an alert
        {thread !== null && <> and puts a line in {named ?? "its thread"}</>}.
        No model runs.
      </p>
    )
  }
  const repository = placeName(place)
  return (
    <p className={SENTENCE}>
      {rule}tiller runs this{" "}
      {repository === null ? (
        "with no repository"
      ) : (
        <>
          in <b className="font-medium text-foreground">{repository}</b>
        </>
      )}{" "}
      on {runner}
      {mode !== null &&
        (mode === ""
          ? ", in the default mode of the agent"
          : `, in ${lowerFirst(modeName(mode))} mode`)}
      . Each run{" "}
      {result === "new_thread" ? (
        "starts a new thread"
      ) : result === "fresh_session" ? (
        <>starts a fresh session in {named ?? "one thread"}</>
      ) : (
        <>continues {named ?? "one thread"}</>
      )}
      .
    </p>
  )
}

const SENTENCE =
  "text-ui leading-5 text-pretty wrap-break-word text-muted-foreground"

/** The next three times of a rule that repeats, or why there is none. */
export function NextTimes({
  facts: { automation, now },
}: {
  facts: DetailFacts
}) {
  const { state } = automation
  // The settings and the line above the history say how an event comes.
  if (!hasTimes(automation)) return null
  const trigger = triggerOf(automation)
  const once = trigger?.kind === "time" && trigger.rule.type === "once"
  const chips = nextChips(
    automation.next,
    zoneOf(automation),
    now,
    whenWords(automation),
  )
  const line =
    state === "ended" ? (
      "None. It was set for one time."
    ) : state === "paused" ? (
      <>
        None while paused.{" "}
        <React.Suspense
          fallback={
            <Skeleton
              render={<span />}
              className="inline-block h-2.5 w-40 align-middle"
            />
          }
        >
          <ResumeNext shown={automation} now={now} />
        </React.Suspense>
      </>
    ) : chips.length === 0 ? (
      "Now"
    ) : waitingRun(automation) === null ? null : (
      "Skipped while the run waits on you"
    )
  // The sentence above says the one time already.
  if (once && chips.length > 0 && line === null) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-start gap-1.5 text-xs leading-4.5 text-muted-foreground num">
        <CalendarClockIcon aria-hidden className="mt-0.75 size-3.5" />
        <span className="mr-0.5 py-px">Next</span>
        {chips.map(({ at, text }, index) => (
          <time
            key={at}
            dateTime={new Date(at).toISOString()}
            className={cn(
              "rounded-sm bg-fg7 px-1.75 py-px",
              index === 0 && "font-medium text-foreground",
            )}
          >
            {text}
          </time>
        ))}
        {chips.length === 0 && (
          <span className="min-w-0 flex-1 py-px">{line}</span>
        )}
      </div>
      {chips.length > 0 && line !== null && (
        <p className="text-xs leading-4.5 text-muted-foreground">{line}</p>
      )}
    </div>
  )
}

// --- The settings as labelled lines -------------------------------------------

export function SettingsList({
  facts,
  when = false,
}: {
  facts: DetailFacts
  /** The rule, for a list that has no sentence above it. */
  when?: boolean
}) {
  const placeName = usePlaceName()
  const { automation, runner, threadTitle } = facts
  const { kind, place, thread, result, effort } = automation
  const names = {
    thread: undefined,
    runner: () => atStart(runner),
    place: placeName,
  }
  const value = (key: string) => factValue(key, automation, names)
  const link =
    thread !== null && threadTitle !== null ? (
      <ThreadLink id={thread} title={threadTitle} />
    ) : null
  const from = value("from")
  const repository = placeName(place)
  // One thread for all runs. Its link shows, and the rule stands below it.
  const resultRule =
    result === "continue"
      ? "One thread, each run continues it"
      : "One thread, fresh session each run"
  return (
    <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-2 text-ui leading-5">
      {when && (
        <Setting
          label="When"
          sub={hasTimes(automation) ? zoneWords(zoneOf(automation)) : undefined}
        >
          {whenValue(whenWords(automation))}
        </Setting>
      )}
      {isEvent(automation) && (
        <>
          <Setting label="Checks" sub={sleepWords(runner)}>
            {paceWords(automation, runner)}
          </Setting>
          {from !== null && <Setting label="From">{from}</Setting>}
        </>
      )}
      {kind === "reminder" ? (
        <Setting
          label="Where"
          sub={
            thread !== null && link !== null
              ? "A line, and an alert"
              : undefined
          }
        >
          {thread === null
            ? "An alert"
            : (link ?? "A line in its thread, and an alert")}
        </Setting>
      ) : (
        <>
          <Setting label={repository === null ? "Place" : "Repository"}>
            {repository === null ? (
              "No repository"
            ) : (
              <span className="flex min-w-0 items-center gap-1.5">
                <RepoMark label={repository} repository={place?.repository} />
                <span className="truncate">{repository}</span>
              </span>
            )}
          </Setting>
          {result === "new_thread" || link === null ? (
            <Setting label="Result">
              {result === "new_thread" ? value("result") : resultRule}
            </Setting>
          ) : (
            <Setting label="Result" sub={resultRule}>
              {link}
            </Setting>
          )}
          <Setting label="Mode">
            <span className="flex items-center gap-1.5">
              <ShieldIcon
                aria-hidden
                className="size-3.5 text-muted-foreground"
              />
              {value("mode") ?? "Its own default"}
            </span>
          </Setting>
          <Setting
            label="Model"
            sub={
              effort === null || effort === ""
                ? undefined
                : `Effort: ${effortName(effort)}`
            }
          >
            {value("model")}
          </Setting>
          <Setting label="Runs on">
            <span className="flex min-w-0 items-center gap-1.5">
              <LaptopIcon
                aria-hidden
                className="size-3.5 text-muted-foreground"
              />
              <span className="truncate">{value("runner")}</span>
            </span>
          </Setting>
          <Setting label="Quiet">{value("quiet")}</Setting>
          <Limits facts={facts} />
        </>
      )}
    </dl>
  )
}

/** How often it can run, and how much of the day it used. */
function Limits({
  facts: { automation, settings, history, now },
}: {
  facts: DetailFacts
}) {
  if (settings === undefined) {
    return (
      <Setting
        label="Limits"
        sub={<Skeleton render={<span />} className="inline-block h-2.5 w-20" />}
      >
        <Skeleton render={<span />} className="inline-block h-3 w-44" />
      </Setting>
    )
  }
  if (settings === null) {
    const { dailyCap } = automation
    if (dailyCap === null) return null
    return <Setting label="Limits">At most {dailyCap} a day</Setting>
  }
  return (
    <Setting
      label="Limits"
      sub={
        history === null ? (
          <Skeleton render={<span />} className="inline-block h-2.5 w-20" />
        ) : (
          (todayWords(automation, settings, history, now) ?? undefined)
        )
      }
    >
      {limitWords(automation, settings)}
    </Setting>
  )
}

function Setting({
  label,
  sub,
  children,
}: {
  label: string
  /** A smaller line under the value. */
  sub?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-pretty wrap-break-word">
        {children}
        {sub !== undefined && (
          <span className="block text-xs leading-4.5 text-muted-foreground num">
            {sub}
          </span>
        )}
      </dd>
    </>
  )
}

// --- The prompt ---------------------------------------------------------------

/** The prompt as the owner wrote it, one block for each paragraph. */
export function Prompt({
  automation: { kind, prompt },
}: {
  automation: Automation
}) {
  return (
    <>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <CardTitle>{kind === "reminder" ? "Text" : "Prompt"}</CardTitle>
        <CodeBlockCopyButton
          value={prompt}
          // The thumb gets 44px, and the button keeps its size.
          className="relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
        />
      </div>
      <div className="mt-2 flex flex-col gap-2 text-ui leading-5 wrap-break-word text-foreground/85">
        {prompt
          .trim()
          .split(/\n{2,}/)
          .map((paragraph, index) => (
            // The prompt changes as a whole, so a place is a good key.
            <p key={index} className="whitespace-pre-wrap">
              {paragraph}
            </p>
          ))}
      </div>
    </>
  )
}

// --- The note -----------------------------------------------------------------

export type NoteProps = {
  automation: Automation
  now: number
  /** Why Clear is off, or false. */
  off: string | false
  /** Clears the note. It never rejects: the view shows a problem. */
  onClear: () => Promise<void>
  phone: boolean
}

/** What a run keeps for the next one. The words are those of an agent. */
export function Note({ automation, now, off, onClear, phone }: NoteProps) {
  const { note, noteAt } = automation
  // Clear leaves with the note, so the focus goes to the note itself.
  const root = React.useRef<HTMLDivElement>(null)
  if (note === null || note === "") {
    return (
      <div ref={root} tabIndex={-1} className="outline-none">
        <CardTitle>Note</CardTitle>
        <p className="mt-1.5 text-ui leading-5 text-pretty text-muted-foreground">
          No note yet. A run can leave one for the next run.
        </p>
      </div>
    )
  }
  const age = noteAt === null ? null : ageWords(now - noteAt)
  const size = noteSize(note)
  return (
    <div ref={root} tabIndex={-1} className="outline-none">
      <div className="flex min-h-6 items-center gap-2">
        <CardTitle>Note</CardTitle>
        <span className="min-w-0 truncate text-xs text-muted-foreground num">
          {phone
            ? [age, size].filter((part) => part !== null).join(" · ")
            : "Memory between runs"}
        </span>
        <ClearNote off={off} onClear={onClear} phone={phone} returnTo={root} />
      </div>
      <p className="mt-2 text-ui leading-5 wrap-break-word whitespace-pre-wrap">
        {note}
      </p>
      <p
        className={cn(
          "mt-2.5 flex flex-wrap justify-between gap-x-3 text-xs leading-4.5 text-muted-foreground num",
          phone && "sr-only",
        )}
      >
        <span>Written by the agent{age !== null && `, ${age} ago`}</span>
        <span>{size}</span>
      </p>
    </div>
  )
}

function ClearNote({
  off,
  onClear,
  phone,
  returnTo,
}: Pick<NoteProps, "off" | "onClear" | "phone"> & {
  returnTo: React.RefObject<HTMLElement | null>
}) {
  const [open, setOpen] = React.useState(false)
  const button = React.useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button
            ref={button}
            variant="outline"
            size="xs"
            data-command="clear-automation-note"
            disabled={off !== false}
            focusableWhenDisabled
            title={off === false ? undefined : off}
            className={cn(
              "ml-auto",
              // The thumb gets 44px, and the button keeps its size.
              phone &&
                "relative after:absolute after:-inset-x-2 after:-inset-y-2.5",
            )}
          />
        }
      >
        Clear
      </AlertDialogTrigger>
      <AlertDialogContent
        size={phone ? "sm" : "default"}
        finalFocus={() => button.current ?? returnTo.current}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Clear the note?</AlertDialogTitle>
          <AlertDialogDescription>
            The next run starts with no memory of the runs before it. You cannot
            take this back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel size={phone ? "touch" : "default"}>
            Keep it
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            size={phone ? "touch" : "default"}
            onClick={() => {
              setOpen(false)
              void onClear().then(() => {
                if (button.current === null) returnTo.current?.focus()
              })
            }}
          >
            Clear the note
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The words of an ask of a run. */
export function AskWords({ run }: { run: AutomationRun }) {
  return <AgentLine text={run.detail ?? "It has a question for you."} />
}
