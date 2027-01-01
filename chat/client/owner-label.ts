// The owner label (thread screens spec 5.8, issue 04): who owns the next step
// of a thread, in a few words, with its actions. One pure function gives it,
// so the thread panel, the phone rows and the rows of the shell never
// disagree (spec rule 5). Later screens import it and copy no table.
import {
  CUT_WAITS,
  limitHolds,
  needsYouCaseOf,
  plainTitle,
  pullRequestStatus,
  summaryFactsOf,
  summaryTurnFailed,
  type CardAnswer,
  type Entry,
  type LastResult,
  type LimitStop,
  type PullRequestCheck,
  type PullRequestCheckState,
  type PullRequestView,
  type SessionState,
  type SummaryCardAnswer,
  type TextPart,
  type ThreadGitWork,
} from "../protocol"
import { formatDuration } from "./duration"
import { finishOf } from "./finish"
import { resetLabel } from "./local-time"
import { openCardOf, type OpenCard } from "./open-card"

// --- The pull request view model --------------------------------------------
// The shape is on the wire now: the summary of a thread carries it
// (`threadSummarySchema`). It lives in the protocol, and this file gives it
// again, so each caller keeps its import.

export type { PullRequestCheck, PullRequestCheckState, PullRequestView }

// The rule of the state of a pull request and of the end of a limit moved to
// the "needs you" mark of the protocol (spec 5.18). This file gives them
// again, so each caller keeps its import.
export { limitHolds, pullRequestStatus }

// --- The input --------------------------------------------------------------

// The facts of the summary are on the wire now (protocol spec 5.17). This
// file gives their types again, so each caller keeps its import.
export type { CardAnswer, LastResult, LimitStop }

/** What `ownerOf` reads of the last result: no turn. */
export type OwnerResult = Pick<
  LastResult,
  "status" | "subtype" | "cancelled" | "cause"
> &
  Partial<Pick<LastResult, "at" | "cutAt">>

/**
 * What `ownerOf` reads. Each field but the state is optional: a row with no
 * stream has only the state, the last `seq` and the seen mark (spec 5.8, the
 * fallback table), and the rows of the table that need more do not hold.
 */
export type OwnerInput = {
  state: SessionState
  /** The last `seq` of the thread that is not the line of a reminder. */
  lastSeq?: number
  /** The seen mark: the last `seq` that the owner saw. Absent: 0. */
  seenSeq?: number
  openCard?: OpenCard | null
  lastResult?: OwnerResult | null
  limit?: LimitStop | null
  /** An answer that this app does not know reads as no answer. */
  lastCardAnswer?: SummaryCardAnswer | null
  /** The pull requests of the thread, also a closed or merged one. */
  pullRequests?: readonly PullRequestView[]
  /** What the thread left in its folder. Absent: nobody knows. */
  gitWork?: ThreadGitWork
  /**
   * The time now, in ms, for the time of a running check and the end of a
   * limit. Absent: no time, and a limit holds.
   */
  now?: number
  /** The time zone of a reset time, as `Europe/Berlin`. Absent: the local one. */
  timeZone?: string
}

// --- The output -------------------------------------------------------------

export type OwnerWho = "you" | "agent" | "ci" | "ready" | "none"

/** The row of the table of spec 5.8 that gave the label. */
export type OwnerCase =
  | "approval"
  | "question"
  | "waiting"
  | "cut-turn"
  | "limit"
  | "failed-check-unseen"
  | "failed-unseen"
  | "failed"
  | "agent-fixing"
  | "agent-working"
  | "stopped"
  | "failed-check"
  | "ready"
  | "ci"
  | "landed"
  | "done"

/** A command of the thread that an action sends, with no id and no thread. */
export type OwnerCommand =
  | {
      type: "question.answer"
      question: string
      answer: { answers: [{ labels: [string] }] }
    }
  | { type: "message.send"; text: string }
  | { type: "turn.retry" }
  | { type: "turn.cancel" }

/**
 * One button of the owner label. `command` is the command of the thread that
 * it sends, or null for an action that opens the thread or acts on GitHub.
 * A choice of a card of more than one question opens the thread too: one
 * choice cannot answer the others.
 */
export type OwnerAction = {
  kind:
    | "answer"
    | "open"
    | "retry"
    | "ask-to-fix"
    | "merge"
    | "merge-when-green"
  label: string
  primary: boolean
  command: OwnerCommand | null
  /** The pull request that the action names, for the merge and fix actions. */
  pullRequest?: number
  /** The choice of a question card, for `answer`. */
  choice?: string
}

