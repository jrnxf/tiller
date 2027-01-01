// The runner core (runner issue 06, item 3). It opens the store, makes a
// thread host for each thread, and runs the restart rule on each one before
// any command of that thread (rule 6). It tells the keep-awake how many
// turns run after each change.
import { matchThreads } from "@jrnxf/tiller/chat/client/threads/search"
import {
  ENTRY_MAX_BYTES,
  formatCursor,
  limitHolds,
  messageFits,
  needsYouOf,
  placeOf,
  REFUSAL,
  repositoryKey,
  isSessionCommand,
  isSettled,
  isSnoozeHeld,
  type HistoryPage,
  SEARCH_THREADS_MAX,
} from "@jrnxf/tiller/chat/protocol"
import { homedir } from "node:os"
import { join } from "node:path"

import { openAccess, type Access } from "../access/access"
import { makeAttachmentCopies } from "../attachments/copies"
import { attachmentLimits } from "../attachments/limits"
import { makeAttachmentStore, type AttachmentStore } from "../attachments/store"
import {
  makeAutomationReader,
  type AutomationReader,
} from "../automations/draft"
import { makeKeepAwake, type KeepAwake } from "../awake/keep-awake"
import { startClock, type Clock } from "../clock/clock"
import { sweepShellRecords } from "../drivers/claude/process"
import { removeThreadHome } from "../drivers/claude/thread-home"
import { draftGit } from "../github/draft"
import { clearScratch } from "../github/scratch"
import { EXIT_TIMEOUT_S } from "../launchd/plist"
import { planLimits } from "../limits"
import { providerModes } from "../providers"
import {
  makeAcpAgents,
  type AcpAgents,
  type CheckAcpAgent,
} from "../providers/acp"
import {
  checkoutOf,
  makeRepositories,
  type Repositories,
} from "../repositories/list"
import { realFolder } from "../repositories/path"
import { threadFolders, writerOf } from "../repositories/thread-folders"
import { startSettleLoop } from "../settle/loop"
import { openStore, type Store, type StoredSettings } from "../store/store"
import { machineReader } from "../system/machine"
import { makeBranch } from "../thread/branch"
import { follow, type Follow, type FollowSource } from "../thread/follow"
import {
  HostStopped,
  PAUSED_REASON,
  UnknownProvider,
  makeThreadHost,
  type MakeDriver,
  type ThreadHost,
} from "../thread/host"
import { makeSystemProcesses, type ProcessTable } from "../thread/process"
import { makeTitleWriter } from "../thread/title"
import { causeId } from "../tools/ids"
import { callerRank } from "../tools/modes"
import { turnAnswer } from "../tools/read"
import { namedFiles } from "../tools/references"
import {
  endedAtOf,
  startWatch,
  type Watch,
  type WatchPace,
} from "../watch/watch"
import { makeWork } from "../work/work"
import { workingIn, type WorkingThread } from "../worktrees/folder-branch"
import { isIn } from "../worktrees/folder-lane"
import { defaultWorktreeRoot } from "../worktrees/place"
import { makeChildren, type Children } from "./children"
import { makeThreadList, type ListFollow } from "./list"
import { ownerGit } from "./owner-git"

