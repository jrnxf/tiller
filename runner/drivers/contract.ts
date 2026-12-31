// The rules that every driver keeps (runner spec 5.3), declared one time.
// fake.test.ts and claude/driver.test.ts both call driverContract, so one
// assertion proves a rule for the fake driver and for the Claude driver.
//
// Bug: the fake driver ends a turn or takes a steer at a different point
// than the Claude driver, so the tests of the thread host pass on the fake
// with a behavior that the real driver does not have.
//
// A case sees only the interface: the requests of the driver and the calls
// of its sink, or what the thread host does with them. What one driver does
// behind it stays in its own test file.

import {
  approvalEventSchema,
  deltaEventSchema,
  resultEventSchema,
  storedEventBodySchema,
  type DeltaEvent,
  type Draft,
  type SlashCommand,
  type StoredEventBody,
  type ThreadTask,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner } from "../core/core"
import { systemTool } from "../system/tools"

import type {
  ApprovalAsk,
  ApprovalReply,
  DriverData,
  DriverSink,
  Driver,
  QuestionAnswer,
  QuestionAsk,
  TaskEnded,
  TaskStopped,
  TasksEnded,
  TurnOutcome,
} from "../queue/types"

/** What the agent does in a case. */
export type DriverScenario =
  /** A text answer with no tool. */
  | "answer"
  /**
   * A tool call, then an answer. The stream stands still after the call
   * starts and before its result, until `release()` or a stop.
   */
  | "tool-held"
  /**
   * The stream stands still before its first event. A stop there gets no
   * result from the agent, as an interrupt of an idle Claude Code.
   */
  | "silent"
  /** A text answer on the saved session of an earlier turn. */
  | "resume"
  /** A tool call that asks for approval, then an answer. */
  | "approval"
  /**
   * The agent starts a process that does not exit by itself, as the leader
   * of a process group of its own, and the driver reports it. Then the
   * stream stands still in a tool call, until `release()` or a stop.
   */
  | "process-held"

export type MadeDriver = {
  driver: Driver
  /** Lets a held stream go on. */
  release(): void
  /** Resolves when the stream stands still. */
  held(): Promise<void>
  /** The saved data that a `resume` case passes. */
  data: DriverData
  /**
   * Moves the clock of the driver past its idle time. Only a driver that
   * keeps its process across turns has one.
   */
  idle?: () => Promise<void>
  /**
   * True while a turn of the agent runs in the kept process. Only a driver
   * that keeps its process across turns has one.
   */
  running?: () => boolean
}

/** What a driver can do (more drivers spec, section 5.6). */
export type ContractOptions = {
  /**
   * The driver starts a process for each turn, and `stop` resolves after
   * that process is gone. With false, one process serves the turns of the
   * thread, `stop` resolves when no turn runs, and the process ends after
   * its idle time. True by default.
   */
  processPerTurn?: boolean
  /** The driver takes a steer into the turn that runs. True by default. */
  canSteer?: boolean
  /** The driver asks for approvals and questions. True by default. */
  approvals?: boolean
}

/**
 * Makes a driver that is ready to play a scenario, on the given sink. A
 * case on the thread host passes the folder of the shell records of the
 * runner.
 */
export type DriverMaker = (
  scenario: DriverScenario,
  sink: DriverSink,
  context?: { records: string },
) => MadeDriver

export type SinkCall =
  | { kind: "event"; turn: string; event: StoredEventBody }
  | { kind: "live"; turn: string; delta: DeltaEvent }
  | { kind: "ended"; turn: string; outcome: TurnOutcome }
  | { kind: "approval"; turn: string; request: ApprovalAsk }
  | { kind: "question"; turn: string; request: QuestionAsk }
  | { kind: "saved"; data: DriverData }
  | { kind: "process"; turn: string; pid: number }
  | { kind: "mode"; turn: string; mode: string }
  | { kind: "modeChanged"; mode: string }
  | { kind: "modelChanged"; model: string }
  | { kind: "titled"; title: string }
  | { kind: "commands"; list: readonly SlashCommand[] }
  | {
      kind: "exited"
      turn: string
      pid: number
      end: { at: number; gone: boolean }
    }
  | { kind: "begin"; turn: string; origin?: string }
  | { kind: "tasks"; list: readonly ThreadTask[] }
  | { kind: "tasksEnded"; ended: TasksEnded }
  | { kind: "pending"; list: readonly string[] }
  | { kind: "taskEnded"; ended: TaskEnded }
  | { kind: "taskStopped"; stopped: TaskStopped }

