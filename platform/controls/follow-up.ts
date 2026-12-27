// The follow-up of a run (interactive session 5.2). The owner answers an
// ended run X, and a new run goes on with the session and a copy of the
// workspace of X: trigger `followup`, `continues` X, the chain of X.
//
// The route checks and creates the run in one transaction. It locks the
// first run of the chain, reads the tip, checks the rules, inserts the run
// and sets the source lease on the workspace of X. So two requests on one tip
// cannot both pass: the second waits for the lock, then sees the new tip.
// The retry route takes the same lock and the same checks (retry.ts).

import {
  chainTip,
  chainTipIn,
  holdWorkspaceIn,
  lockWorkspaceIn,
} from "../db/chains"
import { getRun, lockRunIn, type RunRecord } from "../db/runs"
import { getWorkspace, type RunWorkspace } from "../db/workspaces"
import { pickRunModel, RunModelError } from "../define/run-model"
import { TOO_LARGE_MESSAGE } from "../model-proxy"
import { followUpFork } from "../runs/chain"
import {
  RunRejectedError,
  type Executor,
  type SubmitInput,
  type SubmitLock,
} from "../runs/executor"
import { isTerminalState } from "../runs/lifecycle"
import { maxSteerLength } from "./steer"
import {
  CopyCheckError,
  createCopyCheck,
  gigabytes,
  type CopyCheckDeps,
  type CopyRefusal,
} from "./workspace-copy"

import type { PoolClient } from "pg"

import type { Attachments } from "../attachments/service"
import type { Db } from "../db/pool"
import type { Effort } from "../effort"
import type { Registry } from "../registry"

/** Why the route refuses a follow-up or a retry of a run of a chat (409). */
export type ChatRefusal =
  | "not_ended"
  | "ticket_run"
  | "workspace_gone"
  | "not_newest"
  | "repository_changed"
  | "no_session"
  | "too_large"

export class ChatRefusedError extends Error {
  readonly code: ChatRefusal

  constructor(code: ChatRefusal, message: string) {
    super(message)
    this.name = "ChatRefusedError"
    this.code = code
  }
}

export class FollowUpError extends Error {
  /** `unavailable`: the service cannot take a run now. A later try can work. */
  readonly reason: "not_found" | "bad_request" | "conflict" | "unavailable"

  constructor(reason: FollowUpError["reason"], message: string) {
    super(message)
    this.name = "FollowUpError"
    this.reason = reason
  }
}

type Agents = Pick<Registry, "getAgent">

/**
 * Whether the agent of a run can work on a repository now: its fixed
 * repository, or any one for an agent with no fixed repository (M4 6.15).
 * False for an agent with no workspace or an agent that is gone.
 */
function worksOn(
  registry: Agents,
  run: RunRecord,
  repository: string,
): boolean {
  const workspace = registry.getAgent(run.agentId)?.workspace
  if (workspace === undefined) return false
  return (
    workspace.repository === undefined || workspace.repository === repository
  )
}

/**
 * Locks the chain of `run` (the first run of the chain, then the run) in the
 * open transaction, and reads the run again under the lock. The lock of the
 * chain comes before the lock of the run counter.
 */
export async function lockChainIn(
  client: PoolClient,
  run: RunRecord,
): Promise<RunRecord> {
  await lockRunIn(client, run.chain)
  return lockRunIn(client, run.id)
}

function notEnded(run: RunRecord): ChatRefusedError {
  return new ChatRefusedError(
    "not_ended",
    `The run is ${run.state}. Send the message as a steer.`,
  )
}

/**
 * True when the workspace row can be copied: `kept`, or `live` for an ended
 * run whose end has not kept it yet. Null is a run with no workspace.
 */
function copyable(row: RunWorkspace | null): boolean {
  return row === null || row.state !== "removed"
}

export function notNewest(): ChatRefusedError {
  return new ChatRefusedError(
    "not_newest",
    "A later run of this thread goes on from it. Send the message to the newest run of the thread.",
  )
}

/** Throws `not_newest` when the run is not the tip of its chat. */
export async function checkTipIn(
  client: PoolClient,
  run: RunRecord,
): Promise<void> {
  if ((await chainTipIn(client, run.chain)) !== run.id) throw notNewest()
}

/**
 * The tip check with no lock, before the copy check. The checkpoint of a
 * follow-up removes the volume of the run before it, so an older run of a
 * chat must get `not_newest`, which sends the owner to the newest run, not
 * `workspace_gone`. The transaction checks again.
 */
export async function checkTip(db: Db, run: RunRecord): Promise<void> {
  if ((await chainTip(db, run.chain)) !== run.id) throw notNewest()
}

/**
 * Throws `repository_changed` when the agent names another repository than
 * the workspace row. A row from before the record names none, so no record
 * proves its repository. `next` tells the owner what works instead.
 */