export type OwnerLabel = {
  who: OwnerWho
  label:
    | "Needs you"
    | "Failed"
    | "Agent fixing"
    | "Agent working"
    | "Stopped"
    | "Ready for you"
    | "Waiting for CI"
    | "Done"
    | "Landed"
  /** One line of text. */
  text: string
  /**
   * The text in pieces, with each hidden character apart: the question of
   * an approval that sends them. Absent: the text as it is. A question card
   * sends no pieces yet. A place that shows plain text only reads `text`.
   */
  textParts?: readonly TextPart[]
  actions: OwnerAction[]
  case: OwnerCase
}

// --- The cut turn and the limit ---------------------------------------------

/** The line of each cut turn that waits for the owner to type (spec 5.9). */
const CUT_WAIT_LINES = new Map([
  [
    "runner_restart_approval",
    "The runner restarted while this turn waited for you.",
  ],
  [
    "runner_restart_limit",
    "The runner restarted 3 times in this turn, so it waits for you.",
  ],
  [
    "runner_restart_setting",
    "The runner restarted. 'Resume a cut turn' is off.",
  ],
])

/**
 * The line of a turn that a restart of the runner cut (spec 5.9), by the
 * subtype of its `result`, or null for a subtype with no line.
 */
export function cutTurnLine(subtype: string): string | null {
  if (subtype === "runner_restart_resume") {
    return "The runner restarted. The agent continues from where it stopped."
  }
  if (subtype === "runner_restart_no_session") {
    return "The runner restarted and could not continue this turn."
  }
  return CUT_WAIT_LINES.get(subtype) ?? null
}

/**
 * The name of a limit window in the UI (spec 5.3): "5h" for `five_hour`,
 * "weekly" for a window that starts with `seven_day`, else the raw name, or
 * null for no window.
 */
export function limitWindowName(window: string | null): string | null {
  if (window == null) return null
  if (window === "five_hour") return "5h"
  if (window.startsWith("seven_day")) return "weekly"
  return window
}

function limitText(
  limit: LimitStop,
  { now, timeZone }: Pick<OwnerInput, "now" | "timeZone">,
): string {
  const name = limitWindowName(limit.window)
  const head = name === null ? "Usage" : name === "weekly" ? "Weekly" : name
  const at = limit.resetsAt === null ? null : limit.resetsAt * 1000
  // With no time now, the day is not known, so the text has the hour alone.
  const reset =
    at === null ? "" : ` · resets ${resetLabel(at, now ?? at, timeZone)}`
  return `${head} limit${reset}`
}

// --- The actions ------------------------------------------------------------

const OPEN: OwnerAction = {
  kind: "open",
  label: "Open",
  primary: false,
  command: null,
}

/**
 * The one action of an approval. A list never shows the whole command, so no
 * list approves or denies: the button leads to the card in the thread. A
 * thread that waits has the same button before its card is here.
 */
const OPEN_CARD: OwnerAction = { ...OPEN, primary: true }

const RETRY: OwnerAction = {
  kind: "retry",
  label: "Retry",
  primary: true,
  command: { type: "turn.retry" },
}

function failedCheckName(pr: PullRequestView): string {
  return pr.checks.find((check) => check.state === "failed")?.name ?? "check"
}

/** The message of "Ask to fix #33": it names the check and the pull request. */
export function askToFixCommand(pr: PullRequestView): {
  type: "message.send"
  text: string
} {
  return {
    type: "message.send",
    text: `Fix the failed ${failedCheckName(pr)} check on #${pr.number}.`,
  }
}

/** "Ask to fix #33": a message to the agent that names the check and the pull request. */
function askToFix(pr: PullRequestView): OwnerAction {
  return {
    kind: "ask-to-fix",
    label: `Ask to fix #${pr.number}`,
    primary: true,
    command: askToFixCommand(pr),
    pullRequest: pr.number,
  }
}

function merge(pr: PullRequestView, primary: boolean): OwnerAction {
  return {
    kind: "merge",
    label: `Merge #${pr.number}`,
    primary,
    command: null,
    pullRequest: pr.number,
  }
}

/** The text of a failed check that no agent fixes: two forms, as round 12 writes it. */
function stuckText(pr: PullRequestView): string {
  if (pr.tries > 0) {
    const tries = pr.tries === 1 ? "1 try" : `${pr.tries} tries`
    return `The agent gave up on #${pr.number} after ${tries}`
  }
  return `${failedCheckName(pr)} failed on #${pr.number}`
}

function cardActions(card: OpenCard): OwnerAction[] {
  if (card.kind === "question") {
    // A choice answers the first question (spec 5.12). The question event
    // needs one reply for each of its questions.
    const one = card.questions.length <= 1
    return card.choices.map((choice, index) => ({
      kind: "answer",
      label: plainTitle(choice) ?? choice,
      primary: index === 0,
      command: one
        ? {
            type: "question.answer",
            question: card.id,
            answer: { answers: [{ labels: [choice] }] },
          }
        : null,
      choice,
    }))
  }
  return [OPEN_CARD]
}

