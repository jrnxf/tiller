// A fake query() of the Agent SDK for the tests of the Claude driver. It
// plays a recording of tests/fixtures/sdk, so the tests need no model and
// start no process, as the fake runner of the host does.
//
// Like Claude Code, it waits for the first user message, plays the
// messages, and ends when its input ends. A play can stand still at one
// message until `release()` or an interrupt. An interrupt there gives the
// interrupt result of claude 2.1.332, or nothing when Claude Code was idle.
// A play can also ask canUseTool at one message. An interrupt aborts the
// signal of that question, as the SDK does on the cancel request of the CLI.
// Measured on 2026-12-20 with the claude 2.1.332 of the pinned SDK: an
// interrupt during an open canUseTool aborted its signal within 10 ms, and
// the turn ended with the interrupt result (`aborted_tools`).
// A play can take a few tasks to stop after an interrupt, as Claude Code
// does, and `most` counts the queries that ran at the same time.
//
// Claude Code reads back each user message as it takes it into a turn
// (`--replay-user-messages`). The k-th read-back of a recording stands for
// the k-th user message that the driver wrote: the play gives it the uuid
// and the text of that message, and waits there until that message comes,
// as a Claude Code that stays open for a task in the background. The init
// of a later turn that reads back a message waits for it too: Claude Code
// starts that turn when the message comes. It ends
// there when the input ends first. A recording with no read-back, from
// before the driver asked for them, reads back only the messages present
// at the start of the play.
//
// An interrupt while the play runs stops the turn as claude 2.1.332 does:
// the play skips to the result of the turn and gives it as the interrupt
// result, with the origin of that turn, and goes on after it. An interrupt
// at the init of a turn of its own stopped it before its model call (the
// measure of runner issue 15). Without perTaskStopAffordance, an interrupt
// also kills the background agents and workflows, and the task list
// changes (the SDK types). A shell lives on.

import { readFileSync } from "node:fs"
import { join } from "node:path"

import { isReadBack } from "./input"

import type {
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk"

const fixtureDir = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "tests",
  "fixtures",
  "sdk",
)

/** The names of the recordings in tests/fixtures/sdk. */
export function recordings(): string[] {
  return Array.from(new Bun.Glob("*.jsonl").scanSync(fixtureDir))
    .map((file) => file.replace(/\.jsonl$/, ""))
    .toSorted()
}

export function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

export type Play = {
  messages: SDKMessage[]
  /** The process exits even if the driver still has its input open. */
  exit?: boolean
  /**
   * Stand still before the message at this index. The length of the
   * messages stands still after the last one, as Claude Code stays open
   * after its result while a background shell runs.
   */
  holdAt?: number
  /** An interrupt while it stands still gives no result: Claude Code was idle. */
  quiet?: boolean
  /** Ask canUseTool before the message at `at`, and wait for the answer. */
  ask?: {
    at: number
    toolName: string
    toolUseID: string
    /** The input of the tool call. It is `{}` when left out. */
    input?: Record<string, unknown>
  }
  /**
   * Run the PreToolUse hooks of the query before the message at `at`, and
   * wait for them, as Claude Code does before a tool call. Each matcher is
   * a regular expression of the tool name. They run in order, before a hold
   * at `at`. `agentId` makes the call come from a subagent.
   */
  hooks?: {
    at: number
    toolName: string
    toolUseID: string
    permissionMode: string
    agentId?: string
  }[]
  /** The tasks that an interrupt while it stands still takes to stop it. */
  stopTasks?: number
  /** The answer of Claude Code to a question for the output of a task. */
  taskOutput?: (task: string) => Promise<unknown>
  /** The answer of Claude Code to a stop of one task. At once with none. */
  stopTask?: (task: string) => Promise<void>
  /**
   * An interrupt while it stands still does not stop the play: Claude Code
   * gave the rest of its answer before it read the interrupt.
   */
  lateStop?: boolean
  /**
   * Runs at each change of a model, a mode or an effort, before it counts.
   * A rejection is a change that Claude Code refused, and a promise that
   * never settles is a change that Claude Code never answers.
   */
  onChange?: (change: Record<string, unknown>) => void | Promise<void>
}

export type FakeCall = {
  options: Options
  /** Each user message that the driver wrote, in order. */
  prompts: SDKUserMessage[]
  interrupts: number
  /** An interrupt also emptied the queue of Claude Code. */
  queueCancelled: boolean
  /** The index of the next message to play. */
  played: number
  /** Each change of the model, the mode or the effort while it ran. */
  changes: Record<string, unknown>[]
  /** The ids of the tasks that `stopTask` got. */
  stoppedTasks: string[]
}

// The read-back of a user message that the driver wrote, in the shape of
// claude 2.1.332.
function readBack(prompt: SDKUserMessage, recorded?: SDKMessage): SDKMessage {
  return {
    ...recorded,
    type: "user",
    message: prompt.message,
    parent_tool_use_id: null,
    uuid: prompt.uuid ?? "",
    session_id: recorded?.session_id ?? "",
    isReplay: true,
  } as SDKMessage
}

