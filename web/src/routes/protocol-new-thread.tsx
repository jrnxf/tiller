import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
// The new thread page of the protocol source (thread screens spec 5.13,
// issue 06): "What should tiller do?" over the composer, which sits in the
// middle of the page until the send, with the repository and place chips
// under it, and the mode and model picks and Send in its foot. Send makes
// `thread.create`, after the trust step for a folder that the owner has not
// trusted, and opens the new thread with its first message as pending.
import {
  branchChipLabel,
  branchPickOf,
  chipPlace,
  CHECKOUT,
  MESSAGE_FILE,
  NO_FOLDER,
  draftOf,
  fileDraft,
  largeDraft,
  folderItem,
  itemOf,
  noFolderOff,
  newThreadModelPick,
  newThreadModePick,
  lastModel,
  pagePicks,
  placeOf,
  projectFolder,
  newThreadProviderPick,
  repositoryItems,
  repositoryMode,
  RUNNER_OK,
  createOrRetry,
  heldMessageOf,
  needsTrust,
  sendStep,
  primeThreadLog,
  approveSetupHash,
  setupOf,
  startersOf,
  trustedFolders,
  trustFolder,
  type BranchPick,
  type RepositoryItem,
  type SendPlace,
  type SettingsPort,
  type Starter,
  type UnsentFields,
} from "@jrnxf/tiller/chat/client"
import {
  plainFiles,
  REFUSAL,
  type AttachmentRef,
  type Draft,
  type Repository,
  type RepositorySetup,
} from "@jrnxf/tiller/chat/protocol"
import { limitLine } from "@shared/limits/limits-view"
import { providersAt } from "@shared/thread/new-thread-places"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  CircleXIcon,
  FolderOpenIcon,
  LaptopIcon,
  GitPullRequestIcon,
  MessageCircleIcon,
  ShieldAlertIcon,
  ShieldIcon,
  WifiOffIcon,
} from "lucide-react"
import * as React from "react"

import { isMedia } from "@/api/attachments"
import { showFolderBranch, useFolderBranch } from "@/api/folder-branch"
import { usePlanLimitsRead } from "@/api/limits"
import { useAddsAtDoor } from "@/api/machine-folders"
import {
  useDoorFacts,
  useRunnerFacts,
  type RunnerFacts,
} from "@/api/new-thread-facts"
import { type ChooseFolder } from "@/api/new-thread-ports"
import { HOME, isOther, otherMachines } from "@/api/other-machines"
import { keepsCommands, outboxAt } from "@/api/outbox"
import { MachineProvider, useMachineKey } from "@/app/machine"
import { usePlaceName, useThreadListSnapshot } from "@/app/thread-list"
import { Leaf } from "@/components/brand"
import {
  ComposerShell,
  type ComposerShellProps,
} from "@/components/chat/composer"
import {
  GitCommandApproval,
  useGitCommandReview,
} from "@/components/git-command-approval"
import { AddAtDoorDialog, AddOnMacLine } from "@/components/machine-folders"
import { depart } from "@/components/new-thread/send-motion"
import { SidebarButton } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { isAway, useRunnerViews } from "@/components/runner-state"
import { PHONE_BOX, PHONE_COMPOSER } from "@/components/thread/composer-frame"
import {
  DraftFileTiles,
  draftViewFile,
  openingText,
  LargeDraftError,
  PUT_AGAIN_AFTER_MS,
  PlanLimitLine,
  useDraftFiles,
} from "@/components/thread/draft-files"
import { keepSentFile } from "@/components/thread/file-bytes"
import {
  FileViewerProvider,
  useFileViewer,
} from "@/components/thread/file-viewer"
import {
  BranchChip,
  NoFolderMark,
  PlaceChip,
  RepositoryChip,
  THIS_MAC,
  type PlaceChoice,
} from "@/components/thread/new-thread-chips"
import { Pick } from "@/components/thread/pick"
import { ProjectCrumb } from "@/components/thread/project-crumb"
import {
  handOffFirstMessage,
  handOffPrimedLog,
} from "@/components/thread/thread-composer"
import {
  ThreadEditor,
  type EditorHandle,
} from "@/components/thread/thread-editor"
import {
  PhoneHeader,
  PhoneHeaderSkeleton,
  PhonePick,
} from "@/components/thread/thread-phone"
import {
  unsentFiles,
  useNewThreadEntry,
  useUnsentSession,
  sendRuns,
  sentPlace,
  useUnsentWrites,
  type BranchAt,
  type NewThreadPath,
  type UnsentSession,
} from "@/components/thread/unsent-draft"
import { SetupSteps, TrustDialog } from "@/components/trust-dialog"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { InputGroupButton } from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsPhone } from "@/hooks/use-media-query"
import { savedHeight, useSavedBox, type SavedBox } from "@/hooks/use-saved-box"
import { useClockValue } from "@/lib/clock"
import { recall, remember } from "@/lib/remember"
import { atDoor, shell } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type { RunnerOption } from "@/api/automation-options"
import type { ProtocolClient } from "@/api/protocol-client"

/**
 * The files of a provider that does not say what it takes: it still loads,
 * or its runner is older than the field. The runner then checks each file.
 */
const UNKNOWN_FILES = {
  kinds: ["image", "file"] as ("image" | "file")[],
  maxBytes: Number.POSITIVE_INFINITY,
}

/** The words of a message over the entry limit, up at the runner as a file. */
type WordsFile = { text: string; ref: AttachmentRef; at: number }

/** Puts the words up as a text file. */
async function wordsFile(
  client: ProtocolClient,
  message: string,
  signal: AbortSignal,
): Promise<WordsFile> {
  try {
    const file = new File([plainFiles(message)], MESSAGE_FILE, {
      type: "text/plain",
    })
    const ref = await client.upload(file, MESSAGE_FILE, signal)
    return { text: message, ref, at: Date.now() }
  } catch (failure) {
    throw new Error(`${MESSAGE_FILE}: ${reasonOf(failure)}`, {
      cause: failure,
    })
  }
}

const composerColumn =
  "mx-auto flex w-full max-w-2xl flex-col gap-2 px-5 pb-4.5"

/**
 * The bar at the top of the desktop page: the project and "New thread", in
 * the shape of the top bar of a thread, so the bar stays as it is at a send.
 * `loading`: one bar, as the page does not know the project yet.
 */
function NewThreadBar({
  item = null,
  loading = false,
}: {
  item?: RepositoryItem | null
  loading?: boolean
}) {
  return (
    <header
      data-slot="new-thread-top-bar"
      className="@container/thread-top-bar flex h-[52px] shrink-0 items-center gap-2.5 border-b pr-4 pl-5"
    >
      <SidebarButton />
      {loading && <Skeleton className="h-3 w-40" />}
      {item !== null && item.none !== true && (
        <ProjectCrumb label={item.label} repository={item.repository} />
      )}
      <h2
        className={cn(
          "min-w-0 truncate text-sm font-semibold",
          loading && "sr-only",
        )}
      >
        New thread
      </h2>
    </header>
  )
}

/**
 * The column of the desktop page, a little over the middle: the heading,
 * the box and the row under it. It scrolls in a short window.
 */
const LIFTED =
  "m-auto flex w-full max-w-2xl flex-col px-5 pt-6 pb-36 group/lift"

/** The leaf on its tile, and "What should tiller do?". */
function NewThreadHero() {
  return (
    <div className="mb-7 flex flex-col items-center gap-4 text-center">
      <span
        aria-hidden
        className="flex size-11 items-center justify-center rounded-xl bg-linear-to-b from-muted to-card shadow-md ring-1 ring-foreground/8"
      >
        <Leaf className="size-6" />
      </span>
      <h1 className={heroClass}>What should tiller do?</h1>
    </div>
  )
}

// oxlint-disable-next-line shadcn/no-arbitrary-values -- 28px, the heading of the empty state mock, between two steps of the scale
const heroClass = "text-[28px] font-semibold tracking-tight text-balance"

/**
 * The box of the lifted composer: a larger radius, a soft shadow under it,
 * and a faint halo while the field has the focus.
 */
const LIFTED_BOX = cn(
  "**:data-[size=pick]:shrink",
  "*:data-[slot=input-group]:rounded-2xl *:data-[slot=input-group]:bg-card *:data-[slot=input-group]:shadow-lg *:data-[slot=input-group]:shadow-black/10 dark:*:data-[slot=input-group]:shadow-black/40",
  "*:data-[slot=input-group]:transition *:data-[slot=input-group]:duration-150",
  "*:data-[slot=input-group]:focus-within:border-foreground/25 *:data-[slot=input-group]:focus-within:ring-4 *:data-[slot=input-group]:focus-within:ring-foreground/5",
)

/** The row under the box: the repository and the place chips, then the keys. */
const CONTEXT_ROW = "mt-2 flex min-h-8 items-center gap-1 px-1"

/** The thin rule between the two chips. */
function ChipRule() {
  return <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />
}

const STARTER_ICONS: Record<Starter["kind"], React.ReactNode> = {
  fix: <CircleXIcon aria-hidden className="size-4 shrink-0 text-destructive" />,
  you: (
    <MessageCircleIcon
      aria-hidden
      className="size-4 shrink-0 text-muted-foreground"
    />
  ),
  review: (
    <GitPullRequestIcon
      aria-hidden
      className="size-4 shrink-0 text-muted-foreground"
    />
  ),
}

/**
 * The starters under the row of chips: the threads of the picked repository
 * whose next step is the owner's.
 */