/**
 * A sink that keeps each call. It approves each approval, or with `answer`
 * gives each approval that answer. It skips each question of the agent, or
 * with `reply` gives each one that answer. Each may give a promise that
 * never settles, as an owner who does not answer.
 */
export function recordingSink(
  answer: (
    request: ApprovalAsk,
    withdrawn?: AbortSignal,
  ) => Promise<ApprovalReply> = () => Promise.resolve({ answer: "approve" }),
  reply: (request: QuestionAsk) => Promise<QuestionAnswer> = () =>
    Promise.resolve("skip"),
  begin: (turn: string) => Promise<boolean> = () => Promise.resolve(true),
) {
  const calls: SinkCall[] = []
  const waiters = new Map<string, ((outcome: TurnOutcome) => void)[]>()
  let askWaiters: (() => void)[] = []
  const sink: DriverSink = {
    event: (turn, event) => calls.push({ kind: "event", turn, event }),
    live: (turn, delta) => calls.push({ kind: "live", turn, delta }),
    ended(turn, outcome) {
      calls.push({ kind: "ended", turn, outcome })
      for (const resolve of waiters.get(turn) ?? []) resolve(outcome)
      waiters.delete(turn)
    },
    approval(turn, request, withdrawn): Promise<ApprovalReply> {
      calls.push({ kind: "approval", turn, request })
      for (const resolve of askWaiters) resolve()
      askWaiters = []
      return answer(request, withdrawn)
    },
    question(turn, request): Promise<QuestionAnswer> {
      calls.push({ kind: "question", turn, request })
      for (const resolve of askWaiters) resolve()
      askWaiters = []
      return reply(request)
    },
    saved: (data) => calls.push({ kind: "saved", data }),
    process: (turn, pid) => calls.push({ kind: "process", turn, pid }),
    exited: (turn, pid, end) => calls.push({ kind: "exited", turn, pid, end }),
    begin(turn, _model, origin) {
      calls.push({ kind: "begin", turn, origin })
      return begin(turn)
    },
    tasks: (list) => calls.push({ kind: "tasks", list }),
    tasksEnded: (ended) => calls.push({ kind: "tasksEnded", ended }),
    pending: (list) => calls.push({ kind: "pending", list }),
    taskEnded: (ended) => calls.push({ kind: "taskEnded", ended }),
    taskStopped: (stopped) => calls.push({ kind: "taskStopped", stopped }),
    mode: (turn, mode) => calls.push({ kind: "mode", turn, mode }),
    modeChanged: (mode) => calls.push({ kind: "modeChanged", mode }),
    modelChanged: (model) => calls.push({ kind: "modelChanged", model }),
    titled: (title) => calls.push({ kind: "titled", title }),
    commands: (list) => calls.push({ kind: "commands", list }),
  }
  return {
    sink,
    calls,
    /** Resolves at the first end of the turn. */
    ended(turn: string): Promise<TurnOutcome> {
      const done = calls.find(
        (call) => call.kind === "ended" && call.turn === turn,
      )
      if (done?.kind === "ended") return Promise.resolve(done.outcome)
      return new Promise((resolve) => {
        waiters.set(turn, [...(waiters.get(turn) ?? []), resolve])
      })
    },
    /** Resolves when the driver asked for an approval or an answer. */
    asked(): Promise<void> {
      if (calls.some((c) => c.kind === "approval" || c.kind === "question")) {
        return Promise.resolve()
      }
      return new Promise((resolve) => askWaiters.push(resolve))
    },
    endsOf: (turn: string) =>
      calls.filter((call) => call.kind === "ended" && call.turn === turn),
    eventsOf: (turn: string) =>
      calls.flatMap((call) =>
        call.kind === "event" && call.turn === turn ? [call.event] : [],
      ),
  }
}

