// The log of a thread and its entries (thread protocol spec 5.1), and
// the summary of a thread in the list of threads (spec 5.8). New
// messages: their types come from these schemas. Each object schema is
// loose, so a reader keeps the fields that it does not know (rule 7).
import { z } from "zod"

import {
  branchOfSchema,
  sessionInfoSchema,
  sessionStateSchema,
  threadPlaceSchema,
} from "./schema"

import type { Cursor } from "./session"

// --- The log ----------------------------------------------------------------

/**
 * The id of a log, made with the thread. A runner that builds a log again
 * gives it a new id, and each reader then starts from the beginning.
 */
export const logIdSchema = z.string().min(1)

/**
 * One entry of a log. An entry never changes after the runner wrote it
 * (rule 5).
 */
export const entrySchema = z.looseObject({
  /** 1 for the first entry, and one more for each next entry. */
  seq: z.number().int().positive(),
  /** The time in ms on the clock of the runner. */
  at: z.number(),
  /** The turn that the event belongs to. An event between two turns has none. */
  turn: z.string().optional(),
  /**
   * The event. Any type passes here, as a reader keeps an event of a type
   * that it does not know (rule 7). `checkEvent` checks a known one.
   */
  event: z.looseObject({ type: z.string() }),
})
export type Entry = z.infer<typeof entrySchema>

/**
 * The first entry whose `seq` is not one more than the one before it, by its
 * index and the `seq` it should have, or null when the numbers have no gap.
 * `after` is the `seq` before the first entry: 0 for a log from its start.
 */
export function firstGap(
  entries: readonly { seq: number }[],
  after = 0,
): { index: number; expected: number } | null {
  let last = after
  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== last + 1) return { index, expected: last + 1 }
    last = entry.seq
  }
  return null
}

/** A whole log: its id and its entries from `seq` 1, with no gap. */
export const logSchema = z
  .looseObject({
    id: logIdSchema,
    entries: z.array(entrySchema),
  })
  .superRefine((log, ctx) => {
    const gap = firstGap(log.entries)
    if (gap === null) return
    ctx.addIssue({
      code: "custom",
      path: ["entries", gap.index, "seq"],
      message: `A log has no gap: this entry must have seq ${gap.expected}.`,
    })
  })
export type Log = z.infer<typeof logSchema>

// --- The cursor -------------------------------------------------------------

/**
 * A place in a log: after the entry `seq`. A `seq` of 0 is the place before
 * the first entry.
 */
export const logCursorSchema = z.looseObject({
  log: logIdSchema,
  seq: z.number().int().nonnegative(),
})
export type LogCursor = z.infer<typeof logCursorSchema>

/**
 * The text of a cursor. An app treats it as text that it gives back, and
 * only the source reads it with `parseCursor`.
 */
export function formatCursor(cursor: LogCursor): Cursor {
  return `${cursor.log}:${cursor.seq}`
}

/**
 * The cursor of a text that `formatCursor` made, or null for any other text.
 * The `seq` is after the last colon, so a log id may hold a colon.
 */
export function parseCursor(text: Cursor): LogCursor | null {
  const colon = text.lastIndexOf(":")
  if (colon <= 0) return null
  const seq = text.slice(colon + 1)
  if (!/^(0|[1-9]\d*)$/.test(seq)) return null
  const parsed = logCursorSchema.safeParse({
    log: text.slice(0, colon),
    seq: Number(seq),
  })
  return parsed.success ? parsed.data : null
}

/** The state of a thread: the `session` frame, as any reader takes it. */
export const threadStateSchema = z.looseObject(sessionInfoSchema.shape)
export type ThreadState = z.infer<typeof threadStateSchema>

// --- The pull requests of a thread (tools for threads spec 5.9) ------------

// Rule 7: tolerate new strings from a newer runner. Keep rejecting missing
// required fields and values of the wrong type.
function optionalViewValue<const T extends string[]>(values: T) {
  return z.string().optional().pipe(z.enum(values).optional().catch(undefined))
}

/** A check that waits to start counts as `running`. */
export const pullRequestCheckStateSchema = z
  .string()
  .pipe(z.enum(["passed", "failed", "running", "unknown"]).catch("unknown"))