import type {
  AutomationQuietEvent,
  ArchivedFilter,
  Command,
  Entry,
  GithubSignIn,
  LogCursor,
  MachineNumbers,
  PrLinkEvent,
  Receipt,
  SearchAnswer,
  SearchHits,
  SearchQuery,
  RunnerSettingsPatch,
  SlashCommand,
  ThreadBranch,
  ThreadPlace,
  ThreadState,
  ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"

import type { Ask } from "../drivers/ask"
import type { GithubClient } from "../github/client"
import type {
  ApprovalAsk,
  ApprovalReply,
  Driver,
  DriverChoice,
  DriverModes,
} from "../queue/types"
import type { EventRows } from "../store/events"
import type { StoppedRun } from "../store/last-stop"
import type { LiveRows } from "../store/live"
import type { PushRows } from "../store/push"
import type {
  AutomationAccess,
  Caller,
  PullRequestAccess,
  ShowAccess,
  ThreadMode,
  ToolRunner,
} from "../tools/tool"

export type RunnerOptions = {
  /** The data folder of the store (runner spec 5.2). */
  folder: string
  /**
   * The root of new worktrees (runner spec 5.12). With none,
   * `~/.tiller/worktrees`. A test passes a temp folder.
   */
  worktreeRoot?: string
  /**
   * Makes the driver of a thread, for the provider that it names. `records`
   * is the folder of the shell records of the Claude driver, in the data
   * folder. `files` is the folder of the copies of the files of the thread
   * (runner spec 5.9).
   */
  makeDriver: (
    input: Parameters<MakeDriver>[0] & {
      records: string
      files: string
      /** The ACP agents of the owner (more drivers spec 5.10). */
      agents: AcpAgents
      /**
       * True when the folder of the place is gone, or lies inside the folder
       * of another thread, whose agent can write it (runner issue 33). False
       * for a place with no folder. Read at each start of an agent.
       */
      insideOtherThread: () => boolean
    },
  ) => Driver
  /**
   * Runs before the core takes a `thread.create`. The Codex provider waits
   * here for the models of its probe, so that the host can check the effort
   * of a create made at the start of the runner.
   */
  beforeCreate?: (
    command: Extract<Command, { type: "thread.create" }>,
  ) => Promise<void>
  processes?: ProcessTable
  /**
   * The keep-awake. The default holds the Mac awake while a turn runs. It
   * takes its setting from the store at start, and at each change. A fake
   * that has no `setSetting` takes none.
   */
  keepAwake?: Pick<KeepAwake, "setTurns" | "stop"> &
    Partial<Pick<KeepAwake, "setSetting">>
  /** The clock of the store, in ms. */
  now?: () => number
  /**
   * A thread was deleted or its creation failed. The tool server stops the
   * token of the thread here (tools for threads spec, section 5.3).
   */
  onDeleted?: (thread: string) => void
  /**
   * The GitHub client of the watch of pull requests (tools for threads spec
   * 5.9). With none, the runner has no watch, and each summary leaves out
   * `pullRequests`.
   */
  github?: GithubClient
  /**
   * The model call of the owner's drafts (owner git spec 5.4). With none,
   * `git.draft` is refused with `command_unknown`.
   */
  draft?: Ask
  /**
   * The question of each provider that reads sentences, by provider id
   * (automations spec 5.13). A provider with none, as an ACP agent, reads
   * none.
   */
  asks?: Readonly<Record<string, Ask>>
  /**
   * The question to the small model of each provider that writes the title of
   * a thread, by provider id (thread screens spec 5.2). A thread of a
   * provider with none keeps its first message as its title.
   */
  titles?: Readonly<Record<string, Ask>>
  /** The longest wait for a title. A test makes it short. */
  titleLimitMs?: number
  /** The times of the watch. A test makes them short. */
  watchPace?: Partial<WatchPace>
  /**
   * The time between two sweeps of the attachments. 0 turns off only the
   * timer: the sweep at the start still runs.
   */
  sweepMs?: number
  /** The time between two sweeps of the automatic settling. */
  settleMs?: number
  /** The check of an ACP agent. A test passes a fake one. */
  checkAcpAgent?: CheckAcpAgent
  /**
   * The longest time that a thread keeps its state from before a failed
   * step while it opens again. `REOPEN_HOLD_MS` by default. A test makes it
   * short.
   */
  reopenHoldMs?: number
}

/**
 * The longest time that a thread keeps its state from before a failed step
 * while it opens again (runner spec rule 3). It is the stop time that the
 * launch agent and the systemd unit give the runner (`EXIT_TIMEOUT_S`:
 * `ExitTimeOut`, `TimeoutStopSec`), which closes each host by the same stop
 * as a failed step. A stop and restart check that take longer in total show
 * the failure.
 */
export const REOPEN_HOLD_MS = EXIT_TIMEOUT_S * 1_000

/**
 * How long a stop of the runner waits for a branch in work: as long as for a
 * driver, and less than `EXIT_TIMEOUT_S`.
 */
const BRANCH_STOP_MS = 20_000

export type Runner = {
  /** The id of the runner, from the store (runner spec 5.2). */
  readonly id: string
  /** Resolves when the restart rule has decided for each thread. */
  readonly ready: Promise<void>
  /** Does one command of a thread, after the restart rule of that thread. */
  command(command: Command): Promise<Receipt>
  /**
   * The last slash commands of a provider in a folder, for a composer that
   * has no thread yet. Empty until a thread of that provider ran there since
   * the start of the runner. No folder: a thread with no folder.
   */
  slashCommands(
    provider: string,
    folder: string | undefined,
  ): readonly SlashCommand[]
  /** Reads a sentence into a draft of an automation. It saves nothing. */
  readonly drafts: AutomationReader
  /** The state of a thread, or null. */
  state(thread: string): ThreadState | null
  /**
   * The source of the stream of a thread, or null. `tail` reads the last
   * turns when no cursor of the log is given (thread protocol 5.13).
   */
  follow(
    thread: string,
    cursor: LogCursor | null,
    tail?: number | null,
  ): Follow | null
  /**
   * A history page of a thread (thread protocol 5.14): the entries up to
   * and including the entry of the cursor, from the start of the turn
   * `turns` turns back. `cursor_invalid` for a cursor of another log or past
   * its end. Null for a thread that the runner does not hold.
   */
  history(
    thread: string,
    cursor: LogCursor,
    turns: number,
  ): HistoryPage | "cursor_invalid" | null
  /**
   * The summary of each thread (protocol 5.8), the newest first. With a
   * filter, only the threads that match it (protocol 5.21). With none, each
   * thread, archived ones too, as the tools of a thread read them.
   */
  threads(filter?: ArchivedFilter): ThreadSummary[]
  /**
   * The summary of one thread, or null for a thread that the runner does
   * not hold. One map read: `threads` builds and sorts the whole list.
   */
  thread(thread: string): ThreadSummary | null
  /**
   * The summaries after a cursor of the list, then each change. With no
   * cursor, only the threads that match the filter (protocol 5.21).
   */
  followThreads(cursor: string | null, filter?: ArchivedFilter): ListFollow
  /** The version of the automations, as `live` of the list gives it. */
  automationsVersion(): string
  /** The whole log of a thread, archived ones too, or null. */
  log(thread: string): Entry[] | null
  /** A queued message of the thread starts a turn later (ThreadHost). */
  startsLater(thread: string): boolean
  /**
   * Raises the seen mark of a thread (protocol 5.16). It gives the mark
   * after the write, or null for a thread that the runner lacks. A write
   * that raises the mark sends the summary again on the list stream.
   */
  markSeen(thread: string, seq: number): number | null
  /** The search of log text (protocol 5.22), from the index of the store. */
  search(query: SearchQuery): SearchHits
  /**
   * The answer of `GET /v1/search`: the messages that hold the words, and the
   * archived threads that a hit names or that the words find by the title.
   */
  searchAll(q: string): SearchAnswer
  /**
   * The GitHub sign-in of the watch, for `GET /v1/info`, or undefined with
   * no watch or before its first check.
   */
  github(): GithubSignIn | undefined
  /** Resolves when the first sign-in check ends: at once with no watch. */
  githubChecked(): Promise<void>
  /** Makes the watch check the sign-in now. */
  checkGithub(): void
  /** How busy this machine is now, for `GET /v1/machine`. */
  machine(): Promise<MachineNumbers>
  /**
   * What the runner remembers of its reads of GitHub, for the loop of the
   * events. It throws after `stop`: the store is closed then.
   */
  readonly events: EventRows
  /**
   * The paired devices of the owner: the sign-in of the door (no server spec
   * 5.2). It throws after `stop`, as `events` does.
   */
  readonly access: Access
  /**
   * The push subscriptions of the devices and the facts that a push told (no
   * server spec 5.6). It throws after `stop`, as `events` does.
   */
  readonly push: PushRows
  /** The Live Activity of each phone (phone app spec 5.6). */
  readonly live: LiveRows
  /** True while a window or a phone has the stream of the thread open. */
  watched(thread: string): boolean
  /**
   * The automations of this runner: their due times, their runs and their
   * settings (no server spec 5.8). After `stop` it takes no more work.
   */
  readonly clock: Clock
  /** The settings of the runner (`GET /v1/settings`). */
  settings(): StoredSettings
  /** Changes the settings that the patch names (`PATCH /v1/settings`). */
  changeSettings(patch: RunnerSettingsPatch): StoredSettings
  /**
   * What the tool server knows of a thread whose turn runs (tools for
   * threads spec, section 5.3). Null when the thread has no turn that runs,
   * also between turns and after its host stopped. A turn runs from its
   * start to its result, also while it waits for an approval.
   */
  caller(thread: string): Caller | null
  /** The modes and the models of the driver of a thread, or null. */
  driver(
    thread: string,
  ): { modes: DriverModes; models: readonly DriverChoice[] } | null
  /** The mode of a thread, or null for a thread that the runner lacks. */
  modeOf(thread: string): ThreadMode | null
  /** Asks the owner in a thread during its turn (tools for threads, rule 5). */
  ask(
    thread: string,
    turn: string,
    request: ApprovalAsk,
  ): Promise<ApprovalReply>
  /**
   * Calls the listener after each change of the list, with the thread that
   * changed. Gives back the stop.
   */
  watch(listener: (thread: string) => void): () => void
  /** The waits, the notices and the chains of the child threads. */
  readonly children: Children
  /** The pull requests for the `pr` tools, or null with no GitHub client. */
  readonly pulls: PullRequestAccess | null
  /** The files that a thread shows with `chat.show` (runner spec 5.10). */
  readonly shows: ShowAccess
  /** The automations of this runner, for their tools. */
  readonly automations: AutomationAccess
  /** Writes the note of a run for the next one (automations spec 5.8). */
  readonly note: ToolRunner["note"]
  /** Writes that a run of an automation found nothing (spec 5.7). */
  quiet(
    thread: string,
    turn: string,
    event: AutomationQuietEvent,
  ): Promise<boolean>
  /** The attachment store: the bytes and their rows (runner spec 5.9). */
  readonly attachments: AttachmentStore
  /** The ACP agents of the owner, and their commands (spec 5.10). */
  readonly acpAgents: AcpAgents
  /**
   * Resolves when the runner sent each notice that a crash lost (build
   * plan, gap 15), after `ready`.
   */
  readonly recovered: Promise<void>
  /**
   * The repository list and the trust marks (runner spec 5.11). Only the
   * socket reaches it (rule 9): no command sets a mark.
   */
  readonly repositories: Repositories
  /**
   * Stops each thread host in parallel, then the keep-awake and the store.
   * It writes no result: a cut turn resumes at the next start (spec 5.5).
   * A second call gets the same promise.
   */
  stop(): Promise<void>
}

export { UnknownProvider } from "../thread/host"

export const CORE_REFUSAL = {
  /** The runner holds no such thread. */
  threadUnknown: "thread_unknown",
  /** The parent of a new thread is not a thread of this runner. */
  parentUnknown: "parent_unknown",
  providerUnknown: "provider_unknown",
} as const

function unknown(command: Command): Receipt {
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: CORE_REFUSAL.threadUnknown,
      message: "This runner holds no such thread.",
    },
  }
}

// Protocol issue 08: the size limit of an entry (spec 5.15).
/**
 * The refusal of a `message.send` or a `thread.create` whose message would
 * be over the size limit of an entry, or null. The runner never cuts the
 * words of the owner, and the log gets no entry of the refused command.
 */
function refuseLargeMessage(command: Command): Receipt | null {
  const draft =
    command.type === "thread.create"
      ? command.message
      : command.type === "message.send"
        ? command.draft
        : null
  if (draft === null || messageFits(draft)) return null
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: REFUSAL.messageTooLarge,
      message: `The message is over the size limit of an entry, ${ENTRY_MAX_BYTES / 1024} KiB. Send the text as a file.`,
    },
  }
}

/** The key of the list of slash commands of one provider in one folder. */
function commandKey(provider: string, folder: string | undefined): string {
  return JSON.stringify([provider, folder ?? null])
}

/** The mode of each provider in which the agent only writes a plan. */
const PLAN_MODE = "plan"

function modeOf(host: ThreadHost) {
  return (
    host.state().options.find((option) => option.id === "permissionMode")
      ?.value ?? ""
  )
}

/**
 * Whether a cut turn of a thread in this place resumes by itself (runner
 * spec 5.5): the override of its repository, or the default.
 */
export function resumesCutTurn(
  settings: StoredSettings,
  place: ThreadPlace,
): boolean {
  const key =
    place.repository === undefined ? null : repositoryKey(place.repository)
  const own =
    key === null ? undefined : settings.repositories[key]?.resumeCutTurn
  return own ?? settings.resumeCutTurn
}

