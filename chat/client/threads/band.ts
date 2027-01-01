// The band model (desktop shell spec 5.9): a pure function from a summary
// and, for a thread that needs you, its open card. It gives the status of
// the thin row, part 1 (the band label with its age, and the latest event),
// part 2 (the work produced) and part 3 (the owner label). Part 3 is the
// output of `ownerOf` as it is: the band copies no table of it.
import { latestLineOf } from "../latest-line"
import {
  lastTurnFailed,
  ownerOf,
  pullRequestStatus,
  REST_WORDS,
  restOf,
  type OwnerLabel,
  type PullRequestView,
} from "../owner-label"
import { ownerInputOf } from "./needs-you"
import { titleOf } from "./search"

import type { SessionState } from "../../protocol"
import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"

// --- The age ----------------------------------------------------------------

/**
 * An age in one unit, with no space (spec rule 8): "12s", "4m", "3h", "2d".
 * A time in the future counts as 0s.
 */
export function shortAge(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000))
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86_400)}d`
}

/**
 * The age of a thing at rest, for a time that no clock counts: "now" in the
 * first minute, then "4m". A turn that just ended said "0s".
 */
export function restAge(ms: number): string {
  return ms < 60_000 ? "now" : shortAge(ms)
}

function restSince(at: number | null, now: number): string | null {
  return at === null ? null : restAge(now - at)
}

function ageSince(at: number | null | undefined, now: number): string | null {
  return at == null ? null : shortAge(now - at)
}

// --- Part 1 and the thin row ------------------------------------------------

/**
 * The status at the right of line 1 of a thin row. `ring` is the spinning
 * ring of a running thread. A thread in the state `ended` has none: its row
 * leaves the list.
 */
export type ThinStatus = { state: SessionState; text: string; ring: boolean }

/**
 * The bold label of part 1: "Working 4m", "Waiting 22m", "Done 3h",
 * "Stopped 3h", "Cut 3h", "Limit 3h", "Quiet 18m".
 */
export type BandLabel = {
  state: SessionState
  word:
    | "Working"
    | "Waiting"
    | "Failed"
    | "Done"
    | "Stopped"
    | "Cut"
    | "Limit"
    | "Quiet"
    | "Ended"
  /** The age, or null when the summary has no time. */
  age: string | null
  text: string
}

const WORDS: Record<Exclude<SessionState, "idle">, BandLabel["word"]> = {
  running: "Working",
  waiting: "Waiting",
  failed: "Failed",
  ended: "Ended",
}

/**
 * The state that the thin row and part 1 show. An `idle` thread whose last
 * turn reads as failed (a limit that reset, thread screens spec 5.8) shows
 * as `failed`, as its owner label does.
 */
export function shownState(summary: ThreadRow, now: number): SessionState {
  return summary.state === "idle" &&
    lastTurnFailed(ownerInputOf(summary, { seenSeq: 0, now }))
    ? "failed"
    : summary.state
}

/**
 * The last turn was a run of an automation with nothing to report
 * (automations spec 5.7), and nothing runs or failed after it. A thread that
 * needs the owner for something else, as a failed check, is not quiet.
 */
export function isQuiet(summary: ThreadRow): boolean {
  return (
    summary.state === "idle" &&
    !summary.needsYou &&
    summary.lastResult?.quiet === true
  )
}

/**
 * The row of a thread has news for the owner: it waits for an answer, or its
 * last turn ended past the seen mark. A running thread has none yet. A turn
 * that the owner stopped and a quiet run are no news.
 */
export function hasNews(summary: ThreadRow, seenSeq: number): boolean {
  const { state, lastResult } = summary
  if (state === "waiting") return true
  if (state !== "idle" && state !== "failed") return false
  if (isQuiet(summary) || lastResult?.cancelled === true) return false
  return (summary.workSeq ?? summary.seq) > seenSeq
}

/**
 * When the work of a thread at rest ended. A quiet run moves no thread, so
 * its own end goes before `lastAt`.
 */
export function restedAt({ lastResult, lastAt }: ThreadRow): number | null {
  return (lastResult?.quiet === true ? lastResult.at : null) ?? lastAt
}

function joined(...parts: (string | null)[]): string {
  return parts.filter((part) => part !== null && part !== "").join(" ")
}

/** The status of a thin row, from the table of spec 5.9. */
export function thinStatusOf(
  summary: ThreadRow,
  openCard: OpenCard | null,
  now: number,
): ThinStatus | null {
  const state = shownState(summary, now)
  const since = ageSince(summary.stateSince ?? summary.lastAt, now)
  switch (state) {
    case "running":
      return { state, text: since ?? "", ring: true }
    case "waiting":
      // The word names the open card: "Approval 22m" or "Question 4m". With
      // no card known, "Waiting 22m", as the owner line ("Waits for you")
      // claims no card either (spec 5.9).
      return {
        state,
        text: joined(
          openCard === null
            ? WORDS.waiting
            : openCard.kind === "question"
              ? "Question"
              : "Approval",
          since,
        ),
        ring: false,
      }
    case "failed":
      return { state, text: "Failed", ring: false }
    case "idle":
      return {
        state,
        text: isQuiet(summary)
          ? "Quiet"
          : (restSince(restedAt(summary), now) ?? ""),
        ring: false,
      }
    case "ended":
      return null
  }
}

/**
 * The label of part 1 with its age: the time the state began, else the last
 * end of its work.
 */
export function bandLabelOf(summary: ThreadRow, now: number): BandLabel {
  const state = shownState(summary, now)
  const word = isQuiet(summary)
    ? "Quiet"
    : state === "idle"
      ? REST_WORDS[restOf(summary, now)]
      : WORDS[state]
  const at = summary.stateSince ?? restedAt(summary)
  const age = state === "idle" ? restSince(at, now) : ageSince(at, now)
  return { state, word, age, text: joined(word, age) }
}

/**
 * The latest event of part 1, at most 2 lines: the `latestEvent` of the
 * summary in the words of the step lines (protocol spec 5.17). With none,
 * or a kind that this app does not know, the title on 2 lines.
 */
export function latestEventOf(
  summary: ThreadRow,
  now: number,
): {
  text: string
  isTitle: boolean
} {
  const latest = latestLineOf(summary, now).trim()
  return latest === ""
    ? { text: titleOf(summary), isTitle: true }
    : { text: latest, isTitle: false }
}

// --- Part 2 -----------------------------------------------------------------

/** The state of a pull request in part 2: merged, or the state of its checks. */
export type PullRequestChipState = "merged" | "failed" | "running" | "ready"

export type PullRequestChip = {
  number: number
  state: PullRequestChipState
  /** An agent fixes a failed check: the chip has a ring. */
  fixing: boolean
  /** "Agent fixing e2e", "test failed · waits on you", "e2e runs". */
  text: string
}

export type WorkLine =
  /** "3 files not committed", then "+42 −8". */
  | { kind: "uncommitted"; text: string; added: number; removed: number }
  /** "2 commits to push", then the branch. */
  | { kind: "push"; text: string; branch: string }
  /** One pull request: "#214 Agent fixing e2e". */
  | { kind: "pull-request"; chip: PullRequestChip }
  /** "5 PRs · 2 merged · 1 failing · 1 checking · 1 ready", and a chip each. */
  | { kind: "pull-requests"; text: string; chips: PullRequestChip[] }
  /** "No changes yet". */
  | { kind: "none"; text: string }

function chipState(pr: PullRequestView): PullRequestChipState {
  return pr.state === "merged" ? "merged" : pullRequestStatus(pr)
}

function checkName(
  pr: PullRequestView,
  state: "failed" | "running",
  fallback: string,
): string {
  return pr.checks.find((check) => check.state === state)?.name ?? fallback
}

function chipOf(pr: PullRequestView): PullRequestChip {
  const state = chipState(pr)
  const fixing = state === "failed" && pr.fixer === "agent"
  let text = "Ready to merge"
  if (state === "merged") text = "Merged"
  else if (fixing) text = `Agent fixing ${checkName(pr, "failed", "check")}`
  else if (state === "failed") {
    text = `${checkName(pr, "failed", "check")} failed · waits on you`
  } else if (state === "running") {
    text = `${checkName(pr, "running", "checks")} runs`
  }
  return { number: pr.number, state, fixing, text }
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** "5 PRs · 2 merged · 1 failing · 1 checking · 1 ready". A count of 0 does not show. */
function pullRequestsText(chips: readonly PullRequestChip[]): string {
  const count = (state: PullRequestChipState) =>
    chips.filter((chip) => chip.state === state).length
  const parts = [plural(chips.length, "PR", "PRs")]
  const merged = count("merged")
  const failing = count("failed")
  const checking = count("running")
  const ready = count("ready")
  if (merged > 0) parts.push(`${merged} merged`)
  if (failing > 0) parts.push(`${failing} failing`)
  if (checking > 0) parts.push(`${checking} checking`)
  if (ready > 0) parts.push(`${ready} ready`)
  return parts.join(" · ")
}

/**
 * The lines of part 2. Each kind is a gap (spec 5.24): a kind whose field
 * is absent does not show. "No changes yet" shows only when the summary
 * carries each kind and none has work. With no field, the part is empty.
 */
export function workLinesOf(summary: ThreadRow): WorkLine[] {
  const lines: WorkLine[] = []
  const { uncommitted, toPush, pullRequests } = summary
  if (uncommitted != null && uncommitted.files > 0) {
    lines.push({
      kind: "uncommitted",
      text: `${plural(uncommitted.files, "file", "files")} not committed`,
      added: uncommitted.added,
      removed: uncommitted.removed,
    })
  }
  if (toPush != null && toPush.commits > 0) {
    lines.push({
      kind: "push",
      text: `${plural(toPush.commits, "commit", "commits")} to push`,
      branch: toPush.branch,
    })
  }
  const chips = (pullRequests ?? [])
    .filter((pr) => pr.state !== "closed")
    .map(chipOf)
  const [only] = chips
  if (chips.length === 1 && only !== undefined) {
    lines.push({ kind: "pull-request", chip: only })
  } else if (chips.length > 1) {
    lines.push({ kind: "pull-requests", text: pullRequestsText(chips), chips })
  }
  const known =
    uncommitted !== undefined &&
    toPush !== undefined &&
    pullRequests !== undefined
  if (lines.length === 0 && known) {
    lines.push({ kind: "none", text: "No changes yet" })
  }
  return lines
}

// --- The band ---------------------------------------------------------------

export type Band = {
  /** The status of the thin row, or null for a thread that leaves the list. */
  status: ThinStatus | null
  /** Part 1. */
  label: BandLabel
  latest: { text: string; isTitle: boolean }
  /** Part 2. */
  work: WorkLine[]
  /** Part 3: the output of `ownerOf`, as it is. */
  owner: OwnerLabel
}

export type BandInput = {
  summary: ThreadRow
  /** The seen mark of the thread (`seenSeqOf`). */
  seenSeq: number
  /** The open card of a thread with a tail stream, else null. */
  openCard?: OpenCard | null
  now: number
}

/** The band of a row. It never throws: a gap field that is absent gives its fallback. */
export function bandOf(input: BandInput): Band {
  const { summary, now } = input
  const openCard = input.openCard ?? null
  return {
    status: thinStatusOf(summary, openCard, now),
    label: bandLabelOf(summary, now),
    latest: latestEventOf(summary, now),
    work: workLinesOf(summary),
    owner: ownerOf(
      ownerInputOf(summary, { seenSeq: input.seenSeq, openCard, now }),
    ),
  }
}
