// "Branch from here" (edit and branch spec 5): a new thread that holds the
// conversation of another one before one message of it. The agent copies its
// session (`Driver.fork`), then the store writes the whole thread in one
// transaction, so a failure leaves no half thread. The first thread gets no
// entry, and a turn of it can run meanwhile.
import { REFUSAL, TITLE_MAX, titleLength } from "@jrnxf/tiller/chat/protocol"
import { existsSync } from "node:fs"

import { type Driver, type ForkPoint, ForkRefused } from "../queue/types"
import { inFolder } from "../worktrees/folder-lane"

import type {
  Entry,
  Receipt,
  Refusal,
  RunStartEvent,
  ThreadBranch,
  ThreadPlace,
  ThreadStartEvent,
  ThreadUpdateEvent,
  UserMessageEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { Store } from "../store/store"
import type { ThreadSettings } from "./host"

/** What a branch takes from the host of a thread, as it is now. */
export type BranchSource = {
  provider: string
  place: ThreadPlace
  /** The settings of the thread, with the mode that the owner set. */
  settings: ThreadSettings
  /** The title that the thread shows. */
  title?: string
  /** The owner or an agent named the thread, so the title is in its log. */
  named: boolean
  /** Why no turn can start in the folder now, or null. */
  untrusted: Refusal | null
  fork: Driver["fork"]
  /** Removes a copy of `fork`, also after a delete of the thread. */
  dropFork: Driver["dropFork"]
}

/** What the log of a thread gives for a branch before one message. */
type Plan = {
  /** The entries after `thread.start`, with their old places and times. */
  copy: Entry[]
  point: ForkPoint | null
  start: ThreadStartEvent
  /** The thread that holds the message in its session. */
  origin: string | null
}

const unavailable = (message: string): Refusal => ({
  code: REFUSAL.branchUnavailable,
  message,
})

const NO_POINT = unavailable("No thread can branch from this message.")
const GONE = unavailable(
  "The thread that this message comes from is deleted, so no thread can branch from it.",
)

/**
 * Reads the log for a branch before the entry `seq`. The entries before it
 * keep their places, so the notes of the owner still name the right ones.
 *
 * "Send now" starts a turn while the one before it still ends, so entries of
 * that turn can stand after the message. They go to the end of the copy: with
 * no `result`, the new thread would show that turn as cut.
 */
export function planBranch(
  entries: readonly Entry[],
  seq: number,
): Plan | { refusal: Refusal } {
  const at = entries.findIndex((entry) => entry.seq === seq)
  const [first] = entries
  const message = entries[at]
  if (first?.event.type !== "thread.start" || message === undefined) {
    return { refusal: NO_POINT }
  }
  const { turn } = message
  const event = message.event as UserMessageEvent
  if (event.type !== "user.message" || !event.branchable || !turn) {
    return { refusal: NO_POINT }
  }
  const before = entries.slice(1, at)
  const open = new Set<string>()
  let started = false
  for (const entry of before) {
    if (entry.event.type === "result") {
      if (entry.turn !== undefined) open.delete(entry.turn)
    } else if (
      entry.event.type === "user.message" ||
      entry.event.type === "run.start"
    ) {
      if (entry.turn !== undefined) open.add(entry.turn)
      started ||= entry.event.type === "run.start"
    }
    if (
      entry.event.type === "user.message" &&
      (entry.event as UserMessageEvent).session === "fresh"
    ) {
      started = false
    }
  }
  const late: Entry[] = []
  for (const entry of entries.slice(at + 1)) {
    if (open.size === 0) break
    if (entry.turn === undefined || !open.has(entry.turn)) continue
    late.push({ ...entry, seq: seq + late.length })
    if (entry.event.type === "result") open.delete(entry.turn)
  }
  if (open.size > 0) {
    return {
      refusal: {
        code: REFUSAL.turnRunning,
        message:
          "The turn before this message has not ended yet. Branch when it ends.",
      },
    }
  }
  const start = first.event as ThreadStartEvent
  const from = start.branchOf
  const plan = {
    copy: [...before, ...late],
    start,
    origin: from !== undefined && seq <= from.copied ? from.thread : null,
  }
  if (!started || event.session === "fresh") return { ...plan, point: null }
  const run = entries.find(
    (entry) => entry.turn === turn && entry.event.type === "run.start",
  )
  if (run === undefined) {
    return {
      refusal: unavailable(
        "The agent did not take this message, so no thread can branch from it.",
      ),
    }
  }
  const session = (run.event as RunStartEvent).sessionId
  return { ...plan, point: { session, turn } }
}

/** `Fix the login (branch)`: one mark, also for a branch of a branch. */
export function branchTitle(title: string): string {
  const mark = " (branch)"
  if (title.endsWith(mark)) return title
  const room = TITLE_MAX - mark.length
  const head =
    titleLength(title) <= room
      ? title
      : `${Array.from(title)
          .slice(0, room - 1)
          .join("")
          .trimEnd()}…`
  return `${head}${mark}`
}

/**
 * The change that takes the thread from the settings, the name and the archive
 * mark that its copied entries leave to those of the first thread now. Null
 * when they agree.
 */
function catchUp(
  start: ThreadStartEvent,
  copy: readonly Entry[],
): ThreadUpdateEvent | null {
  let { title, model, effort, permissionMode } = start
  let archived = false
  // The mode that the owner set: the host keeps it beside the mode now.
  let ownerMode = permissionMode
  for (const { event } of copy) {
    if (event.type !== "thread.update") continue
    const update = event as ThreadUpdateEvent
    title = update.title ?? title
    archived = update.archived ?? archived
    if (update.model !== undefined || update.effort !== undefined) {
      model = update.model ?? model
      effort = update.effort
    }
    permissionMode = update.permissionMode ?? permissionMode
    if (update.by !== "agent") ownerMode = update.permissionMode ?? ownerMode
  }
  const change: Partial<ThreadUpdateEvent> = {
    ...((title ?? "") === (start.title ?? "")
      ? {}
      : { title: start.title ?? "" }),
    ...(archived ? { archived: false } : {}),
    ...(model === start.model && (effort ?? "") === (start.effort ?? "")
      ? {}
      : {
          model: start.model,
          ...(start.effort ? { effort: start.effort } : {}),
        }),
    ...(permissionMode === start.permissionMode &&
    ownerMode === start.permissionMode
      ? {}
      : { permissionMode: start.permissionMode }),
  }
  return Object.keys(change).length === 0
    ? null
    : { type: "thread.update", ...change }
}

/**
 * Does one `thread.branch`. It gives the receipt, and the thread is in the
 * store when that is accepted. `sourceOf` gives a thread that is open here.
 */
export async function makeBranch(
  command: ThreadBranch,
  {
    store,
    sourceOf,
    stopped,
    unknown,
  }: {
    store: Store
    sourceOf: (thread: string) => BranchSource | null
    stopped: () => boolean
    /** The receipt for a thread that this runner does not hold. */
    unknown: (command: ThreadBranch) => Receipt
  },
): Promise<Receipt> {
  const { thread, source: from } = command
  const refused = (reason: Refusal): Receipt => ({
    command: command.id,
    state: "refused",
    reason,
  })
  const own = sourceOf(from)
  const log = own === null ? null : store.log(from)
  if (own === null || log === null) return unknown(command)
  /** Why the first thread gives no branch now, or null. */
  const closedTo = (): Refusal | null => {
    const now = sourceOf(from)
    if (now === null || store.thread(from) === null) {
      return unavailable("The thread was deleted meanwhile.")
    }
    if (now.untrusted !== null) return now.untrusted
    const tree = store.worktree(from)
    if (
      tree !== null &&
      (tree.removedAt !== null || !existsSync(tree.folder))
    ) {
      return {
        code: REFUSAL.worktreeGone,
        message: `The worktree folder ${tree.folder} of this thread is not there. Unarchive the thread to make it again on its branch, then branch.`,
      }
    }
    return null
  }
  // Before the copy, so a refusal here leaves nothing with the agent.
  const early = closedTo()
  if (early !== null) return refused(early)
  const plan = planBranch(log.entries, command.entry)
  if ("refusal" in plan) return refused(plan.refusal)

  // The copy of an agent can have new message ids, so a message in the copied
  // part of a branch is found only in the thread that it was sent in. The
  // copied entries keep their `seq`, so the walk needs no other look.
  let holder: string | null = from
  for (let next = plan.origin; next !== null;) {
    holder = next
    const start = store.log(next)?.entries[0]?.event as
      | ThreadStartEvent
      | undefined
    if (start === undefined) return refused(GONE)
    const { branchOf } = start
    next =
      branchOf !== undefined && command.entry <= branchOf.copied
        ? branchOf.thread
        : null
  }
  const { fork, dropFork } = sourceOf(holder) ?? {}
  if (fork === undefined) return refused(holder === from ? NO_POINT : GONE)

  const title =
    own.title === undefined || own.title === "" ? null : branchTitle(own.title)
  let data: Awaited<ReturnType<typeof fork>>
  try {
    data = await fork(plan.point, title ?? "")
  } catch (error) {
    if (error instanceof ForkRefused) return refused(unavailable(error.message))
    console.error(`The branch of the thread ${from} failed:`, error)
    return refused({
      code: REFUSAL.branchFailed,
      message:
        "The agent could not copy its session, so there is no new thread. Try again.",
    })
  }

  const write = (): Receipt => {
    if (stopped()) throw new Error("The runner stopped.")
    // The first thread went on meanwhile: a delete or an archive takes the
    // folder, and the owner can take the mark back.
    const late = closedTo()
    if (late !== null) return refused(late)
    const now = sourceOf(from) ?? own
    const tree = store.worktree(from)
    const { settings, place, provider } = now
    const { copy } = plan
    const start: ThreadStartEvent = {
      type: "thread.start",
      ...(now.named && title !== null ? { title } : {}),
      runner: plan.start.runner,
      place,
      provider,
      ...settings,
      branchOf: { thread: from, entry: command.entry, copied: copy.length + 1 },
    }
    const at = store.now()
    const entries: Entry[] = [{ seq: 1, at, event: start }, ...copy]
    const change = catchUp(start, copy)
    if (change !== null) {
      entries.push({ seq: entries.length + 1, at, event: change })
    }
    const receipt: Receipt = {
      command: command.id,
      state: "accepted",
      seq: entries.length,
    }
    store.branch({
      thread,
      from,
      create: {
        logId: crypto.randomUUID(),
        provider,
        place,
        ...(tree === null
          ? {}
          : {
              worktree: {
                main: tree.main,
                folder: tree.folder,
                branch: tree.branch,
                base: tree.base,
              },
            }),
      },
      entries,
      driver: data,
      receipt: { command, receipt },
      title,
    })
    return receipt
  }
  try {
    const tree = store.worktree(from)
    const receipt = await (tree === null
      ? write()
      : inFolder(tree.folder, write))
    if (receipt.state === "refused") await dropFork?.(data)
    return receipt
  } catch (error) {
    // After a stop the store is closed, and the write did not run.
    const halted = stopped()
    if (halted || store.thread(thread) === null) await dropFork?.(data)
    if (halted) throw error
    console.error(`The branch of the thread ${from} was not stored:`, error)
    return refused({
      code: REFUSAL.branchFailed,
      message: "The runner could not store the new thread. Try again.",
    })
  }
}