export function checkRepository(
  registry: Agents,
  run: RunRecord,
  row: RunWorkspace | null,
  next = "Start a new run.",
): void {
  if (row === null) return
  if (row.repository === null || !worksOn(registry, run, row.repository)) {
    throw new ChatRefusedError(
      "repository_changed",
      `The agent works on another repository now than this thread, or the thread is from before the service recorded its repository. ${next}`,
    )
  }
}

/**
 * Why `source` can take no follow-up, from its own row: null when its row
 * allows one. The routes check the tip and the workspace of the chat after
 * this. The run stream shows the same answer, so the page and the routes
 * agree on what a run can take.
 */
export function followUpRefusalOf(source: RunRecord): ChatRefusedError | null {
  if (!isTerminalState(source.state)) return notEnded(source)
  if (source.trigger.kind === "ticket" || source.ticket !== null) {
    return ticketRun()
  }
  // The next request of the session would carry the same history, so it
  // would pass the cap of the model proxy again (interactive session 5.5).
  if (source.failureMessage === TOO_LARGE_MESSAGE) {
    return new ChatRefusedError("too_large", TOO_LARGE_MESSAGE)
  }
  if (source.sessionId === null) {
    return new ChatRefusedError(
      "no_session",
      "The run ended before its session started, so the thread cannot go on. Start a new run.",
    )
  }
  return null
}

/**
 * Why `source` could take no follow-up now, with no lock: the checks of
 * `checkFollowUpIn` in the same order (its row, the tip of its chat, its
 * workspace), as a first answer. Null when they pass. `row` is the workspace
 * row of `source`.
 */
export async function followUpRefusalNow(
  db: Db,
  source: RunRecord,
  row: RunWorkspace,
): Promise<ChatRefusedError | null> {
  const refusal = followUpRefusalOf(source)
  if (refusal !== null) return refusal
  if ((await chainTip(db, source.chain)) !== source.id) return notNewest()
  if (!copyable(row)) return workspaceGone()
  return null
}

/**
 * The checks of a follow-up that need no lock and no Podman, so a request
 * that cannot pass gets its answer at once. The transaction checks again.
 */
export function precheckFollowUp(source: RunRecord): void {
  const refusal = followUpRefusalOf(source)
  if (refusal !== null) throw refusal
}

function ticketRun(): ChatRefusedError {
  return new ChatRefusedError(
    "ticket_run",
    "This run is a ticket run. The ticket loop owns its branches.",
  )
}

/** The refusal of a copy in the words of a follow-up. */
function followUpRefusal(refusal: CopyRefusal): Error {
  switch (refusal.reason) {
    case "gone":
      return workspaceGone()
    case "over_limit":
      return new FollowUpError(
        "conflict",
        `The workspace of the run holds ${gigabytes(refusal.bytes)}, over the disk limit of ${refusal.diskGb} GB, so its copy would fail at once. Raise limits.diskGb in the run profile of the repository, or start a new run.`,
      )
    case "unavailable":
      return new FollowUpError(
        "unavailable",
        `The workspace of the run could not be checked: ${refusal.detail}`,
      )
  }
}

function workspaceGone(): ChatRefusedError {
  return new ChatRefusedError(
    "workspace_gone",
    "The workspace of the run is gone, so the thread cannot go on. Start a new run.",
  )
}

/**
 * The checks of a follow-up of `source` (5.2), in the open transaction after
 * the lock of the chain. `source` is the run read under that lock. The tip
 * comes before the workspace, as in `checkTip`. Returns the workspace row,
 * locked, or null for a run with no workspace.
 */
export async function checkFollowUpIn(
  client: PoolClient,
  registry: Agents,
  source: RunRecord,
): Promise<RunWorkspace | null> {
  precheckFollowUp(source)
  await checkTipIn(client, source)
  const row = await lockWorkspaceIn(client, source.id)
  // A run with no row and an agent with a workspace failed before its
  // workspace opened, or ran before the agent had one.
  const needsRow = registry.getAgent(source.agentId)?.workspace !== undefined
  if (!copyable(row) || (row === null && needsRow)) throw workspaceGone()
  checkRepository(registry, source, row)
  return row
}

export type FollowUpDeps = {
  executor: Executor
  registry: Agents
  /**
   * The claim of the uploads that a follow-up names (interactive session
   * 5.5). With none, a follow-up that names one is refused.
   */
  attachments?: Pick<Attachments, "claimIn">
}

/**
 * Submits a follow-up of `source`, read before the transaction, with its
 * checks, its insert and its lease in one transaction. `run` is the trigger,
 * the input and the retry link of the new run. Throws ChatRefusedError for a
 * refused check, and RunRejectedError as `submit` does.
 */
