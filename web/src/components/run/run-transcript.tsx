import { taskList, type ReplyTurn } from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { CheckIcon, MinusIcon, XIcon } from "lucide-react"
import * as React from "react"

import { PrCard } from "./chat-parts"
import { CauseCard, StartFailure, toolIsFailedCall } from "./failure-view"
import { RetryCard, type FailureContext } from "./retry-card"
import { sizeLabel } from "@/api/attachments"
import { ApiRequestError } from "@/api/client"
import { failureView } from "@/api/failure"
import { skillsQuery, useApprovalChanges } from "@/api/queries"
import { RunTranscriptSkeleton } from "@/app/skeletons"
import { type TurnFailure } from "@/components/chat/agent-message"
import { useAnchorRef } from "@/components/chat/anchors"
import { MarkerRow } from "@/components/chat/markers"
import {
  SentAttachment,
  Transcript,
  type FileParts,
  type Outgoing,
  type Receipt,
  type Renderers,
  type RendererProps,
} from "@/components/chat/transcript"
import { Counts, FileIcon, PathText } from "@/components/review/parts"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type { ApprovalCardState } from "@jrnxf/tiller/chat/client"
import type { ChangeSummary } from "@platform/http/api-types"

import type { TranscriptItem } from "@/api/transcript"
import type { RegisterAnchor } from "@/components/chat/anchors"

const NO_SKILLS: ReadonlySet<string> = new Set()

// A run gets its base commit when its workspace opens. Until then the list
// answers 409, so the read tries again for about 30s (1, 2, 4, 8 and 16s).
const NO_COMMIT_TRIES = 5

/**
 * The skill names of the run, for the chips of the sent messages. It reads
 * the list only when a message starts with `/`, and not while the run is
 * queued, as it has no base commit then. Until the list comes, or when it
 * cannot be read, the message shows as text.
 */
function useSkillNames(
  runId: string,
  queued: boolean,
  items: readonly TranscriptItem[],
  outgoing: Outgoing | undefined,
): ReadonlySet<string> {
  // A follow-up with a skill reads the list now, so its chip shows when the
  // new run swaps in.
  const slash =
    outgoing?.skill != null ||
    items.some((item) => item.type === "user" && item.text.startsWith("/"))
  const { data } = useQuery({
    ...skillsQuery({ runId }),
    enabled: slash && !queued,
    retry: (count, error) =>
      error instanceof ApiRequestError && error.status === 409
        ? count < NO_COMMIT_TRIES
        : count < 2 &&
          !(
            error instanceof ApiRequestError &&
            error.status >= 400 &&
            error.status < 500
          ),
    select: (list) => new Set(list.skills.map((s) => s.name)),
  })
  return data ?? NO_SKILLS
}

/** The files of a message: served by the service, and copied to the sandbox. */
const FILES: FileParts = {
  url: (file) => `/api/attachments/${encodeURIComponent(file.id)}`,
  note: (file) =>
    `${sizeLabel(file.bytes)} · ${
      file.kind === "image" ? "as an image" : "to /work/attachments"
    }`,
}

/** The files that the agent showed: served by the service, for the owner only. */
const SHOWN: FileParts = {
  url: FILES.url,
  note: (file) => `${sizeLabel(file.bytes)} · shown by the agent`,
}

/**
 * A file that the agent showed with chat.show, at its call: an image as a
 * thumbnail that opens the full image, another file as a chip that downloads
 * it. The caption of the call goes under it.
 */
function ShownRow({
  item,
}: RendererProps<Extract<TranscriptItem, { type: "shown" }>>) {
  const { file, caption } = item
  return (
    <figure className="flex flex-col items-start gap-1.5">
      <SentAttachment
        file={file}
        parts={SHOWN}
        href={`/api/attachments/${encodeURIComponent(file.id)}`}
        detail={sizeLabel(file.bytes)}
      />
      {caption !== null && (
        <figcaption className="text-sm text-muted-foreground">
          {caption}
        </figcaption>
      )}
    </figure>
  )
}

/**
 * One run of the check of the repository (run profile spec 3.5): a line for
 * each step with its name, its time and how it ended.
 */
