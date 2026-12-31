// The tools that drive threads: `thread.start`, `thread.send`,
// `thread.wait` and `thread.stop` (tools for threads spec, sections 5.5 and
// 5.6, rules 4, 5 and 8). Each one acts through `command` of the runner core,
// in process, so it alone may carry `from`.
//
// The command id of each act is a version 5 UUID of its cause, from the id of
// the tool call (`ids.ts`). So a retry of the same call gets the first
// receipt, and a restart cannot do the act twice.

import {
  TITLE_MAX,
  titleSchema,
  type Command,
  type MessageFrom,
  type Receipt,
  type ThreadSummary,
} from "@jrnxf/tiller/chat/protocol"
import { isAbsolute } from "node:path"
import { z } from "zod"

import { HostStopped } from "../thread/host"
import { causeId } from "./ids"
import {
  childLimit,
  DEFAULT_WAIT_SEC,
  MAX_CHAIN,
  MAX_SENDS_PER_TURN,
  MAX_WAIT_SEC,
  MAX_WAIT_THREADS,
  oneLine,
  WAIT_ANSWER_CHARS,
} from "./limits"
import { callerRank, modeRank } from "./modes"
import { lastEndedTurn, turnAnswer } from "./read"
import { defineTool, fail, ok, type ThreadMode, type ToolContext } from "./tool"
import { waitResult } from "./wait-result"

import type { WaitOutcome } from "../core/children"

const notHere = "This runner holds no such thread."
const chainRefusal = `${MAX_CHAIN} turns in a row started from a message of an agent. Ask the owner before you send more.`

/** A cause id when the agent gave the id of its call, else a new id. */
function idOf(cause: string, toolUseId: string | null): string {
  return toolUseId === null
    ? crypto.randomUUID()
    : causeId(`${cause}:${toolUseId}`)
}

function fromOf({ caller, toolUseId }: ToolContext): MessageFrom {
  return { kind: "thread", thread: caller.thread, toolUseId: toolUseId ?? "" }
}

function find(
  summaries: readonly ThreadSummary[],
  thread: string,
): ThreadSummary | undefined {
  return summaries.find((one) => one.id === thread)
}

function receiptOf(receipt: Receipt) {
  return receipt.state === "refused"
    ? fail(`The runner refused it: ${receipt.reason.message}`)
    : ok({ command: receipt.command, state: receipt.state })
}

/** Does a command, and turns a stopped thread into a sentence. */
async function act(
  context: ToolContext,
  command: Command,
): Promise<Receipt | string> {
  try {
    return await context.runner.command(command)
  } catch (error) {
    if (error instanceof HostStopped) {
      return "The thread stopped. It starts again at the next start of the runner."
    }
    throw error
  }
}

/**
 * The wider of the setting and the mode of the turn that runs, as a target
 * of work: a message runs in the turn that runs, or in the next one.
 */
function widest(mode: ThreadMode): { rank: number; name: string } {
  const setting = {
    rank: modeRank(mode.modes, mode.setting),
    name: mode.setting,
  }
  if (mode.running === null) return setting
  const running = {
    rank: modeRank(mode.modes, mode.running),
    name: mode.running,
  }
  return running.rank > setting.rank ? running : setting
}

/** The name of a mode on a card: the empty mode has a name too. */
function shown(mode: string): string {
  return mode === "" ? "(none)" : mode
}

/**
 * True when `thread` is a child or a grandchild of `caller` (rule 8: an act
 * that stops a turn stays in the family of the caller).
 */
function inFamily(
  summaries: readonly ThreadSummary[],
  caller: string,
  thread: string,
): boolean {
  let parent = find(summaries, thread)?.parent
  for (let hop = 0; hop < 2 && parent !== undefined; hop += 1) {
    if (parent === caller) return true
    parent = find(summaries, parent)?.parent
  }
  return false
}

/**
 * The starts of each parent, one after the other. Two calls in parallel
 * otherwise both pass the limits before either child exists.
 */
const starting = new Map<string, Promise<unknown>>()

function inTurn<T>(parent: string, work: () => Promise<T>): Promise<T> {
  const before = starting.get(parent) ?? Promise.resolve()
  const next = before.then(work, work)
  const kept = next.catch(() => undefined)
  starting.set(parent, kept)
  void kept.then(() => {
    if (starting.get(parent) === kept) starting.delete(parent)
  })
  return next
}