/** A row of the table that gives `you` and "Needs you". */
function needsYou(
  text: string,
  actions: OwnerAction[],
  which: OwnerCase,
): OwnerLabel {
  return { who: "you", label: "Needs you", text, actions, case: which }
}

// --- The function -----------------------------------------------------------

/**
 * The owner stopped the last turn, by its `result`. "Send now" cuts a turn
 * too, but its message starts the next one, so it is no stop (protocol spec
 * 5.19).
 */
export function wasStopped(
  result: Pick<LastResult, "cancelled" | "cause"> | null | undefined,
): boolean {
  return result?.cancelled === true && result.cause !== "send_now"
}

/** How a thread at rest reads: its last turn is done, stopped or cut, or a limit holds it. */
export type TurnRest = "done" | "stopped" | "cut" | "limit"

/**
 * How the last turn left a thread that is `idle`, by its `result` and its
 * limit at `now`. Each place that says "Done" reads it, so the list, the
 * header, a card and an alert agree: a turn that a restart cut and that waits
 * for the owner, and a turn that a usage limit stopped, are no success. A
 * limit that holds goes before a stop, as in `needsYouCaseOf`.
 */
export function restOf(
  {
    lastResult,
    limit,
  }: {
    lastResult?:
      | Pick<LastResult, "subtype" | "cancelled" | "cause">
      | null
      | undefined
    limit?: Pick<LimitStop, "resetsAt"> | null | undefined
  },
  now: number,
): TurnRest {
  const stopped = wasStopped(lastResult)
  if (!stopped && lastResult != null && CUT_WAITS.has(lastResult.subtype)) {
    return "cut"
  }
  if (limit != null && limitHolds(limit, now)) return "limit"
  return stopped ? "stopped" : "done"
}

/** The word of each rest. "Cut" and "Limit" are the words of the Board. */
export const REST_WORDS = {
  done: "Done",
  stopped: "Stopped",
  cut: "Cut",
  limit: "Limit",
} as const satisfies Record<TurnRest, string>

/** The summary part of the input, as the "needs you" mark reads it. */
function summaryPartOf(input: OwnerInput) {
  return {
    state: input.state,
    seq: input.lastSeq ?? 0,
    lastResult: input.lastResult ?? null,
    limit: input.limit ?? null,
    lastCardAnswer: input.lastCardAnswer ?? null,
    pullRequests: input.pullRequests ?? [],
    ...(input.gitWork === undefined ? {} : { gitWork: input.gitWork }),
  }
}

/**
 * Whether the last turn failed, by the rules of spec 5.8 at `now`: the state
 * `failed`, or, while no turn runs, a failed last `result` with no cut turn
 * that waits and no limit that holds. The runner sets `failed` by the same
 * rule, with two gaps that the last result fills: a turn that a limit
 * stopped stays `idle` after the reset, and a result outside a turn never
 * sets `failed`.
 */
export function lastTurnFailed(input: OwnerInput): boolean {
  return summaryTurnFailed(summaryPartOf(input), input.now)
}

/**
 * Who owns the next step of a thread: the first case of the table of spec
 * 5.8 that holds wins. It never throws. The "you" rows that read only the
 * summary come from `needsYouCaseOf` of the protocol (protocol spec 5.18),
 * so for one seen mark the row and the mark on the wire agree.
 */