/** A settings patch named a repository that is not an `owner/name`. */
export class SettingsInvalid extends Error {
  constructor(repository: string) {
    super(`"${repository}" is not a repository as owner/name.`)
    this.name = "SettingsInvalid"
  }
}

/**
 * The patch with each repository under its key (`repositoryKey`), so an
 * override set from a lowercase host row also holds for a thread whose
 * remote keeps its case. It throws `SettingsInvalid` for a name that is not
 * a repository, and writes nothing then.
 */
export function keyedSettingsPatch(
  patch: RunnerSettingsPatch,
): RunnerSettingsPatch {
  if (patch.repositories === undefined) return patch
  const repositories: NonNullable<RunnerSettingsPatch["repositories"]> = {}
  for (const [name, override] of Object.entries(patch.repositories)) {
    const key = repositoryKey(name)
    if (key === null) throw new SettingsInvalid(name)
    repositories[key] = override
  }
  return { ...patch, repositories }
}

/**
 * True when the real path of `folder` is gone, or lies strictly inside the
 * folder of another thread that is not archived (runner issue 33). A thread
 * in the same folder does not count. False for no folder.
 */
function insideOtherThread(
  store: Pick<Store, "threads">,
  folder: string | undefined,
): boolean {
  if (folder === undefined) return false
  const real = realFolder(folder)
  if (real === null) return true
  const others = threadFolders(store).filter((other) => other !== real)
  return writerOf(others, real) !== null
}