export const threadStart = defineTool({
  name: "start",
  description:
    "Starts a thread with the prompt as its first message. By default it is a child thread in your folder: it runs on its own, call wait to get its answer, or go on with other work and get a notice when it ends. top true starts a top-level thread of the owner instead, with no parent, in the sidebar as any thread: give folder for another folder, or worktree with base for a new worktree. The thread gets your provider, and your model and mode unless you name a narrower mode or another model. A child cannot start threads.",
  input: z.object({
    title: titleSchema.describe(
      `A short title, of at most ${TITLE_MAX} characters.`,
    ),
    prompt: z.string().min(1).describe("The first message of the child."),
    model: z.string().optional().describe("A model of your provider."),
    mode: z
      .string()
      .optional()
      .describe("A permission mode as narrow as yours, or narrower."),
    worktree: z
      .boolean()
      .optional()
      .describe(
        "True: the thread works in a new git worktree of its own, on a new branch from base (your HEAD commit by default), so it sees your commits and does not change your files. Commit first what it must see.",
      ),
    base: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "The commit or ref that the new worktree starts from, such as origin/main. Only with worktree.",
      ),
    top: z
      .boolean()
      .optional()
      .describe(
        "True: a top-level thread of the owner, with no parent, not a child of yours. wait does not cover it, and you get no notice when it ends.",
      ),
    folder: z
      .string()
      .optional()
      .describe(
        "The absolute path of the folder that the thread works in, or the repository of its worktree. Only with top. By default, your folder.",
      ),
  }),
  changes: true,
  parentsOnly: true,
  handler(input, context) {
    const { caller } = context
    // The tool server leaves `start` out of the list of a child. This is
    // the second check.
    if (caller.parent !== null) {
      return Promise.resolve(fail("A child thread cannot start a thread."))
    }
    return inTurn(caller.thread, () => start(input, context))
  },
})

async function start(
  input: {
    title: string
    prompt: string
    model?: string
    mode?: string
    worktree?: boolean
    base?: string
    top?: boolean
    folder?: string
  },
  context: ToolContext,
) {
  const { caller, runner, toolUseId, signal } = context
  if (signal.aborted) return fail("The calling turn ended.")
  const top = input.top === true
  if (input.folder !== undefined && !top) {
    return fail("A child works in your folder. Give folder only with top true.")
  }
  if (input.folder !== undefined && !isAbsolute(input.folder)) {
    return fail("folder must be an absolute path.")
  }
  if (input.base !== undefined && input.worktree !== true) {
    return fail("Give base only with worktree true.")
  }
  const summaries = runner.threads()
  const own = find(summaries, caller.thread)
  const driver = runner.driver(caller.thread)
  if (own === undefined || driver === null) return fail(notHere)
  // A top-level thread is no child of the caller, so the child limits do
  // not count it. The chain limit does: its first message is from an agent.
  const limit = top ? null : childLimit(summaries, caller.thread)
  if (limit !== null) return fail(limit.message)
  const place = runner.children.chain(caller.thread, caller.turn) + 1
  if (place > MAX_CHAIN) return fail(chainRefusal)

  const modes = caller.modes ?? driver.modes
  let mode = caller.mode
  if (input.mode !== undefined) {
    if (!Object.hasOwn(modes.ranks, input.mode)) {
      return fail(
        `No such mode. The modes: ${Object.keys(modes.ranks).join(", ")}.`,
      )
    }
    if (modeRank(modes, input.mode) > callerRank(modes, caller.mode)) {
      return fail(
        `The mode "${input.mode}" is wider than your mode "${caller.mode}". A child gets your mode or a narrower one.`,
      )
    }
    mode = input.mode
  }
  const model = input.model ?? own.model
  if (
    input.model !== undefined &&
    !driver.models.some((one) => one.value === input.model)
  ) {
    return fail(
      `No such model. The models: ${driver.models.map((one) => one.value).join(", ")}.`,
    )
  }

  const title = oneLine(input.title)
  const thread = idOf(`start-thread:${caller.thread}`, toolUseId)
  // A child shares the folder of its parent (tools spec, section 6, item 3).
  // A top-level thread can name another folder (section 5.14).
  const where =
    input.folder === undefined ? own.place : { folder: input.folder }
  const command: Command = {
    id: idOf(`start:${caller.thread}`, toolUseId),
    thread,
    type: "thread.create",
    runner: runner.id,
    // With `worktree`, the thread gets a worktree of its own, with the HEAD
    // commit of the caller as its base unless it names one (runner spec
    // 5.12).
    ...(input.worktree === true
      ? {
          place: where.folder === undefined ? {} : { folder: where.folder },
          worktree: { base: input.base ?? "HEAD" },
        }
      : { place: where }),
    provider: own.provider,
    model,
    permissionMode: mode,
    message: {
      id: idOf(`start-message:${caller.thread}`, toolUseId),
      text: input.prompt,
    },
    title,
    ...(top ? {} : { parent: caller.thread }),
    from: fromOf(context),
  }
  runner.children.chained(command.id, place)
  const receipt = await act(context, command)
  if (typeof receipt === "string") return fail(receipt)
  if (receipt.state === "refused") return receiptOf(receipt)
  const state = find(runner.threads(), thread)?.state ?? "running"
  return ok({ thread, title, state, ...(top && { top }) })
}