function CheckBlock({
  item,
}: RendererProps<Extract<TranscriptItem, { type: "check" }>>) {
  return (
    <section
      data-slot="check-block"
      aria-label={item.title}
      className="w-fit max-w-full rounded-lg border px-3 py-2 text-sm"
    >
      <p
        className={cn(
          "font-medium",
          item.passed ? "text-foreground" : "text-destructive",
        )}
      >
        {item.title}
      </p>
      <ul className="mt-1.5 flex flex-col gap-1">
        {item.steps.map((step) => (
          <li key={step.name} className="flex items-center gap-2">
            {step.state === "pass" ? (
              <CheckIcon
                aria-hidden
                className="size-3.5 text-muted-foreground"
              />
            ) : step.state === "not_run" ? (
              <MinusIcon
                aria-hidden
                className="size-3.5 text-muted-foreground"
              />
            ) : (
              <XIcon aria-hidden className="size-3.5 text-destructive" />
            )}
            <span className="font-mono text-xs">{step.name}</span>
            {step.time !== null && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {step.time}
              </span>
            )}
            <span
              className={cn(
                "text-xs",
                step.state === "pass" || step.state === "not_run"
                  ? "text-muted-foreground"
                  : "text-destructive",
              )}
            >
              {step.label}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Why the run failed, for the failure row. Null for a run that did not fail. */
const RunFailureContext = React.createContext<FailureContext | null>(null)

/** A marker with a link opens the run that it names, as the failed run of a retry. */
function RunMarker({
  item,
}: RendererProps<Extract<TranscriptItem, { type: "marker" }>>) {
  const { text, link, note } = item
  const marker = (
    <MarkerRow>
      {link === undefined ? (
        text
      ) : (
        <Link
          to="/runs/$runId"
          params={{ runId: link.runId }}
          className="rounded-sm underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {text}
        </Link>
      )}
    </MarkerRow>
  )
  if (note === undefined) return marker
  // The note of a reminder, as the run got it after its prompt.
  return (
    <div data-slot="reminder-note">
      {marker}
      <p className="mt-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm break-words whitespace-pre-wrap">
        {note}
      </p>
    </div>
  )
}

function PrRow({
  item,
}: RendererProps<Extract<TranscriptItem, { type: "pr" }>>) {
  return <PrCard pr={item.pr} />
}

/** An earlier run of the chat that loads now holds its place. */
function LoadingRow() {
  return (
    <div aria-busy>
      <span className="sr-only">An earlier run loads.</span>
      <RunTranscriptSkeleton />
    </div>
  )
}

/** The run failed and no step holds the failure. */
function FailureRow({
  item,
  registerAnchor,
}: RendererProps<Extract<TranscriptItem, { type: "failure" }>>) {
  const failure = React.use(RunFailureContext)
  // The buttons of the card report here, for the pinned bar.
  const anchorRef = useAnchorRef(registerAnchor, item.id)
  if (failure?.failure.cause !== undefined) {
    return <StartFailure failure={failure} anchorRef={anchorRef} />
  }
  return (
    <RetryCard
      failure={{
        kind: failure?.failure.kind ?? null,
        message: item.message,
        detail: failure?.failure.detail ?? null,
        step: null,
      }}
      saidAt={failure?.saidAt}
      anchorRef={anchorRef}
    />
  )
}

/* ------------------------------------------------------------------
   The receipt of an ended run
------------------------------------------------------------------ */

type PrItem = Extract<TranscriptItem, { type: "pr" }>

/** The approval of the last pull request call, with the change it showed. */
function prChange(
  turns: readonly ReplyTurn[],
): { approvalId: string; changes: ChangeSummary } | null {
  const steps = turns.flatMap((t) => t.turn.steps)
  for (const step of steps.toReversed()) {
    if (step.toolName !== "pr.open" || step.status !== "done") continue
    const approval = step.approval
    if (approval === null || approval.changes === null) continue
    return { approvalId: approval.id, changes: approval.changes }
  }
  return null
}

/** The files of the pull request, as the review of its approval listed them. */
function ChangedFiles({ approvalId }: { approvalId: string }) {
  const { data, isPending, isError } = useApprovalChanges(approvalId)
  if (isError) {
    return (
      <p className="text-ui text-muted-foreground">
        The file list could not load.
      </p>
    )
  }
  if (isPending) {
    return (
      <div aria-busy className="flex flex-col gap-1.5 py-1">
        <span className="sr-only">The file list loads.</span>
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-4 w-64 max-w-full" />
        ))}
      </div>
    )
  }
  return (
    <ul className="flex flex-col">
      {data.files.map((file) => (
        <li
          key={file.path}
          className="flex items-center gap-2 text-xs leading-6"
        >
          <FileIcon status={file.status} className="size-3.5 shrink-0" />
          <PathText path={file.path} />
          {file.added !== null && file.removed !== null && (
            <Counts
              added={file.added}
              removed={file.removed}
              className="ml-auto shrink-0 pl-3"
            />
          )}
        </li>
      ))}
    </ul>
  )
}

/**
 * What an ended run made, under its reply: the card of the pull request,
 * with its files, then the task list.
 */
function RunReceipt({
  turns,
  items,
}: {
  turns: readonly ReplyTurn[]
  items: PrItem[]
}) {
  const pr = items.at(-1)?.pr
  const change = prChange(turns)
  const tasks = taskList(turns.flatMap((t) => t.turn.steps))
  const done = tasks.filter((t) => t.status === "completed").length
  if (pr === undefined) return null
  return (
    <div data-slot="run-receipt" className="flex flex-col gap-2">
      <PrCard
        pr={pr}
        change={
          change === null
            ? null
            : {
                ...change.changes,
                list: <ChangedFiles approvalId={change.approvalId} />,
              }
        }
      />
      {tasks.length > 0 && (
        <span className="inline-flex h-7 w-fit items-center gap-1.5 rounded-full border bg-card px-2.5 text-ui leading-none">
          {done === tasks.length ? (
            <span aria-hidden className="size-2 rounded-full bg-pass" />
          ) : (
            <span
              aria-hidden
              className="size-2 rounded-full bg-muted-foreground/50"
            />
          )}
          <span className="num">
            {done}/{tasks.length}
          </span>{" "}
          tasks
        </span>
      )}
    </div>
  )
}

const RECEIPT: Receipt<TranscriptItem> = {
  takes: (item) => item.type === "pr",
  render: ({ turns, items }) => (
    <RunReceipt
      turns={turns}
      items={items.filter((item): item is PrItem => item.type === "pr")}
    />
  ),
}

const RENDERERS: Renderers<TranscriptItem> = {
  marker: RunMarker,
  pr: PrRow,
  shown: ShownRow,
  check: CheckBlock,
  failure: FailureRow,
  loading: LoadingRow,
}

/**
 * The failure of a run at its failed step: the typed cause with its fix, or
 * the retry card.
 */
function turnFailureOf(failure: FailureContext): TurnFailure {
  const typed = failure.failure.cause !== undefined
  return {
    call(step) {
      // With a typed cause, the call shows the error only when the call is
      // the failed call: a model request can fail after a call that passed.
      const atCall = typed ? toolIsFailedCall(failure, step.kind) : null
      return {
        error: atCall === false ? null : failureView(failure.failure).stepError,
      }
    },
    after(step, anchorRef) {
      if (typed) {
        return (
          <CauseCard
            failure={failure}
            step={step.step}
            call={step}
            anchorRef={anchorRef}
          />
        )
      }
      return (
        <RetryCard
          failure={{ ...failure.failure, step: step.step }}
          call={step}
          saidAt={failure.saidAt}
          anchorRef={anchorRef}
        />
      )
    },
  }
}

/**
 * The transcript of a run of agents: the shared parts, with the skill list
 * of the run, its files, its failure view and its own items.
 */
export function RunTranscript({
  runId,
  queued,
  items,
  failure,
  outgoing,
  ...rest
}: {
  /** The run whose skill list gives the chips (spec 5.4). */
  runId: string
  /** The run waits in the queue, so it has no skill list yet. */
  queued: boolean
  items: TranscriptItem[]
  /** The calls of a waiting run that show an approval card, by step number. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** Why the run failed. Null for a run that did not fail. */
  failure: FailureContext | null
  thinking: boolean
  thinkingSince: number | null
  active: boolean
  /** The clock of the run header, so the live reply reads the same time. */
  now?: number
  registerAnchor: RegisterAnchor
  tail?: React.ReactNode
  /** The buttons of the run beside the copy button of its last reply. */
  actions?: React.ReactNode
  outgoing?: Outgoing
  className?: string
}) {
  const skills = useSkillNames(runId, queued, items, outgoing)
  const turnFailure = React.useMemo(
    () => (failure === null ? null : turnFailureOf(failure)),
    [failure],
  )
  return (
    <RunFailureContext value={failure}>
      <Transcript
        items={items}
        renderers={RENDERERS}
        skills={skills}
        files={FILES}
        failure={turnFailure}
        receipt={RECEIPT}
        outgoing={outgoing === undefined ? undefined : [outgoing]}
        label="Run transcript"
        {...rest}
      />
    </RunFailureContext>
  )
}
