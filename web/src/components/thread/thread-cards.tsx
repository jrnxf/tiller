// The cards of a thread (thread screens spec 5.4, issues 03 and 11): the
// approval card at the end of the conversation, and the question card in
// place of the composer, each answered in place. The child card of a
// `thread.start` step lives here too (tools for threads spec 5.6). The
// approval card reads the open card of `chat/client`, the same
// view model as the owner label and the state pill. A click sends
// `approval.answer`. The buttons stay pending until `approval.update`
// comes: then the open card closes, and the turn shows the answer line.
import {
  modeName,
  openCardOf,
  partsAt,
  type OpenApprovalCard,
  type OpenQuestionCard,
  type PlanAsk,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { askWords, plainTitle, wantsLine } from "@jrnxf/tiller/chat/protocol"
import { Link } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  GitPullRequestIcon,
  ListChecksIcon,
  MessageSquarePlusIcon,
  ShieldIcon,
} from "lucide-react"
import * as React from "react"

import { useAllowDelay, useApprovalKeys, type Subject } from "./approval-keys"
import { ChildMark, useChildState, type ChildState } from "./child-mark"
import { QuestionCardView, type QuestionAnswer } from "./question-card"
import { useThreadActions } from "./thread-actions"
import { useThreadViewLog } from "./thread-log-context"
import { useReportOpenCard } from "@/app/thread-list"
import { MarkdownText } from "@/components/ai/markdown"
import { ShownText } from "@/components/shown-text"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { useIsPhone } from "@/hooks/use-media-query"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** The frame of a card, as round 12 draws it: a hairline box, 12 by 14. */
function CardFrame({
  className,
  children,
  ...props
}: React.ComponentProps<"section">) {
  return (
    <section
      className={cn(
        "flex flex-col gap-1.5 rounded-md border bg-card px-3.5 py-3",
        className,
      )}
      {...props}
    >
      {children}
    </section>
  )
}

/** The head of a card: its mark and its name, in the attention color. */
function CardHead({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <h2
      data-slot="card-head"
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-ui font-semibold text-attn [&_svg]:size-3.5 [&_svg]:shrink-0",
        className,
      )}
    >
      {children}
    </h2>
  )
}

/** The text of a card. */
function CardText({
  className,
  children,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      {...props}
      className={cn(
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
        "text-[13.5px]/5 wrap-break-word whitespace-pre-wrap text-soft-foreground",
        className,
      )}
    >
      {children}
    </p>
  )
}

/** The state of a child in words, as the card says it under the title. */
const childCardWords: Record<ChildState, string> = {
  running: "Runs",
  waiting: "Waits on you",
  failed: "Failed",
  stopped: "Stopped",
  cut: "Cut",
  limit: "Limit",
  idle: "Done",
  ended: "Ended",
}

/**
 * The child card of a `thread.start` step (spec 5.6): the title, a live
 * state mark from the summary of the child, and "Open". The title of the
 * summary wins over the title of the input: the child can rename itself.
 * Until the result gives the child id, the card shows "Starting" and no
 * "Open". A call that fails shows "Failed to start", as no child comes.
 */
export function ChildCard({
  title,
  thread,
  failed,
  summary,
}: {
  /** The title of the input of the call. */
  title: string
  /** The child id from the result, or null before it. */
  thread: string | null
  /** The call failed, so no child started. */
  failed: boolean
  /** The summary of the child from the thread list, or null. */
  summary: ThreadRow | null
}) {
  const childState = useChildState(summary)
  const state = failed ? "failed" : childState
  const shown = plainTitle(summary?.title ?? title) ?? "New thread"
  return (
    <section
      data-slot="child-card"
      data-state={state ?? "starting"}
      aria-label={`Child thread ${shown}`}
      className="flex h-11 items-center gap-2.5 rounded-md border bg-card pr-2 pl-3"
    >
      <span className="inline-flex w-4 shrink-0 justify-center">
        <ChildMark state={state} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui leading-4.5 font-medium text-foreground">
          {shown}
        </span>
        <span
          className={cn(
            "truncate meta-size leading-4 text-muted-foreground",
            state === "running" && "text-live",
            state === "waiting" && "text-attn",
          )}
        >
          Child thread ·{" "}
          {failed
            ? "Failed to start"
            : state === null
              ? "Starting"
              : childCardWords[state]}
        </span>
      </span>
      {thread !== null && (
        <Link
          to="/threads/$threadId"
          params={{ threadId: thread }}
          className={cn(buttonVariants({ variant: "outline", size: "xs" }))}
        >
          Open
        </Link>
      )}
    </section>
  )
}