export const threadSend = defineTool({
  name: "send",
  description:
    "Sends a message to another thread of this runner, marked as from you. how auto starts a turn when the thread is idle, and waits in its queue while a turn runs. how interrupt stops the turn that runs first, and only in a child or a grandchild of your thread. A thread in a wider permission mode than yours gets it only after the owner says yes.",
  input: z.object({
    thread: z.string().describe("The id of the thread."),
    text: z.string().min(1),
    how: z.enum(["auto", "interrupt"]).default("auto"),
  }),
  changes: true,
  async handler({ thread, text, how }, context) {
    const { caller, runner, toolUseId, signal } = context
    if (thread === caller.thread) {
      return fail("This is your own thread. Send to another thread.")
    }
    const summaries = runner.threads()
    const target = find(summaries, thread)
    const mode = runner.modeOf(thread)
    if (target === undefined || mode === null) return fail(notHere)
    // Rule 8: an interrupt stops a turn, as `stop` does, so it stays in the
    // family of the caller.
    if (how === "interrupt" && !inFamily(summaries, caller.thread, thread)) {
      return fail(
        "You can interrupt only a child or a grandchild of your thread. Send with how auto.",
      )
    }
    if (runner.children.sent(caller.turn) > MAX_SENDS_PER_TURN) {
      return fail(
        `This turn sent ${MAX_SENDS_PER_TURN} messages, the limit of a turn.`,
      )
    }
    const place = runner.children.chain(caller.thread, caller.turn) + 1
    if (place > MAX_CHAIN) return fail(chainRefusal)

    // Rule 5: a thread in a wider mode gets the work only after a yes.
    const asked = widest(mode)
    if (asked.rank > callerRank(caller.modes, caller.mode)) {
      // The card names the mode that the message may run in. When the turn
      // that runs and the setting differ, it names both.
      const both = mode.running !== null && mode.running !== mode.setting
      const where = both
        ? `That thread runs a turn in the mode "${shown(mode.running ?? "")}", and its next turn runs in the mode "${shown(mode.setting)}". The message runs in one of them.`
        : `That thread runs in the mode "${shown(asked.name)}".`
      try {
        const reply = await runner.ask(caller.thread, caller.turn, {
          step: null,
          toolName: "mcp__thread__send",
          toolUseId: toolUseId ?? "",
          input: { thread, text, how },
          reason: null,
          question: `Send this message to "${oneLine(target.title ?? "") || "Untitled"}"?`,
          effect: `${where} The mode "${shown(asked.name)}" is wider than the mode "${shown(caller.mode)}" of this thread.`,
          fields: [
            { label: "Thread", value: thread },
            { label: "Its mode", value: shown(asked.name) },
            ...(both
              ? [
                  { label: "Its turn", value: shown(mode.running ?? "") },
                  { label: "Its setting", value: shown(mode.setting) },
                ]
              : []),
            { label: "This mode", value: shown(caller.mode) },
          ],
          body: text,
          calls: 1,
        })
        if (reply.answer !== "approve") {
          return fail("The owner did not say yes. Nothing was sent.")
        }
      } catch {
        return fail("The question closed with no answer. Nothing was sent.")
      }
      // The yes holds for the mode that the owner saw, in this turn.
      const now = runner.modeOf(thread)
      if (signal.aborted) return fail("The calling turn ended.")
      if (now === null) return fail(notHere)
      if (widest(now).rank > asked.rank) {
        return fail("The mode of that thread changed. Nothing was sent.")
      }
    }

    const id = idOf(`send:${caller.thread}`, toolUseId)
    runner.children.chained(id, place)
    const receipt = await act(context, {
      id,
      thread,
      type: "message.send",
      draft: { id: idOf(`send-message:${caller.thread}`, toolUseId), text },
      how,
      from: fromOf(context),
    })
    if (typeof receipt === "string") return fail(receipt)
    return receiptOf(receipt)
  },
})