// The interrupt result of claude 2.1.332: an error with no queued turn.
function aborted(messages: SDKMessage[]): SDKMessage {
  const result = messages.findLast((message) => message.type === "result")
  if (result === undefined) throw new Error("The recording has no result.")
  return abortedOf(result)
}

function abortedOf(result: SDKMessage): SDKMessage {
  return {
    ...result,
    subtype: "error_during_execution",
    is_error: true,
    stop_reason: null,
    terminal_reason: "aborted_tools",
    errors: [],
    queued_turn_count: 0,
  } as SDKMessage
}

export function fakeQuery(plays: Play[]) {
  const calls: FakeCall[] = []
  // The queries whose stream has not ended, and the most at one time.
  let running = 0
  let most = 0
  let changed: (() => void)[] = []
  let heldWaiters: (() => void)[] = []
  let holding: { release: () => void } | null = null

  const notify = () => {
    const list = changed
    changed = []
    for (const resolve of list) resolve()
  }
  const until = async (done: () => boolean) => {
    while (!done()) {
      await new Promise<void>((resolve) => changed.push(resolve))
    }
  }

  const query: typeof sdkQuery = ({ prompt, options = {} }) => {
    const next = plays[calls.length]
    if (next === undefined) throw new Error("The test planned no more queries.")
    const play: Play = next
    const call: FakeCall = {
      options,
      prompts: [],
      interrupts: 0,
      queueCancelled: false,
      played: 0,
      changes: [],
      stoppedTasks: [],
    }
    let cancelAsk: (() => void) | null = null
    calls.push(call)
    let inputEnded = false
    let interrupted = false
    let released = false
    const signal = options.abortController?.signal
    signal?.addEventListener("abort", notify)

    if (typeof prompt === "string") throw new Error("Use streaming input.")
    void (async () => {
      for await (const message of prompt) {
        call.prompts.push(message)
        notify()
      }
      inputEnded = true
      notify()
    })()

    const check = () => {
      if (signal?.aborted) throw new Error("The query was aborted.")
    }

    async function* stream(): AsyncGenerator<SDKMessage, void> {
      try {
        yield* replay()
      } finally {
        running -= 1
      }
    }

    async function* replay(): AsyncGenerator<SDKMessage, void> {
      await until(
        () => call.prompts.length > 0 || inputEnded || signal?.aborted === true,
      )
      check()
      if (call.prompts.length === 0) return
      const recordsReadBack = play.messages.some(isReadBack)
      if (!recordsReadBack) {
        for (const prompt of call.prompts.slice()) yield readBack(prompt)
      }
      // The user messages read back so far.
      let read = 0
      // The last task list of the play.
      let tasks: SDKMessage | null = null
      // The list after an interrupt killed the agents and workflows, or
      // null when it kills none.
      const killed = (): SDKMessage | null => {
        if (options.perTaskStopAffordance === true) return null
        if (tasks?.type !== "system") return null
        if (tasks.subtype !== "background_tasks_changed") return null
        const left = tasks.tasks.filter(
          (task) =>
            task.task_type !== "local_agent" &&
            task.task_type !== "local_workflow",
        )
        if (left.length === tasks.tasks.length) return null
        tasks = { ...tasks, tasks: left }
        return tasks
      }
      const resultFrom = (from: number) =>
        play.messages.findIndex(
          (message, index) => index >= from && message.type === "result",
        )
      // A later init whose turn reads back a message before its result.
      const startsWithPrompt = (at: number) => {
        const message = play.messages[at]
        if (at === 0 || !recordsReadBack) return false
        if (message?.type !== "system" || message.subtype !== "init") {
          return false
        }
        const next = play.messages.findIndex(
          (other, index) => index > at && isReadBack(other),
        )
        const end = resultFrom(at)
        return next !== -1 && (end === -1 || next < end)
      }
      for (let i = 0; i <= play.messages.length; i += 1) {
        const ask = play.ask
        if (ask !== undefined && i === ask.at) {
          const asking = new AbortController()
          cancelAsk = () => asking.abort()
          const canUseTool = options.canUseTool
          if (canUseTool === undefined) throw new Error("No canUseTool.")
          await canUseTool(ask.toolName, ask.input ?? {}, {
            signal: asking.signal,
            toolUseID: ask.toolUseID,
            requestId: `request-${ask.toolUseID}`,
          })
          cancelAsk = null
          check()
          if (interrupted) {
            yield aborted(play.messages)
            break
          }
        }
        for (const hook of play.hooks ?? []) {
          if (i !== hook.at) continue
          for (const matcher of options.hooks?.PreToolUse ?? []) {
            if (!new RegExp(matcher.matcher ?? "").test(hook.toolName)) continue
            for (const callback of matcher.hooks) {
              await callback(
                {
                  hook_event_name: "PreToolUse",
                  session_id: "",
                  transcript_path: "",
                  cwd: "",
                  permission_mode: hook.permissionMode,
                  tool_name: hook.toolName,
                  tool_input: {},
                  tool_use_id: hook.toolUseID,
                  ...(hook.agentId === undefined
                    ? {}
                    : { agent_id: hook.agentId }),
                },
                hook.toolUseID,
                { signal: new AbortController().signal },
              )
            }
          }
          check()
        }
        if (i === play.holdAt) {
          holding = { release: () => ((released = true), notify()) }
          for (const resolve of heldWaiters) resolve()
          heldWaiters = []
          await until(() => released || interrupted || signal?.aborted === true)
          holding = null
          check()
          if (interrupted && !play.lateStop) {
            for (let task = 0; task < (play.stopTasks ?? 0); task += 1) {
              await new Promise((resolve) => setTimeout(resolve, 0))
            }
            const list = killed()
            if (list !== null) yield list
            // With a result ahead, the turn stops as below and the play goes
            // on after it.
            if (play.quiet || resultFrom(i) === -1) {
              if (!play.quiet) yield aborted(play.messages)
              break
            }
          }
        }
        if (interrupted && !play.lateStop) {
          // The turn stops: its result comes as the interrupt result.
          interrupted = false
          const end = resultFrom(i)
          const result = play.messages[end]
          if (result === undefined) break
          for (const message of play.messages.slice(i, end)) {
            if (isReadBack(message) && read < call.prompts.length) read += 1
          }
          i = end
          call.played = i + 1
          const list = killed()
          if (list !== null) yield list
          yield abortedOf(result)
          await new Promise((resolve) => setTimeout(resolve, 0))
          check()
          continue
        }
        const message = play.messages[i]
        if (message === undefined) break
        if (startsWithPrompt(i)) {
          // Claude Code starts the turn of a message when it reads the
          // message: the init comes after it.
          await until(
            () =>
              call.prompts.length > read ||
              inputEnded ||
              signal?.aborted === true,
          )
          check()
          interrupted = false
          if (call.prompts.length <= read) break
        }
        call.played = i + 1
        if (isReadBack(message)) {
          // Claude Code waits for the next message, or exits when its
          // input ends. An interrupt while it waits gives no result.
          await until(
            () =>
              call.prompts.length > read ||
              inputEnded ||
              signal?.aborted === true,
          )
          check()
          interrupted = false
          const prompt = call.prompts[read]
          if (prompt === undefined) break
          read += 1
          yield readBack(prompt, message)
        } else {
          if (
            message.type === "system" &&
            message.subtype === "background_tasks_changed"
          ) {
            tasks = message
          }
          yield message
        }
        // A real child does not wait for its reader, but one task for each
        // message lets the test act between two of them.
        await new Promise((resolve) => setTimeout(resolve, 0))
        check()
      }
      if (play.exit) return
      // Claude Code exits when its input ends.
      await until(() => inputEnded || signal?.aborted === true)
      check()
    }

    running += 1
    most = Math.max(most, running)
    const iterator = stream()
    return Object.assign(iterator, {
      interrupt: async (options?: { cancelQueued?: boolean }) => {
        call.interrupts += 1
        if (options?.cancelQueued === true) call.queueCancelled = true
        interrupted = true
        cancelAsk?.()
        notify()
        return undefined
      },
      stopTask: async (task: string) => {
        call.stoppedTasks.push(task)
        await play.stopTask?.(task)
      },
      ...(play.taskOutput === undefined
        ? {}
        : { getTaskOutput: play.taskOutput }),
      setModel: async (model?: string) => {
        await play.onChange?.({ model })
        call.changes.push({ model })
      },
      setPermissionMode: async (mode: string) => {
        await play.onChange?.({ mode })
        call.changes.push({ mode })
        return { mode }
      },
      // `prompts`: the user messages that Claude Code had by then.
      setMcpServers: async (servers: Record<string, unknown>) => {
        const change = {
          servers: Object.keys(servers),
          prompts: call.prompts.length,
        }
        await play.onChange?.(change)
        call.changes.push(change)
        return { added: [], removed: [], errors: {} }
      },
      applyFlagSettings: async (settings: Record<string, unknown>) => {
        await play.onChange?.(settings)
        call.changes.push(settings)
      },
      // A recording holds no control answer: the play lists no command.
      initializationResult: async () => ({ commands: [] }),
    }) as unknown as Query
  }

  return {
    query,
    calls,
    /** The most queries that ran at the same time. */
    get most() {
      return most
    },
    release() {
      holding?.release()
    },
    held(): Promise<void> {
      if (holding !== null) return Promise.resolve()
      return new Promise((resolve) => heldWaiters.push(resolve))
    },
  }
}