/** The answer of `approval.answer`: one of the two of today, or an option. */
type ApprovalAnswer = "approve" | "deny" | { option: string }

/** "3 files · +120 −14". */
function changesText(changes: {
  files: number
  added: number
  removed: number
}) {
  const files = changes.files === 1 ? "1 file" : `${changes.files} files`
  return `${files} · +${changes.added} −${changes.removed}`
}

/**
 * The part of a card that says what an Approve allows: a field by its index,
 * or another part.
 */
type SubjectPlace =
  | number
  | "pull request"
  | "changes"
  | "effect"
  | "question"
  | "head"

// The rows of the runner about the ask itself: why it comes, how long a
// grant lasts, what the card cut or does not show, the names of the tool and
// its server, and the whole text of a long title or answer ("Option 2"). An agent can make
// these long, and what the call does comes after them.
const ASIDES = /^(?:Why|Session|Cut|Not shown|Server|Tool|Title|Option \d+)$/

/**
 * What must be in view for ⌘↵. The command has rows above it that the agent
 * can make long (the network hosts), so it goes before the first row.
 */
export function subjectOf(card: OpenApprovalCard): SubjectPlace {
  const fields = card.fields ?? []
  const command = fields.findIndex(
    (field) => field.raw !== true && field.label === "Command",
  )
  if (command !== -1) return command
  const first = fields.findIndex(
    (field) => field.raw === true || !ASIDES.test(field.label),
  )
  if (first !== -1) return first
  if ((card.pullRequest ?? null) !== null) return "pull request"
  if ((card.changes ?? null) !== null) return "changes"
  if (card.effect.trim() !== "") return "effect"
  return card.question.trim() === "" ? "head" : "question"
}

const TEXT_START = [/\S/]
/** The line of a command in the effect of a Codex card: "$ bun test". */
const COMMAND_LINE = /^\$ /m
// The effect of a Codex card names the folder first, then the command or the
// input on a line of its own.
const EFFECT_START = [/^(?:\$|Input:) /m, ...TEXT_START]

/**
 * The facts of an approval: its fields, and for a `pr.open` card the pull
 * request and the size of the changes. Each row shows only when the event
 * fills it.
 */