export function startRunner(options: RunnerOptions): Runner {
  // Private to the runner, not in a shared temp folder (runner spec 5.3).
  const records = join(options.folder, "shells")
  const processes = options.processes ?? makeSystemProcesses(records)
  const store: Store = openStore({
    folder: options.folder,
    ...(options.now ? { now: options.now } : {}),
  })
  const releaseLimits = planLimits.keepIn(store.planLimits)
  clearScratch(options.folder)
  const repositories = makeRepositories(store, {
    data: options.folder,
    // Claude Code reads the trust of a folder at the start of a session, so
    // a turn that runs keeps the hooks it read. Stop it (runner spec 5.11).
    onMarkGone: () => stopUntrustedTurns(),
  })
  // The marks of the first start hold no repository: read each one now, in
  // the background. A stop during it ends the reads.
  void repositories.fill().catch(() => {})
  const drafts = makeAutomationReader({
    ask: (provider) =>
      Object.hasOwn(options.asks ?? {}, provider)
        ? (options.asks?.[provider] ?? null)
        : null,
    repositories: () => repositories.list(),
  })
  const titleWriter = makeTitleWriter(
    options.titleLimitMs === undefined ? {} : { limitMs: options.titleLimitMs },
  )
  /** Ends the title call of each thread that waits for one. */
  const titleCalls = new Map<string, AbortController>()
  // The keep-awake acts on the setting that the store keeps, so a change
  // holds after a restart (desktop shell spec 5.14).
  const keepAwake = options.keepAwake ?? makeKeepAwake()
  keepAwake.setSetting?.(store.settings().keepAwake)
  const clock = options.now ?? Date.now
  const startedAt = clock()
  const lastStop = takeLastStop()
  const attachments = makeAttachmentStore({
    folder: options.folder,
    rows: store.attachments,
    now: clock,
  })
  const copies = makeAttachmentCopies({
    folder: options.folder,
    store: attachments,
  })
  const access = openAccess({ rows: store.access, now: clock })
  // More drivers issue 11: each agent gets its check at the start.
  const acpAgents = makeAcpAgents({
    rows: store.acpAgents,
    now: clock,
    ...(options.checkAcpAgent ? { check: options.checkAcpAgent } : {}),
  })
  acpAgents.checkAll()
  /**
   * The host of each thread. A host whose restart check failed stays here,
   * stopped, so each command of its thread rejects with `HostStopped` until
   * the next start of the runner.
   */
  const hosts = new Map<string, ThreadHost>()
  /** The threads whose queue starts now after a failed step opened them. */
  const reopenStarts = new Set<string>()
  /**
   * The state and the turn of each thread from before a failed step, while
   * the thread opens again. The list shows them until the new host settles,
   * so a turn that resumes never shows as failed. The timer shows the
   * failure when the stop takes too long.
   */
  const held = new Map<
    string,
    {
      state: ThreadSummary["state"]
      turn: string | null
      timer: ReturnType<typeof setTimeout>
    }
  >()
  const reopenHoldMs = options.reopenHoldMs ?? REOPEN_HOLD_MS
  /**
   * The threads that open again after a failed step, until the new host is
   * in `hosts`. A command of such a thread waits for it, as Claude Code
   * keeps a queued message: the closed old host would refuse it with
   * `HostStopped` (runner issue 48).
   */
  const reopening = new Map<
    string,
    { opened: Promise<void>; done: () => void }
  >()
  /** The modes of the driver of each thread, with their rank. */
  const modes = new Map<string, DriverModes>()
  /** The models of the driver of each thread. */
  const models = new Map<string, readonly DriverChoice[]>()
  /**
   * The last slash commands of each provider and folder, in memory only. A
   * Claude thread has no agent before its first turn, so a new thread shows
   * the list of the last thread of the same provider in the same folder.
   */
  const commandLists = new Map<string, readonly SlashCommand[]>()
  /** The listeners of `watch`. */
  const watchers = new Set<(thread: string) => void>()
  const turns = new Map<
    string,
    { id: string; mode: string; abort: AbortController }
  >()
  /** The count of turns of each thread that started in this runner. */
  const started = new Map<string, number>()

  // A queued turn can replace its predecessor in the same commit, with
  // no idle state between them. Keep the mode that the driver started in.
  /** Gives true when a turn of the thread started or ended. */
  function syncTurn(host: ThreadHost): boolean {
    const thread = host.thread
    const id = host.closed || host.deleting ? null : host.turn()
    const previous = turns.get(thread)
    if ((previous?.id ?? null) === id) return false
    turns.delete(thread)
    previous?.abort.abort()
    if (id === null) work.turnEnded(thread, previous?.mode === PLAN_MODE)
    else if (previous === undefined) work.turnStarted(thread)
    if (id !== null) {
      started.set(thread, (started.get(thread) ?? 0) + 1)
      turns.set(thread, {
        id,
        mode: modeOf(host),
        abort: new AbortController(),
      })
    }
    return true
  }

  // What each thread left in its folder (`gitWork` of the summary).
  const work = makeWork({
    rows: store.threadWork,
    threads: () => [...hosts.keys()],
    thread(id) {
      const host = hosts.get(id)
      if (host === undefined || host.closed || host.deleting) return null
      const { place, parent, archived, section } = host.facts()
      return {
        folder: place.folder,
        worktree: place.worktree !== undefined,
        parent,
        away: archived || section.settled !== null,
        live: host.turn() !== null,
        tasks: host.tasks().length > 0,
      }
    },
    merged: () => watch?.merged() ?? { heads: [], commits: [] },
    changed: show,
  })

  function discard(host: ThreadHost) {
    const thread = host.thread
    if (hosts.get(thread) !== host) return
    hosts.delete(thread)
    turns.get(thread)?.abort.abort()
    turns.delete(thread)
    started.delete(thread)
    titleCalls.get(thread)?.abort()
    clearTimeout(limitWakes.get(thread))
    limitWakes.delete(thread)
    modes.delete(thread)
    models.delete(thread)
    work.deleted(thread)
    options.onDeleted?.(thread)
    notify(thread)
  }

  function notify(thread: string) {
    for (const listener of watchers) {
      try {
        listener(thread)
      } catch {
        // A listener of a tool call never stops the core.
      }
    }
  }

  const id = store.runnerId()
  const list = makeThreadList()
  let stopped = false
  let stopping: Promise<void> | null = null
  /** The count of open streams of each thread: a window shows it. */
  const shown = new Map<string, number>()
  /**
   * The open streams of each thread. When a failed step opens the thread
   * again, each one goes on from the new host.
   */
  const followers = new Map<string, Set<FollowSource>>()
  let watch: Watch | null = null

  /** The checkout of each folder: a summary goes out many times in a turn. */
  const checkouts = new Map<string, string>()

  /**
   * The place of a thread as the list gets it, with the checkout that holds
   * its folder. A worktree of the runner names its main checkout already.
   */
  function shownPlace({ checkout: _, ...place }: ThreadPlace): ThreadPlace {
    const { folder } = place
    if (folder === undefined || place.worktree !== undefined) return place
    let top = checkouts.get(folder)
    if (top === undefined) {
      top = checkoutOf(folder)
      checkouts.set(folder, top)
    }
    return top === folder ? place : { ...place, checkout: top }
  }

  /**
   * Reads the checkout of the folder of a thread again, at the start and the
   * end of a turn: a `git init` or a move can change it, and the list reads
   * no file. Each other thread in the folder shows the change too.
   */
  function refreshCheckout(host: ThreadHost) {
    const { folder } = host.facts().place
    if (folder === undefined) return
    const old = checkouts.get(folder)
    if (old === undefined) return
    const top = checkoutOf(folder)
    if (top === old) return
    checkouts.set(folder, top)
    for (const other of hosts.values()) {
      if (other !== host && other.facts().place.folder === folder) {
        show(other.thread)
      }
    }
  }

  /**
   * The summary of a thread now. A host that stopped shows as `failed`
   * until a new host takes the thread. Null before `thread.start` is in
   * the log, and while a delete stops the host: the list gives `gone` next.
   */
  function summaryOf(host: ThreadHost): ThreadSummary | null {
    if (host.deleting) return null
    const facts = host.facts()
    if (facts.seq === 0) return null
    const hold = held.get(host.thread)
    const running = hold === undefined && !host.closed ? host.state() : null
    const state = hold?.state ?? running?.state ?? "failed"
    // Why a failed thread cannot run: its provider is gone (protocol 5.17).
    // The text of a pause is no such reason: a message waits, and the
    // thread can run when new runs start again.
    const reason =
      state === "failed" && running?.reason !== PAUSED_REASON
        ? running?.reason
        : undefined
    const turn =
      hold === undefined ? (host.closed ? null : host.turn()) : hold.turn
    const tasks = host.tasks()
    const worktree = host.worktree()
    const pending = host.pending()
    const gitWork = work.view(host.thread)
    const summary: ThreadSummary = {
      id: host.thread,
      runner: id,
      ...(facts.title === undefined ? {} : { title: facts.title }),
      state,
      needsYou: false,
      place: shownPlace(facts.place),
      provider: facts.provider,
      model: facts.model,
      ...(facts.parent === undefined ? {} : { parent: facts.parent }),
      ...(facts.startedBy === undefined ? {} : { startedBy: facts.startedBy }),
      ...(facts.branchOf === undefined ? {} : { branchOf: facts.branchOf }),
      ...(turn === null ? {} : { turn }),
      firstAt: facts.firstAt,
      // The push of a host stop reads its age from `lastAt`.
      ...placeOf(facts.listPlace, state),
      seq: facts.seq,
      ...(facts.workSeq < facts.seq ? { workSeq: facts.workSeq } : {}),
      seenSeq: facts.seenSeq,
      ...(facts.section.settled === null
        ? {}
        : { settled: facts.section.settled }),
      ...(facts.section.snooze === null
        ? {}
        : { snooze: facts.section.snooze }),
      ...(facts.section.returnedAt === null
        ? {}
        : { returnedAt: facts.section.returnedAt }),
      stateSince: facts.stateSince,
      ...(reason === undefined ? {} : { reason }),
      latestEvent: facts.latestEvent,
      lastResult: facts.lastResult,
      lastCardAnswer: facts.lastCardAnswer,
      limit: facts.limit,
      spent: facts.spent,
      ...(facts.subagents === null ? {} : { subagents: facts.subagents }),
      archived: facts.archived,
      ...(facts.archivedAt === undefined
        ? {}
        : { archivedAt: facts.archivedAt }),
      ...(tasks.length === 0 ? {} : { tasks: [...tasks] }),
      ...(worktree === null ? {} : { worktree }),
      ...(gitWork === undefined ? {} : { gitWork }),
      ...(pending.length === 0 ? {} : { pending: [...pending] }),
      ...pullRequestsOf(host.thread),
    }
    // The rule of the screens on the summary alone (protocol 5.18), with
    // the seen mark of this runner. A seen write sends the summary again.
    summary.needsYou = needsYouOf(summary, {
      seenSeq: facts.seenSeq,
      now: clock(),
    })
    return summary
  }

  /**
   * The wake of each thread at the reset of the limit that stopped its last
   * turn: the summary goes out again then, so `needsYou` turns false with no
   * new entry (protocol 5.18).
   */
  const limitWakes = new Map<string, ReturnType<typeof setTimeout>>()
  function wakeAtReset(thread: string, summary: ThreadSummary | null) {
    clearTimeout(limitWakes.get(thread))
    limitWakes.delete(thread)
    const limit = summary?.limit ?? null
    const noTurnRuns = summary?.state === "idle" || summary?.state === "failed"
    if (limit?.resetsAt == null || !noTurnRuns) return
    if (!limitHolds(limit, clock())) return
    // A timer of more than 2^31 - 1 ms fires at once: wake before then,
    // and set the next wake.
    const wait = Math.min(limit.resetsAt * 1000 - clock() + 1, 2 ** 31 - 1)
    const timer = setTimeout(() => {
      limitWakes.delete(thread)
      show(thread)
    }, wait)
    timer.unref()
    limitWakes.set(thread, timer)
  }

  /**
   * A trust mark went: in each thread whose folder no mark covers now, the
   * queue empties, the turn stops, and the tasks of the agent in the
   * background end, as a session keeps the hooks that it read at its start.
   * A queued message that failed to start waits with no turn, and must not
   * start later in a folder that the owner no longer trusts. The command id
   * comes from the cause, so a second call for the same turn gets the first
   * receipt.
   */
  function stopUntrustedTurns() {
    if (stopped) return
    const trust = new Map<string, boolean>()
    for (const thread of list.summaries()) {
      const host = hosts.get(thread.id)
      const folder = thread.place.folder
      if (host === undefined || folder === undefined) continue
      const kept =
        trust.get(folder) ?? repositories.trusted(folder).kind === "trusted"
      trust.set(folder, kept)
      if (kept) continue
      const { turn } = thread
      const queued = turn === undefined ? host.state().queued : []
      void (async () => {
        for (const message of queued) {
          await command({
            id: causeId(`untrust:${thread.id}:${message.id}`),
            thread: thread.id,
            type: "queue.remove",
            queued: message.id,
          })
        }
        if (turn !== undefined) {
          await command({
            id: causeId(`untrust:${thread.id}:${turn}`),
            thread: thread.id,
            type: "turn.cancel",
            turn,
          })
        }
        await host.endTasks()
      })().catch(() => {
        console.log(`The stop of the thread ${thread.id} failed.`)
      })
    }
  }

  /** The pull requests of a thread, while the watch has a sign-in. */
  function pullRequestsOf(thread: string): Pick<ThreadSummary, "pullRequests"> {
    const pullRequests = watch?.pullRequests(thread)
    return pullRequests === undefined ? {} : { pullRequests }
  }

  /**
   * Keeps the state of a thread from before a failed step, until the new
   * host settles or the time runs out. A second failure before then keeps
   * the first hold.
   */
  function hold(thread: string) {
    if (held.has(thread)) return
    const before = list.summaries().find((one) => one.id === thread)
    if (before === undefined) return
    const timer = setTimeout(() => {
      held.delete(thread)
      console.log(
        `The thread ${thread} did not open again within ${reopenHoldMs}ms of its failed step, so it shows failed.`,
      )
      show(thread)
      restate(thread)
    }, reopenHoldMs)
    held.set(thread, {
      state: before.state,
      turn: before.turn ?? null,
      timer,
    })
    restate(thread)
  }

  /** Ends the hold of a thread: the list shows its host as it is. */
  function unhold(thread: string) {
    const kept = held.get(thread)
    if (kept === undefined) return
    clearTimeout(kept.timer)
    held.delete(thread)
    restate(thread)
  }

  /**
   * The state of a thread as the core shows it. The thread opens again, so
   * no host can stop its turn until the restart rule settles: Stop waits
   * for it.
   */
  function viewOf(thread: string, state: ThreadState): ThreadState {
    const kept = held.get(thread)
    if (kept === undefined) return state
    return { ...state, state: kept.state, can: { ...state.can, cancel: false } }
  }

  /** Sends each open stream of a thread its state, as a hold starts or ends. */
  function restate(thread: string) {
    for (const source of followers.get(thread) ?? []) source.restate()
  }

  /** The wake time of each thread that the list last showed with a snooze. */
  const snoozes = new Map<string, number>()

  /**
   * Keeps the snooze of a tree as one (thread sections spec 4.4). A thread
   * that raised its hand loses its snooze for good, or the row would go back
   * to Snoozed when the owner has seen it. A snooze that ends before its time
   * also ends in the parent and the children that got it with this one.
   */
  function followSnooze(host: ThreadHost, summary: ThreadSummary) {
    const now = clock()
    const { id: thread, parent, snooze } = summary
    if (snooze !== undefined) {
      snoozes.set(thread, snooze.until)
      if (snooze.until > now && !isSnoozeHeld(summary, now)) host.endSnooze()
      return
    }
    const until = snoozes.get(thread)
    if (until === undefined) return
    snoozes.delete(thread)
    if (until <= now) return
    for (const one of list.summaries()) {
      if (one.id !== parent && one.parent !== thread) continue
      if (one.snooze?.until === until) hosts.get(one.id)?.endSnooze()
    }
  }

  /** Puts the summary of a thread in the list, or takes it out. */
  function show(thread: string) {
    if (stopped) return
    const host = hosts.get(thread)
    if (host === undefined) {
      snoozes.delete(thread)
      wakeAtReset(thread, null)
      list.set(thread, null)
      // The word of `discard` came while the list still had the thread.
      notify(thread)
      return
    }
    if (syncTurn(host)) refreshCheckout(host)
    const summary = summaryOf(host)
    wakeAtReset(thread, summary)
    if (summary !== null) list.set(thread, summary)
    notify(thread)
    if (summary !== null) followSnooze(host, summary)
  }

  // One count for each task: a start that opens many threads, or a turn
  // that streams many entries, calls this for each change, and the count
  // reads every host. Not a microtask: the restart rule of each thread at a
  // start awaits between its steps, so a microtask ran once for each thread
  // and read every host each time (over 4 minutes of a start at 50,000
  // threads).
  let countQueued = false
  let runs = 0
  function countTurns() {
    if (countQueued) return
    countQueued = true
    setImmediate(() => {
      countQueued = false
      let turns = 0
      for (const host of hosts.values()) {
        if (!host.closed && host.turn() !== null) turns += 1
      }
      runs = turns
      keepAwake.setTurns(turns)
    })
  }
  const readMachine = machineReader([
    options.folder,
    options.worktreeRoot ?? defaultWorktreeRoot(),
  ])

  /** The list, with each thread that starts a turn as one that runs. */
  function workNow(): WorkingThread[] {
    const starts = [...hosts.values()].filter((host) => host.starting())
    const ids = new Set(starts.map((host) => host.thread))
    return [
      ...list.summaries().filter((one) => !ids.has(one.id)),
      ...starts.map((host) => ({
        archived: false,
        state: "running" as const,
        place: host.facts().place,
      })),
    ]
  }

  /** See `hostsIn` of the host: each open thread there but `except`. */
  async function hostsIn(
    folder: string,
    except: string,
  ): Promise<ThreadHost[]> {
    const ids = store
      .threads()
      .filter(
        ({ id, place }) => id !== except && isIn(folder, place.folder ?? ""),
      )
      .map(({ id }) => id)
    // A thread that failed opens again, and its cut turn can go on.
    await Promise.all(ids.map((id) => reopening.get(id)?.opened))
    const found = ids.flatMap((id) => hosts.get(id) ?? [])
    await Promise.all(found.map((host) => host.recovered()))
    return found
  }

  function makeHost(thread: string): ThreadHost {
    const host = makeThreadHost({
      ...(watch ? { pullRequest: watch.command } : {}),
      git: (command, place) =>
        work.during(thread, () =>
          ownerGit(thread, () => pulls)(command, place),
        ),
      ...(draftCall === undefined
        ? {}
        : {
            draft: (command, place, stop) =>
              draftGit(command, place, draftCall, stop),
          }),
      store,
      repositories,
      files: attachments,
      thread,
      copies,
      dataFolder: options.folder,
      ...(options.worktreeRoot === undefined
        ? {}
        : { worktreeRoot: options.worktreeRoot }),
      setupLogs: join(options.folder, "setup-logs"),
      makeDriver(input) {
        const driver = options.makeDriver({
          ...input,
          records,
          files: copies.folder(thread),
          agents: acpAgents,
          insideOtherThread: () => insideOtherThread(store, input.place.folder),
        })
        modes.set(thread, providerModes(input.provider, driver.modes))
        models.set(thread, driver.models)
        return driver
      },
      processes,
      held: () => store.settings().paused,
      commandCache: {
        get: (provider, folder) =>
          commandLists.get(commandKey(provider, folder)),
        set: (provider, folder, list) =>
          commandLists.set(commandKey(provider, folder), list),
      },
      now: clock,
      onChange() {
        countTurns()
        if (hosts.get(thread) !== host) return
        show(thread)
        if (!stopped) children.changed(thread)
      },
      onTurnEnded(turn, result) {
        if (stopped || hosts.get(thread) !== host) return
        children.turnEnded(thread, turn, result)
      },
      // A title is never worth the runner: a failed read or write of the
      // store keeps the first message.
      onWorktree: (sharers) => {
        for (const one of sharers) hosts.get(one)?.worktreeChanged()
      },
      onUntitled: (turn) => {
        writeTitle(thread, turn).catch(() =>
          console.error("runner: no thread title: the store failed"),
        )
      },
      hostsIn: (folder) => hostsIn(folder, thread),
      working: (folder) => workingIn(checkoutOf(folder), workNow()),
      // "" for a thread with no title, undefined for no thread: a link to
      // a thread that is gone gets its own reference block.
      titleOf: (id) => {
        const one = list.summaries().find((summary) => summary.id === id)
        return one === undefined ? undefined : (one.title ?? "")
      },
      onFail({ stopped: agentStopped, recovering, resume }) {
        countTurns()
        // The thread opens again next. Its restart rule resumes the turn
        // when the setting of its place allows it (`resumesCutTurn`). When no
        // recover runs and resume is true, the list keeps the old state and
        // hides Stop until the new host settles, even if the rule resumes no
        // turn. A failed restart check leaves the thread stopped, and a failed
        // delete resumes no turn: both show at once.
        if (hosts.get(thread) === host) {
          if (!recovering && resume) hold(thread)
          show(thread)
        }
        // A failed step starts the thread again from the store, as after a
        // crash, once the agent of the failed host stopped. A failed create
        // left no thread to start. A failure inside the restart check
        // leaves the thread stopped until the next start of the runner.
        // The new host starts its queue, as at a start of the runner. A
        // failure inside that start opens the thread with no start, so a
        // step that keeps failing cannot loop.
        if (recovering) return
        const start = !reopenStarts.has(thread)
        const failedAt = performance.now()
        const reopened = waitForReopen(thread)
        void agentStopped
          .then(async () => {
            if (stopped) return
            if (store.thread(thread) === null) {
              // No host opens to tell its streams, so they end here.
              for (const source of followers.get(thread) ?? []) source.gone()
              unhold(thread)
              show(thread)
              return
            }
            const opening = open(thread, { resume, failedAt })
            // The restart rule is the first job of the new lane, so each
            // waiting command goes after it, in the order that it came.
            reopened()
            await opening
            const again = hosts.get(thread)
            if (!start || stopped || store.settings().paused) return
            if (again === undefined || again.closed || again.deleting) return
            reopenStarts.add(thread)
            try {
              await again.pauseChanged()
            } catch {
              // The failed start opened the thread again, with no start.
            } finally {
              reopenStarts.delete(thread)
            }
          })
          // A command that waits goes on when no host opens too: the old
          // host refuses it then.
          .finally(reopened)
      },
    })
    return host
  }

  /**
   * Marks a thread as opening again, and gives the call that ends the wait
   * of its commands. A second failure before the reopen keeps the first
   * wait.
   */
  function waitForReopen(thread: string): () => void {
    const kept = reopening.get(thread)
    if (kept !== undefined) return kept.done
    const { promise: opened, resolve } = Promise.withResolvers<void>()
    const entry = {
      opened,
      done() {
        if (reopening.get(thread) === entry) reopening.delete(thread)
        resolve()
      },
    }
    reopening.set(thread, entry)
    return entry.done
  }

  /**
   * The run before this one, when it ended with a normal stop. A value after
   * this start comes from a clock that moved back, so it does not count.
   */
  function takeLastStop(): StoppedRun | null {
    try {
      const stop = store.lastStop.take()
      return stop !== null && stop.stoppedAt <= startedAt ? stop : null
    } catch (error) {
      console.error(
        "The runner could not read the time of its last stop:",
        error,
      )
      return null
    }
  }

  /** Keeps the time of this stop. A stop goes on when the write fails. */
  function keepLastStop() {
    try {
      store.lastStop.set({ startedAt, stoppedAt: clock() })
    } catch (error) {
      console.error("The runner could not keep the time of its stop:", error)
    }
  }

  /** Makes the host of a thread in the store, and runs the restart rule. */
  function open(
    thread: string,
    {
      resume = true,
      failedAt,
      stop = null,
    }: { resume?: boolean; failedAt?: number; stop?: StoppedRun | null } = {},
  ): Promise<void> {
    const stoppedAt = performance.now()
    const host = makeHost(thread)
    hosts.set(thread, host)
    for (const source of followers.get(thread) ?? []) source.rebind(host)
    show(thread)
    const place = store.thread(thread)?.place ?? {}
    // The rule is the first job of the lane: a command waits behind it.
    const settle = () => {
      countTurns()
      if (hosts.get(thread) !== host) return
      // A failed restart check halts the host, so a closed host did not
      // open again.
      if (failedAt !== undefined && host.closed) {
        console.log(
          `The thread ${thread} did not open again after its failed step: the restart check failed.`,
        )
      } else if (failedAt !== undefined) {
        const now = performance.now()
        console.log(
          `The thread ${thread} opened again ${Math.round(now - failedAt)}ms after its failed step: the stop took ${Math.round(stoppedAt - failedAt)}ms and the restart check ${Math.round(now - stoppedAt)}ms (hold ${reopenHoldMs}ms).`,
        )
      }
      unhold(thread)
      show(thread)
      if (failedAt !== undefined) work.opened(thread)
    }
    return host
      .recover({
        resumeCutTurn: resume && resumesCutTurn(store.settings(), place),
        stop,
      })
      .then(settle, settle)
  }

  /**
   * The agent processes that the store names. A host that failed in the
   * start window opens again, and its restart rule reads the records of
   * such a process after the sweep started, so the sweep keeps them.
   */
  function named(): ReadonlySet<number> | null {
    if (stopped) return null
    const groups = new Set<number>()
    for (const row of store.threads()) {
      const group = store.driver(row.id)?.process?.group
      if (group !== undefined) groups.add(group)
    }
    return groups
  }

  /**
   * "Pause new runs" changed (runner spec 5.14). Each thread shows it in its
   * state. At "Take new runs", each thread with a waiting message starts
   * it, the oldest message first, across threads: each start waits for the
   * one before it.
   */
  async function pauseChanged() {
    const order = [...hosts.values()]
      .filter((host) => !host.closed && !host.deleting && !host.waitsForOwner())
      .map((host) => ({ host, since: host.waitingSince() ?? Infinity }))
      .toSorted((a, b) => a.since - b.since)
    for (const { host } of order) {
      if (stopped) return
      // A host that stops or fails meanwhile keeps its queue for the next
      // start, and the others go on.
      await host.pauseChanged().catch(() => undefined)
    }
  }

  /** Links a pull request: the `pr.link` entry and the row in one step. */
  async function linkPullRequest(
    thread: string,
    event: PrLinkEvent,
    read: unknown,
  ): Promise<boolean> {
    const host = hosts.get(thread)
    if (host === undefined || host.closed || host.deleting) return false
    return host.link(event, read).catch(() => false)
  }

  /** Asks the provider of a thread for its title, after its first good turn. */
  async function writeTitle(thread: string, turn: string) {
    const provider = hosts.get(thread)?.facts().provider ?? ""
    const titles = options.titles ?? {}
    const ask = Object.hasOwn(titles, provider) ? titles[provider] : undefined
    const log = stopped || ask === undefined ? null : store.log(thread)
    if (ask === undefined || log === null) return
    const texts = log.entries.flatMap(({ event }) =>
      event.type === "user.message" && "text" in event ? [event.text] : [],
    )
    const text = texts.find(
      (one) => typeof one === "string" && !isSessionCommand(one),
    )
    const ended = new AbortController()
    titleCalls.set(thread, ended)
    const title = await titleWriter.write(
      ask,
      {
        message: typeof text === "string" ? namedFiles(text) : "",
        answer: turnAnswer(log.entries, turn),
      },
      ended.signal,
    )
    titleCalls.delete(thread)
    // The thread can have another host now, after a failed step.
    if (title !== null && !stopped) hosts.get(thread)?.writeTitle(title)
  }

  const draftCall = options.draft
  const github = options.github
  const pulls: PullRequestAccess | null =
    github === undefined
      ? null
      : {
          github,
          data: options.folder,
          signIn: async () => watch?.signInNow(),
          rows: (thread) => (stopped ? [] : store.pullRequests(thread)),
          async link(thread, event, read) {
            const linked = await linkPullRequest(thread, event, read)
            if (linked) show(thread)
            return linked
          },
          poke(thread) {
            watch?.poke(thread)
          },
        }

  if (options.github !== undefined) {
    watch = startWatch({
      github: options.github,
      store,
      ...(options.watchPace ? { pace: options.watchPace } : {}),
      threads: () =>
        [...hosts.values()].flatMap((host) => {
          if (host.closed || host.deleting) return []
          const facts = host.facts()
          if (facts.seq === 0) return []
          return [
            {
              id: host.thread,
              place: facts.place,
              ...(facts.parent === undefined ? {} : { parent: facts.parent }),
              archived: facts.archived,
              live: host.turn() !== null,
              turns: started.get(host.thread) ?? 0,
              shown: (shown.get(host.thread) ?? 0) > 0,
            },
          ]
        }),
      link: linkPullRequest,
      async mergeCancelled(thread, number) {
        const host = hosts.get(thread)
        if (host && !host.closed && !host.deleting)
          await host.mergeCancelled(number)
      },
      send: (notice) => command(notice),
      ended: () => settling.poke(),
      changed(thread) {
        if (thread !== null) {
          show(thread)
          return
        }
        // The sign-in changed: each summary, and the info of the runner.
        for (const one of hosts.keys()) show(one)
        list.info()
      },
    })
  }

  // The restart rule ended what the old records name, so a record of a
  // Claude Code that no longer runs goes.
  // Before the first host opens: a host can end a turn as soon as it runs.
  const children = makeChildren({
    threads: () => list.summaries(),
    log: (thread) => (stopped ? null : (store.log(thread)?.entries ?? null)),
    command: (one) => command(one),
    hasReceipt: (thread, one) =>
      store.receipts(thread).some((kept) => kept.command.id === one),
    startsLater,
  })
  // Take this before any host opens: open() writes restart results for cut
  // turns and calls no onTurnEnded. The last seq of each log at this start:
  // the recover counts a result at or before it, by log order, not by time.
  const startSeqs = new Map(store.threads().map((row) => [row.id, row.lastSeq]))
  const ready = Promise.all(
    store.threads().map((row) => open(row.id, { stop: lastStop })),
  ).then(() =>
    sweepShellRecords(records, { keep: named, booted: processes.bootedAt }),
  )

  // The sweep of the attachments, at the start and then each hour (spec
  // 5.9). A file that a thread holds stays.
  let sweeping: Promise<unknown> = Promise.resolve()
  let sweepRuns = false
  const sweepStop = new AbortController()
  function sweep() {
    // A sweep that hashes a large store can take more than an hour. The
    // next one waits for the next tick, so stop awaits the only sweep.
    if (stopped || sweepRuns) return
    sweepRuns = true
    sweeping = attachments
      .sweep(clock(), sweepStop.signal)
      .catch((error: unknown) => {
        console.error("The sweep of the attachments failed.", error)
      })
      .finally(() => {
        sweepRuns = false
      })
  }
  sweep()
  const sweepMs = options.sweepMs ?? attachmentLimits.sweepMs
  const sweepTimer = sweepMs > 0 ? setInterval(sweep, sweepMs) : null
  sweepTimer?.unref()

  // The automatic settling (thread sections spec 4.6).
  const settling = startSettleLoop({
    trees() {
      const open = list.summaries().filter((one) => !one.archived)
      const ids = new Set(open.map((one) => one.id))
      const children = new Map<string, string[]>()
      for (const { id, parent } of open) {
        if (parent === undefined) continue
        const those = children.get(parent)
        if (those === undefined) children.set(parent, [id])
        else those.push(id)
      }
      const below = (parent: string): string[] =>
        (children.get(parent) ?? []).flatMap((id) => [id, ...below(id)])
      return (
        open
          // A child of an archived or deleted thread is a row of its own.
          .filter(({ parent }) => parent === undefined || !ids.has(parent))
          .filter((one) => !isSettled(one))
          .map(({ id }) => [id, ...below(id)])
      )
    },
    thread(id) {
      const host = hosts.get(id)
      const summary = host === undefined ? null : summaryOf(host)
      if (host === undefined || summary === null) return null
      return {
        summary,
        keptSeq: host.facts().section.keptSeq,
        queued: host.state().queued.length > 0,
        pullRequests: store
          .pullRequests(id)
          .map((row) => ({ endedAt: endedAtOf(row) })),
        ownerMessageAt: () => store.ownerMessageAt(id),
      }
    },
    settings: () => store.settings(),
    settle: (thread, at) =>
      command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.settle",
        settled: true,
        at,
      }),
    now: clock,
    ...(options.settleMs === undefined ? {} : { sweepMs: options.settleMs }),
  })

  async function command(command: Command): Promise<Receipt> {
    if (stopped) throw new Error("The runner stopped.")
    // A message over the limit is refused before any other work.
    const tooLarge = refuseLargeMessage(command)
    if (tooLarge !== null) return tooLarge
    if (command.type === "thread.create" && options.beforeCreate) {
      await options.beforeCreate(command)
      if (stopped) throw new Error("The runner stopped.")
    }
    const thread = command.thread
    // A second press or a retry of a branch waits for the first one. Then it
    // finds the thread, and its receipt for the same command.
    for (let first = branching.get(thread); first !== undefined;) {
      await first.catch(() => undefined)
      if (stopped) throw new Error("The runner stopped.")
      first = branching.get(thread)
    }
    const waiting = reopening.get(thread)
    if (waiting !== undefined) {
      await waiting.opened
      if (stopped) throw new Error("The runner stopped.")
    }
    const host = hosts.get(thread)
    if (host !== undefined) {
      const receipt = await host.command(command)
      if (command.type === "thread.delete" && receipt.state === "accepted") {
        discard(host)
        // The own folder of a Claude thread with no folder goes with it,
        // with no link followed (runner issue 29, case 2). A delete whose
        // rows stay keeps it, as it keeps the copies.
        if (host.deleting) {
          await removeThreadHome(options.folder, thread).catch(
            (error: unknown) => {
              console.error(
                `The own folder of the thread ${thread} stays.`,
                error,
              )
            },
          )
        }
        countTurns()
        show(thread)
        // The children stay. The turn of each one that runs stops.
        children.deleted(thread)
      }
      if (
        (command.type === "thread.settle" ||
          command.type === "thread.snooze") &&
        receipt.state === "accepted"
      ) {
        await toChildren(command)
      }
      return receipt
    }
    const kept = keptReceipt(command)
    if (kept !== null) return kept
    if (command.type === "thread.branch") {
      const making = branch(command)
      branching.set(thread, making)
      try {
        return await making
      } finally {
        branching.delete(thread)
      }
    }
    if (command.type !== "thread.create") return unknown(command)
    if (command.parent !== undefined && !live(command.parent)) {
      return {
        command: command.id,
        state: "refused",
        reason: {
          code: CORE_REFUSAL.parentUnknown,
          message: "The parent is not a thread of this runner.",
        },
      }
    }
    const made = makeHost(thread)
    hosts.set(thread, made)
    try {
      const receipt = await made.create(command)
      if (receipt.state === "refused") discard(made)
      return receipt
    } catch (error) {
      discard(made)
      if (error instanceof UnknownProvider) {
        return {
          command: command.id,
          state: "refused",
          reason: {
            code: CORE_REFUSAL.providerUnknown,
            message: error.message,
          },
        }
      }
      throw error
    } finally {
      countTurns()
    }
  }

  /** The branches that are in work, by the id of the new thread. */
  const branching = new Map<string, Promise<Receipt>>()

  /** Makes a branch, and opens it as a start of the runner does. */
  async function branch(command: ThreadBranch): Promise<Receipt> {
    const receipt = await makeBranch(command, {
      store,
      sourceOf: (thread) => hosts.get(thread)?.branchSource() ?? null,
      stopped: () => stopped,
      unknown,
    })
    // A stop took the hosts already: the next start opens the thread.
    if (receipt.state === "accepted" && !stopped) await open(command.thread)
    return receipt
  }

  /**
   * Waits for each branch in work, so the agent can remove a copy that got no
   * thread. A limit ends the wait: the system kills a runner that stops for
   * too long.
   */
  async function branchesDone(): Promise<void> {
    if (branching.size === 0) return
    const limit = Promise.withResolvers<"late">()
    const timer = setTimeout(() => limit.resolve("late"), BRANCH_STOP_MS)
    const all = Promise.allSettled(branching.values())
    if ((await Promise.race([all, limit.promise])) === "late") {
      console.error("The runner stopped before a branch of a thread ended.")
    }
    clearTimeout(timer)
  }

  /**
   * Sends a section command of a parent to each child that is not archived
   * (thread sections spec 4.2). A settle leaves a child in a turn: it would
   * hide the next question of the child. The id comes from the command, so a
   * retry has no second effect.
   */
  async function toChildren(
    sent: Extract<Command, { type: "thread.settle" | "thread.snooze" }>,
  ) {
    const settles = sent.type === "thread.settle" && sent.settled
    for (const { id: child, state } of list
      .summaries()
      .filter((one) => one.parent === sent.thread && !one.archived)) {
      if (settles && (state === "running" || state === "waiting")) continue
      await command({
        ...sent,
        id: causeId(`section:${sent.id}:${child}`),
        thread: child,
      })
    }
  }

  /**
   * The receipt that a command to a thread with no host got before, or
   * null. A deleted thread keeps the receipt of its delete (protocol rule
   * 6).
   */
  function keptReceipt(command: Command): Receipt | null {
    const kept = store
      .receipts(command.thread)
      .find((one) => one.command.id === command.id)
    return kept === undefined ? null : kept.receipt
  }

  function live(thread: string): boolean {
    const host = hosts.get(thread)
    return host !== undefined && !host.deleting
  }

  const recovered = ready.then(
    () => (stopped ? undefined : children.recover(startSeqs)),
    () => undefined,
  )

  /**
   * Fills the repository of each thread that has a folder and no name: an
   * older runner kept the place as the app sent it. In the background, one
   * folder at a time. A folder with no `origin` on GitHub is read again at
   * the next start.
   */
  async function nameThreads() {
    const names = new Map<string, string | null>()
    for (const { id, place } of store.threads()) {
      // The checkout of a worktree that is gone has the same remote.
      const folder = place.worktree?.main ?? place.folder
      if (!folder || place.repository) continue
      let name = names.get(folder)
      if (name === undefined) {
        name = await repositories.nameOf(folder)
        if (stopped) return
        names.set(folder, name)
      }
      if (name !== null) hosts.get(id)?.nameRepository(name)
    }
  }
  void ready.then(
    () => work.start(),
    () => undefined,
  )
  void ready
    .then(() => (stopped ? undefined : nameThreads()))
    .catch((error: unknown) => {
      console.error("The repositories of the threads were not read.", error)
    })

  // A stop during "Take new runs" leaves the rest of the queue in idle
  // threads, and the recover of a host starts no queued message. So a start
  // with new runs not paused runs the same pass once (runner issue 17). A
  // thread whose cut turn waits for the owner keeps its queue, as before.
  void ready.then(
    () => (stopped || store.settings().paused ? undefined : pauseChanged()),
    () => undefined,
  )

  function startsLater(thread: string): boolean {
    return hosts.get(thread)?.startsLater() === true
  }

  function modeOfThread(thread: string): ThreadMode | null {
    const host = hosts.get(thread)
    if (host === undefined || host.deleting) return null
    const turn = turns.get(thread)
    return {
      modes: modes.get(thread) ?? null,
      setting: modeOf(host),
      running:
        turn === undefined ? null : (host.buildMode(turn.id) ?? turn.mode),
    }
  }

  // chat.show (runner spec 5.10). A thread shows a file from the folder of
  // its place and from the folder of its copies. When the place names none,
  // a Codex or ACP driver starts in the home folder (runner/main.ts), and
  // the home folder is no folder of the thread.
  const shows: ShowAccess = {
    async folders(thread) {
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) {
        return { cwd: homedir(), roots: [], data: options.folder }
      }
      const { folder } = host.facts().place
      const place = folder === undefined || folder === "" ? null : folder
      // A link that the agent put in a part of the path of `files` names
      // no root, and a show makes no folder.
      const files = await copies.realFolder(thread).catch(() => null)
      return {
        cwd: place ?? homedir(),
        roots: [place, files].filter((root) => root !== null),
        data: options.folder,
      }
    },
    put: (body, name) => attachments.put(body, name),
    discard: (stored) => attachments.discard(stored),
    async record(thread, turn, event) {
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) return false
      return host.show(turn, event).catch(() => false)
    },
  }

  const watchThreads = (listener: (thread: string) => void) => {
    watchers.add(listener)
    return () => {
      watchers.delete(listener)
    }
  }

  const automationClock = startClock({
    store,
    runner: id,
    core: { command, watch: watchThreads, ready },
    now: clock,
  })

  // Each open list hears of a change, whoever made it: the owner, the agent of
  // a thread, or the clock itself.
  automationClock.onChange(() => list.automations())

  // The tools of the automations write the receipt of each change in the
  // log of the thread (automations spec 5.12).
  const automations: AutomationAccess = {
    api: automationClock.api,
    reaches: automationClock.reaches,
    async record(thread, turn, event) {
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) return false
      return host.automation(turn, event).catch((error: unknown) => {
        console.error("The receipt of an automation was not written:", error)
        return false
      })
    },
  }

  return {
    id,
    ready,
    push: store.push,
    live: store.live,
    watched: (thread) => shown.has(thread),
    recovered,
    children,
    pulls,
    repositories,
    shows,
    automations,
    async note(thread, turn, event) {
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) return false
      return host.note(turn, event)
    },
    async quiet(thread, turn, event) {
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) return false
      return host.quiet(turn, event).catch(() => false)
    },
    attachments,
    acpAgents,
    drafts,
    command,
    slashCommands: (provider, folder) =>
      commandLists.get(commandKey(provider, folder)) ?? [],
    threads: (filter) => list.summaries(filter),
    thread: (thread) => list.summary(thread),
    followThreads: (cursor, filter) => list.follow(cursor, filter),
    automationsVersion: () => list.automationsVersion(),
    state: (thread) => {
      const host = hosts.get(thread)
      if (host === undefined) return null
      if (!held.has(thread)) return host.closed ? null : host.state()
      return viewOf(thread, host.state())
    },
    follow(thread, cursor, tail) {
      const host = hosts.get(thread)
      if (host === undefined) return null
      const source = follow({
        store,
        host,
        cursor,
        tail: tail ?? null,
        view: (state) => viewOf(thread, state),
      })
      if (source === null) return null
      // While a window shows the thread, the watch reads at its fast pace.
      shown.set(thread, (shown.get(thread) ?? 0) + 1)
      const open = followers.get(thread) ?? new Set()
      open.add(source)
      followers.set(thread, open)
      return {
        frames: source.frames,
        close() {
          if (open.delete(source)) {
            const left = (shown.get(thread) ?? 1) - 1
            if (left > 0) shown.set(thread, left)
            else shown.delete(thread)
            if (open.size === 0 && followers.get(thread) === open) {
              followers.delete(thread)
            }
          }
          source.close()
        },
      }
    },
    history(thread, cursor, turns) {
      if (stopped || !hosts.has(thread)) return null
      const head = store.head(thread)
      if (head === null) return null
      if (
        cursor.log !== head.id ||
        cursor.seq < 1 ||
        cursor.seq > head.lastSeq
      ) {
        return "cursor_invalid"
      }
      const { entries, earlier } = store.page(thread, cursor.seq, turns)
      const first = entries[0]?.seq ?? cursor.seq + 1
      return {
        entries,
        before:
          first <= 1 ? null : formatCursor({ log: head.id, seq: first - 1 }),
        turns: earlier,
      }
    },
    log(thread) {
      if (stopped) return null
      return store.log(thread)?.entries ?? null
    },
    markSeen(thread, seq) {
      if (stopped) return null
      const host = hosts.get(thread)
      if (host === undefined || host.facts().seq === 0) return null
      return host.seen(seq)
    },
    search: (query) => store.search(query),
    searchAll(q) {
      const found = store.search({ q })
      const rows = list.summaries("only")
      const named = new Set([
        ...found.hits.map((hit) => hit.thread),
        ...matchThreads(rows, q)
          .slice(0, SEARCH_THREADS_MAX)
          .map((summary) => summary.id),
      ])
      return { ...found, archived: rows.filter(({ id }) => named.has(id)) }
    },
    github: () => watch?.github(),
    githubChecked: () => watch?.checked ?? Promise.resolve(),
    checkGithub: () => watch?.checkSignIn(),
    machine: async () => {
      const numbers = await readMachine()
      return { runs, ...numbers }
    },
    events: store.events,
    access,
    clock: automationClock,
    settings: () => store.settings(),
    changeSettings(patch) {
      const was = store.settings().paused
      const next = store.changeSettings(keyedSettingsPatch(patch))
      keepAwake.setSetting?.(next.keepAwake)
      if (next.paused !== was && !stopped) void pauseChanged()
      return next
    },
    caller(thread) {
      if (stopped) return null
      const host = hosts.get(thread)
      if (host === undefined || host.closed || host.deleting) return null
      const turn = turns.get(thread)
      if (turn === undefined || turn.id !== host.turn()) return null
      const ranks = modes.get(thread) ?? null
      // The narrowest of the mode that the turn started in, the mode that
      // the owner set since, and the mode that the agent reports now: the
      // agent can narrow its own mode in the turn (Claude Code enters plan
      // mode by itself). None of them widens the others. As a caller, an
      // unranked mode counts as the narrowest. A plan that the owner built
      // in this turn puts the mode of the build in place of the first one.
      const agent = host.agentMode(turn.id)
      const mode = [modeOf(host), ...(agent === null ? [] : [agent])].reduce(
        (narrowest, one) =>
          callerRank(ranks, one) < callerRank(ranks, narrowest)
            ? one
            : narrowest,
        host.buildMode(turn.id) ?? turn.mode,
      )
      return {
        thread,
        turn: turn.id,
        signal: turn.abort.signal,
        mode,
        modes: ranks,
        parent: host.facts().parent ?? null,
        asked: host.asked(),
        automation: host.startedBy(),
      }
    },
    driver(thread) {
      const own = modes.get(thread)
      if (own === undefined || !live(thread)) return null
      return { modes: own, models: models.get(thread) ?? [] }
    },
    modeOf: modeOfThread,
    startsLater,
    ask(thread, turn, request) {
      const host = hosts.get(thread)
      if (stopped || host === undefined || host.closed || host.deleting) {
        return Promise.reject(new Error("The thread has no turn that runs."))
      }
      return host.ask(turn, request)
    },
    watch: watchThreads,
    stop() {
      stopping ??= (async () => {
        stopped = true
        automationClock.stop()
        if (sweepTimer !== null) clearInterval(sweepTimer)
        sweepStop.abort()
        drafts.stop()
        titleWriter.stop()
        watch?.stop()
        settling.stop()
        work.stop()
        watchers.clear()
        for (const kept of held.values()) clearTimeout(kept.timer)
        held.clear()
        // A done takes its own entry out, which a Map allows while it iterates.
        for (const kept of reopening.values()) kept.done()
        for (const timer of limitWakes.values()) clearTimeout(timer)
        limitWakes.clear()
        const open = [...hosts.values()]
        hosts.clear()
        for (const turn of turns.values()) turn.abort.abort()
        turns.clear()
        // Each close waits for its driver, up to about 20s (spec 5.4). In
        // parallel, so several threads fit in the `ExitTimeOut` of launchd.
        // The store closes only after each lane drained.
        try {
          const closes = open.map((host) => host.close())
          // Each host is closed now and writes no more entries. The write goes
          // before the wait, so a stop that the system kills still has it.
          keepLastStop()
          await Promise.all([...closes, branchesDone()])
        } finally {
          keepAwake.stop()
          // A sweep in flight reads the store.
          await sweeping
          releaseLimits()
          store.close()
        }
      })()
      return stopping
    },
  }
}

export { HostStopped }