export type PullRequestCheckState = z.infer<typeof pullRequestCheckStateSchema>

export const pullRequestCheckSchema = z.looseObject({
  name: z.string(),
  state: pullRequestCheckStateSchema,
  /** When the check started, in ms, or null when the source does not say. */
  startedAt: z.number().nullable(),
  /** When the check ended, in ms, or null while it runs. */
  endedAt: z.number().nullable(),
})
export type PullRequestCheck = z.infer<typeof pullRequestCheckSchema>

/**
 * A pull request of a thread, with its checks and who fixes a failed check.
 * The watch of the runner fills it (tools for threads spec 5.9).
 */
export const pullRequestViewSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string(),
  state: z
    .string()
    .pipe(z.enum(["open", "merged", "closed", "unknown"]).catch("unknown")),
  checks: z.array(pullRequestCheckSchema),
  /** `agent` while an agent fixes a failed check, or null when none does. */
  fixer: z
    .string()
    .pipe(z.enum(["agent", "unknown"]).catch("unknown"))
    .nullable(),
  /** The tries of an agent to fix a failed check. 0 when none tried. */
  tries: z.number().int().nonnegative(),
  /** The most tries an agent gets, or null when the source names none. */
  triesLimit: z.number().int().nonnegative().nullable(),
  /** "Merge when green" is set on the pull request. */
  mergeWhenGreen: z.boolean().optional(),
  /**
   * Who merges when the checks pass, while `mergeWhenGreen` is set:
   * `github` (its auto-merge) or `runner` (the watch of this Mac).
   */
  mergeWhenGreenBy: optionalViewValue(["github", "runner"]),
  /** The page of the pull request on GitHub. */
  url: z.string().optional(),
  /** The pull request is a draft. */
  draft: z.boolean().optional(),
  /** The repository, as `owner/name`. */
  repository: z.string().optional(),
  /** Auto-fix of a failed check is on for this pull request. */
  autoFix: z.boolean().optional(),
  /**
   * Whether GitHub lets it merge now. The runner maps each merge state of
   * GitHub to one of the four, and any other to `unknown`.
   */
  merge: optionalViewValue(["clean", "blocked", "conflicts", "unknown"]),
  /** The review decision, or null when the repository asks for none. */
  review: optionalViewValue([
    "approved",
    "changes_requested",
    "required",
  ]).nullable(),
  /** The head commit that the watch read. */
  head: z.string().optional(),
  /** When it merged or closed, in ms. Absent while it is open. */
  endedAt: z.number().optional(),
})
export type PullRequestView = z.infer<typeof pullRequestViewSchema>

// --- The summary facts (spec 5.17) ------------------------------------------

/** The most code units of a text value of `latestEvent` (spec 5.17). */
export const LATEST_TEXT_MAX = 160

/** One line, with no line break, of at most `LATEST_TEXT_MAX` code units. */
const latestText = z
  .string()
  .max(LATEST_TEXT_MAX)
  .refine((text) => !/[\r\n]/.test(text), "A text value is one line.")

/** The kinds of `latestEvent` of this version. */
export const LATEST_EVENT_KINDS = [
  "message",
  "text",
  "tool",
  "approval",
  "answer",
  "question",
  "result",
] as const

/**
 * What a command does (`CallKind`), from the whole command: `arg` is its
 * first line, cut, and names another verb than the thread at times. A card
 * with no command has what it asks for (`bareAskOf`). Any text
 * passes, so a kind of a newer runner does not fail the summary. Only a call
 * of Bash has it: another tool says what it does by its name.
 */
const does = z.string().optional()