export function ownerOf(input: OwnerInput): OwnerLabel {
  const { state } = input
  const result = input.lastResult ?? null
  const card = input.openCard ?? null
  const answer = input.lastCardAnswer ?? null
  const prs = (input.pullRequests ?? []).filter((pr) => pr.state === "open")
  const denied = answer?.answer === "deny" && result?.status === "error"
  const failed = lastTurnFailed(input)

  const failedPrs = prs.filter((pr) => pullRequestStatus(pr) === "failed")
  const fixing = failedPrs.find((pr) => pr.fixer === "agent")
  const stuck = failedPrs.find((pr) => pr.fixer !== "agent")
  const ready = prs.find((pr) => pullRequestStatus(pr) === "ready")
  const ci = prs.find((pr) => pullRequestStatus(pr) === "running")

  if (state === "waiting" && card?.kind === "approval") {
    const label = needsYou(card.question, cardActions(card), "approval")
    const textParts = card.parts?.question
    return textParts === undefined ? label : { ...label, textParts }
  }
  if (state === "waiting" && card?.kind === "question") {
    return needsYou(
      plainTitle(card.question) ?? "",
      cardActions(card),
      "question",
    )
  }
  const need = needsYouCaseOf(summaryPartOf(input), {
    seenSeq: input.seenSeq ?? 0,
    ...(input.now === undefined ? {} : { now: input.now }),
  })
  switch (need) {
    case "waiting":
      return needsYou("Waits for you", [OPEN_CARD], "waiting")
    case "cut-turn":
      return needsYou(
        cutTurnLine(result?.subtype ?? "") ?? "",
        [OPEN],
        "cut-turn",
      )
    case "limit":
      return needsYou(
        input.limit == null ? "" : limitText(input.limit, input),
        [OPEN],
        "limit",
      )
    case "failed-unseen":
      return stuck === undefined
        ? needsYou("The run failed", [RETRY], "failed-unseen")
        : needsYou(
            stuckText(stuck),
            [askToFix(stuck), OPEN],
            "failed-check-unseen",
          )
    case "failed-check":
      // The mark found a failed check that no agent fixes, so `stuck` is set.
      if (stuck !== undefined) {
        return needsYou(stuckText(stuck), [askToFix(stuck)], "failed-check")
      }
      break
    case null:
      break
  }
  if (failed && stuck === undefined) {
    return {
      who: "none",
      label: "Failed",
      text: "The run failed",
      actions: [RETRY],
      case: "failed",
    }
  }

  const alsoMerge = ready === undefined ? [] : [merge(ready, false)]
  if (state === "running" && fixing !== undefined) {
    const of = fixing.triesLimit === null ? "" : ` of ${fixing.triesLimit}`
    const tries = fixing.tries > 0 ? ` · try ${fixing.tries}${of}` : ""
    return {
      who: "agent",
      label: "Agent fixing",
      text: `${failedCheckName(fixing)} on #${fixing.number}${tries}`,
      actions: alsoMerge,
      case: "agent-fixing",
    }
  }
  if (state === "running") {
    return {
      who: "agent",
      label: "Agent working",
      text: "Nothing for you yet",
      actions: alsoMerge,
      case: "agent-working",
    }
  }
  if (denied) {
    return {
      who: "none",
      label: "Stopped",
      text: `You denied ${answer?.toolName ?? "the step"}`,
      actions: [],
      case: "stopped",
    }
  }
  if (ready !== undefined) {
    return {
      who: "ready",
      label: "Ready for you",
      text: prs.length > 1 ? `${prs.length} PRs open` : "Checks pass",
      actions: [merge(ready, true)],
      case: "ready",
    }
  }
  if (ci !== undefined) {
    const check = ci.checks.find((c) => c.state === "running")
    const started = check?.startedAt ?? null
    const time =
      started === null || input.now === undefined
        ? ""
        : ` · ${formatDuration((input.now - started) / 1000)}`
    return {
      who: "ci",
      label: "Waiting for CI",
      text: `${check?.name ?? "checks"} runs on #${ci.number}${time}`,
      actions: [
        {
          kind: "merge-when-green",
          label:
            ci.mergeWhenGreen === true
              ? "Merges when green"
              : "Merge when green",
          primary: false,
          command: null,
          pullRequest: ci.number,
        },
      ],
      case: "ci",
    }
  }
  const finish = finishOf(input)
  if (!finish.landed && state === "idle" && wasStopped(result)) {
    return {
      who: "none",
      label: "Stopped",
      text: finish.text,
      actions: [],
      case: "stopped",
    }
  }
  return {
    who: "none",
    label: finish.landed ? "Landed" : "Done",
    text: finish.text,
    actions: [],
    case: finish.landed ? "landed" : "done",
  }
}

/**
 * The "needs you" rule of spec 5.8: `ownerOf` gives `you`, and the thread is
 * neither snoozed nor settled. `ownerOf` reads none of the two.
 */
export function countsAsNeedsYou(owner: OwnerLabel, held: boolean): boolean {
  return owner.who === "you" && !held
}

// --- The input from the stream ----------------------------------------------

/**
 * The part of the input of `ownerOf` that the entries of a thread give: the
 * open card, the last `seq`, the last `result` with the `run.cancel` of its
 * turn, the limit that stopped that turn, and the last answer of the owner
 * to a card in it. The caller adds the state, the seen mark and the pull
 * requests. The facts of the turn come from the fold that the runner sets
 * the state `failed` with, through `summaryFacts` of the protocol, so the
 * label, the state and the summary agree.
 */
export function ownerFactsOf(
  entries: readonly Entry[],
): Pick<
  OwnerInput,
  "openCard" | "lastSeq" | "lastResult" | "limit" | "lastCardAnswer"
> {
  const { lastResult, limit, lastCardAnswer } = summaryFactsOf(entries)
  return {
    openCard: openCardOf(entries),
    lastSeq: entries.findLast((e) => e.event.type !== "reminder")?.seq ?? 0,
    lastResult,
    limit,
    lastCardAnswer,
  }
}