function NewThreadStarters({ item }: { item: RepositoryItem | null }) {
  const snapshot = useThreadListSnapshot()
  // The ages read in minutes, so the cards draw again once a minute. A card of
  // a limit ends at the reset, so they draw again then too.
  const shownAt = useClockValue((now) =>
    Math.max(
      Math.floor(now / 60_000) * 60_000,
      ...snapshot.threads
        .map(({ summary }) => (summary.limit?.resetsAt ?? 0) * 1000)
        .filter((reset) => reset <= now),
    ),
  )
  const starters = React.useMemo(
    () =>
      item === null
        ? []
        : startersOf(
            snapshot.threads,
            {
              marks: snapshot.marks,
              openCards: snapshot.openCards,
              now: shownAt,
            },
            (summary) =>
              item.repository === undefined
                ? projectFolder(summary.place) === item.folder
                : summary.place.repository === item.repository,
          ),
    [item, snapshot.threads, snapshot.marks, snapshot.openCards, shownAt],
  )
  if (starters.length === 0) return null
  return (
    <nav
      aria-label="Starters"
      data-slot="new-thread-starters"
      className="grid grid-cols-3 gap-2.5"
    >
      {starters.map((starter) => (
        <Link
          key={starter.thread}
          to="/threads/$threadId"
          params={{ threadId: starter.thread }}
          data-kind={starter.kind}
          className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card/40 px-3.5 py-3 transition outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-98"
        >
          <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
            {STARTER_ICONS[starter.kind]}
            <span className="truncate">{starter.title}</span>
          </span>
          <span className="truncate pl-6 text-xs text-muted-foreground">
            {starter.line}
          </span>
        </Link>
      ))}
    </nav>
  )
}

/**
 * The keys of the field. They show while the field has the focus. The chips
 * take their room first: a key that does not fit wraps out of view.
 */
function KeyHints({ files }: { files: boolean }) {
  return (
    <p
      aria-hidden
      data-slot="new-thread-keys"
      className="flex h-5 min-w-0 flex-1 flex-wrap items-center justify-end gap-3 overflow-hidden text-xs text-muted-foreground opacity-0 transition-opacity duration-150 group-has-[[data-slot=composer]:focus-within]/lift:opacity-100 max-md:hidden"
    >
      <span className="flex items-center gap-1">
        <Kbd>⏎</Kbd> send
      </span>
      <span className="flex items-center gap-1">
        <Kbd>⇧⏎</Kbd> new line
      </span>
      <span className="flex items-center gap-1">
        <Kbd>@</Kbd> {files ? "thread or file" : "thread"}
      </span>
    </p>
  )
}

/** The repository and place chips, as bars, in the row under the box. */
const TOOL_BARS = ["w-24 rounded-md", "w-20 rounded-md"]

/** The provider, mode and model picks, as bars. */
const PICK_BARS = ["w-16 rounded-md", "w-16 rounded-md", "w-20 rounded-md"]

/** The picks and Send, as bars. */
const OPTION_BARS = [...PICK_BARS, "w-7 rounded-full"]

/** The plus button, as a bar. */
const PLUS_BARS = ["w-7 rounded-md"]

/** The chip bars, from a 28px bar in the 32px row. */
const TOOL_BAR_ROW = "flex items-center gap-2 py-0.5"

function Bars({ bars }: { bars: string[] }) {
  return bars.map((bar, place) => (
    // A fixed list: two bars can share a class.
    <div key={place} className={cn("h-7 overflow-hidden", bar)}>
      <Skeleton className="size-full" />
    </div>
  ))
}

/**
 * Where the browser keeps the box of the desktop composer at rest from the
 * last visit: its width and height. Picks that do not fit wrap the foot to
 * a second row, so the skeleton takes that height at the same width.
 */
const DESKTOP_BOX = "new-thread-protocol-composer-box"

/**
 * The box of the draft that the page showed as it closed, so a reload opens
 * at the size of its words and its files.
 */
const DRAFT_BOX = "new-thread-draft-box"
type DraftBox = SavedBox & { draft: string }

/** Remembers the box as the page goes. Null: no draft to remember it for. */
function useDraftBox(
  draft: string | null,
  slot: React.RefObject<HTMLElement | null>,
) {
  React.useEffect(() => {
    if (draft === null) return
    const save = () => {
      const root = slot.current?.querySelector<HTMLElement>(
        "[data-slot=composer]",
      )
      if (!root || root.clientWidth === 0) return
      remember(DRAFT_BOX, {
        draft,
        width: root.clientWidth,
        height: root.offsetHeight,
      } satisfies DraftBox)
    }
    window.addEventListener("pagehide", save)
    return () => window.removeEventListener("pagehide", save)
  }, [draft, slot])
}

/** The height of the box of the draft in the address, at the same width. */
function draftHeight(draft: string | undefined, width: number): number | null {
  const box = recall<Partial<DraftBox>>(DRAFT_BOX)
  return draft !== undefined && box?.draft === draft
    ? savedHeight(DRAFT_BOX, width)
    : null
}

/**
 * The page while the runner loads: the prompt as it will show, and the box
 * of the composer at its size, with the chips and the picks as bars.
 */
export function ProtocolNewThreadSkeleton() {
  const phone = useIsPhone()
  if (phone) return <PhoneNewThreadSkeleton />
  return <DesktopNewThreadSkeleton />
}

function DesktopNewThreadSkeleton() {
  const { draft } = useNewThreadEntry("/")
  const box = React.useRef<HTMLDivElement>(null)
  // A taller box has a foot of two rows: the picks and Send wrap to the
  // second, at the right.
  const [twoRows, setTwoRows] = React.useState(false)
  // The saved height, before paint, at the same width. The composer root has
  // no border, so its client width is its whole width. This box has a
  // border: its whole width is the one to match.
  React.useLayoutEffect(() => {
    const node = box.current
    if (node === null) return
    const rest = savedHeight(DESKTOP_BOX, node.offsetWidth)
    const height = draftHeight(draft, node.offsetWidth) ?? rest
    if (height === null) return
    // The box at its class height has a foot of one row. (An effect that
    // runs again must not read the height it set.)
    node.style.height = ""
    const oneRow = node.offsetHeight
    node.style.height = `${height}px`
    // Words and files make a box taller too: only the one at rest counts.
    setTwoRows(rest !== null && rest > oneRow)
  }, [draft])
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <NewThreadBar loading />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className={LIFTED}>
          <NewThreadHero />
          <div
            ref={box}
            className="flex h-27.75 flex-col justify-between rounded-2xl border bg-card p-2.5 pb-3 shadow-lg shadow-black/10 dark:shadow-black/40"
          >
            <span className="flex h-5 items-center px-1">
              <Skeleton className="h-3 w-32" />
            </span>
            {/* A 28px bar sits in the middle of a 32px row of the foot,
                so the box keeps 12px under the bars. */}
            {twoRows ? (
              <div className="flex flex-col gap-2">
                <div className="flex h-8 items-center">
                  <Bars bars={PLUS_BARS} />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Bars bars={OPTION_BARS} />
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Bars bars={PLUS_BARS} />
                <span className="flex-1" />
                <Bars bars={OPTION_BARS} />
              </div>
            )}
          </div>
          <div className={CONTEXT_ROW}>
            <div className={TOOL_BAR_ROW}>
              <Bars bars={TOOL_BARS} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The repository chips of the phone page, as bars, for a first visit. */
const CHIP_SKELETONS = [
  "h-8.5 w-28 overflow-hidden rounded-lg",
  "h-8.5 w-24 overflow-hidden rounded-lg",
  "h-8.5 w-32 overflow-hidden rounded-lg",
]

/** The box of a repository chip of the phone page, and of its skeleton. */
const CHIP_BOX =
  "relative inline-flex h-8.5 max-w-full items-center gap-1.5 rounded-lg border px-3 text-sm pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5"

// The rows of the chips keep the room of those touch areas, so none overlap.
const PHONE_CHIPS = "flex flex-wrap gap-1.5 pointer-coarse:gap-y-2.5"

/** The Mac chips and the row of a Mac that is off, over the repository. */
const MAC_PART = "mb-2 empty:hidden"
const MAC_CHIPS = "flex flex-wrap gap-1.5"

/** A chip of the phone page that picks a Mac or a repository. */
const PICK_CHIP = cn(
  CHIP_BOX,
  "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-foreground data-checked:bg-muted data-disabled:opacity-50",
)

/** The branch chip of the phone page. */
const PHONE_BRANCH = cn(
  CHIP_BOX,
  "min-w-0 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:bg-muted [&>svg:first-child]:size-4 [&>svg:first-child]:shrink-0",
)

/** The "Trust it on the Mac first" row, and its skeleton. */
const TRUST_ROW = "mt-3 flex items-center gap-1.5 text-sm"

/**
 * Where the browser keeps the shape of the phone page from the last visit:
 * the label of each Mac and repository chip, and the text of each row under
 * them that showed. The skeleton draws the same chips and rows with clear
 * text, so they wrap to the same lines at any width, and the page does not
 * move at the swap.
 */
const PHONE_SHAPE = "new-thread-phone-shape"
type PhoneShape = {
  /** Empty when the page shows no pick of a Mac. */
  macs: string[]
  /** "Studio is off. …", or null. */
  away: string | null
  chips: string[]
  /** "Trust it on the Mac first", or null. */
  line: string | null
  /** The plan limit under the box, or null. */
  limit: string | null
}

const isLabels = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string")
const isLine = (value: unknown): value is string | null =>
  value === null || typeof value === "string"

/** The phone shape of the last visit, if it is whole. */
function recallPhoneShape(): PhoneShape | null {
  const shape = recall<Partial<PhoneShape>>(PHONE_SHAPE)
  if (shape === null) return null
  const { macs, away, chips, line, limit } = shape
  return isLabels(macs) &&
    isLine(away) &&
    isLabels(chips) &&
    isLine(line) &&
    isLine(limit)
    ? { macs, away, chips, line, limit }
    : null
}

/**
 * Saves the shape that the next visit opens with: the chips of the lists, and
 * the row of the first folder, which the page picks when it opens. Only
 * a shape that differs from the saved one is written.
 */
function useSavedPhoneShape(shape: PhoneShape | null) {
  const text = React.useMemo(
    () => (shape === null ? null : JSON.stringify(shape)),
    [shape],
  )
  React.useEffect(() => {
    if (text === null) return
    if (JSON.stringify(recallPhoneShape()) === text) return
    remember(PHONE_SHAPE, JSON.parse(text))
  }, [text])
}

/**
 * A chip as a bar: the fill runs under its clear border, so the bar has the
 * size of the chip. A plain box, as Skeleton owns its shape: the fill is the
 * one of Skeleton.
 */
function ChipBar({ label }: { label: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        CHIP_BOX,
        "animate-pulse border-transparent bg-muted text-transparent motion-reduce:animate-none",
      )}
    >
      <span className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </div>
  )
}