const latestKnownSchema = z.discriminatedUnion("kind", [
  /** A `user.message`: its first line. */
  z.looseObject({ kind: z.literal("message"), text: latestText }),
  /** A `step.end` of a text step: the first line of its text. */
  z.looseObject({ kind: z.literal("text"), text: latestText }),
  /** A `tool.input`: the tool and its main argument (`stepArgument`). */
  z.looseObject({
    kind: z.literal("tool"),
    tool: latestText,
    arg: latestText.nullable(),
    does,
  }),
  /** An `approval`: the tool of the card and its main argument. */
  z.looseObject({
    kind: z.literal("approval"),
    tool: latestText,
    arg: latestText.nullable(),
    does,
  }),
  /**
   * An `approval.update` of a call that does not run: the state of the card,
   * the words of the agent or of the card for it (`askedWords`), and the call.
   */
  z.looseObject({
    kind: z.literal("answer"),
    state: z.string(),
    asked: latestText.nullable(),
    tool: latestText,
    arg: latestText.nullable(),
    does,
  }),
  /** A `question`: its first question. */
  z.looseObject({ kind: z.literal("question"), text: latestText }),
  /** A `result`: its status and its subtype. */
  z.looseObject({
    kind: z.literal("result"),
    status: z.string(),
    subtype: z.string(),
  }),
])

/**
 * The latest event of a thread, as a kind and its values (spec 5.17). A
 * known kind with a bad value is invalid. A kind that this version does not
 * know passes as it came, so the saved copy of a device keeps it (rule
 * 7), and a reader reads it as absent (`knownLatestEvent`).
 */
export const latestEventSchema = z.union([
  latestKnownSchema,
  z.looseObject({
    kind: z
      .string()
      .refine(
        (kind) => !(LATEST_EVENT_KINDS as readonly string[]).includes(kind),
      ),
  }),
])
/** A latest event of a kind that this version knows. */
export type LatestEvent = z.infer<typeof latestKnownSchema>
/** A latest event as the summary carries it: of any kind. */
export type SummaryLatestEvent = z.infer<typeof latestEventSchema>

/** The latest event of a summary, or null for none or a kind not known. */
export function knownLatestEvent(
  latest: SummaryLatestEvent | null | undefined,
): LatestEvent | null {
  return latestKnownSchema.safeParse(latest).data ?? null
}

/** The last `result` of a thread, with the `run.cancel` of its turn. */
export const lastResultSchema = z.looseObject({
  /** The turn of the result, or null for a result outside a turn. */
  turn: z.string().nullable(),
  status: z.enum(["success", "error", "deferred"]),
  subtype: z.string(),
  /** The `at` of the entry of the result. */
  at: z.number(),
  /**
   * When the work of the turn ended, for a turn that a restart of the runner
   * cut (`cutEndOf`). Its `at` is the time of the next start.
   */
  cutAt: z.number().optional(),
  /** The turn has a `run.cancel`: the owner stopped it, or "Send now" cut it. */
  cancelled: z.boolean().optional(),
  /** The cause of that cancel (spec 5.19). `causeOf` reads it. */
  cause: z.string().optional(),
  /**
   * The turn ended a run of an automation that had nothing to report
   * (automations spec 5.7): no push and no alert tells of it.
   */
  quiet: z.boolean().optional(),
})
export type LastResult = z.infer<typeof lastResultSchema>

/**
 * The last answer of the owner to a card, in the turn of the last result
 * (spec 5.17). This version writes `approve` or `deny`. An answer that a
 * reader does not know passes, and reads as absent: a reader compares it
 * with the answers it knows.
 */
export const cardAnswerSchema = z.looseObject({
  answer: z.string(),
  /** The tool of the card, as `pr.open`, or null when it is not known. */
  toolName: z.string().nullable(),
})
/** A card answer as the summary carries it: of any answer. */
export type SummaryCardAnswer = z.infer<typeof cardAnswerSchema>
/** A card answer as this version writes it. */
export type CardAnswer = SummaryCardAnswer & { answer: "approve" | "deny" }

/**
 * The limit that stopped the turn of the last result: its last
 * `rate_limit.sample` with the status `rejected`. A `success` has none.
 */
export const limitStopSchema = z.looseObject({
  /** The window name, such as "seven_day". Null when the sample names none. */
  window: z.string().nullable(),
  /** When the window resets, in Unix seconds, or null. */
  resetsAt: z.number().nullable(),
})
export type LimitStop = z.infer<typeof limitStopSchema>

/**
 * What the whole thread spent (spec 5.17): the sum of `queryCostUsd` of
 * each `cost`, and the count of steps that the folds of the turns show.
 * `usd` is null when the log holds no `cost`.
 */
