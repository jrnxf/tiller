// A driver that plays a script of events instead of an agent (runner issue
// 03), for the tests of the runner. It keeps the same contract as the Claude
// driver (./contract.ts), so a test of the thread host on the fake holds for
// the real driver.
//
// Each turn plays the steps that the script gives for it, one step for each
// task of the event loop, so a test can act between two steps. A `hold` step
// stands still until `release()`, its file or a stop. A stop during an
// `approval` step stops the wait, as the Claude driver denies the call on a
// stop. A stopped
// turn takes a few tasks to end, as a real agent does, and the stop resolves
// only after the turn ended, as in the Claude driver. The fake takes the
// files of a draft and ignores their bytes (runner issue 09). With
// `attachments: false`, it takes none, and a draft with files rejects, as
// in the Claude driver. A `tool` step calls a tool of the tool server over
// HTTP with the token of the thread, as an agent does, and waits for its
// answer. A stop ends the call, as Claude Code drops it.

import { existsSync } from "node:fs"

import { claudeModelOptions, claudeModes } from "./claude/choices"

import type {
  DeltaEvent,
  Draft,
  ResultEvent,
  SlashCommand,
  StoredEventBody,
  ThreadTask,
} from "@jrnxf/tiller/chat/protocol"

import type {
  ApprovalAsk,
  DriverData,
  DriverModes,
  DriverSink,
  Driver,
  ToolServerAccess,
} from "../queue/types"
import type { ToolServerName } from "../tools/tool"

function noAttachments(message: Draft) {
  if ((message.attachments?.length ?? 0) > 0) {
    throw new Error(
      "The driver sends no attachments yet (thread protocol 5.9).",
    )
  }
}

export type FakeStep =
  | { kind: "event"; event: StoredEventBody }
  | { kind: "live"; delta: DeltaEvent }
  | { kind: "saved"; data: DriverData }
  | { kind: "process"; pid: number }
  /** Asks the sink, and waits for the answer, the close or a stop. */
  | { kind: "approval"; request: ApprovalAsk }
  /**
   * Stands still until `release()` or a stop. With `until`, it also goes on
   * when that file exists, for a test outside the process of the runner.
   */
  | { kind: "hold"; until?: string }
  /**
   * Calls a thread tool with the token of the thread, and waits for its
   * answer. Its `tool.result` event holds the text of the answer.
   */
  | {
      kind: "tool"
      server: ToolServerName
      name: string
      input: Record<string, unknown>
      toolUseId: string
    }

/** The answer of a `tool` step, as the agent got it. */
export type FakeToolAnswer = {
  toolUseId: string
  isError: boolean
  text: string
}

/** What one turn plays, and the result that ends it when nothing stops it. */
export type FakeTurn = { steps: FakeStep[]; result: ResultEvent }

/** What a driver request asked for, in the order of the calls. */
export type FakeRequest =
  | { kind: "start"; turn: string; message: Draft; session?: "fresh" }
  | { kind: "resume"; turn: string; data: DriverData; note: string }
  | { kind: "steer"; turn: string; message: Draft }
  | { kind: "stop"; turn: string }

export type FakeDriver = Driver & {
  /** Each request that the driver took. A rejected request is not here. */
  readonly requests: FakeRequest[]
  /** The calls of `endTasks`. */
  readonly tasksEnded: number
  /** Lets the turn that stands still at a `hold` step go on. */
  release(): void
  /** Resolves when the turn stands still at a `hold` step. */
  held(): Promise<void>
  /**
   * Starts a turn by itself, as Claude Code does at the end of a task in
   * the background (runner spec 5.13). It gives the id of the turn, or
   * null when the sink did not take it.
   */
  task(): Promise<string | null>
  /** Reports the list of the live tasks to the sink. */
  reportTasks(list: readonly ThreadTask[]): void
  /** Reports the options that wait for a new process to the sink. */
  reportPending(list: readonly string[]): void
  /** Reports the list of the slash commands to the sink. */
  reportCommands(list: readonly SlashCommand[]): void
  /**
   * Holds the next stops of a task until the answer: whether the agent took
   * the stop. A stop that it took tells the sink of the stop. A stop with no
   * hold takes effect at once.
   */
  holdStops(): (took: boolean) => void
  /** The ids of the tasks that `stopTask` got, in order. */
  readonly stoppedTasks: readonly string[]
  /** The answer of each `tool` step, in order. */
  readonly toolAnswers: readonly FakeToolAnswer[]
  /** How many calls of `stopTask` gave their answer. */
  readonly stopsAnswered: number
}