export async function submitFollowUp(
  deps: FollowUpDeps,
  source: RunRecord,
  run: Pick<SubmitInput, "trigger" | "input" | "retryOf" | "model" | "effort">,
  attachmentIds: readonly string[] = [],
): Promise<RunRecord> {
  // An ended run keeps its session and its stream state for good, so the
  // fork can come from this read. The transaction checks all again.
  precheckFollowUp(source)
  const fork = followUpFork(source)
  let held: string | null = null
  const lock: SubmitLock = {
    async before(client) {
      const current = await lockChainIn(client, source)
      const row = await checkFollowUpIn(client, deps.registry, current)
      held = row === null ? null : current.id
    },
    async after(client, created) {
      if (held !== null) await holdWorkspaceIn(client, held, created.id)
      // The uploads go with the first message of the new run. A refused
      // claim rolls the run back.
      if (attachmentIds.length > 0) {
        if (deps.attachments === undefined) throw noAttachments()
        await deps.attachments.claimIn(client, attachmentIds, {
          run: created,
          steerId: null,
        })
      }
    },
  }
  return deps.executor.submit(
    {
      agentId: source.agentId,
      ...run,
      groupKey: source.groupKey ?? undefined,
      ...(source.issue === null ? {} : { issue: source.issue }),
      ...(source.repository === null ? {} : { repository: source.repository }),
      continues: source.id,
      chain: source.chain,
      ...(fork === null ? {} : { fork }),
    },
    lock,
  )
}

function noAttachments(): FollowUpError {
  return new FollowUpError("bad_request", "This service takes no attachments.")
}

/** The model and the effort that the body of a follow-up names. */
export type FollowUpChoice = { model?: string; effort?: Effort }

export type FollowUps = {
  /**
   * Queues a follow-up of the run and resolves with the new run. It takes
   * the model and the effort of the body, else those of the run that it
   * continues (interactive session 5.6).
   */
  followUp(
    runId: string,
    text: string,
    choice?: FollowUpChoice,
    attachmentIds?: readonly string[],
  ): Promise<RunRecord>
}

// The model of a follow-up: the one of the body, else the one of the source.
// Null when neither picked one. An agent that is gone fails at the submit.
function followUpModel(
  registry: Agents,
  source: RunRecord,
  choice: FollowUpChoice,
): string | null {
  const agent = registry.getAgent(source.agentId)
  if (agent === undefined) return null
  try {
    return pickRunModel(agent, choice.model, source.model)
  } catch (error) {
    if (!(error instanceof RunModelError)) throw error
    throw new FollowUpError(
      error.reason === "not_allowed" ? "bad_request" : "conflict",
      error.message,
    )
  }
}

/**
 * The repository of the chat of `run`: its run row, else its workspace row.
 * A run from before migration 0051 has it only in the workspace row, and the
 * agent may no longer have a fixed repository to fall back on.
 */
export async function chatRepository(
  db: Db,
  run: RunRecord,
): Promise<string | null> {
  return run.repository ?? (await getWorkspace(db, run.id))?.repository ?? null
}

export function createFollowUps(deps: FollowUpDeps & CopyCheckDeps): FollowUps {
  const { db } = deps
  const copyCheck = createCopyCheck(deps)
  return {
    async followUp(runId, rawText, choice = {}, attachmentIds = []) {
      const text = rawText.trim()
      // A message with attachments may have no text (spec 5.5).
      if (text === "" && attachmentIds.length === 0) {
        throw new FollowUpError("bad_request", "The message is empty.")
      }
      if (attachmentIds.length > 0 && deps.attachments === undefined) {
        throw noAttachments()
      }
      if (text.length > maxSteerLength) {
        throw new FollowUpError(
          "bad_request",
          `The message is longer than ${maxSteerLength} characters.`,
        )
      }
      const source = await getRun(db, runId)
      if (source === null) {
        throw new FollowUpError("not_found", `No run with id "${runId}".`)
      }
      precheckFollowUp(source)
      await checkTip(db, source)
      const model = followUpModel(deps.registry, source, choice)
      const effort = choice.effort ?? source.effort ?? undefined
      // Outside the transaction: Podman can take seconds.
      try {
        await copyCheck(source)
      } catch (error) {
        if (error instanceof CopyCheckError) {
          throw followUpRefusal(error.refusal)
        }
        throw error
      }
      try {
        return await submitFollowUp(
          deps,
          { ...source, repository: await chatRepository(db, source) },
          {
            trigger: { kind: "followup", detail: null },
            input: text,
            ...(model === null ? {} : { model }),
            ...(effort === undefined ? {} : { effort }),
          },
          attachmentIds,
        )
      } catch (error) {
        // The agent changed after the check of followUpModel.
        if (error instanceof RunModelError) {
          throw new FollowUpError("conflict", error.message)
        }
        // The agent is gone or is a placeholder now. A stop or a check that
        // could not decide is a 503 at the route.
        if (
          error instanceof RunRejectedError &&
          error.reason !== "closed" &&
          error.reason !== "unavailable"
        ) {
          throw new FollowUpError("conflict", error.message)
        }
        throw error
      }
    },
  }
}