export const threadSpentSchema = z.looseObject({
  usd: z.number().nullable(),
  steps: z.number().int().nonnegative(),
})
export type ThreadSpent = z.infer<typeof threadSpentSchema>

// --- The summary of a thread (spec 5.8) -------------------------------------

/**
 * A task of the agent in the background, which lives across turns (runner
 * spec 5.13). `task.stop` names its id.
 */
export const threadTaskSchema = z.looseObject({
  id: z.string(),
  /**
   * `shell` (a command) or `agent` (a subagent or a workflow). A reader
   * shows a value that it does not know as a task with no kind.
   */
  kind: z.string(),
  description: z.string(),
  /** When the runner first saw the task, in ms on its clock. */
  startedAt: z.number(),
})
export type ThreadTask = z.infer<typeof threadTaskSchema>

/** The states of the setup of a worktree (runner issue 30). */
export type ThreadSetup = "running" | "done" | "failed" | "skipped"

/** The `worktree` of a summary (runner spec 5.12). */
export const threadWorktreeSchema = z.looseObject({
  changed: z.number().int().nonnegative(),
  ahead: z.number().int().nonnegative().nullable(),
  removed: z.boolean(),
  /**
   * The setup steps of the worktree (runner issue 30): `skipped` with no
   * file or no approval. An app reads a value that it does not know as no
   * state. Left out when the runner has run no setup since it started.
   */
  setup: z.string().optional(),
})
export type ThreadWorktree = z.infer<typeof threadWorktreeSchema>

/** The most subagents that a summary lists (thread family spec 5.1). */
export const SUBAGENTS_MAX = 30
/** The longest title of a subagent in a summary. */
export const SUBAGENT_TITLE_MAX = 80

/** One subagent of a thread: an Agent call of the main model. */
export const subagentSchema = z.looseObject({
  /** The tool call id of the Agent call. */
  id: z.string(),
  /** What it does, in the words of the agent. Absent until the input comes. */
  title: z.string().optional(),
  /** The `seq` of the `step.start` of the call, so the chat can open there. */
  seq: z.number().int().nonnegative(),
  startedAt: z.number(),
  /** Absent while the subagent works. */
  endedAt: z.number().optional(),
  /**
   * How it ended when it did not end well: `error` or `stopped`. A reader
   * takes a value that it does not know as an end like any other.
   */
  end: z.string().optional(),
})
export type Subagent = z.infer<typeof subagentSchema>

/** The `subagents` of a summary. */
export const threadSubagentsSchema = z.looseObject({
  /** Each Agent call of the main model in the log. */
  total: z.number().int().nonnegative(),
  /** The newest `SUBAGENTS_MAX` by start, oldest first. */
  list: z.array(subagentSchema),
})
export type ThreadSubagents = z.infer<typeof threadSubagentsSchema>

/** The automation that started a thread, with its name at that time. */
export const startedBySchema = z.looseObject({
  id: z.string(),
  name: z.string(),
})

/**
 * What the thread left in its folder, as the runner read it at the end of the
 * last turn. A runner that does not say leaves it out: then nobody may claim
 * that the work is safe.
 */
export const threadGitWorkSchema = z.looseObject({
  /**
   * `reading`: the read after a turn goes on. `known`: the counts hold.
   * `no-git`: the folder is in no git work tree, or there is no folder.
   * `unknown`: the read failed. Another word reads as `unknown`.
   */
  state: z.string(),
  /** The files of the thread with changes in no commit. */
  uncommitted: z.number().int().nonnegative(),
  /** The commits of the thread that no remote and no merge has. */
  unpushed: z.number().int().nonnegative(),
  /** The entries of the stash that the thread left. Absent: none. */
  stashed: z.number().int().nonnegative().optional(),
  /** The commits of the thread that a remote or a merged pull request has. */
  pushed: z.number().int().nonnegative(),
  /**
   * Another thread worked in the folder at the same time, so the counts are
   * of the folder and not of this thread alone.
   */
  shared: z.boolean().optional(),
  /** The last turn ran in plan mode. */
  plan: z.boolean().optional(),
})
export type ThreadGitWork = z.infer<typeof threadGitWorkSchema>