/** The result of a turn that a stop ended. */
export const stoppedResult: ResultEvent = {
  type: "result",
  status: "error",
  subtype: "error_during_execution",
  stopReason: null,
  terminalReason: "aborted_streaming",
  totalCostUsd: null,
  costIsEstimate: true,
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
  },
  text: null,
  structuredOutput: null,
  errors: [],
}

/**
 * The modes and the models of the fake driver: those of the Claude driver,
 * so a fake runner offers the owner what the real one offers.
 */
export const fakeModes: DriverModes = claudeModes
export const fakeModels = claudeModelOptions

type Playing = {
  id: string
  stopped: boolean
  /** Resolves after the turn ended. */
  finished: Promise<void>
  wake: (() => void) | null
  /** Ends the wait of an `approval` step. */
  cancelAsk: (() => void) | null
  /** Ends the call of a `tool` step. */
  toolCall: AbortController | null
}

const noop = () => {}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export function makeFakeDriver(options: {
  sink: DriverSink
  /** The steps of each turn. `text` is the message, or the note of a resume. */
  script: (request: {
    turn: string
    kind: "start" | "resume" | "task"
    text: string
  }) => FakeTurn
  modes?: DriverModes
  /** The models of the driver. Default: those of the Claude driver. */
  models?: Driver["models"]
  /** The tasks that a stopped turn takes to end. */
  stopTasks?: number
  /** The driver takes files. Default true. */
  attachments?: boolean
  /** The tool server and the token of the thread, for a `tool` step. */
  threadTools?: ToolServerAccess
}): FakeDriver {
  const { sink } = options
  const takesFiles = options.attachments ?? true
  const checkFiles = (message: Draft) => {
    if (!takesFiles) noAttachments(message)
  }
  const stopTasks = options.stopTasks ?? 3
  const requests: FakeRequest[] = []
  let tasksEnded = 0
  const stoppedTasks: string[] = []
  let stopsAnswered = 0
  let reported: readonly ThreadTask[] = []
  const toolAnswers: FakeToolAnswer[] = []

  /** Calls a tool as Claude Code does, with the id of the call in `_meta`. */
  async function callTool(
    step: Extract<FakeStep, { kind: "tool" }>,
    signal: AbortSignal,
  ): Promise<FakeToolAnswer> {
    const access = options.threadTools
    const url = access?.urls[step.server]
    if (access === undefined || url === undefined) {
      return {
        toolUseId: step.toolUseId,
        isError: true,
        text: "The fake has no tool server.",
      }
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${access.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: step.name,
            arguments: step.input,
            _meta: { "claudecode/toolUseId": step.toolUseId },
          },
        }),
      })
      const body = (await response.json()) as {
        result?: { isError?: boolean; content?: { text?: string }[] }
        error?: { message?: string }
      }
      return {
        toolUseId: step.toolUseId,
        isError: body.result?.isError === true || body.error !== undefined,
        text: body.result?.content?.[0]?.text ?? body.error?.message ?? "",
      }
    } catch (error) {
      return {
        toolUseId: step.toolUseId,
        isError: true,
        text: error instanceof Error ? error.message : String(error),
      }
    }
  }
  /** The listed tasks that got their stop line, as the Claude driver keeps. */
  const told = new Set<string>()
  let stopHold: {
    promise: Promise<boolean>
    resolve: (took: boolean) => void
  } | null = null
  let live: Playing | null = null
  /** Each turn that has not ended, also a stopped one. */
  const playing = new Map<string, Playing>()
  let holding: Playing | null = null
  let heldWaiters: (() => void)[] = []

  async function play(turn: Playing, script: FakeTurn, end: () => void) {
    for (const step of script.steps) {
      await nextTask()
      if (turn.stopped) break
      switch (step.kind) {
        case "event":
          sink.event(turn.id, step.event)
          break
        case "live":
          sink.live(turn.id, step.delta)
          break
        case "saved":
          sink.saved(step.data)
          break
        case "process":
          sink.process(turn.id, step.pid)
          break
        case "approval":
          await Promise.race([
            sink.approval(turn.id, step.request).catch(() => undefined),
            new Promise<void>((resolve) => {
              turn.cancelAsk = resolve
            }),
          ])
          turn.cancelAsk = null
          break
        case "tool": {
          const call = new AbortController()
          turn.toolCall = call
          const answer = await callTool(step, call.signal)
          turn.toolCall = null
          if (turn.stopped) break
          toolAnswers.push(answer)
          sink.event(turn.id, {
            type: "tool.result",
            step: null,
            toolUseId: answer.toolUseId,
            isError: answer.isError,
            output: answer.text,
          })
          break
        }
        case "hold": {
          const { until } = step
          const look =
            until === undefined
              ? undefined
              : setInterval(() => {
                  if (existsSync(until)) turn.wake?.()
                }, 20)
          await new Promise<void>((resolve) => {
            turn.wake = resolve
            holding = turn
            for (const waiter of heldWaiters) waiter()
            heldWaiters = []
          })
          clearInterval(look)
          holding = null
          break
        }
      }
    }
    await nextTask()
    for (let i = 0; turn.stopped && i < stopTasks; i += 1) await nextTask()
    if (live === turn) live = null
    playing.delete(turn.id)
    sink.ended(turn.id, {
      result: turn.stopped ? stoppedResult : script.result,
    })
    end()
  }

  function begin(id: string, kind: "start" | "resume" | "task", text: string) {
    if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
    // The script first: a script that throws leaves no turn behind.
    const script = options.script({ turn: id, kind, text })
    let end: () => void = noop
    const turn: Playing = {
      id,
      stopped: false,
      finished: new Promise<void>((resolve) => {
        end = resolve
      }),
      wake: null,
      cancelAsk: null,
      toolCall: null,
    }
    live = turn
    playing.set(id, turn)
    void play(turn, script, end)
  }

  return {
    modes: options.modes ?? fakeModes,
    models: options.models ?? fakeModels,
    attachments: takesFiles,
    requests,
    async start(turn, message, setup) {
      checkFiles(message)
      begin(turn, "start", message.text)
      requests.push({
        kind: "start",
        turn,
        message,
        ...(setup?.session === undefined ? {} : { session: setup.session }),
      })
    },
    async resume(turn, data, note) {
      begin(turn, "resume", note)
      requests.push({ kind: "resume", turn, data, note })
    },
    async steer(turn, message) {
      checkFiles(message)
      if (live?.id !== turn) throw new Error(`The turn ${turn} does not run.`)
      requests.push({ kind: "steer", turn, message })
    },
    async stop(turn) {
      const own = playing.get(turn)
      if (own === undefined) return
      if (!own.stopped) {
        requests.push({ kind: "stop", turn })
        own.stopped = true
        own.wake?.()
        own.cancelAsk?.()
        own.toolCall?.abort()
        if (live === own) live = null
      }
      await own.finished
    },
    // The fake starts no process and no task.
    async endTasks() {
      tasksEnded += 1
    },
    async stopTask(task) {
      const known = reported.find((one) => one.id === task)
      if (known === undefined) return false
      stoppedTasks.push(task)
      const took = await (stopHold === null ? true : stopHold.promise)
      stopsAnswered += 1
      if (took && !told.has(task)) {
        told.add(task)
        sink.taskStopped({ task, description: known.description })
      }
      return took
    },
    holdStops() {
      const hold = Promise.withResolvers<boolean>()
      stopHold = hold
      return (took) => {
        stopHold = null
        hold.resolve(took)
      }
    },
    async task() {
      const id = crypto.randomUUID()
      if (!(await sink.begin(id))) return null
      begin(id, "task", "")
      return id
    },
    reportTasks(list) {
      reported = list
      for (const id of told) {
        if (!list.some((task) => task.id === id)) told.delete(id)
      }
      sink.tasks(list)
    },
    reportPending(list) {
      sink.pending(list)
    },
    reportCommands(list) {
      sink.commands(list)
    },
    get stoppedTasks() {
      return stoppedTasks
    },
    get toolAnswers() {
      return toolAnswers
    },
    get stopsAnswered() {
      return stopsAnswered
    },
    get tasksEnded() {
      return tasksEnded
    },
    release() {
      holding?.wake?.()
    },
    held() {
      if (holding !== null) return Promise.resolve()
      return new Promise<void>((resolve) => heldWaiters.push(resolve))
    },
  }
}