const draft = (id: string, text: string): Draft => ({ id, text })

/**
 * Each process group that a driver reported in a case on the thread host.
 * A test timeout skips its `finally`, so `afterEach` ends them.
 */
const reported: number[] = []

function killReported() {
  for (const group of reported.splice(0)) {
    try {
      process.kill(-group, "SIGKILL")
    } catch {
      // It ended.
    }
  }
}

/** A process of the group runs, and is not a zombie. */
async function groupRuns(group: number): Promise<boolean> {
  const ps = Bun.spawn([systemTool("ps"), "-A", "-o", "pgid=,stat="], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(ps.stdout).text()
  await ps.exited
  return text.split("\n").some((line) => {
    const [pgid, stat] = line.trim().split(/\s+/)
    return pgid === String(group) && stat !== undefined && !stat.startsWith("Z")
  })
}

// A driver makes no call after `ended`. Let the tasks that are due run, so
// a late call has its chance to show.
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

// Waits for a sink call that may come after a promise of the driver.
async function until(check: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error("The call never came.")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export function driverContract(
  name: string,
  make: DriverMaker,
  options: ContractOptions = {},
) {
  const { processPerTurn = true, canSteer = true, approvals = true } = options

  // After a stop, no turn runs in the kept process: the queue can start the
  // next turn at once. A driver with a process for each turn proves that its
  // stop waits for the end of that process in its own tests, with a real
  // process ("a stopped turn ends while its process still runs" in
  // claude/process.test.ts). The fake driver has no process to wait for.
  function nothingRuns(made: MadeDriver) {
    if (processPerTurn) return
    if (made.running === undefined) {
      throw new Error("The maker cannot see the turns of its process.")
    }
    expect(made.running()).toBe(false)
  }

  describe(`${name} keeps the driver contract`, () => {
    afterEach(killReported)

    test("a turn gives each event, then one result through ended", async () => {
      const record = recordingSink()
      const { driver } = make("answer", record.sink)
      await driver.start("turn-1", draft("d1", "Say hi."))
      const outcome = await record.ended("turn-1")
      await settle()

      expect(resultEventSchema.safeParse(outcome.result).success).toBe(true)
      expect(outcome.result.status).toBe("success")
      expect(record.endsOf("turn-1")).toHaveLength(1)
      expect(record.calls.at(-1)?.kind).toBe("ended")
      const events = record.eventsOf("turn-1")
      expect(events.length).toBeGreaterThan(0)
      // The result goes through ended only, so the log holds it one time.
      expect(events.some((event) => event.type === "result")).toBe(false)
      for (const event of events) {
        expect(storedEventBodySchema.safeParse(event).success).toBe(true)
      }
      for (const call of record.calls) {
        if (call.kind === "live") {
          expect(deltaEventSchema.safeParse(call.delta).success).toBe(true)
        }
        if ("turn" in call) expect(call.turn).toBe("turn-1")
      }
      // The data to resume the thread comes before the end of the turn.
      expect(record.calls.some((call) => call.kind === "saved")).toBe(true)
    })

    test("a stop in the middle of a tool call ends the turn one time", async () => {
      const record = recordingSink()
      const made = make("tool-held", record.sink)
      await made.driver.start("turn-1", draft("d1", "Read the note."))
      await made.held()
      expect(
        record
          .eventsOf("turn-1")
          .some(
            (event) => event.type === "step.start" && event.kind === "tool",
          ),
      ).toBe(true)
      await made.driver.stop("turn-1")
      // Bug: the stop resolves while the agent still runs, so the thread
      // host opens a new driver that resumes the session beside it, or
      // starts the next turn beside it in the kept process.
      expect(record.endsOf("turn-1")).toHaveLength(1)
      nothingRuns(made)
      const outcome = await record.ended("turn-1")
      await settle()

      expect(outcome.result.status).toBe("error")
      expect(record.endsOf("turn-1")).toHaveLength(1)
      expect(record.calls.at(-1)?.kind).toBe("ended")
      // A second stop of the ended turn does nothing.
      await made.driver.stop("turn-1")
      await settle()
      expect(record.endsOf("turn-1")).toHaveLength(1)
    })

    // Bug: a stop while an approval waits never ends the turn, so the
    // thread host, which closes the approval at the end, waits on itself.
    test.skipIf(!approvals)(
      "a stop during an approval ends the turn one time",
      async () => {
        const record = recordingSink(() => new Promise(() => {}))
        const made = make("approval", record.sink)
        await made.driver.start("turn-1", draft("d1", "Read the note."))
        await record.asked()
        // An approval is an event of the log once the host gives it an id,
        // so a bad piece of its parts fails here, not in the card.
        expect(
          record.calls.filter((call) => call.kind === "approval"),
        ).toHaveLength(1)
        for (const call of record.calls) {
          if (call.kind !== "approval") continue
          const event = {
            ...call.request,
            type: "approval",
            id: "a1",
            state: "pending",
          }
          expect(approvalEventSchema.safeParse(event).success).toBe(true)
        }
        await made.driver.stop("turn-1")
        const outcome = await record.ended("turn-1")
        await settle()

        expect(outcome.result.status).toBe("error")
        expect(record.endsOf("turn-1")).toHaveLength(1)
        expect(record.calls.at(-1)?.kind).toBe("ended")
      },
    )

    test("a stop before the first event leaves the turn open", async () => {
      const record = recordingSink()
      const made = make("silent", record.sink)
      await made.driver.start("turn-1", draft("d1", "Say hi."))
      await made.held()
      await made.driver.stop("turn-1")
      nothingRuns(made)
      const outcome = await record.ended("turn-1")
      await settle()

      expect(outcome.result.status).toBe("error")
      expect(record.endsOf("turn-1")).toHaveLength(1)
    })

    test.skipIf(!canSteer)(
      "a steer during a tool call joins the turn that runs",
      async () => {
        const record = recordingSink()
        const made = make("tool-held", record.sink)
        await made.driver.start("turn-1", draft("d1", "Read the note."))
        await made.held()
        await made.driver.steer("turn-1", draft("d2", "Then say bye."))
        made.release()
        const outcome = await record.ended("turn-1")
        await settle()

        expect(outcome.result.status).toBe("success")
        expect(record.endsOf("turn-1")).toHaveLength(1)
        // The agent read it: the queue must not send it again.
        expect(outcome.unread).toBeUndefined()
        expect(record.calls).toContainEqual({
          kind: "event",
          turn: "turn-1",
          event: { type: "steer.read", id: "d2" },
        })
      },
    )

    test("a request that names no running turn does nothing", async () => {
      const record = recordingSink()
      const { driver } = make("answer", record.sink)
      await expect(
        driver.steer("turn-0", draft("d0", "Hello?")),
      ).rejects.toThrow()
      await driver.stop("turn-0")
      await driver.start("turn-1", draft("d1", "Say hi."))
      // One turn at a time: the queue starts the next turn after `ended`.
      await expect(
        driver.start("turn-2", draft("d2", "Say hi again.")),
      ).rejects.toThrow()
      await record.ended("turn-1")
      await expect(
        driver.steer("turn-1", draft("d3", "Too late.")),
      ).rejects.toThrow()
      await settle()
      expect(
        record.calls.filter((call) => "turn" in call && call.turn !== "turn-1"),
      ).toEqual([])
      expect(record.endsOf("turn-1")).toHaveLength(1)
    })

    test("a resume runs a turn on the saved data and ends it one time", async () => {
      const record = recordingSink()
      const made = make("resume", record.sink)
      await made.driver.resume(
        "turn-2",
        made.data,
        "Your last turn was cut by a restart of the runner. Go on from where you stopped.",
      )
      const outcome = await record.ended("turn-2")
      await settle()

      expect(outcome.result.status).toBe("success")
      expect(record.endsOf("turn-2")).toHaveLength(1)
    })

    // Bug: a delete or a stop of the runner waits for endTasks, so an
    // endTasks that never resolves leaves the thread or the runner stuck.
    test("endTasks resolves with no turn and after a turn", async () => {
      const record = recordingSink()
      const { driver } = make("answer", record.sink)
      await driver.endTasks()
      await driver.start("turn-1", draft("d1", "Say hi."))
      await record.ended("turn-1")
      await driver.endTasks()
      await driver.endTasks()
      expect(record.endsOf("turn-1")).toHaveLength(1)
    })

    // Bug: a kept process outlives its thread, so each thread that ever
    // ran holds a process until the runner stops.
    test.skipIf(processPerTurn)(
      "an idle process ends after its idle time",
      async () => {
        const record = recordingSink()
        const made = make("answer", record.sink)
        await made.driver.start("turn-1", draft("d1", "Say hi."))
        await record.ended("turn-1")
        await settle()
        const started = record.calls.flatMap((call) =>
          call.kind === "process" ? [call.pid] : [],
        )
        expect(started).toHaveLength(1)
        expect(record.calls.some((call) => call.kind === "exited")).toBe(false)

        if (made.idle === undefined) throw new Error("The maker has no clock.")
        await made.idle()
        await until(() =>
          record.calls.some(
            (call) =>
              call.kind === "exited" &&
              call.pid === started[0] &&
              call.end.gone,
          ),
        )
        expect(record.endsOf("turn-1")).toHaveLength(1)
      },
    )

    // Bug: a stop of the runner during a turn left the agent process group
    // running when the driver keeps one process for the thread. Its stop
    // ends the turn and keeps the process for the next turn, and the host
    // ended no group of a turn that ran.
    test("a stop of the runner during a turn ends the group of the agent", async () => {
      const folder = mkdtempSync(join(tmpdir(), "driver-halt-"))
      const thread = crypto.randomUUID()
      const groups: number[] = []
      const box: { made?: MadeDriver } = {}
      const runner = startRunner({
        folder,
        keepAwake: { setTurns() {}, stop() {} },
        makeDriver: ({ sink, records }) => {
          const reporting: DriverSink = {
            ...sink,
            process(turn, pid) {
              groups.push(pid)
              reported.push(pid)
              sink.process(turn, pid)
            },
          }
          const made = make("process-held", reporting, { records })
          box.made = made
          return made.driver
        },
      })
      try {
        await runner.ready
        const create = await runner.command({
          id: crypto.randomUUID(),
          thread,
          type: "thread.create",
          runner: "mac-1",
          place: {},
          provider: "fake",
          model: "",
          permissionMode: "default",
          message: draft("d1", "Start the server."),
        })
        expect(create.state).toBe("accepted")
        if (box.made === undefined)
          throw new Error("The runner made no driver.")
        await box.made.held()
        expect(groups.length).toBeGreaterThan(0)
        // The host keeps the group in the lane of the thread. A command
        // goes into the lane behind that job.
        await runner.command({
          id: crypto.randomUUID(),
          thread,
          type: "thread.update",
          title: "kept",
        })
        for (const group of groups) expect(await groupRuns(group)).toBe(true)

        await runner.stop()
        for (const group of groups) expect(await groupRuns(group)).toBe(false)
      } finally {
        await runner.stop()
        rmSync(folder, { recursive: true, force: true })
      }
    }, 15_000)

    test("the modes of the driver hold its default mode", () => {
      const { driver } = make("answer", recordingSink().sink)
      expect(driver.modes.modes.map((mode) => mode.value)).toContain(
        driver.modes.default,
      )
    })
  })
}