/**
 * One thread in the list of threads: `GET /v1/threads` and
 * `GET /v1/threads/events`.
 */
export const threadSummarySchema = z.looseObject({
  /** The id of the thread. */
  id: z.uuid(),
  /** The id of the runner that owns the thread. */
  runner: z.string(),
  /**
   * The title: the name in the log, else the one that the agent wrote after
   * the first turn, else the first line of the first message. A thread with
   * none of them leaves it out.
   */
  title: z.string().optional(),
  /** The state name of the thread (spec 5.3). */
  state: sessionStateSchema,
  /** The thread waits for the owner: an approval, a question, a failure. */
  needsYou: z.boolean(),
  place: threadPlaceSchema,
  provider: z.string(),
  model: z.string(),
  /** The id of the parent thread, for a child thread. */
  parent: z.uuid().optional(),
  /**
   * The automation that started the thread (automations spec 5.15): the
   * sender of its first message. A thread that the owner or another thread
   * started leaves it out, and so does an older runner.
   */
  startedBy: startedBySchema.optional(),
  /**
   * The thread that this one is a branch of, from its `thread.start`. A view
   * that holds only a tail of the log, and a row of the list, know it from
   * here. An older runner leaves it out.
   */
  branchOf: branchOfSchema.optional(),
  /** The active turn to name in `turn.cancel`. Absent when idle. */
  turn: z.string().optional(),
  /** The `at` of the first entry of the log, or null for a log with no entry. */
  firstAt: z.number().nullable(),
  /**
   * The `at` of the last entry of the log that counts as work of the thread
   * (`foldPlace`), or null for a log with no such entry. It is the place of
   * the thread in the list. While the thread is `failed`, the entries of a
   * quiet run count too (automations spec 5.7).
   */
  lastAt: z.number().nullable(),
  /** The last `seq` of the log, or 0 for a log with no entry. */
  seq: z.number().int().nonnegative(),
  /**
   * The last `seq` that is not the line of a reminder, when the log goes on
   * with such lines after it. A reminder makes the thread unread, but a
   * failure that the owner saw is no new failure (spec 5.18).
   */
  workSeq: z.number().int().nonnegative().optional(),
  /**
   * The last `seq` of a turn that moved the thread (`foldPlace`), or 0. A
   * rename or a quiet run leaves it, so it tells a snooze of news. While the
   * thread is `failed`, a failed restart counts too. An older runner leaves
   * it out.
   */
  newsSeq: z.number().int().nonnegative().optional(),
  /**
   * The settle of the thread (thread sections spec 4.1): its time in ms, and
   * the `newsSeq` of the thread then. News after that `seq` ends it. A thread
   * with none, or an older runner, leaves it out.
   */
  settled: z
    .looseObject({ at: z.number(), seq: z.number().int().nonnegative() })
    .optional(),
  /** The snooze of the thread: when it ends and when it was set, in ms. */
  snooze: z.looseObject({ until: z.number(), at: z.number() }).optional(),
  /** When the owner took the thread back into the active list, in ms. */
  returnedAt: z.number().optional(),
  archived: z.boolean(),
  /**
   * When the thread went to the archive, in ms. A thread that is not
   * archived, or an older runner, leaves it out.
   */
  archivedAt: z.number().optional(),
  /**
   * The pull requests of the thread, merged and closed ones too. A runner
   * with no watch, or with no GitHub sign-in, leaves it out.
   */
  pullRequests: z.array(pullRequestViewSchema).optional(),
  /**
   * The seen mark of the source (spec 5.16): the last `seq` that the owner
   * saw, from 0, never past `seq`. State of the reader, not a fact of the
   * log. A source with no seen path leaves it out.
   */
  seenSeq: z.number().int().nonnegative().optional(),
  /**
   * The live tasks of the agent in the background (runner spec 5.13), in
   * the order that the agent lists them. A source with none leaves it out.
   */
  tasks: z.array(threadTaskSchema).optional(),
  /**
   * The changes of a worktree place (runner spec 5.12), read at the end of
   * each turn: the count of changed files, the count of commits ahead of
   * the upstream branch (null with no upstream), and whether the folder is
   * gone. A thread that runs in no worktree leaves it out.
   */
  worktree: threadWorktreeSchema.optional(),
  /** What the thread left in its folder (`threadGitWorkSchema`). */
  gitWork: threadGitWorkSchema.optional(),
  /**
   * The options whose change waits for a new agent process (runner spec
   * 5.13): `model`, `mode` or `effort`. The live query and its tasks run on
   * until the next message of the owner starts that process, and the list
   * clears then. A source with none leaves it out. A reader skips a value
   * that it does not know.
   */
  pending: z.array(z.string()).optional(),
  /**
   * When the state took its name now, in ms, on the clock of the runner
   * (spec 5.17). A source that does not say leaves it out.
   */
  stateSince: z.number().optional(),
  /**
   * Why a `failed` thread cannot run: its provider is gone (spec 5.17). No
   * turn failed. A source that does not say, or a thread that failed in a
   * turn or by a host stop, leaves it out.
   */
  reason: z.string().optional(),
  /** The latest event of the log (spec 5.17). Null: the log holds none. */
  latestEvent: latestEventSchema.nullable().optional(),
  /** The last `result` of the log. Null: the log holds none. */
  lastResult: lastResultSchema.nullable().optional(),
  /** The last answer of the owner to a card in the turn of the last result. */
  lastCardAnswer: cardAnswerSchema.nullable().optional(),
  /** The limit that stopped the turn of the last result, or null. */
  limit: limitStopSchema.nullable().optional(),
  /**
   * What the whole thread spent (spec 5.17), so a view that holds only a
   * tail of the log shows the spend of each turn. A source that does not
   * say leaves it out.
   */
  spent: threadSpentSchema.optional(),
  /**
   * The subagents of the thread (thread family spec 5.1), so a view of many
   * threads reads no log. A thread with none leaves it out, and so does a
   * thread of a provider that marks no subagent.
   */
  subagents: threadSubagentsSchema.optional(),
})
export type ThreadSummary = z.infer<typeof threadSummarySchema>