/** A row under the chips as a bar. Its clear text wraps as the row wraps. */
function LineBar({ text }: { text: string }) {
  return (
    <p aria-hidden className={TRUST_ROW}>
      <Skeleton render={<span />} className="size-4 shrink-0" />
      <span className="relative min-w-0 text-transparent">
        {text}
        <Skeleton render={<span />} className="absolute inset-0" />
      </span>
    </p>
  )
}

/** The phone page while the runner loads, in the shape of the phone page. */
function PhoneNewThreadSkeleton() {
  const [shape] = React.useState(recallPhoneShape)
  const { draft } = useNewThreadEntry("/threads/new")
  const box = React.useRef<HTMLDivElement>(null)
  const [hasDraft, setHasDraft] = React.useState(false)
  React.useLayoutEffect(() => {
    const node = box.current
    if (node === null) return
    const height = draftHeight(draft, node.offsetWidth)
    node.style.height = height === null ? "" : `${height}px`
    setHasDraft(height !== null)
  }, [draft])
  const chips = shape !== null && shape.chips.length > 0 ? shape.chips : null
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PhoneHeaderSkeleton />
      <div className="flex min-h-0 flex-1 flex-col px-4">
        <div className={MAC_PART}>
          {shape !== null && shape.macs.length > 0 && (
            <>
              <span className={SECTION}>
                <Skeleton className="h-3 w-14" />
              </span>
              <div className={MAC_CHIPS}>
                {shape.macs.map((label, index) => (
                  <ChipBar key={index} label={label} />
                ))}
              </div>
            </>
          )}
          {typeof shape?.away === "string" && <LineBar text={shape.away} />}
        </div>
        <span className={SECTION}>
          <Skeleton className="h-3 w-20" />
        </span>
        <div className={PHONE_CHIPS}>
          {chips === null
            ? CHIP_SKELETONS.map((bar) => (
                <div key={bar} className={bar}>
                  <Skeleton className="size-full" />
                </div>
              ))
            : chips.map((label, index) => (
                // Two folders can share a label, and the list keeps its order.
                <ChipBar key={index} label={label} />
              ))}
        </div>
        {chips !== null && typeof shape?.line === "string" && (
          <LineBar text={shape.line} />
        )}
      </div>
      <div className={cn(composerColumn, PHONE_COMPOSER)}>
        <div className="flex flex-col gap-1.5">
          <div ref={box} className="h-23 overflow-hidden rounded-2xl">
            <Skeleton className="size-full" />
          </div>
          {/* The box of a draft has the line of the limit in it. */}
          {!hasDraft && typeof shape?.limit === "string" && (
            <p aria-hidden className="px-3 text-xs">
              <Skeleton
                render={<span />}
                className="box-decoration-clone text-transparent"
              >
                {shape.limit}
              </Skeleton>
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

/** The chip that adds a folder, as the row of the menu names it. */
const CHOOSE_LABEL = "Choose a folder…"

/** The label over the repository chips of the phone page (round 12). */
const SECTION =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- 12.5px, the section label of the round 12 phone, between two steps of the scale
  "mt-0.5 flex h-7 items-center text-[12.5px] font-semibold text-muted-foreground"

/**
 * The longest wait for the stream of a new thread before the page opens it
 * anyway. The view then shows its skeleton until the stream answers.
 */
const PRIME_TIMEOUT_MS = 1500

/**
 * The machine of a new thread. From a door, and in the shell for a machine that
 * the owner added, it can be any machine. `key`: the key of its source.
 */
const machineWords = (key: string) =>
  atDoor || isOther(key) ? "that machine" : "the Mac"

/** The phone cannot add a folder, and "No project" cannot start there. */
const noStart = (why: string, machine: string) =>
  `No repository yet, and ${why}. Start the first thread on ${machine}.`

/**
 * This page has no trust dialog for the folder. The app trusts one of an added
 * machine in its settings. A phone cannot: the machine trusts it first.
 */
const trustOn = (key: string) =>
  shell !== undefined && isOther(key)
    ? "Trust it in Settings, Repositories first"
    : `Trust it on ${machineWords(key)} first`

/**
 * The phone has no setup dialog: a thread starts with no setup, and the
 * Mac approves the script (runner issue 30).
 */
const setupOn = (key: string) =>
  `Approve the setup script on ${machineWords(key)} first`

/** The text of a refusal or a failed request. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The thread did not start."
}

/**
 * The first message waits for a machine that does not answer (no server spec
 * 5.5). The keys of the field stand beside it, so it is short.
 */
const waitsFor = (name: string) => `The message waits for ${name}.`

/** The machine never said its branch, so no chip names the checkout. */
const IN_CHECKOUT = "It starts in the checkout."

/**
 * The app keeps no message for a machine that the owner added over SSH, so Send
 * is off. The chip above the line has the name.
 */
const NO_ANSWER = "It does not answer."

const NO_PROVIDERS: never[] = []

/** The setup steps of a folder, and the id of its repository. */
type Steps = { id: string; setup: RepositorySetup }

/** The owner trusts the folder of a send. `steps`: what the send asks next. */
type Trusted = { steps: Steps | null }

/** `trusted`: the owner answered the trust dialog already. */
type SendOptions = { asFile?: boolean; trusted?: Trusted }

/** What the Mac must do first, or that it is off. */
type MacLine = { slot: string; text: string; Icon: typeof WifiOffIcon }

/** What the Mac must do before a phone starts a thread in a folder. */
function macLineOf(
  item: RepositoryItem,
  trusted: readonly string[],
  setup: { setup: RepositorySetup } | null,
  /** The key of its source. */
  machine: string,
  pick: BranchPick,
): MacLine | null {
  const step = sendStep(item, trusted, setup, pick)
  if (step === "start") return null
  return step === "trust"
    ? {
        slot: "new-thread-trust-on-mac",
        text: trustOn(machine),
        Icon: ShieldAlertIcon,
      }
    : {
        // The thread starts with no setup: the line says where to approve it.
        slot: "new-thread-setup-on-mac",
        text: setupOn(machine),
        Icon: ShieldAlertIcon,
      }
}

function MacRow({ line }: { line: MacLine }) {
  const { Icon } = line
  return (
    <p data-slot={line.slot} className={cn(TRUST_ROW, "text-muted-foreground")}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {line.text}
    </p>
  )
}

/**
 * The same line under the chips of a wide window. The chips leave too little
 * room beside them, so it has a row of its own and wraps.
 */
function MacNote({ line }: { line: MacLine }) {
  const { Icon } = line
  return (
    <p
      data-slot={line.slot}
      className="flex items-start gap-1.5 px-3 text-xs text-muted-foreground"
    >
      <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">{line.text}</span>
    </p>
  )
}

/** A machine in the place chip. */
const macChoice = ({ id, name, state }: RunnerOption): PlaceChoice => ({
  value: id,
  label: name,
  icon: <LaptopIcon aria-hidden />,
  ...(state === "offline" && { note: "Offline" }),
})

type PageProps = {
  path: NewThreadPath
  client: ProtocolClient
  settings: SettingsPort
  /** The folder dialog. Null: the window has none. */
  chooseFolder: ChooseFolder | null
  /** True when the source did not answer the loader. */
  down: boolean
}

/** What the page opened with, and the history entry of now. */
type Opened = {
  session: UnsentSession
  entry: ReturnType<typeof useNewThreadEntry>
}

/**
 * The new thread page. The runner of the page answers. The page can be at its
 * door, on another device. Each unsent thread has a page of its own (draft
 * threads spec 5).
 */
export function ProtocolNewThreadPage(page: PageProps) {
  const entry = useNewThreadEntry(page.path)
  const session = useUnsentSession(entry)
  const props = { ...page, entry, session }
  return atDoor || shell !== undefined ? (
    <OnMachines key={session.id} {...props} />
  ) : (
    <OnRunner key={session.id} {...props} />
  )
}

function OnRunner({ down, ...page }: PageProps & Opened) {
  const facts = useRunnerFacts({ ...page, down, away: false })
  return (
    <FileViewerProvider>
      <NewThreadPage {...page} facts={facts} />
    </FileViewerProvider>
  )
}

/** At a door and in the shell, a thread can start on each machine it follows. */
function OnMachines({
  down,
  client: home,
  chooseFolder,
  ...page
}: PageProps & Opened) {
  const { settings } = page
  const { kept } = page.session
  const { startIn } = page.entry.state
  const views = useRunnerViews()
  // A machine that is off runs the model of the draft too.
  const [guessFrom] = React.useState<SettingsPort>(() => ({
    ...settings,
    read: pagePicks(settings, kept).read,
  }))
  const { machine, client, facts } = useDoorFacts({
    client: home,
    settings: guessFrom,
    down,
    isAway: (key) => isAway(views.get(key) ?? RUNNER_OK, key),
    // A machine that this device follows no longer gives the home.
    opensOn:
      kept === null && startIn === undefined
        ? undefined
        : (otherMachines.at(kept?.machine ?? startIn?.source ?? HOME)?.runner ??
          HOME),
  })
  const remote = atDoor || isOther(machine)
  return (
    <MachineProvider value={machine}>
      <FileViewerProvider>
        <NewThreadPage
          {...page}
          client={client}
          // The dialog shows the folders of this Mac.
          chooseFolder={remote ? null : chooseFolder}
          remote={remote}
          facts={facts}
        />
      </FileViewerProvider>
    </MachineProvider>
  )
}

/** The folder that a press asks for, or null: the folder used last. */
function openingItem(
  { noFolder, startIn }: Opened["entry"]["state"],
  machine: string,
): RepositoryItem | null {
  if (noFolder === true) return NO_FOLDER
  // A folder path of one machine means nothing at another one.
  if (startIn === undefined || startIn.source !== machine) return null
  return startIn.folder === undefined
    ? NO_FOLDER
    : itemOf(startIn.folder, startIn.repository)
}

function NewThreadPage({
  path,
  client,
  settings,
  chooseFolder,
  facts,
  session,
  entry,
  remote = false,
}: Omit<PageProps, "down"> &
  Opened & {
    facts: RunnerFacts
    /**
     * The thread starts on a Mac that this page is not on: the runner whose
     * door serves the page, or one that the owner added. No trust dialog and no
     * script dialog opens here: only the socket of that machine answers them
     * (runner rule 9). The owner trusts a folder of an added machine in Settings,
     * Repositories. A browser can add a folder with its trust in one step
     * (`AddAtDoorDialog`), while the runner that serves it lets it.
     */
    remote?: boolean
  }) {
  const { kept: draft } = session
  const { missing, providersFailed, rows } = facts
  const machine = useMachineKey()
  const queries = useQueryClient()
  const listedProviders = facts.providers ?? NO_PROVIDERS
  // The loader does not wait for the providers, so the page can show first.
  // A read again after a failure resets the query to pending, so this keys on
  // a past error, as `repositoriesFailed` does: no bars while the reads fail.
  const providersLoading = facts.providers === undefined && !providersFailed
  const runner = facts.runner?.id ?? null
  const away = facts.runner?.away === true
  const summaries = facts.summariesOf(runner)
  const navigate = useNavigate()
  // The model picks follow the store, so a pick in Settings shows here at once.
  // They stop at a pick of this page, at a draft with a model, and at a send.
  const [modelPicks] = React.useState(() => pagePicks(settings, draft))
  const picks = React.useSyncExternalStore(
    modelPicks.subscribe,
    modelPicks.read,
  )

  const [text, setTextState] = React.useState(() =>
    draft === null ? "" : openingText(draft),
  )
  // A draft over the entry limit, with "Send as a file". A new word in the
  // field takes it away.
  const [large, setLarge] = React.useState<{
    message: string
    asFile: boolean
  } | null>(null)
  const setText = (next: string) => {
    setTextState(next)
    setLarge(null)
  }
  const listed = React.useMemo(
    () => repositoryItems(summaries, rows ?? []),
    [summaries, rows],
  )
  const trusted = React.useMemo(
    () =>
      trustedFolders(
        rows,
        repositoryItems(summaries).map((one) => one.folder),
      ),
    [rows, summaries],
  )
  // ⌥⌘N opens the page with "No project" picked, and ⌘N with the folder
  // used last. The key of the entry tells a second press from the first.
  const phone = useIsPhone()
  // The phone page and a remote page have no trust, setup or approval dialog.
  const noDialogs = phone || remote
  const { key: entryKey, startFocus = false, noFolder: opensNone } = entry.state
  // The folder of the chip: the folder used last when the page opens, then
  // the pick of the owner. A refetch that reorders the list does not move
  // it. A folder that the dialog gave shows before a thread has it.
  // A folder path of one machine means nothing at another one.
  const placeName = usePlaceName(listed)
  const [picked, setPicked] = React.useState<RepositoryItem | null>(
    () =>
      (draft === null
        ? openingItem(entry.state, machine)
        : draft.machine === machine && draft.folder) ||
      (listed[0] ?? null),
  )
  if (picked === null && listed[0] !== undefined) setPicked(listed[0])
  // "No project" was the pick, and it cannot start.
  const [wentBack, setWentBack] = React.useState(false)
  // The settings dialog and the address of the draft make entries too: only a
  // press has `startFocus`.
  const [openedKey, setOpenedKey] = React.useState(entryKey)
  if (entryKey !== openedKey) {
    setOpenedKey(entryKey)
    if (startFocus) {
      setWentBack(false)
      if (opensNone === true) setPicked(NO_FOLDER)
      else if (picked?.none === true) setPicked(listed[0] ?? null)
    }
  }
  const items =
    picked === null ||
    picked.none === true ||
    listed.some((i) => i.folder === picked.folder)
      ? listed
      : [picked, ...listed]
  const item =
    picked === null || picked.none === true
      ? picked
      : (listed.find((i) => i.folder === picked.folder) ?? picked)
  const [providerId, setProviderId] = React.useState(draft?.provider ?? null)
  const field = React.useRef<HTMLDivElement>(null)
  const folder = item === null || item.none === true ? null : item.folder
  const untrusted = folder !== null && needsTrust(folder, trusted)
  // The checkout or a new worktree. The pick of the owner is for one folder
  // of one machine. An open menu holds what it opened with.
  const branchAt = `${machine} ${folder ?? ""}`
  const {
    branch,
    known: branchKnown,
    failed: branchFailed,
    read: readBranch,
  } = useFolderBranch({
    client,
    machine,
    folder: untrusted ? null : folder,
    away,
  })
  const [branchPicked, setBranchPicked] = React.useState<BranchAt | null>(() =>
    draft?.branch && draft.folder !== null
      ? {
          at: `${draft.machine} ${draft.folder.folder}`,
          pick: draft.branch,
        }
      : null,
  )
  const [branchHeld, setBranchHeld] = React.useState<BranchAt | null>(null)
  // The place of a send that runs, or that got no answer. Its thread can work
  // in the checkout, and the chip must not move for it. It is no pick of the
  // owner, so the runner still checks it as a default.
  const [branchSent, setBranchSent] = React.useState(() =>
    sentPlace(session.id),
  )
  const ownPick = branchPicked?.at === branchAt ? branchPicked.pick : null
  const heldPick =
    [branchSent, branchHeld].find((held) => held?.at === branchAt)?.pick ?? null
  const branchPick = branchPickOf(branch, ownPick ?? heldPick)
  const [error, setError] = React.useState<string | null>(null)
  // The line of the runner that names a place, as the place changed before the
  // send. `chip`: what the chip showed first with the line.
  const [moved, setMoved] = React.useState<{
    line: string
    chip: string | null
  } | null>(null)
  const pickBranch = (pick: BranchPick) => {
    setBranchPicked({ at: branchAt, pick })
    if (moved !== null && moved.line === error) setError(null)
  }
  // After a failed read, the chip gives the owner a way to start the thread.
  const chipShows =
    branch !== null &&
    (branch !== undefined || ownPick !== null || branchFailed)
  // A later read can move the chip again, and the line then names an earlier
  // place. An open menu holds the chip, so the line waits for it.
  if (moved !== null && branchHeld?.at !== branchAt) {
    const chip = `${branchAt} ${chipShows ? branchChipLabel(branch ?? null, branchPick) : ""}`
    if (moved.line !== error) setMoved(null)
    else if (moved.chip === null) setMoved({ ...moved, chip })
    else if (moved.chip !== chip) {
      setMoved(null)
      setError(null)
    }
  }
  const branchChip = (
    trigger: React.ComponentProps<typeof BranchChip>["trigger"],
  ) =>
    !chipShows ? null : (
      <BranchChip
        key={branchAt}
        branch={branch ?? null}
        pick={branchPick}
        trigger={trigger}
        field={field}
        onOpenChange={(open) =>
          setBranchHeld(open ? { at: branchAt, pick: branchPick } : null)
        }
        onPick={pickBranch}
      />
    )
  const worktreeDefaults = branchPick.worktree ? branch?.defaults : undefined
  const providers = React.useMemo(
    () => providersAt(listedProviders, item, rows, worktreeDefaults),
    [listedProviders, item, rows, worktreeDefaults],
  )
  const provider = providers.find((p) => p.id === providerId) ?? providers[0]
  const [wantedMode, setPickedMode] = React.useState(draft?.mode ?? null)
  // A draft can name a mode or a provider that is no longer in the list. An
  // agent of a machine that is off can have no list of modes at all.
  const pickedMode =
    provider !== undefined &&
    (providerId === null || provider.id === providerId) &&
    (provider.modes.some(({ value }) => value === wantedMode) ||
      (provider.modes.length === 0 && facts.runner?.away === true))
      ? wantedMode
      : null
  // "No project" where it cannot start goes back to the folder used last, and
  // the line under the composer says why (no-folder threads spec 4.4).
  const noFolder = noFolderOff(provider)
  // The owner removed the picked folder from an added machine in Settings. The
  // home keeps the pick: a folder of its dialog is on no list yet.
  if (
    facts.namesFolders &&
    picked !== null &&
    picked.none !== true &&
    !listed.some((one) => one.folder === picked.folder)
  ) {
    setPicked(listed[0] ?? null)
    setPickedMode(null)
  }
  if (picked?.none === true && noFolder !== null) {
    setPicked(listed[0] ?? null)
    setWentBack(true)
  }
  // The phone has no folder dialog, so with no folder yet it opens on "No
  // project". It waits for the list of the machine, which can name one.
  if (
    phone &&
    picked === null &&
    !missing &&
    rows !== undefined &&
    provider !== undefined &&
    listed.length === 0 &&
    noFolder === null
  ) {
    setPicked(NO_FOLDER)
  }
  function pickProvider(id: string) {
    setWentBack(false)
    setProviderId(id)
    setPickedMode(null)
  }
  const mode = provider
    ? (pickedMode ?? repositoryMode(picks, item?.repository, provider))
    : null
  const providerPick = provider
    ? newThreadProviderPick(providers, provider)
    : null
  const chosenModel = provider ? lastModel(picks, provider) : null
  // The modes of an agent of a Mac that is off are not known: no pick.
  const modePick =
    provider && provider.modes.length > 0
      ? newThreadModePick(provider, mode)
      : null
  const modelPick = provider
    ? newThreadModelPick(
        provider,
        chosenModel,
        chosenModel === null ? undefined : picks.lastEfforts[provider.id],
      )
    : null
  /**
   * A pick is for the provider that shows: a draft can name one that is not in
   * the list any more.
   */
  function pickShown() {
    if (providerId === null || provider === undefined) return
    if (provider.id === providerId) return
    setProviderId(provider.id)
    setPickedMode(null)
  }
  function pickMode(next: string) {
    pickShown()
    setPickedMode(next)
  }
  function pickModel(next: string, option: string) {
    if (!provider || !modelPick) return
    const model = option === "effort" ? modelPick.value : next
    const effort =
      option === "effort"
        ? next
        : newThreadModelPick(provider, model, modelPick.effort?.value).effort
            ?.value
    pickShown()
    modelPicks.pick(provider.id, model, effort)
  }
  const reason =
    provider?.ready === false
      ? (provider.reason ?? "This provider is not ready.")
      : null
  const noProviders =
    facts.providers?.length === 0 ? "This runner has no providers." : null

  // The trust dialog of a send, which waits for the answer. Null: no trust.
  const [asking, setAsking] = React.useState<{
    answer: (trusted: Trusted | null) => void
  } | null>(null)
  // The trust step: the `POST` of the mark, and the line of a refusal that
  // keeps the dialog open.
  const [trusting, setTrusting] = React.useState(false)
  const [trustError, setTrustError] = React.useState<string | null>(null)
  // The setup step (runner issue 30): "Run this setup script?" before a
  // thread in a folder whose setup script the owner has not approved.
  const [settingUp, setSettingUp] = React.useState<
    (Steps & { answer: (start: boolean) => void }) | null
  >(null)
  const [setupError, setSetupError] = React.useState<string | null>(null)
  const [approving, setApproving] = React.useState(false)
  const setup =
    item === null || item.none === true ? null : setupOf(rows, item.folder)
  const macLine =
    item === null ? null : macLineOf(item, trusted, setup, machine, branchPick)
  // Nothing keeps a message for the machine.
  const keepsNone = isOther(machine) && outboxAt(machine) === null
  const awayText =
    facts.runner === null
      ? null
      : keepsNone
        ? NO_ANSWER
        : branch === undefined && !branchPick.worktree
          ? `${waitsFor(facts.runner.name)} ${IN_CHECKOUT}`
          : waitsFor(facts.runner.name)
  const awayLine: MacLine | null =
    away && awayText !== null
      ? {
          slot: "new-thread-mac-off",
          text: awayText,
          Icon: WifiOffIcon,
        }
      : null
  // With no trusted folder, "No project" is all that the machine offers.
  const folderLine: MacLine | null =
    isOther(machine) && !missing && !away && rows && listed.length === 0
      ? {
          slot: "new-thread-no-folder",
          text:
            shell === undefined
              ? "It has no trusted folder yet."
              : "No trusted folder yet. Add one in Settings, Repositories.",
          Icon: ShieldAlertIcon,
        }
      : null
  const phoneLine = macLine ?? folderLine
  const remoteLine = macLine ?? awayLine ?? folderLine
  // A refusal for a git shell setting with no approval (runner spec 5.11):
  // its line gets "Review", which opens the approval screen of the folder.
  const [unapproved, setUnapproved] = React.useState<{
    folder: string
    text: string
  } | null>(null)
  const [reviewing, setReviewing] = React.useState(false)
  // A second ⌘N or ⌥⌘N on an empty page puts the focus back in the field, as the
  // first one does (`autoFocus`). The first entry keeps the focus where the
  // field put it.
  const focusedKey = React.useRef(entryKey)
  React.useEffect(() => {
    if (focusedKey.current === entryKey) return
    focusedKey.current = entryKey
    if (startFocus) field.current?.focus()
  }, [entryKey, startFocus])

  // The files of the first message, as in the composer of a thread.
  const fileLimits = provider?.attachments ?? UNKNOWN_FILES
  const draftFiles = useDraftFiles({
    client,
    limits: fileLimits,
    onError: setError,
    keep: unsentFiles(session),
  })
  const { files } = draftFiles
  const editor = React.useRef<EditorHandle>(null)
  const viewFile = useFileViewer()
  const addFiles = (picked: File[]) =>
    editor.current?.insertFiles(draftFiles.add(picked))
  // The page can open during a send of its draft.
  const [sending, setSending] = React.useState(() => sendRuns(session.id))
  const page = useUnsentWrites(
    session,
    path,
    fieldsNow(),
    () => setSending(true),
    (end) => {
      setBranchSent(sentPlace(session.id))
      setSending(false)
      setError(end.error)
      if (end.moved === true) setMoved({ line: end.error, chip: null })
    },
  )
  // A provider that takes no files, picked after the files.
  const filesOff =
    files.length > 0 && provider !== undefined && fileLimits === false
      ? `${provider.label} takes no files. Remove them, or pick another provider.`
      : null
  // The words that "Send as a file" put up. They stay for the steps between
  // Send and the start (the trust and the setup dialog), and for a retry.
  const [words, setWords] = React.useState<WordsFile | null>(null)
  // What the owner wrote and picked. A default is not in it: one that loads
  // during a send is no change of the owner.
  const written = JSON.stringify([
    text,
    files.map(({ key }) => key),
    machine,
    folder,
    ownPick,
    providerId,
    wantedMode,
    picks.lastModels,
    picks.lastEfforts,
  ])
  // A page that closes stops the upload or the read of its send.
  const upload = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => upload.current?.abort(), [])

  /**
   * The page as it shows. Before the machine names its providers, and for a
   * pick of a draft that is not in the list, the draft keeps what it has: a
   * list that is late or short for a moment takes no pick from it.
   */
  function fieldsNow(): UnsentFields {
    const id = provider?.id ?? null
    const own = draft !== null && (id === null || id !== providerId)
    const model = modelPick?.value ?? null
    const wanted =
      providerId === null ? undefined : picks.lastModels[providerId]
    const lost =
      draft !== null &&
      providerId !== null &&
      wanted !== undefined &&
      (own || wanted !== model)
    return {
      text,
      files: files.map(({ key, name, type, bytes }) => ({
        key,
        name,
        type,
        bytes,
      })),
      machine,
      folder: item,
      branch: ownPick,
      provider: providerId ?? id,
      model: lost ? wanted : model,
      effort: lost
        ? (picks.lastEfforts[providerId] ?? null)
        : (modelPick?.effort?.value ?? null),
      mode:
        (draft === null ? pickedMode : wantedMode) ?? modePick?.value ?? null,
    }
  }

  /** The first message of now. Its long words are a file, once one is up. */
  function firstMessage(up: WordsFile | null): Draft {
    const message = draftOf({
      text: draftFiles.message(latest.current.text),
      attachments: draftFiles.refsNow(),
      notes: [],
    })
    return up !== null &&
      up.text === message.text &&
      Date.now() - up.at < PUT_AGAIN_AFTER_MS
      ? fileDraft(message, up.ref)
      : message
  }

  /** True when the message is over the entry limit: the line says so. */
  function tooLarge(message: Draft): boolean {
    const over = largeDraft(message, fileLimits)
    if (over !== null) setError(null)
    setLarge(over)
    return over !== null
  }

  const empty = text.trim() === "" && files.length === 0
  const ready =
    item !== null &&
    runner !== null &&
    provider?.ready === true &&
    !(away && keepsNone) &&
    draftFiles.hold === null &&
    filesOff === null &&
    !sending

  // The page as it shows now, for a send that waits.
  const view = {
    text,
    written,
    // What the chip shows. The runner checks it before it makes the thread.
    place: chipShows ? chipPlace(branch, branchPick, ownPick !== null) : null,
    ready: ready && !empty,
    client,
    machine,
    item,
    runner,
    folder,
    branchAt,
    untrusted,
    setup,
    words,
    branch,
    readBranch,
    // The runner says nothing of a folder with no trust. "This checkout" needs
    // no read once the owner picked it, and a machine that is off answers none.
    needsBranch:
      (untrusted || !branchKnown) && !away && ownPick?.worktree !== false,
    wants: ownPick ?? heldPick,
    provider,
    listedProviders,
    rows,
    picks,
    chosenModel,
    mode,
  }
  const latest = React.useRef(view)
  React.useLayoutEffect(() => {
    latest.current = view
  })

  /** Opens the trust dialog. Null: the owner said no, or the trust failed. */
  function askTrust(): Promise<Trusted | null> {
    setTrustError(null)
    setSending(false)
    return new Promise((answer) => setAsking({ answer }))
  }

  /** Opens the setup dialog. False: no thread starts. */
  function askSetup(steps: Steps): Promise<boolean> {
    setSetupError(null)
    setSending(false)
    return new Promise((answer) => setSettingUp({ ...steps, answer }))
  }

  /** A send of the page. What it shows at the press stays until it ends. */
  async function send(options?: SendOptions) {
    if (!latest.current.ready) return
    modelPicks.hold()
    try {
      await runSend(options)
    } finally {
      // A send with no answer goes again as it is.
      if (page.retry() === null) modelPicks.release()
    }
  }

  /**
   * Each send of the page. It does all its waits: the trust, the uploads, the
   * branch when no chip shows, and the setup. After the last wait, it compares
   * the message with the one at the press, and it starts the thread or says why
   * not. A new wait goes before that compare.
   */
  async function runSend({
    asFile = false,
    trusted: answered,
  }: SendOptions = {}) {
    const press = latest.current
    const { client, folder: at } = press
    const asksTrust = press.untrusted && answered === undefined
    if (!press.ready || (asksTrust && noDialogs)) return
    let up = press.words
    // Before the dialogs, so none asks for a message that cannot go.
    if (asFile) setLarge(null)
    else if (tooLarge(firstMessage(up))) return
    setError(null)
    const trust = asksTrust ? await askTrust() : answered
    if (trust === null || !page.here()) return

    const abort = new AbortController()
    upload.current = abort
    setSending(true)
    // A send that stops anyway reads nothing and asks nothing.
    const changed = () => latest.current.written !== press.written
    let { place } = press
    let failed: string | null = null
    try {
      failed = await draftFiles.putAgain(abort.signal)
      if (failed === null && asFile) {
        up = await wordsFile(client, firstMessage(null).text, abort.signal)
        setWords(up)
      }
      if (failed === null && place === null && !changed()) {
        const { needsBranch, readBranch, branch, wants } = latest.current
        const there =
          at !== null && needsBranch
            ? await readBranch(at, abort.signal)
            : (branch ?? null)
        place = { branch: there, pick: branchPickOf(there, wants) }
      }
    } catch (failure) {
      failed = reasonOf(failure)
    }
    // The setup step is for a worktree, so the place comes first.
    const steps = trust === undefined ? latest.current.setup : trust.steps
    if (
      failed === null &&
      page.here() &&
      !noDialogs &&
      steps?.setup.approved === false &&
      place?.pick.worktree === true &&
      !changed() &&
      !(await askSetup(steps))
    )
      return
    setSending(false)
    // The page closed during a wait: the draft stays.
    if (!page.here()) return
    // A change comes before a failure: the next Send can need no read.
    if (changed())
      setError("The message changed before it went. Send it again.")
    else if (failed !== null || place === null) setError(failed)
    else await start(place, up)
  }

  /** Starts the thread with the values of now. No wait comes before the command. */
  async function start(place: SendPlace, up: WordsFile | null) {
    const {
      client,
      machine,
      item,
      runner,
      provider,
      listedProviders,
      rows,
      picks,
      chosenModel,
      mode,
    } = latest.current
    if (item === null || runner === null || provider === undefined) return
    const message = firstMessage(up)
    if (tooLarge(message)) return
    // The read can give another place than the page had at the press, and the
    // default effort is a setting of the place.
    const [there = provider] = providersAt(
      [listedProviders.find(({ id }) => id === provider.id) ?? provider],
      item,
      rows,
      place.pick.worktree ? place.branch?.defaults : undefined,
    )
    const effort = newThreadModelPick(
      there,
      chosenModel,
      chosenModel === null ? undefined : picks.lastEfforts[provider.id],
    ).effort?.value
    const command = createOrRetry(page.retry(), {
      runner,
      place: placeOf(item),
      pick: place.pick,
      expects: place.expects,
      provider: there,
      model: chosenModel ?? there.defaultModel,
      ...(effort ? { effort } : {}),
      mode,
      text: message.text,
      attachments: message.attachments ?? [],
    })
    if (command === null) return
    const held = { at: latest.current.branchAt, pick: place.pick }
    setBranchSent(held)
    for (const { ref, file } of draftFiles.filesNow()) {
      if (ref !== null && file !== null)
        keepSentFile(queries, command.thread, ref.id, file)
    }
    setSending(true)
    setError(null)
    setUnapproved(null)
    // No list names the new thread yet, so the link names its machine.
    const at = machine === HOME ? {} : { machine: runner }
    let waits = false
    const sent = await page.sending()
    if (sent === null) return
    try {
      const receipt = await client.command(command)
      waits = receipt.state === "waiting"
      // A refusal is an answer: the runner made no thread, and keeps the
      // refusal for this id, so the next Send makes a new command.
      sent(
        receipt.state === "refused"
          ? {
              error: receipt.reason.message,
              moved: receipt.reason.code === REFUSAL.placeMoved,
            }
          : { thread: command.thread, search: at },
      )
      if (receipt.state === "refused") {
        setBranchSent(null)
        const { branch: there } = receipt.reason
        if (there !== undefined && item.none !== true)
          await showFolderBranch(queries, machine, item.folder, there)
        setSending(false)
        // The mark is gone, or the runner read another path than the page.
        // The Mac asks again. The phone has no dialog: it shows the reason.
        if (receipt.reason.code === REFUSAL.folderUntrusted && !noDialogs) {
          facts.readAgain(queries)
          const trusted = await askTrust()
          if (trusted !== null) await send({ trusted })
          return
        }
        if (
          receipt.reason.code === REFUSAL.gitCommandUnapproved &&
          item.none !== true
        ) {
          setUnapproved({ folder: item.folder, text: receipt.reason.message })
        }
        setError(receipt.reason.message)
        if (receipt.reason.code === REFUSAL.placeMoved)
          setMoved({ line: receipt.reason.message, chip: null })
        return
      }
    } catch (failure) {
      // The next Send must be the same thread, because this one can have
      // started. With no branch known, the page has no place to hold.
      const known = place.branch === null ? null : held
      setBranchSent(known)
      sent({ error: reasonOf(failure) }, { command, place: known })
      setError(reasonOf(failure))
      setSending(false)
      return
    }
    // The owner is on another page: the thread is in the list.
    if (!page.here()) return
    // The thread takes the place of this page in the history, so Back goes to
    // the screen before it and not to an empty form.
    if (waits && keepsCommands) {
      // The machine did not make the thread, so no stream is there. The
      // message waits on this device, and the page of the thread shows it.
      setSending(false)
      setText("")
      draftFiles.clear()
      void navigate({
        to: "/threads/$threadId",
        params: { threadId: command.thread },
        search: at,
        replace: true,
      })
      return
    }
    // The page reads the stream of the new thread up to `live` before it
    // opens it, so the thread view draws the thread in its first frame and
    // no skeleton shows between the send and the stream. The send stays in
    // its sending state while it waits: about 30ms on this Mac.
    const primed = await primeThreadLog(
      client.thread(command.thread),
      PRIME_TIMEOUT_MS,
    )
    if (!page.here()) return
    if (primed !== null) handOffPrimedLog(command.thread, primed)
    setSending(false)
    const first = heldMessageOf(command)
    if (first !== null) {
      handOffFirstMessage(command.thread, {
        command: first,
        state: waits ? "held" : "accepted",
        reason: null,
        place: "turn",
      })
    }
    setText("")
    draftFiles.clear()
    // The thread page glides the box from here to its foot (send-motion).
    if (!phone && pageRoot.current !== null) {
      depart(pageRoot.current, command.thread)
    }
    void navigate({
      to: "/threads/$threadId",
      params: { threadId: command.thread },
      search: at,
      replace: true,
    })
  }

  /** "Approve and start": the hash that the dialog showed. */
  async function approveSetup(
    { id, answer }: NonNullable<typeof settingUp>,
    hash: string,
  ) {
    if (approving) return
    setApproving(true)
    setSetupError(null)
    const outcome = await approveSetupHash(() => client.approveSetup(id, hash))
    setApproving(false)
    facts.readAgain(queries)
    if (outcome.kind === "stay") {
      setSetupError(outcome.message)
      return
    }
    setSettingUp(null)
    if (outcome.kind === "close") {
      setError(outcome.message)
      field.current?.focus()
    }
    answer(outcome.kind === "start")
  }

  /**
   * "Trust and start": the mark on the runner, with the setup steps that the
   * dialog showed. Steps that it did not show, or that changed after it, get
   * the setup dialog, so the owner reads them first.
   */
  async function trustNow(folder: string, shown: RepositorySetup | null) {
    if (trusting) return
    setTrusting(true)
    setTrustError(null)
    const answer: { row: Repository | null } = { row: null }
    let outcome = await trustFolder(folder, async (path) => {
      answer.row = await client.addRepository(path, true)
    })
    const { row } = answer
    const setup = row?.setup ?? null
    const approves = shown !== null && !shown.approved
    if (outcome.kind === "start" && row !== null && approves) {
      const { id } = row
      outcome = await approveSetupHash(() =>
        client.approveSetup(id, shown.hash),
      )
    }
    setTrusting(false)
    facts.readAgain(queries)
    if (outcome.kind === "stay") {
      setTrustError(outcome.message)
      return
    }
    setAsking(null)
    if (outcome.kind === "close") {
      setError(outcome.message)
      field.current?.focus()
      asking?.answer(null)
      return
    }
    const approved = approves && shown.hash === setup?.hash
    asking?.answer({
      steps:
        row === null || setup === null || approved
          ? null
          : { id: row.id, setup },
    })
  }

  /** Another Mac: the draft stays on the same repository, if it is there. */
  function pickMac(id: string) {
    if (id === runner) return
    const there = repositoryItems(facts.summariesOf(id))
    const same =
      item?.repository === undefined
        ? undefined
        : there.find((one) => one.repository === item.repository)
    facts.pickRunner(id)
    // The file of the words is at the other machine.
    setWords(null)
    setWentBack(false)
    setPicked(item?.none === true ? item : (same ?? there[0] ?? null))
    setProviderId(null)
    setPickedMode(null)
    setError(null)
  }

  // A browser types the path of a folder. The runner that serves the page takes
  // it only while the owner lets paired devices add one.
  const addsAtDoor = useAddsAtDoor(machine)
  const [adding, setAdding] = React.useState(false)
  const added = React.useRef(false)
  const addOpener = React.useRef<HTMLButtonElement>(null)
  const openAdd = () => {
    added.current = false
    setAdding(true)
  }
  const addDialog = (
    <AddAtDoorDialog
      open={adding}
      onOpenChange={setAdding}
      onAdded={({ folder: at, repository }) => {
        added.current = true
        setWentBack(false)
        setPicked(itemOf(at, repository ?? undefined))
      }}
      finalFocus={() => (added.current ? field.current : addOpener.current)}
    />
  )

  async function choose() {
    if (chooseFolder === null) return
    let folder: string | null = null
    try {
      folder = await chooseFolder()
    } catch (failure) {
      setError(reasonOf(failure))
    }
    if (folder !== null) {
      setWentBack(false)
      setPicked(folderItem(folder))
      setPickedMode(null)
    }
    field.current?.focus()
  }

  // The phone (spec 5.12): the repository as chips over the composer, and
  // a sheet for the list of each pick. It has no folder dialog and no
  // trust dialog: a new folder and its trust start on the Mac.
  const first = listed[0]
  // The label of each chip under "Repository", also the one of the add.
  // Two folders with one name show their parent folder, as in the list.
  const named = [NO_FOLDER, ...listed].map((one) =>
    one.none === true ? one : { ...one, label: placeName(one) ?? one.label },
  )
  const chipLabels = named.map((one) => one.label)
  if (addsAtDoor === true) chipLabels.push(CHOOSE_LABEL)
  const chipText = chipLabels.join("\n")
  // A runner that is down says nothing of the list, so the last shape stays.
  // The trust line under the chips. The skeleton keeps the row, so the chips
  // do not jump.
  const firstLine =
    first === undefined
      ? (folderLine?.text ?? null)
      : (macLineOf(first, trusted, null, machine, CHECKOUT)?.text ?? null)
  // A plan limit of the provider that is close or reached.
  const { limits: planLimits, now: limitsNow } = usePlanLimitsRead()
  const limit =
    provider === undefined || planLimits === undefined
      ? null
      : limitLine(planLimits, provider.id, limitsNow)
  const limitText = limit?.text ?? null
  const awayLineText = awayLine?.text ?? null
  const macs = facts.runners
    .map(({ name, state }) => (state === "offline" ? `${name} Offline` : name))
    .join("\n")
  const phoneShape = React.useMemo<PhoneShape | null>(
    () =>
      // A draft can have another machine than the next visit.
      !phone || missing || draft !== null
        ? null
        : {
            macs: macs.includes("\n") ? macs.split("\n") : [],
            away: awayLineText,
            chips: chipText.split("\n"),
            line: firstLine,
            limit: limitText,
          },
    [phone, missing, draft, macs, awayLineText, chipText, firstLine, limitText],
  )
  useSavedPhoneShape(phoneShape)
  const composerSlot = React.useRef<HTMLDivElement>(null)
  const pageRoot = React.useRef<HTMLDivElement>(null)
  // Only the socket of the Mac answers the approvals: the phone keeps the
  // refusal text alone.
  const canReview = useGitCommandReview(
    client,
    unapproved?.folder,
    !noDialogs && unapproved !== null && unapproved.text === error,
  )
  const errorLine =
    reason ??
    noProviders ??
    filesOff ??
    (large !== null ? (
      <LargeDraftError
        large={large}
        pending={sending}
        onSendAsFile={() => void send({ asFile: true })}
      />
    ) : null) ??
    (error !== null && canReview ? (
      <>
        <span className="min-w-0 flex-1 basis-64">{error}</span>
        {/* The line is red, and the outline button takes the color of
            its parent: this span gives it the text color, as Retry has. */}
        <span className="shrink-0 text-foreground">
          <Button
            size="xs"
            variant="outline"
            data-slot="git-command-review"
            onClick={() => setReviewing(true)}
          >
            Review
          </Button>
        </span>
      </>
    ) : (
      error
    )) ??
    draftFiles.problem ??
    facts.problem ??
    (wentBack && noFolder !== null
      ? `${noFolder}, so “No project” is off.`
      : null)
  // The next visit opens on the first folder of the list, the first
  // provider, and the default mode, so a hand pick of any of them
  // saves no box. The model pick is in the settings, so the next visit
  // opens with it. A draft has each pick of its own.
  const handPicked =
    draft !== null ||
    (picked !== null && picked.folder !== first?.folder) ||
    (providerId !== null && providerId !== providers[0]?.id) ||
    pickedMode !== null
  useSavedBox(
    DESKTOP_BOX,
    () =>
      composerSlot.current?.querySelector<HTMLElement>("[data-slot=composer]"),
    !phone &&
      !missing &&
      !handPicked &&
      errorLine === null &&
      text === "" &&
      files.length === 0 &&
      limit === null,
  )
  // An error does not come back with the page.
  useDraftBox(empty || error !== null ? null : session.id, composerSlot)
  const [foldersOpen, setFoldersOpen] = React.useState(false)
  // The slash commands and the files of the picked folder, which a thread
  // gets from its own state (thread protocol 5.27).
  const providerKey = provider?.id
  const { data: commands } = useQuery({
    queryKey: [
      "protocol",
      "folder-commands",
      machine,
      providerKey ?? null,
      folder,
    ],
    queryFn: ({ signal }) =>
      providerKey === undefined
        ? []
        : client.folderCommands(providerKey, folder, signal),
    enabled: !remote && providerKey !== undefined && item !== null,
    refetchOnMount: "always",
  })
  const composerFiles = {
    ...(fileLimits === false ? {} : { files: { add: addFiles } }),
    attachments: files.some(isMedia) && (
      <DraftFileTiles
        files={files}
        onOpen={(file) =>
          viewFile?.(files.map(draftViewFile), files.indexOf(file))
        }
        onRetry={draftFiles.retry}
        onRemove={(key) => {
          draftFiles.remove(key)
          editor.current?.removeFile(key)
          field.current?.focus()
        }}
      />
    ),
    note: limit !== null && <PlanLimitLine limit={limit} />,
  }
  const renderField: NonNullable<ComposerShellProps["field"]> = (shell) => (
    <ThreadEditor
      {...shell}
      fieldRef={field}
      value={text}
      onChange={setText}
      phone={phone}
      autoFocus={!phone}
      addFiles={addFiles}
      files={draftFiles}
      handleRef={editor}
      {...(commands === undefined ? {} : { commands })}
      {...(folder === null || remote
        ? {}
        : {
            filesFolder: folder,
            findFiles: (q: string, signal: AbortSignal) =>
              client
                .folderFiles(folder, q, signal)
                .then((answer) => answer.files),
          })}
      label="Task"
      placeholder={phone ? "What should the agent do?" : "Describe the task"}
    />
  )

  // On the phone a pick opens its list in a sheet.
  const PickHere = phone ? PhonePick : Pick
  const optionPicks = providersLoading ? (
    // The picks as bars while the providers load, so the foot wraps as it
    // will with them, and the box keeps its height.
    <Bars bars={PICK_BARS} />
  ) : (
    providerPick &&
    modelPick && (
      <>
        <PickHere
          pick={providerPick}
          label="Provider"
          field={field}
          onPick={pickProvider}
        />
        {modePick && (
          <PickHere
            pick={modePick}
            label="Mode"
            field={field}
            icon={<ShieldIcon className="size-3.5" />}
            onPick={pickMode}
          />
        )}
        <PickHere
          pick={modelPick}
          label="Model"
          field={field}
          onPick={pickModel}
        />
      </>
    )
  )

  if (phone) {
    // The machine can still name folders that no thread ran in.
    const settled = facts.problem === null && !missing
    const phoneBranch = branchChip({ className: PHONE_BRANCH })
    return (
      <div data-screen="new-thread" className="flex h-full min-h-0 flex-col">
        <PhoneHeader
          title="New thread"
          line={
            facts.runner === null ? undefined : (
              <span className="min-w-0 truncate">
                Runs on {facts.runner.name}
              </span>
            )
          }
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
          <div className={MAC_PART}>
            {facts.runners.length > 1 && (
              <>
                <h2 className={SECTION}>Runs on</h2>
                <RadioGroup
                  value={runner}
                  aria-label="Runs on"
                  data-slot="new-thread-macs"
                  className={MAC_CHIPS}
                  onValueChange={(id) => pickMac(id as string)}
                >
                  {facts.runners.map((mac) => (
                    <Radio.Root
                      key={mac.id}
                      value={mac.id}
                      nativeButton
                      render={<button type="button" aria-label={mac.name} />}
                      className={PICK_CHIP}
                    >
                      <LaptopIcon aria-hidden className="size-4" />
                      <span className="truncate">{mac.name}</span>
                      {mac.state === "offline" && (
                        <span className="text-muted-foreground">Offline</span>
                      )}
                    </Radio.Root>
                  ))}
                </RadioGroup>
              </>
            )}
            {awayLine !== null && <MacRow line={awayLine} />}
          </div>
          {listed.length === 0 && !settled ? null : listed.length === 0 &&
            noFolder !== null &&
            addsAtDoor !== true ? (
            <p
              data-slot="new-thread-no-repository"
              className="m-auto max-w-64 text-center text-sm text-muted-foreground"
            >
              {noStart(
                `“No project” is off: ${noFolder}`,
                machineWords(machine),
              )}
            </p>
          ) : (
            <>
              <h2 className={SECTION}>Repository</h2>
              <div className={PHONE_CHIPS}>
                <RadioGroup
                  value={item?.folder ?? null}
                  aria-label="Repository"
                  data-slot="new-thread-repositories"
                  // The chip of the add wraps with the others, and is no radio.
                  className="contents"
                  onValueChange={(folder) => {
                    const choice = named.find((one) => one.folder === folder)
                    if (choice === undefined) return
                    setWentBack(false)
                    setPicked(choice)
                    setPickedMode(null)
                  }}
                >
                  {named.map((choice) => (
                    <Radio.Root
                      key={choice.folder}
                      value={choice.folder}
                      nativeButton
                      disabled={choice.none === true && noFolder !== null}
                      render={
                        <button type="button" aria-label={choice.label} />
                      }
                      title={choice.none === true ? undefined : choice.folder}
                      className={PICK_CHIP}
                    >
                      {choice.none === true ? (
                        <NoFolderMark />
                      ) : (
                        <RepoMark
                          label={choice.label}
                          repository={choice.repository}
                          className="size-4"
                        />
                      )}
                      <span className="truncate">{choice.label}</span>
                    </Radio.Root>
                  ))}
                </RadioGroup>
                {addsAtDoor === true && (
                  <button
                    ref={addOpener}
                    type="button"
                    data-slot="new-thread-choose-folder"
                    className={PICK_CHIP}
                    onClick={openAdd}
                  >
                    <FolderOpenIcon
                      aria-hidden
                      className="size-4 text-muted-foreground"
                    />
                    {CHOOSE_LABEL}
                  </button>
                )}
              </div>
              {phoneBranch !== null && (
                <>
                  <h2 className={cn(SECTION, "mt-2")}>Branch</h2>
                  <div className="flex">{phoneBranch}</div>
                </>
              )}
              {phoneLine !== null && <MacRow line={phoneLine} />}
            </>
          )}
          {machine === HOME && <AddOnMacLine className="mt-3 text-sm" />}
        </div>
        <div
          ref={composerSlot}
          data-slot="new-thread-composer"
          className={cn(composerColumn, PHONE_COMPOSER)}
        >
          <ComposerShell
            field={renderField}
            onSubmit={() => void send()}
            placeholder="What should the agent do?"
            label="Task"
            empty={empty}
            send={{ pending: sending, ready: ready && !untrusted }}
            phone
            className={PHONE_BOX}
            {...composerFiles}
            options={optionPicks}
            error={errorLine}
          />
        </div>
        {addDialog}
      </div>
    )
  }

  return (
    <div
      ref={pageRoot}
      data-screen="new-thread"
      className="flex h-full min-h-0 flex-col"
    >
      <NewThreadBar item={item} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className={LIFTED}>
          <NewThreadHero />
          <div ref={composerSlot} data-slot="new-thread-composer">
            <ComposerShell
              field={renderField}
              onSubmit={() => void send()}
              placeholder="Describe the task"
              label="Task"
              empty={empty}
              send={{
                pending: sending,
                ready: ready && !(remote && untrusted),
                // No press of Send is dead: with no folder it opens the list.
                ...(item === null &&
                  !missing && {
                    label: "Pick a folder first",
                    first: () => setFoldersOpen(true),
                  }),
              }}
              className={LIFTED_BOX}
              {...composerFiles}
              options={optionPicks}
              error={errorLine}
            />
          </div>
          <div className="relative">
            <div data-slot="new-thread-context" className={CONTEXT_ROW}>
              <RepositoryChip
                items={items}
                value={item}
                open={foldersOpen}
                onOpenChange={setFoldersOpen}
                field={field}
                noFolderOff={noFolder}
                onPick={(next) => {
                  setWentBack(false)
                  setPicked(next)
                  setPickedMode(null)
                }}
                onChoose={
                  addsAtDoor === true
                    ? openAdd
                    : chooseFolder === null
                      ? null
                      : () => void choose()
                }
                chooseOff={addsAtDoor === false}
                trigger={addOpener}
              />
              <ChipRule />
              {(remote || facts.runners.length > 1) && (
                <PlaceChip
                  value={runner}
                  choices={facts.runners.map(macChoice)}
                  field={field}
                  onPick={pickMac}
                />
              )}
              {!remote && facts.runners.length < 2 && (
                <PlaceChip
                  value={THIS_MAC.value}
                  choices={[THIS_MAC]}
                  field={field}
                  onPick={() => undefined}
                />
              )}
              {branchChip({
                render: (
                  <InputGroupButton size="pick" className="min-w-0 shrink" />
                ),
              })}
              <KeyHints files={!remote} />
            </div>
            {/* It hangs under the column, so the box stays where the skeleton
                drew it. One line of the note fits the gap over the starters,
                so they do not move when it comes. */}
            <div className="absolute inset-x-0 top-full">
              <div className="min-h-6">
                {remote && remoteLine !== null && <MacNote line={remoteLine} />}
              </div>
              <NewThreadStarters item={item} />
            </div>
          </div>
        </div>
      </div>
      {addDialog}
      <TrustDialog
        folder={asking === null ? null : (item?.folder ?? null)}
        setup={setup?.setup ?? null}
        action="Trust and start"
        slot="new-thread-trust"
        pending={trusting}
        error={trustError}
        onCancel={() => {
          setAsking(null)
          field.current?.focus()
          asking?.answer(null)
        }}
        onTrust={(folder, shown) => void trustNow(folder, shown)}
      />
      <GitCommandApproval
        client={client}
        folder={reviewing ? (unapproved?.folder ?? null) : null}
        thread={
          <>
            New thread
            {text.trim() !== "" && (
              <span className="text-muted-foreground">
                {" "}
                · “{text.trim().split("\n")[0]}”
              </span>
            )}
          </>
        }
        onApproved={() => {
          setReviewing(false)
          // This send went, so its dialogs have their answers.
          void send({ trusted: { steps: null } })
        }}
        onCancel={() => {
          setReviewing(false)
          field.current?.focus()
        }}
      />
      <SetupDialog
        setup={settingUp?.setup ?? null}
        pending={approving}
        error={setupError}
        onCancel={() => {
          setSettingUp(null)
          field.current?.focus()
          settingUp?.answer(false)
        }}
        onApprove={(hash) => {
          if (settingUp !== null) void approveSetup(settingUp, hash)
        }}
        onSkip={() => {
          setSettingUp(null)
          settingUp?.answer(true)
        }}
      />
    </div>
  )
}

/**
/**
 * "Run this setup script?": before a thread in a folder whose setup script
 * the owner never approved, or that changed after the approval (runner
 * issue 30). "Start without it" starts the thread with no setup.
 */
function SetupDialog({
  setup,
  pending,
  error,
  onCancel,
  onApprove,
  onSkip,
}: {
  setup: RepositorySetup | null
  /** The approval is on its way to the runner. */
  pending: boolean
  /** The refusal of the runner that keeps the dialog open. */
  error: string | null
  onCancel: () => void
  onApprove: (hash: string) => void
  onSkip: () => void
}) {
  // The steps stay while the dialog closes, so its text does not jump.
  const [shown, setShown] = React.useState(setup)
  if (setup !== null && setup !== shown) setShown(setup)
  return (
    <AlertDialog
      open={setup !== null}
      onOpenChange={(open) => {
        // An approval on its way starts the thread: no cancel races it.
        if (!open && !pending) onCancel()
      }}
    >
      {/* Three buttons need more room than the default width. */}
      <AlertDialogContent
        data-slot="new-thread-setup"
        className="data-[size=default]:sm:max-w-md"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Run this setup script?</AlertDialogTitle>
          <AlertDialogDescription>
            A new worktree of this repository runs these steps on this Mac,
            outside the sandbox. Approve them again after each change.
          </AlertDialogDescription>
          {shown !== null && <SetupSteps setup={shown} />}
          {error !== null && (
            <p
              role="alert"
              data-slot="new-thread-setup-error"
              className="text-sm text-destructive"
            >
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="outline" disabled={pending} onClick={onSkip}>
            Start without it
          </Button>
          <Button
            autoFocus
            disabled={pending}
            onClick={() => {
              if (setup !== null) onApprove(setup.hash)
            }}
          >
            Approve and start
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