export const threadWait = defineTool({
  name: "wait",
  description:
    "Waits until each thread is not running, or the time ends. A thread that waits for the owner counts as not running. A thread with a queued message counts as running, also while new runs are paused: then its reason says so. A thread whose queued message failed to start counts as not running. Gives each thread's state, the id of its last ended turn, and the final answer of that turn. While you wait for a child, it sends you no notice.",
  input: z.object({
    threads: z.array(z.string()).min(1).max(MAX_WAIT_THREADS),
    timeoutSec: z
      .number()
      .int()
      .min(1)
      .max(MAX_WAIT_SEC)
      .default(DEFAULT_WAIT_SEC),
  }),
  changes: false,
  async handler({ threads, timeoutSec }, { caller, runner, signal }) {
    const ids = [...new Set(threads)]
    if (ids.includes(caller.thread)) {
      return fail("This is your own thread. A thread cannot wait for itself.")
    }
    if (caller.parent !== null && ids.includes(caller.parent)) {
      return fail(
        "This is your parent. It waits for you, so a wait for it never ends.",
      )
    }
    const unknown = ids.filter((id) => find(runner.threads(), id) === undefined)
    if (unknown.length > 0) return fail(`${notHere} ${unknown.join(", ")}`)

    const release = runner.children.cover(caller.thread, ids)
    // Only a result that reaches the agent gives it the end of a child.
    let outcome: WaitOutcome = "lost"
    try {
      // A thread with a queued message and no turn starts a turn later,
      // idle or failed: the pause holds it, or "Take new runs" has not
      // reached it yet. The wait goes on, as for a queued job (runner
      // issue 17). A queued start that failed ends the wait: nothing starts
      // it again until a turn starts, a new message joins the queue, "Take
      // new runs" (a pause toggle) runs, or the runner starts again with new
      // runs not paused (not for a thread that waits for the owner).
      const done = () =>
        ids.every(
          (id) =>
            find(runner.threads(), id)?.state !== "running" &&
            !runner.startsLater(id),
        )
      const ended = await new Promise<"done" | "time" | "aborted">(
        (resolve) => {
          const timer = setTimeout(() => finish("time"), timeoutSec * 1000)
          const onAbort = () => finish("aborted")
          const stop = runner.watch(() => {
            if (done()) finish("done")
          })
          signal.addEventListener("abort", onAbort, { once: true })
          function finish(how: "done" | "time" | "aborted") {
            clearTimeout(timer)
            stop()
            signal.removeEventListener("abort", onAbort)
            resolve(how)
          }
          if (signal.aborted) finish("aborted")
          else if (done()) finish("done")
        },
      )
      if (ended === "aborted") return fail("The calling turn ended.")
      const summaries = runner.threads()
      const result = waitResult(
        ended === "time",
        ids.map((id) => {
          const one = find(summaries, id)
          const entries = runner.log(id) ?? []
          const turn = lastEndedTurn(entries)
          const answer = turn === null ? null : turnAnswer(entries, turn)
          const reason = runner.state(id)?.reason
          return {
            thread: id,
            title: one?.title ?? null,
            state: one?.state ?? "gone",
            ...(reason !== undefined && { reason }),
            turn,
            answer:
              answer !== null && answer.length > WAIT_ANSWER_CHARS
                ? `${answer.slice(0, WAIT_ANSWER_CHARS)}… (cut)`
                : answer,
          }
        }),
      )
      outcome = "given"
      return ok(result)
    } finally {
      // The end of a child turn wakes this wait in the same commit that
      // tells the core the turn ended, so the wait still covers it there.
      // A wait with no result sends the notice of each child that ended
      // during it, so the end reaches the parent all the same.
      await Promise.resolve()
      release(outcome)
    }
  },
})

export const threadStop = defineTool({
  name: "stop",
  description:
    "Stops the turn that runs in a child or a grandchild of your thread. The thread stays, and takes new messages.",
  input: z.object({ thread: z.string().describe("The id of the thread.") }),
  changes: true,
  async handler({ thread }, context) {
    const { caller, runner, toolUseId } = context
    if (thread === caller.thread) {
      return fail("This is your own thread. End your turn instead.")
    }
    const summaries = runner.threads()
    const target = find(summaries, thread)
    if (target === undefined) return fail(notHere)
    // Rule 8: a stop reaches only the family of the caller.
    if (!inFamily(summaries, caller.thread, thread)) {
      return fail("You can stop only a child or a grandchild of your thread.")
    }
    if (target.turn === undefined) {
      return ok({ stopped: false, state: target.state })
    }
    const receipt = await act(context, {
      id: idOf(`stop:${caller.thread}`, toolUseId),
      thread,
      type: "turn.cancel",
      turn: target.turn,
    })
    if (typeof receipt === "string") return fail(receipt)
    return receiptOf(receipt)
  },
})

/** The tools that drive threads, in the order of `tools/list`. */
export const driveTools = [threadStart, threadSend, threadWait, threadStop]
