// The restart rule (runner issue 04, runner spec 5.5). At start, the runner
// asks it what to do with each turn of a thread that has no `result`. The
// rule is pure: it does no I/O and reads no clock.
import {
  CUT_TERMINAL_REASON,
  type ApprovalUpdateEvent,
  type QuestionUpdateEvent,
  type ResultEvent,
} from "@jrnxf/tiller/chat/protocol"

import type { StoppedRun } from "../store/last-stop"

/** A turn of the log with no `result`. */
export type CutTurn = {
  turn: string
  /** The log holds a `run.cancel` entry of the turn. */
  cancelled: boolean
  /** The ids of the approvals of the turn with no `approval.update`. */
  pendingApprovals: string[]
  /**
   * The turn has an `approval` entry with no id. No update can close it, so
   * the turn counts as one that waits for an answer.
   */
  unreadApproval: boolean
  /** The ids of the questions of the turn with no `question.update`. */
  pendingQuestions: string[]
  /** The time of the last work of the turn, in ms, or null for none. */
  lastWork: number | null
}

/** What the rule reads from the log of the thread (see `readLog`). */
export type LogFacts = {
  /** In the order of their first entry. */
  cut: CutTurn[]
  /** The log holds a `run.start`, of any turn. */
  hasRunStart: boolean
}

/** The input of the rule for one thread. */
export type RestartInput = LogFacts & {
  /** The count of restart recoveries in a row before this one. */
  recoveries: number
  /** The owner setting "resume a cut turn" for the repository of the thread. */
  resumeCutTurn: boolean
  /** The `driver` table holds saved data for the thread. */
  hasDriverData: boolean
  /** The run before this one, or null when it did not end with a stop. */
  stop: StoppedRun | null
}

/** Why the turn that ran waits for the owner, as the subtype of its result. */
export type WaitReason =
  | "runner_restart_approval"
  | "runner_restart_limit"
  | "runner_restart_setting"
  | "runner_restart_no_session"

/** What the rule says for the turn that ran: the one cut turn with no cancel. */
export type RanDecision =
  | { kind: "none" }
  | { kind: "resume"; turn: string }
  | { kind: "wait"; turn: string; reason: WaitReason }

/** The events that end one turn, in the order in which the runner writes them. */
export type TurnEnd = {
  turn: string
  /**
   * An `approval.update` for each pending approval, a `question.update` for
   * each pending question, then the `result`. The last event of a turn is
   * its `result` (thread protocol 5.2).
   */
  events: (ResultEvent | ApprovalUpdateEvent | QuestionUpdateEvent)[]
}

export type RestartPlan = {
  /** The cancelled turns with no `result`, which the runner ends. */
  end: string[]
  ran: RanDecision
  /**
   * The events of each turn that the plan ends: each cancelled turn, and the
   * turn that ran unless the decision is `none`. Each turn commits in the
   * transaction of its step (rule 2).
   */
  writes: TurnEnd[]
}

/** The count of restart recoveries in a row after which a cut turn waits. */
export const RESTART_LIMIT = 3

/** The subtypes of the `result` of a turn that the rule ends. */
export const RESTART_SUBTYPE = {
  cancel: "runner_restart_cancel",
  resume: "runner_restart_resume",
  approval: "runner_restart_approval",
  limit: "runner_restart_limit",
  setting: "runner_restart_setting",
  noSession: "runner_restart_no_session",
} as const

/** The prompt of the resume, to the driver only. No `user.message` holds it. */
export const RESTART_NOTE =
  "Your last turn was cut by a restart of the runner. Go on from where you stopped."

/**
 * The fields of the `result` of a turn that the rule ends, except its
 * subtype. The status `error` on a `runner_restart_resume` result shows an
 * error on a turn whose work goes on in the next turn.
 */
export const RESTART_RESULT = {
  type: "result",
  status: "error",
  stopReason: null,
  terminalReason: CUT_TERMINAL_REASON,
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
} as const satisfies Omit<ResultEvent, "subtype">