// --- The archived filter of the list (spec 5.21) ----------------------------

/**
 * `archived=` of `GET /v1/threads` and `GET /v1/threads/events`: `exclude`
 * (the default) leaves archived threads out, `only` gives only them.
 */
export const archivedFilterSchema = z.enum(["exclude", "only"])
export type ArchivedFilter = z.infer<typeof archivedFilterSchema>

/**
 * The filter of the `archived` query value: `exclude` when the query leaves
 * it out, or null for a value that the list does not take (400
 * `query_invalid`, spec 5.11).
 */
export function readArchived(text: string | null): ArchivedFilter | null {
  if (text === null) return "exclude"
  const parsed = archivedFilterSchema.safeParse(text)
  return parsed.success ? parsed.data : null
}

/** Whether a summary belongs to the list of a filter. */
export function matchesArchived(
  summary: { archived: boolean },
  filter: ArchivedFilter,
): boolean {
  return summary.archived === (filter === "only")
}

/**
 * Whether an entry counts in `lastAt` of the summary, so it moves the thread
 * up the list. A link by branch, a failed restart, a stop of a task and the
 * end of the tasks by a new process are the runner's own facts, not work of
 * the thread: an idle thread keeps its place and its age. Claude Code sorts
 * its sessions by the last message, and the end of a background task does
 * not move one up. A thread that leaves the archive goes back to its place
 * (`foldPlace` keeps it): an automation takes its thread out before it knows
 * of any news. A mode that the agent changes is part of its turn.
 *
 * The entries of a quiet run need `foldPlace`.
 */
export function movesThread(event: {
  type: string
  by?: unknown
  archived?: unknown
}): boolean {
  if (event.type === "pr.link") return event.by !== "branch"
  if (event.type === "thread.update") {
    return event.archived !== false && event.by !== "agent"
  }
  return (
    event.type !== "restart.failed" &&
    event.type !== "task.ended" &&
    event.type !== "task.stopped" &&
    event.type !== "tasks.ended"
  )
}