function ApprovalFacts({
  card,
  subject,
  subjectRef,
}: {
  card: OpenApprovalCard
  subject: SubjectPlace
  subjectRef: React.RefObject<HTMLElement | null>
}) {
  const fields = card.fields ?? []
  const pr = card.pullRequest ?? null
  const changes = card.changes ?? null
  if (fields.length === 0 && pr === null && changes === null) return null
  return (
    <dl
      data-slot="approval-facts"
      // A long label (`src/a.ts:42 · reply and resolve` of `pr.reply`) wraps
      // at 40% of the width, so the text of a field keeps its room on a phone.
      className="mt-1 grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui leading-5"
    >
      {pr !== null && (
        <>
          <dt className="text-muted-foreground">Pull request</dt>
          <dd
            ref={subject === "pull request" ? subjectRef : undefined}
            className="flex min-w-0 items-center gap-1.5 text-foreground"
          >
            <GitPullRequestIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {pr.number === null ? "" : `#${pr.number} `}
              {pr.title}
            </span>
          </dd>
          <dt className="text-muted-foreground">
            {card.toolName === "mcp__pr__merge" ? "Commit" : "Branch"}
          </dt>
          <dd className="min-w-0 truncate font-mono text-xs/5 text-foreground">
            {pr.base === null ? pr.head : `${pr.head} → ${pr.base}`}
          </dd>
        </>
      )}
      {changes !== null && (
        <>
          <dt className="text-muted-foreground">Changes</dt>
          <dd
            ref={subject === "changes" ? subjectRef : undefined}
            className="min-w-0 text-foreground num"
          >
            {changesText(changes)}
          </dd>
        </>
      )}
      {fields.map((field, index) => (
        <React.Fragment key={`${index}:${field.label}`}>
          <dt
            className={cn(
              "min-w-14 wrap-break-word text-muted-foreground",
              // A name out of the call, so it cannot pass for a row of the card.
              field.raw === true && "font-mono text-xs/5",
            )}
          >
            {field.label}
          </dt>
          <dd
            ref={subject === index ? subjectRef : undefined}
            className={cn(
              "min-w-0 wrap-break-word whitespace-pre-wrap text-foreground",
              // The command reads as code, as in the steps of the thread.
              field.raw !== true &&
                field.label === "Command" &&
                "font-mono text-xs/5",
            )}
          >
            <ShownText
              text={field.value}
              parts={partsAt(card.parts?.fields, index, fields.length)}
            />
          </dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

// On a touch screen each button of the card takes taps in a 44px high area,
// with no change to its look. The area is 10px over and under a 24px button.
// The row keeps that room free (`approval-actions`), so no area covers
// another button or a text of the card.
const touchArea =
  "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-[calc(100%+2px)] pointer-coarse:after:min-h-11 pointer-coarse:after:-translate-y-1/2"

/** The card and its content: an approval can come again with another command. */
const markOf = (card: OpenApprovalCard) => `${card.id} ${card.seq}`

/** One answer of a card: its key, its label, and if it leads. */
type AnswerButton = {
  key: string
  label: string
  /** The label in pieces, with each hidden character apart. */
  labelParts?: readonly TextPart[]
  answer: ApprovalAnswer
  /** It lets the call run, so it waits for `ALLOW_DELAY_MS`. */
  allows: boolean
  primary: boolean
  /** The key that presses it. A lasting grant has none. */
  shortcut?: "approve" | "deny"
}

/**
 * The answers of an approval. With no `options`, Approve (primary) and
 * Deny. With `options`, one button for each, in the order of the list,
 * and the first `allow_once` one leads.
 */
export function approvalButtons(card: OpenApprovalCard): AnswerButton[] {
  if (card.options === undefined || card.options.length === 0) {
    return [
      {
        key: "approve",
        label: "Approve",
        answer: "approve",
        allows: true,
        primary: true,
        shortcut: "approve",
      },
      {
        key: "deny",
        label: "Deny",
        answer: "deny",
        allows: false,
        primary: false,
        shortcut: "deny",
      },
    ]
  }
  const { options } = card
  const lead = options.find((option) => option.kind === "allow_once")
  const no = options.find((option) => option.kind === "reject_once")
  return options.map((option, index) => {
    const labelParts = partsAt(card.parts?.options, index, options.length)
    return {
      key: `option:${option.id}`,
      label: option.label,
      ...(labelParts === undefined ? {} : { labelParts }),
      answer: { option: option.id },
      allows: option.kind !== "reject_once" && option.kind !== "reject_always",
      primary: option === lead,
      ...(option === lead ? { shortcut: "approve" as const } : {}),
      ...(option === no ? { shortcut: "deny" as const } : {}),
    }
  })
}

/** The label of an answer. A value in backticks shows as code. */
function AnswerLabel({ button }: { button: AnswerButton }) {
  const [before, code, after, ...more] = button.label.split("`")
  if (
    button.labelParts === undefined &&
    after !== undefined &&
    more.length === 0
  ) {
    return (
      // One box, so the gap of the button does not come between the pieces.
      <span>
        {before}
        <code className="rounded-sm bg-current/8 box-decoration-clone px-1 font-mono wrap-anywhere">
          {code}
        </code>
        {after}
      </span>
    )
  }
  return (
    <ShownText
      text={button.label}
      parts={button.labelParts}
      interactive={false}
      filled={button.primary}
    />
  )
}

/**
 * What the call does, as the agent wrote it. A long text stops at 8 lines
 * with a "Show more" toggle, so the facts under it (the command itself)
 * show above Approve when the card comes: 8 lines kept them in view at
 * 195x640.
 */
function ApprovalEffect({
  text,
  parts,
  subjectRef,
}: {
  text: string
  parts: readonly TextPart[] | undefined
  /** Set when the effect says what the card approves. */
  subjectRef: React.RefObject<HTMLElement | null> | undefined
}) {
  const id = React.useId()
  const ref = React.useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = React.useState(false)
  // A toggle only when the clamp hides text: a short effect shows as it is.
  const [folds, setFolds] = React.useState(false)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (element === null || open) return
    const measure = () =>
      setFolds(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open])
  return (
    <>
      <CardText
        ref={ref}
        id={id}
        data-slot="approval-effect"
        // text-ui takes the place of the 20px line of CardText (thread-screens
        // 24), so the line height comes back here.
        className={cn(
          "text-ui leading-5 text-muted-foreground",
          COMMAND_LINE.test(text) && "font-mono text-xs/5",
          !open && "line-clamp-8",
        )}
      >
        <span ref={subjectRef}>
          <ShownText text={text} parts={parts} />
        </span>
      </CardText>
      {(folds || open) && (
        <button
          type="button"
          data-slot="approval-effect-toggle"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          // The touch area grows up over the text that it folds, and stops
          // before what comes under it: 18px, 20px and 6px make 44px.
          className="relative -mt-1 self-start rounded-sm text-xs leading-5 text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-4.5 pointer-coarse:after:-bottom-1.5"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  )
}

/** The note field that opens from a card. */
function NoteField({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const id = React.useId()
  return (
    <div className="mt-1 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        A note for the agent goes with your answer.
      </label>
      <Textarea
        id={id}
        // The owner opened the field to write in it.
        autoFocus
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value)
          // The caret scrolls into view, but the end of the field can stay
          // under the buttons: the whole field comes into view.
          event.target.scrollIntoView({ block: "nearest" })
        }}
        placeholder="Write a note"
        className="min-h-14"
      />
    </div>
  )
}

/**
 * The approval card (round 12: "Wants to run `pr.open`"). It takes its
 * data as props: `ThreadCards` feeds it from the stream.
 */
export function ApprovalCardView({
  card,
  onAnswer,
  pending,
  error,
}: {
  card: OpenApprovalCard
  onAnswer: (key: string, answer: ApprovalAnswer, note: string | null) => void
  /** The key of the answer on its way, or null. */
  pending: string | null
  /** Why the last answer did not count. */
  error: string | null
}) {
  const [noteOpen, setNoteOpen] = React.useState(false)
  const [note, setNote] = React.useState("")
  const busy = pending !== null
  const phone = useIsPhone()
  const cardRef = React.useRef<HTMLElement>(null)
  const approveRef = React.useRef<HTMLButtonElement>(null)
  const denyRef = React.useRef<HTMLButtonElement>(null)
  const subjectRef = React.useRef<HTMLElement>(null)
  const actionsRef = React.useRef<HTMLDivElement>(null)
  const place = subjectOf(card)
  const subject: Subject = {
    ref: subjectRef,
    starts: place === "effect" ? EFFECT_START : TEXT_START,
  }
  const mark = markOf(card)
  const allowed = useAllowDelay(mark)
  const live = useApprovalKeys({
    mark,
    on: !phone,
    composer: useThreadActions()?.field,
    card: cardRef,
    approve: approveRef,
    deny: denyRef,
    subject,
    actions: actionsRef,
  })
  const wants = askWords(card.toolName)
  const question = card.question.trim()
  const effect = card.effect.trim()
  return (
    <CardShell
      ref={cardRef}
      actionsRef={actionsRef}
      data-approval-id={card.id}
      aria-busy={busy}
      aria-label={wantsLine(card.toolName)}
      error={error}
      actions={
        <>
          {card.grant?.folder !== undefined && (
            <GrantFolder folder={card.grant.folder} />
          )}
          {approvalButtons(card).map((button) => (
            <Button
              key={button.key}
              size="xs"
              variant={button.primary ? "default" : "outline"}
              // An option label of the agent can be long: it wraps inside the
              // card, and a one-line button keeps the 24px of size xs.
              className={cn(
                "h-auto min-h-6 max-w-full py-0.75 text-left wrap-break-word whitespace-normal",
                touchArea,
              )}
              disabled={busy}
              {...(button.shortcut === undefined || phone
                ? {}
                : {
                    ref: button.shortcut === "approve" ? approveRef : denyRef,
                    "aria-keyshortcuts": live.off
                      ? undefined
                      : keyAria(keyRow(button.shortcut).chord),
                  })}
              onClick={(event) => {
                if (button.allows && !allowed(event)) return
                const text = note.trim()
                onAnswer(button.key, button.answer, text === "" ? null : text)
              }}
            >
              {pending === button.key && (
                <Spinner aria-label="Sending" className="size-3.5" />
              )}
              <AnswerLabel button={button} />
              {button.shortcut !== undefined && !phone && (
                <span
                  aria-hidden
                  // Dim while a press does nothing: the card just came, the
                  // field holds a draft, or the command is out of view. Not
                  // there while the review has the keys, and its room stays.
                  className={cn(
                    "text-xs font-normal transition-opacity pointer-coarse:hidden",
                    live.off
                      ? "opacity-0"
                      : live[button.shortcut]
                        ? "opacity-65"
                        : "opacity-30",
                  )}
                >
                  {keyLabel(keyRow(button.shortcut).chord)}
                </span>
              )}
            </Button>
          ))}
          {!noteOpen && (
            <Button
              size="xs"
              variant="ghost"
              className={cn("ml-auto", touchArea)}
              disabled={busy}
              onClick={() => setNoteOpen(true)}
            >
              <MessageSquarePlusIcon aria-hidden />
              Add a note
            </Button>
          )}
        </>
      }
      after={card.grant && <GrantLine>{card.grant.ends}</GrantLine>}
    >
      <CardHead>
        <ShieldIcon aria-hidden />
        <span
          ref={place === "head" ? subjectRef : undefined}
          className="min-w-0 truncate"
        >
          Wants {wants.does}
          {wants.name !== null && (
            <>
              {" "}
              <code
                // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
                className="font-mono text-[12.5px] font-semibold"
              >
                {wants.name}
              </code>
            </>
          )}
        </span>
      </CardHead>
      {question !== "" && (
        <CardText>
          <span ref={place === "question" ? subjectRef : undefined}>
            <ShownText text={question} parts={card.parts?.question} />
          </span>
        </CardText>
      )}
      {effect !== "" && (
        <ApprovalEffect
          text={effect}
          parts={card.parts?.effect}
          subjectRef={place === "effect" ? subjectRef : undefined}
        />
      )}
      <ApprovalFacts card={card} subject={place} subjectRef={subjectRef} />
      {noteOpen && (
        <NoteField value={note} onChange={setNote} disabled={busy} />
      )}
    </CardShell>
  )
}

/** A line about "Always allow". */
function GrantLine({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs leading-5 wrap-anywhere text-muted-foreground">
      {children}
    </p>
  )
}

/**
 * The characters at the end of a folder that a narrow line keeps. The
 * `path-start` utility leaves room for as many.
 */
const FOLDER_END = 8

/**
 * The folder that "Always allow" holds for. It is in the row of the buttons,
 * so it stays in view with them, and it takes one line there: a long path
 * loses its middle, so the command keeps its room on a short screen. A press
 * shows the path whole. On a touch screen the line takes back half of the gap
 * of the rows there.
 */
function GrantFolder({ folder }: { folder: string }) {
  const [whole, setWhole] = React.useState(false)
  const letters = [...folder]
  return (
    <div className="flex min-w-0 basis-full gap-1 text-xs leading-5 text-muted-foreground pointer-coarse:-mb-2.5">
      <span className="shrink-0">Runs in</span>
      {/* The path has its own look, so no name of a folder reads as a
          sentence of the card. The touch area grows only up, away from the
          buttons. */}
      <button
        type="button"
        dir="ltr"
        aria-expanded={whole}
        onClick={() => setWhole(!whole)}
        className="relative flex min-w-0 cursor-pointer rounded-sm text-left font-mono whitespace-pre text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-top-3 pointer-coarse:before:bottom-0"
      >
        {whole ? (
          <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">
            {folder}
          </span>
        ) : (
          <>
            <span className="path-start">
              {letters.slice(0, -FOLDER_END).join("")}
            </span>
            <span className="shrink-0">
              {letters.slice(-FOLDER_END).join("")}
            </span>
          </>
        )}
      </button>
    </div>
  )
}

/**
 * The frame of a card that waits for an answer: its text scrolls, and its
 * buttons stay at the end.
 */
function CardShell({
  actions,
  actionsRef,
  after,
  error,
  children,
  ...props
}: React.ComponentProps<"section"> & {
  actions: React.ReactNode
  /** Gets the row of the buttons. */
  actionsRef?: React.RefObject<HTMLDivElement | null>
  /** Text under the buttons. It scrolls, so a short card keeps its room. */
  after?: React.ReactNode
  /** Why the last answer did not count. */
  error: string | null
}) {
  const ownRef = React.useRef<HTMLDivElement>(null)
  const rowRef = actionsRef ?? ownRef
  const errorRef = React.useRef<HTMLParagraphElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  // The buttons cover the end of the scroll, so what scrolls into view (the
  // note) stops above them and their 1rem fade: the scroll padding takes
  // their height, which grows when a long label wraps.
  React.useLayoutEffect(() => {
    const row = rowRef.current
    const root = scrollRef.current
    if (row === null || root === null) return
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--actions-height", `${row.offsetHeight}px`)
    })
    observer.observe(row)
    return () => observer.disconnect()
  }, [rowRef])
  // The reason sits under the buttons, so on a short screen it can start
  // below the end of the card: it scrolls into the card when it comes. A
  // reason taller than the card shows its start, under the buttons.
  React.useEffect(() => {
    if (error === null) return
    errorRef.current?.scrollIntoView({ block: "nearest" })
    rowRef.current?.scrollIntoView({ block: "nearest" })
  }, [error, rowRef])
  return (
    <CardFrame
      data-slot="approval-card"
      // It shrinks to the room above the composer, with no floor: a floor
      // ran over the composer in a dock that shrinks. A long text scrolls
      // in the card. The card takes at most half of a tall window, and not
      // less than 29rem: 29rem fit the usual card at the narrowest width
      // (449px). The clip holds the scroll thumb, which is a frame late to
      // size when the text starts to overflow.
      className="max-h-[max(50dvh,29rem)] min-h-0 overflow-hidden"
      {...props}
    >
      {/* On a short screen the card takes the room above the composer and
          its text scrolls, in one scroller. The ring of a focused button
          needs 4px on each side, so the scroll reaches 4px into the card
          padding. The gutter keeps the bar off the buttons. */}
      <ScrollArea
        ref={scrollRef}
        // On a touch screen the scroller reaches 6px more down into the card
        // padding, for the touch areas of the buttons at its end.
        className="group/approval -m-1 h-auto w-auto pointer-coarse:-mb-2.5 [&>[data-slot=scroll-area-viewport]]:scroll-pb-[calc(var(--actions-height)+1rem)]"
        data-slot="approval-scroll"
        scrollbarGutter
      >
        <div className="flex flex-col gap-1.5 p-1 pointer-coarse:pb-2.5">
          {children}
          <div
            ref={rowRef}
            data-slot="approval-actions"
            // The buttons stay at the end of the card while its text scrolls,
            // with room for their ring under them. A fade and a line above
            // them show that more text is under them. The line shows it also
            // where the text has empty lines. It is half as high on a short
            // screen, where the command can end right above the row. On a
            // touch screen two rows of
            // buttons stand 20px apart, so their touch areas do not overlap.
            className="sticky bottom-0 -mb-1 flex flex-wrap items-center gap-1.5 bg-card pt-1 pb-1 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:border-b before:border-border before:bg-linear-to-t before:from-card before:opacity-0 group-data-overflow-y-end/approval:before:opacity-100 pointer-coarse:gap-y-5 pointer-coarse:pb-2.5 pointer-coarse:last:-mb-2.5 [@media(max-height:30rem)]:before:h-2"
          >
            {actions}
          </div>
          {after}
          {error !== null && (
            <p
              ref={errorRef}
              role="alert"
              className="text-xs leading-5 wrap-anywhere text-destructive"
            >
              {error}
            </p>
          )}
        </div>
      </ScrollArea>
    </CardFrame>
  )
}

/**
 * The card of a finished plan. "Build it" leaves plan mode and starts the
 * work in the mode of the menu beside it. "Keep planning" stays in plan mode,
 * and so does a message that the owner types.
 */
function PlanCardView({
  card,
  plan,
  onAnswer,
  pending,
  error,
}: {
  card: OpenApprovalCard
  plan: PlanAsk
  onAnswer: (key: string, answer: ApprovalAnswer, note: string | null) => void
  pending: string | null
  error: string | null
}) {
  const [picked, setPicked] = React.useState<string | null>(null)
  const allowed = useAllowDelay(markOf(card))
  const busy = pending !== null
  const build =
    plan.builds.find((option) => option.id === picked) ?? plan.builds[0]
  if (build === undefined) return null
  const { keep } = plan
  const answer = (option: { id: string }) =>
    onAnswer(option.id, { option: option.id }, null)
  return (
    <CardShell
      data-approval-id={card.id}
      aria-busy={busy}
      aria-label="The plan is ready"
      error={error}
      actions={
        <>
          <Button
            size="xs"
            className={touchArea}
            disabled={busy}
            onClick={(event) => {
              if (allowed(event)) answer(build)
            }}
          >
            {pending === build.id && (
              <Spinner aria-label="Sending" className="size-3.5" />
            )}
            Build it
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  className={touchArea}
                  disabled={busy}
                  aria-label={`Mode of the build: ${modeName(build.mode)}`}
                />
              }
            >
              {modeName(build.mode)}
              <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Build in the mode</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={build.id}
                  onValueChange={(value: string) => setPicked(value)}
                >
                  {plan.builds.map((option) => (
                    <DropdownMenuRadioItem
                      key={option.id}
                      value={option.id}
                      closeOnClick
                    >
                      {modeName(option.mode)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="xs"
            variant="ghost"
            className={cn("ml-auto", touchArea)}
            disabled={busy}
            onClick={() => answer(keep)}
          >
            {pending === keep.id && (
              <Spinner aria-label="Sending" className="size-3.5" />
            )}
            {keep.label}
          </Button>
        </>
      }
    >
      <CardHead className="text-foreground">
        <ListChecksIcon aria-hidden />
        The plan is ready
      </CardHead>
      {plan.text !== "" && (
        <div data-slot="plan-text" className="text-sm">
          <MarkdownText
            text={plan.text}
            className="[&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm"
          />
        </div>
      )}
    </CardShell>
  )
}

/** The place of a card: the column of the conversation, above the composer. */
function CardsColumn({ children }: { children: React.ReactNode }) {
  return (
    // It shrinks to the room above the composer, and the card scrolls.
    <div
      data-slot="thread-cards"
      className="flex min-h-0 flex-col px-4 md:px-5"
    >
      <div className="mx-auto flex min-h-0 w-full max-w-(--chat-width) flex-col pt-1 pb-3">
        {children}
      </div>
    </div>
  )
}

/**
 * The place of a question card: the place of the composer, which hides
 * while the question waits.
 */
function QuestionColumn({ children }: { children: React.ReactNode }) {
  return (
    // It shrinks to the room above the plan line, and the card scrolls.
    <div
      data-slot="thread-cards"
      className="flex min-h-0 w-full flex-col px-5 pt-1 pb-4.5"
    >
      <div className="mx-auto flex min-h-0 w-full max-w-(--chat-width) flex-col">
        {children}
      </div>
    </div>
  )
}

/**
 * The cards slot of the thread view: the open approval or question of the
 * thread, answered in place through the commands of its source.
 */
export function ThreadCards({
  client,
  threadId,
}: {
  client: ProtocolClient
  threadId: string
}) {
  const log = useThreadViewLog()
  const entries = log?.entries
  const card = React.useMemo(
    () => (entries === undefined ? null : openCardOf(entries)),
    [entries],
  )
  useReportOpenCard(threadId, card)
  if (card === null) return null
  if (card.kind === "question") {
    return (
      <QuestionColumn>
        {/* A new question starts with no answer on its way. */}
        <OpenQuestion
          key={card.id}
          card={card}
          client={client}
          threadId={threadId}
        />
      </QuestionColumn>
    )
  }
  return (
    <CardsColumn>
      {/* A new card starts with no answer on its way and no note. */}
      <OpenApproval
        key={card.id}
        card={card}
        client={client}
        threadId={threadId}
      />
    </CardsColumn>
  )
}

function OpenApproval({
  card,
  client,
  threadId,
}: {
  card: OpenApprovalCard
  client: ProtocolClient
  threadId: string
}) {
  const [pending, setPending] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const answer = (key: string, value: ApprovalAnswer, note: string | null) => {
    setPending(key)
    setError(null)
    client
      .command({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "approval.answer",
        approval: card.id,
        answer: value,
        ...(note === null ? {} : { note }),
      })
      .then((receipt) => {
        // An accepted answer stays pending until `approval.update` closes
        // the card. A refused one did not count.
        if (receipt.state === "refused") {
          setPending(null)
          setError(receipt.reason.message)
        }
      })
      .catch((cause: unknown) => {
        setPending(null)
        setError(failure(cause, "The answer did not reach the thread."))
      })
  }
  const props = { card, onAnswer: answer, pending, error }
  return card.plan === undefined ? (
    <ApprovalCardView {...props} />
  ) : (
    <PlanCardView {...props} plan={card.plan} />
  )
}

/** The reason of a failed command, for the owner. */
function failure(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== ""
    ? cause.message
    : fallback
}

function OpenQuestion({
  card,
  client,
  threadId,
}: {
  card: OpenQuestionCard
  client: ProtocolClient
  threadId: string
}) {
  const [pending, setPending] = React.useState<"answer" | "skip" | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const answer = (value: QuestionAnswer) => {
    setPending(value === "skip" ? "skip" : "answer")
    setError(null)
    client
      .command({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "question.answer",
        question: card.id,
        answer: value,
      })
      .then((receipt) => {
        // An accepted answer stays pending until `question.update` closes
        // the card. A refused one did not count.
        if (receipt.state === "refused") {
          setPending(null)
          setError(receipt.reason.message)
        }
      })
      .catch((cause: unknown) => {
        setPending(null)
        setError(failure(cause, "The answer did not reach the thread."))
      })
  }
  return (
    <QuestionCardView
      card={card}
      onAnswer={answer}
      pending={pending}
      error={error}
    />
  )
}