/** The `result` of a turn that the rule ends, with its subtype. */
export function restartResult(
  subtype: (typeof RESTART_SUBTYPE)[keyof typeof RESTART_SUBTYPE],
  stoppedAt?: number,
): ResultEvent {
  return {
    ...RESTART_RESULT,
    usage: { ...RESTART_RESULT.usage },
    errors: [],
    subtype,
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
  }
}

/**
 * The time of the stop, for a turn that this stop cut. The turn worked in
 * the run that stopped, and not after the stop. A turn that an earlier run
 * left with no `result` has its last work before that run, so it gets none.
 */
function stopOf(cut: CutTurn, stop: StoppedRun | null): number | undefined {
  if (stop === null || cut.lastWork === null) return undefined
  const isOfRun =
    stop.startedAt <= cut.lastWork && cut.lastWork <= stop.stoppedAt
  return isOfRun ? stop.stoppedAt : undefined
}

/**
 * The events that end a turn: an `approval.update` in the state `cancelled`
 * for each pending approval of the turn, a `question.update` in the state
 * `cancelled` for each pending question, then its `result`. So an approval
 * or a question that stays open never makes a later cut turn wait.
 */
export function endTurn(
  cut: CutTurn,
  subtype: (typeof RESTART_SUBTYPE)[keyof typeof RESTART_SUBTYPE],
  stop: StoppedRun | null,
): TurnEnd {
  return {
    turn: cut.turn,
    events: [
      ...cut.pendingApprovals.map((id): ApprovalUpdateEvent => ({
        type: "approval.update",
        id,
        state: "cancelled",
        note: null,
      })),
      ...cut.pendingQuestions.map((id): QuestionUpdateEvent => ({
        type: "question.update",
        id,
        state: "cancelled",
        answers: null,
      })),
      restartResult(subtype, stopOf(cut, stop)),
    ],
  }
}

/**
 * What the runner does with the turns of one thread that have no `result`.
 * When several reasons to wait hold, the order of spec 5.5 names the wait:
 * approval, no session, limit, setting.
 */
export function restartRule(input: RestartInput): RestartPlan {
  const cancelled = input.cut.filter((cut) => cut.cancelled)
  const writes = cancelled.map((cut) =>
    endTurn(cut, RESTART_SUBTYPE.cancel, input.stop),
  )
  const end = cancelled.map((cut) => cut.turn)

  // At most one cut turn has no cancel (spec 5.5). Should a log hold more,
  // the last one is the turn that ran.
  const ran = input.cut.findLast((cut) => !cut.cancelled)
  if (ran === undefined) return { end, ran: { kind: "none" }, writes }

  const reason = waitReason(ran, input)
  if (reason === null) {
    writes.push(endTurn(ran, RESTART_SUBTYPE.resume, input.stop))
    return { end, ran: { kind: "resume", turn: ran.turn }, writes }
  }
  writes.push(endTurn(ran, reason, input.stop))
  return { end, ran: { kind: "wait", turn: ran.turn, reason }, writes }
}

function waitReason(ran: CutTurn, input: RestartInput): WaitReason | null {
  // A cut turn that waited for a question waits like one that waited for an
  // approval: the owner had to answer it, so the agent does not go on alone.
  if (
    ran.pendingApprovals.length > 0 ||
    ran.unreadApproval ||
    ran.pendingQuestions.length > 0
  ) {
    return RESTART_SUBTYPE.approval
  }
  // No session comes before the limit and the setting: with no session, no
  // count and no setting can resume the turn.
  if (!input.hasDriverData || !input.hasRunStart) {
    return RESTART_SUBTYPE.noSession
  }
  if (input.recoveries >= RESTART_LIMIT) return RESTART_SUBTYPE.limit
  if (!input.resumeCutTurn) return RESTART_SUBTYPE.setting
  return null
}
