// The run executor (spec 5.3). It takes a run from `queued` to its end on a
// Runner. It stores the events, the steps, the totals and the result, and it
// moves the run through the lifecycle. It knows only the Runner interface, so
// the service can pass the SDK runner or the fake one.
//
// Cancel (T24) is here too: interrupt() stops a live run, dequeue() takes a
// queued one out, and settleCancelled() writes the end. platform/controls/
// cancel.ts decides which of them a cancel needs.
//
// Steer (T25) is here too: steer() and removeSteer() reach the handle of a
// live run, and addNote() writes a note for a waiting run. At the end of a
// stream, the steers that the model never read become steer.drop events, or
// notes for the answer of the owner after a defer. platform/controls/
// steer.ts decides which of them a message needs.
//
// Approvals (T26) are here too: an `ask` call defers, the executor stores
// its approval and the run waits with no process. resume() starts the new
// stream when the owner answered every approval, from the database only, so
// it works after a restart. The decider of each stream gives each answer to
// one repeat call. platform/controls/approvals.ts stores the answers.
//
// Recovery (T31) is here too: recover() at the start of the service claims
// each run that a crash or a stop for a deploy left in `running`, and
// platform/runs/recovery.ts rebuilds its stream from the store before the
// resume. suspend() is the stop for a deploy: it kills the live streams and
// keeps their runs in `running` for that recovery.
//
// The budget (T33) is here too: platform/budget/enforce.ts checks a new run
// before its claim and each tool call of a live run. A held run stays
// `queued` off the queue (`parked`), so it takes no slot and blocks no other
// run. The end of each run and a timer check the held runs again. An ask or
// a pause after a rejection by the plan is a budget approval, on the path
// of the call approvals.
//
// A follow-up (interactive session 5.2) is here too: it starts as a retry
// from the step does, on a copy of the workspace of the run that it continues
// and on a fork of its session. Its first step after `run.start` is its
// checkpoint: then the volume of that run goes (source-lease.ts).
//
// A group key (M2 5.3) holds a queued run the same way while another run of its
// agent with that key has started and not ended. The index
// `runs_group_key_idx` refuses the second start, also for two workers.
//
// SSE (T15) builds on subscribe() and subscribeAll().
//
// The workspace (M4 6.6) is here too: platform/runs/workspace.ts makes the
// sandbox of a run at its first stream, stops it at a wait, starts it at a
// resume and removes it at the end. A cancel kills its commands before the
// interrupt (D15). The time limit of a run counts its `running` time only
// (M4 6.9). A run with a workspace takes a slot only when its sandbox has
// room (admission.ts), and it fails when its volume passes the disk limit.

import {
  isStored,
  type AttachmentRef,
  type Json,
  type ServiceLineEvent,
  type NoteEvent,
  type PlatformEvent,
  type StoredEvent,
  type TokenCounts,
} from "@jrnxf/tiller/chat/protocol"
import { randomUUID } from "node:crypto"

import { bashBlock, type BlockedAttempt } from "../blocked/detect"
import {
  budgetDenied,
  createEnforcer,
  type BudgetNotice,
  type BudgetStream,
} from "../budget/enforce"
import { budgetHoldSentence } from "../budget/hold"
import { noLiveSpend, type LiveSpend } from "../budget/rules"
import {
  answerApproval,
  claimResume,
  endRun,
  listResumableRuns,
  openApprovals,
} from "../db/approvals"
import { releaseAttachments, toRef } from "../db/attachments"
import { insertBlockedAttempts } from "../db/blocked-attempts"
import { insertBudgetOverride } from "../db/budget-overrides"
import {
  countCredentialWaiting,
  listCredentialApprovalIds,
} from "../db/credential-pauses"
import { sightingOutcomesOfRun, type FindingOutcome } from "../db/findings"
import { openedPullRequest } from "../db/ledger"
import { setRunInput } from "../db/run-input"
import {
  addStepMetrics,
  appendCancelMarker,
  appendServiceEvents,
  createRun,
  createRunIn,
  addRunningMs,
  markRunningSince,
  getRun,
  getRunningMs,
  isGroupKeyConflict,
  isGroupKeyTaken,
  listRunsInState,
  moveRun,
  setRunSession,
  setRunUsage,
  addRunCost,
  storeRunPick,
  storeRunResult,
  upsertStep,
  appendEvent,
  nextEventSeq,
  loggedAt,
  type NewRun,
  type RunFork,
  type RunTicket,
  type RunRecord,
  type RunTrigger,
} from "../db/runs"
import { readSteerIds } from "../db/steers"
import { createAgentStore } from "../db/store"
import { inTransaction } from "../db/transaction"
import { recordWorkspaceDisk } from "../db/workspaces"
import {
  assertRunModel,
  fromSdkName,
  pickRunModel,
  repositoryPattern,
  RunModelError,
  type Agent,
  type ApprovalView,
  type ApprovedCall,
  type Effort,
  type Pool,
  type ToolChat,
  type ToolSandbox,
} from "../define"
import { createRunFindings } from "../findings/run-findings"
import {
  TOO_LARGE_MESSAGE,
  type ModelProxy,
  type ModelProxyEnd,
} from "../model-proxy"
import { ProfileImageError, type ProfileImages } from "../profile/image"
import { RunProfileError, runProfileOf, type RunProfile } from "../profile/run"
import { reminderNoteOf } from "../reminders/note"
import { createRunReminders } from "../reminders/run-reminders"
import { createLedger } from "../runtime/ledger"
import { createEventChannel } from "../runtime/runner"
import {
  sandboxRecoveryPrompt,
  sandboxSessionLostMessage,
  type HandoffSource,
  type RunContainer,
} from "../runtime/sandboxed"
import { sandboxDefaults } from "../sandbox/defaults"
import {
  createAdmission,
  type AdmissionAnswer,
  type RoomNeed,
} from "./admission"
import { placeAgentSkills } from "./agent-skills"
import {
  answeredPrompt,
  approvalDecider,
  callApprovals,
  newApprovals,
  resumedMapperState,
  savedMapperState,
  stoppedSubagentsPrompt,
} from "./approvals"
import {
  copySourceOf,
  isFollowUpKind,
  isInteractive,
  isStepRetry,
} from "./chain"
import { runCheckOf } from "./check"
import {
  causeOfContinue,
  continuePrompt,
  continueResumeFailedMessage,
  describeStateCheck,
  isContinue,
  stateCheckOf,
} from "./continue"
import {
  credentialApproval,
  credentialHoldCause,
  credentialHoldSentence,
  credentialName,
  type CredentialChange,
  type CredentialHealth,
  type CredentialPause,
} from "./credential-health"
import { DISK_CHECK_MS, watchDisk, type DiskWatch } from "./disk-watch"
import {
  isCredentialRefusal,
  readFailureCause,
  runFailureFacts,
  hostMemoryFacts,
  poolMemoryFacts,
  runLimitFacts,
  type CauseFacts,
  type FailureCause,
} from "./failure-cause"
import {
  interruptedCallNotes,
  runReruns,
  settleInterruptedCalls,
} from "./interrupted"
import { lostWorkspaceLine, recoverRun, workspaceLine } from "./recovery"
import { createSkillLists, type SkillLists } from "./skills"
import { escapedInput, slashRule } from "./slash"
import { createSourceLeases } from "./source-lease"
import { createWorkspaces } from "./workspace"

import type { PoolClient } from "pg"

import type { Attachments } from "../attachments/service"
import type { Db } from "../db/pool"
import type { TicketClaim } from "../db/tickets"
import type { RunSubject } from "../define/triggers"
import type { GitHubClient } from "../github/app"
import type { PickModel } from "../model-pick/router"
import type { Registry } from "../registry"
import type { Mirrors } from "../repo/mirror"
import type { CommitIdentity } from "../repo/pull-request"
import type {
  ResumeRunInput,
  RunFailure,
  RunHandle,
  RunOutcome,
  Runner,
  SteerMessage,
  SendNowAnswer,
  HeldSteer,
  SteerRemoval,
} from "../runtime/runner"
import type { Egress, Sandbox, SandboxMemory } from "../sandbox"
import type { FailureKind } from "./lifecycle"

/** Why submit() refused a run. The routes map the reason to a status. */
export class RunRejectedError extends Error {
  readonly reason: RunRejection

  constructor(
    reason: RunRejection,
    agentId: string,
    /**
     * For "missing_env": the variables that are not set. For
     * "not_installed" and "unavailable": the repository.
     */
    missing: readonly string[] = [],
  ) {
    super(
      reason === "unknown_agent"
        ? `No agent with id "${agentId}".`
        : reason === "placeholder"
          ? `The agent "${agentId}" is a placeholder and cannot run yet.`
          : reason === "missing_env"
            ? missingEnvMessage(agentId, missing)
            : reason === "not_installed"
              ? `The agent "${agentId}" cannot run: the GitHub App is not installed on ${missing[0]}.`
              : reason === "unavailable"
                ? `The agent "${agentId}" cannot run now: GitHub did not say if the App is installed on ${missing[0]}. Try again later.`
                : reason === "no_repository"
                  ? `The agent "${agentId}" needs a repository for each run. Pick one, as "owner/name".`
                  : "The service is shutting down and takes no new runs.",
    )
    this.name = "RunRejectedError"
    this.reason = reason
  }
}

/**
 * `unavailable`: a check that the service needs before the run could not
 * decide, such as the App installation lookup on a GitHub error. A later
 * try can work.
 */
type RunRejection =
  | "unknown_agent"
  | "placeholder"
  | "missing_env"
  | "not_installed"
  | "unavailable"
  /** An agent with a workspace and no fixed repository got none (M4 6.15). */
  | "no_repository"
  | "closed"

function missingEnvMessage(
  agentId: string,
  missing: readonly string[],
): string {
  return `The agent "${agentId}" cannot run. Not set: ${missing.join(", ")}.`
}

/**
 * What the live streams (T15) read. A state notice comes after each move of
 * a run. An event notice comes after the event is in the log, so a client
 * that replays the log and then follows has no gap.
 */
export type ExecutorNotice =
  /**
   * `at`: the time that the log took a stored event, so a live client gets
   * the same time as a replay. Only an event with no seq has none.
   */
  | {
      type: "event"
      runId: string
      agentId: string
      event: PlatformEvent
      at?: Date
    }
  /**
   * `notify`: the result of a passed run asks for a notification. `ticket`:
   * the claim of a ticket run that moved with the end of the run (ticket
   * loop spec 5.3). `findings`: the outcome of each finding that a passed
   * run that asks reported, for the repeat push rule (findings spec 5.5).
   */
  | {
      type: "state"
      run: RunRecord
      notify?: boolean
      ticket?: TicketClaim
      findings?: FindingOutcome[]
    }
  /** A hold, an ask or a pause of the budget (spec 5.10), for T36. */
  | {
      type: "budget"
      runId: string
      agentId: string
      /** The number of the run. Absent when the sender did not know it. */
      runNumber?: number
      budget: BudgetNotice
    }
  /**
   * The workspace row of a run changed. The end of a run kept it, with its
   * keep time: the state notice of the end comes first, while the row is
   * still live (interactive session spec 5.7). A lease can move the keep
   * time, and the sweeper or a follow-up can remove the row.
   */
  | { type: "workspace"; runId: string; agentId: string }
  /**
   * The model API refused the credential of a pool, and this run opened its
   * pause (credential health spec 4.6). A second 401 sends none.
   */
  | {
      type: "credential"
      action: "paused"
      pool: Pool
      pause: CredentialPause
      runId: string
      agentId: string
      runNumber: number
    }
  /**
   * A paused pool works again (credential health spec 4.5). `waiting` counts
   * the runs that waited for it at the resume: its queued runs and its runs
   * that waited with a credential approval.
   */
  | {
      type: "credential"
      action: "resumed"
      pool: Pool
      pause: CredentialPause
      by: "check" | "owner"
      at: Date
      waiting: { runs: number; agents: string[] }
    }

export type SubmitInput = {
  agentId: string
  trigger: RunTrigger
  input?: Json
  /** Runs of one agent with the same key do not run at one time (M2 5.3). */
  groupKey?: string
  /** The failed run that a retry follows (T27). */
  retryOf?: string
  /** A retry from the failed step: the run forks the failed session. */
  fork?: RunFork
  /**
   * The ticket of a ticket run. Only the claim code of the service sets it,
   * so no route and no model can choose it.
   */
  ticket?: RunTicket
  /**
   * The issue that the pull request of the run closes. Only the issue label
   * trigger, a retry and a follow-up set it (M4 6.13).
   */
  issue?: number
  /**
   * The repository of a run of an agent with a workspace and no fixed
   * repository, as `owner/name` (M4 6.15): from the start form, the issue of
   * a label, a ticket, a handoff, or the run that a retry or a follow-up
   * continues. A fixed repository of the agent wins.
   */
  repository?: string
  /**
   * The model of the run, as the route picked it (`pickRunModel`). With
   * none, the run stores no model, and each stream uses the model that its
   * agent has then. The executor checks it again.
   */
  model?: string
  /** The effort of the run. The default is none. */
  effort?: Effort
  /**
   * The pick of the router that the model came from (model pick spec 6). The
   * route or the dispatcher checked that it belongs to the agent.
   */
  modelPickId?: string
  /**
   * The spend cap of this run only, in USD. Only a ticket retry sets it, in
   * the bounds that it checked (retry from a workspace spec 3.4).
   */
  maxUsd?: number
  /** The ended run that a follow-up goes on from (interactive session 5.2). */
  continues?: string
  /** The first run of the chat. With none, the run starts a chat. */
  chain?: string
  /**
   * The run whose handoff the owner started this run from (M4 6.16). The
   * start route sets it after its check, and a retry keeps it.
   */
  handoffFrom?: string
  /** What a webhook run is about, from the select of its agent. */
  subject?: RunSubject
}

/**
 * Work in the transaction that stores a submitted run, so a check and the
 * insert see one state (interactive session 5.2). A throw of `before` or of
 * `after` stores no run, and the submit throws it.
 */
export type SubmitLock = {
  /** Before the insert: the locks and the checks. */
  before(client: PoolClient): Promise<void>
  /** After the insert, in the same transaction. */
  after?(client: PoolClient, run: RunRecord): Promise<void>
}

/**
 * The first message of a fork (spec 5.8). The fork has the whole failed
 * session as context, so the message only says that this is a retry.
 */
export const retryPrompt =
  "The run stopped because of a failure. This is a retry: do the step that failed again, then finish the task."

type Usage = { costUsd: number; tokens: TokenCounts }

const tokenFields = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "thinkingTokens",
] as const

/**
 * The usage of a fork alone. The SDK goes on from the totals that the failed
 * session saved, when it saved a result (risk U3, tests/live/retry.live.ts),
 * so those come off. A total below the base is a new count, and it stays.
 */
export function usageAfter(total: Usage, base: Usage | null): Usage {
  if (base === null) return total
  const goesOn =
    total.costUsd >= base.costUsd &&
    tokenFields.every((field) => total.tokens[field] >= base.tokens[field])
  if (!goesOn) return total
  const tokens = { ...total.tokens }
  for (const field of tokenFields) tokens[field] -= base.tokens[field]
  return { costUsd: total.costUsd - base.costUsd, tokens }
}

function addUsage(a: Usage, b: Usage): Usage {
  const tokens = { ...a.tokens }
  for (const field of tokenFields) tokens[field] += b.tokens[field]
  return { costUsd: a.costUsd + b.costUsd, tokens }
}

export type RecoverReport = {
  /**
   * The runs that a crash or a stop for a deploy left in `running`, in
   * creation order. Each resumes from the store, or waits for the owner
   * when a write call needs an answer first (spec 5.5, 5.6).
   */
  recovered: string[]
  /** The queued runs that start again, in creation order. */
  requeued: string[]
  /** The waiting runs that resume, as the owner answered while no executor ran. */
  resumed: string[]
}

/** The run that `submitWith` asks its caller to store. */
export type NewSubmittedRun = Omit<NewRun, "trigger" | "retryOf" | "fork">

export type Executor = {
  /**
   * Creates a queued run and starts it when a slot is free. With a lock, the
   * insert runs in one transaction with its work.
   */
  submit(input: SubmitInput, lock?: SubmitLock): Promise<RunRecord>
  /**
   * As submit, but `create` stores the run, so a caller can write it with
   * other rows in one transaction (ticket loop spec 5.3). The executor checks
   * the agent and makes the title first. When `create` returns null, no run
   * was stored and nothing queues. A `fork` is the one that `create`
   * stores: its copied steps go to the listeners, as for a submit.
   */
  submitWith(
    input: Pick<
      SubmitInput,
      | "agentId"
      | "input"
      | "model"
      | "effort"
      | "modelPickId"
      | "maxUsd"
      | "repository"
      | "handoffFrom"
      | "fork"
    >,
    create: (run: NewSubmittedRun) => Promise<RunRecord | null>,
  ): Promise<RunRecord | null>
  /**
   * For the start of the service: queues the recovery of each `running`
   * run, the `queued` runs again, and the resume of each `waiting` run
   * whose approvals all have an answer. Call it before any submit.
   */
  recover(): Promise<RecoverReport>
  /**
   * Queues the resume of a waiting run. The claim checks that the owner
   * answered every approval, so a resume that is not due does nothing. A
   * closed executor does nothing, and recover() at the next start finds
   * the run.
   */
  resume(runId: string): void
  /** Tells the listeners about events that the controls wrote. */
  announce(run: { id: string; agentId: string }, events: StoredEvent[]): void
  /** Hears the stored events and the deltas of one run. Returns the stop. */
  subscribe(runId: string, listener: (event: PlatformEvent) => void): () => void
  /** Hears the events and the state changes of all runs. Returns the stop. */
  subscribeAll(listener: (notice: ExecutorNotice) => void): () => void
  /**
   * Tells the listeners that the workspace row of a run changed outside the
   * executor, as when the sweeper removes a kept volume. Never throws.
   */
  workspaceChanged(runId: string): Promise<void>
  /**
   * Stops the process of a run that this executor runs, and resolves when
   * the run has ended. False when it has no such run, as a `waiting` run or
   * a run in `running` that waits in the queue for its recovery. False also
   * when a slot checked the run and then held it: the run is then out of the
   * queue.
   */
  interrupt(runId: string): Promise<boolean>
  /**
   * Takes a run out of the queue, or out of the runs that are held. False
   * when it is in neither.
   */
  dequeue(runId: string): boolean
  /**
   * Why a run waits for the room of its sandbox (M4 6.9): the memory total,
   * or the free disk. Undefined for a run that does not. The reason is in
   * memory only, as the hold is.
   */
  holdReason(runId: string): string | undefined
  /**
   * The typed cause of the hold of a queued run: a budget limit, the
   * sandbox memory or the free disk (docs/specs/run-failure.md). Null for a
   * run that waits for none. In memory only, as the hold is.
   */
  hold(runId: string): FailureCause | null
  /**
   * "Start past the limit": lets a queued run that a budget limit holds
   * pass that limit, once, and checks it again at once. The override row is
   * the record of who passed which limit.
   */
  overrideBudget(
    runId: string,
    by: string,
  ): Promise<
    | { kind: "overridden"; run: RunRecord }
    | { kind: "not_found" }
    | { kind: "not_held" }
  >
  /**
   * The sandboxes that run now, each with the memory that it takes from the
   * memory total (M4 6.9). A run that waits for an answer has none.
   */
  liveSandboxes(): { runId: string; memoryMb: number }[]
  /**
   * Ends a run as cancelled with the end marker, and tells the listeners.
   * Throws InvalidRunMoveError when the run has ended already.
   */
  settleCancelled(
    runId: string,
    from: "queued" | "running" | "waiting",
  ): Promise<RunRecord>
  /**
   * Gives a live run of this executor a steer. Null when it has no such run.
   * A run that the pump took and that has no handle yet makes it wait.
   * Throws RunNotLiveError when the stream takes no more input. `prepare`
   * writes the files of a steer with attachments into the sandbox, which can
   * still be opening at the call, and gives its message.
   */
  steer(
    runId: string,
    text: string,
    prepare?: () => Promise<SteerMessage>,
  ): Promise<{ id: string } | null>
  /**
   * Writes one line from the model proxy into the transcript of a live run
   * (M4 6.11, section 8): a refused request, the cost from the records, or a
   * plan window from the headers of a reply. A line never holds a credential
   * or a request body. A run with no live stream drops it, as the records of
   * the proxy hold the cost.
   */
  serviceLine(runId: string, line: ServiceLineEvent): void
  /** Takes a steer back. Null when this executor has no such live run. */
  removeSteer(runId: string, steerId: string): Promise<SteerRemoval | null>
  /**
   * Stops the turn in flight and runs the queued steers next (interactive
   * session spec 5.3). `held` is a held steer of an earlier stream (see
   * RunHandle.sendNow). Null when this executor has no such live run.
   */
  sendNow(
    runId: string,
    steerId: string,
    held?: HeldSteer,
  ): Promise<SendNowAnswer | null>
  /**
   * Writes a note for the coming answer of a waiting run, and tells the
   * listeners. Throws RunNotInStateError when the run is not waiting. A note
   * with attachments has the id under which the service claimed them.
   */
  addNote(
    runId: string,
    text: string,
    message?: { id: string; attachments: AttachmentRef[] },
  ): Promise<NoteEvent & { seq: number }>
  /** The runs that hold a slot and the runs that wait for one. */
  slots(): { live: number; queued: number }
  /** The estimated spend of the live streams. Zero with no budget. */
  liveSpend: LiveSpend
  /** Resolves when no run holds a slot and no run waits. */
  idle(): Promise<void>
  /** Starts no more runs and waits for the live ones. */
  close(): Promise<void>
  /**
   * The stop for a deploy: starts no more runs, kills the live streams at
   * once, and resolves when their runs let go. A run that the stop cut off
   * stays in `running`, and recover() at the next start resumes it. A run
   * that ended in the meantime keeps its end, and a cancel still wins.
   * Returns the runs that held a slot.
   */
  suspend(): Promise<string[]>
}

export type ExecutorDeps = {
  db: Db
  /** `config.publicOrigin`, for the link to run A in a note block. */
  publicOrigin?: string
  /**
   * True when push is set up (VAPID keys), so the remind tool takes a push
   * reminder (reminders spec 4.4).
   */
  pushOn?: boolean
  /**
   * The router of the model pick (model pick spec 5). With none, a run with
   * no model uses the default of its agent.
   */
  pickModel?: PickModel
  runner: Runner
  registry: Registry
  /** `config.liveRunLimit`. */
  liveRunLimit: number
  /**
   * The paused pools of the credential health spec. With none, no pool
   * pauses on a refused credential.
   */
  credentialHealth?: CredentialHealth
  /** The budget of spec 5.10. With none, no budget holds or stops a run. */
  budget?: {
    planCeiling: number
    agentPlanUsdPerWeek?: number
    apiCreditMonthlyUsd: number
    /** The wait before a held run is checked again after a failed read of the budget. Default 5 seconds. */
    retryMs?: number
  }
  /**
   * The sandboxes of the runs of agents with a workspace (M4 6.2). With none,
   * such a run fails at its start.
   */
  sandbox?: Sandbox
  /** The egress proxies of those sandboxes (M4 6.8). */
  egress?: Egress
  /**
   * The images of the run profiles (run profile spec 3.6). With none, a run
   * whose approved profile has an image file fails at its start.
   */
  profileImages?: Pick<ProfileImages, "ensure">
  /**
   * The model proxy of the runs whose `claude` runs in their sandbox (M4
   * 6.11). With none, an agent with a workspace keeps its `claude` on the
   * host.
   */
  modelProxy?: ModelProxy
  /**
   * The mirrors that those sandboxes get their repository from (M4 6.7). With
   * none, such a run fails at its start.
   */
  mirrors?: Mirrors
  /**
   * The uploads of the owner (interactive session spec 5.5), for the first
   * message of each stream, and for the files of a steer that drops. With
   * none, a stream carries no attachment. Its `show` stores the files of
   * chat.show: with none, that tool fails.
   */
  attachments?: Pick<Attachments, "forStream" | "removeSteerFiles" | "show">
  /**
   * The skill lists of the runs, for the slash rule (interactive session spec
   * 5.4). The routes share them. Default: lists from `mirrors`.
   */
  skills?: SkillLists
  /**
   * The GitHub App (M4 6.7). A run of an agent with a workspace starts only
   * when the App is installed on its repository, and `pr.open` creates its
   * branch and pull request with it. With none, no run checks it.
   */
  github?: Pick<GitHubClient, "installed" | "create" | "request" | "moveBranch">
  /** The author and the committer of each commit of `pr.open`, or none. */
  commitIdentity?: CommitIdentity
  /** `config.sandbox` (M4 6.9). A value that is not here has its default. */
  sandboxLimits?: {
    memoryTotalMb?: number
    minFreeDiskGb?: number
    keepDays?: number
    /** The time between two measures of a volume. Default 1 minute. */
    diskCheckMs?: number
    /** The wait before a run that waits for disk is checked again. Default 1 minute. */
    diskRecheckMs?: number
  }
  /**
   * The free disk held a new run: the sweeper removes kept volumes before
   * their keep time (interactive session 5.2). Resolves with the count of
   * removed volumes.
   */
  onDiskHold?: () => Promise<number>
  now?: () => Date
  log?: (message: string) => void
}

/**
 * The task of a run as the router reads it: the prompt of the agent for its
 * input, else the input as JSON.
 */
function taskText(entry: Agent, run: RunRecord): string {
  try {
    return entry.prompt({
      now: run.createdAt,
      input: run.input,
      runNumber: run.number,
    })
  } catch {
    return JSON.stringify(run.input ?? null)
  }
}

/** The failure of a run at the time limit of its agent (M4 6.9). */
export function timeLimitMessage(maxMinutes: number): string {
  const unit = maxMinutes === 1 ? "minute" : "minutes"
  return `The run passed its time limit of ${maxMinutes} ${unit} of running time.`
}

/**
 * The spend cap of a run: its own cap, from a ticket retry, else the cap of
 * its agent (retry from a workspace spec 4.4). Undefined for an agent with
 * no workspace.
 */
export function runMaxUsd(
  run: Pick<RunRecord, "maxUsd">,
  agent: Pick<Agent, "limits">,
): number | undefined {
  return run.maxUsd ?? agent.limits.maxUsd
}

/**
 * The failure of a run whose model proxy refused a request for its spend cap
 * (M4 6.11).
 */
export function modelSpendLimitMessage(maxUsd: number): string {
  return `The run reached its model spend limit of ${maxUsd} USD.`
}

/**
 * The failure of a run whose `claude` the kernel killed at the memory limit
 * of its sandbox (M4 6.9).
 */
export function memoryLimitMessage(memoryMb: number): string {
  return `The sandbox reached its memory limit of ${memoryMb} MB, and the kernel killed claude.`
}

/**
 * The failure of a run whose `claude` the kernel killed because the host
 * ran out of memory, while the sandbox was under its own limit.
 */
export function hostMemoryMessage(memoryMb: number): string {
  return `The host ran out of memory, and the kernel killed claude. The sandbox was under its own limit of ${memoryMb} MB.`
}

/**
 * The failure of a run whose `claude` the kernel killed because the
 * sandboxes together reached their memory pool, while the sandbox was under
 * its own limit.
 */
export function poolMemoryMessage(memoryMb: number, poolMb: number): string {
  return `The sandboxes together reached their memory pool of ${poolMb} MB (SANDBOX_MEMORY_TOTAL_MB), and the kernel killed claude. The sandbox was under its own limit of ${memoryMb} MB.`
}

/** The exit code that Podman gives for a process that a SIGKILL ended. */
const KILLED_EXIT_CODE = 137

/** The failure of a run at the disk limit of its workspace (M4 6.9). */
export function diskLimitMessage(diskGb: number): string {
  return `The workspace passed its disk limit of ${diskGb} GB.`
}

/** The wait before a run that waits for disk is checked again. */
const diskRecheckMs = 60_000

/**
 * How long one read of the free disk serves the new runs. A recheck of the
 * held runs claims them in turn and is done well inside this time, so they
 * share one read.
 */
const freeDiskKeepMs = 5_000

/**
 * The wait before a run that waits for its group key is checked again. The end
 * of a run of this executor checks it at once, so this is for a run that
 * another worker ends.
 */
const groupRecheckMs = 5000

const GIB = 1024 ** 3

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

// The events carry the SDK name of a tool. The step rows use the name of the
// agent definition (spec 12). A name that is not an SDK name stays as it is.
function platformToolName(sdkName: string): string {
  try {
    return fromSdkName(sdkName)
  } catch {
    return sdkName
  }
}

// What the stream showed of the steps, to find the failed step.
type StreamState = {
  /** The step of each tool call, to find the failed step of a tool error. */
  stepOfTool: Map<string, number>
  /**
   * The last step of the main loop. A step of a subagent counts as its
   * Agent call, so a failure inside a subagent fails the Agent call.
   */
  lastStep: number | null
  /** The steps of subagents in this stream. */
  subagentSteps: Set<number>
  /**
   * The last text of the model in this stream. A run with no valid result
   * shows it as its reason, as the model often says there why it stopped.
   */
  lastText: string | null
  /**
   * The session that this stream forks, or null when it starts a new
   * session or resumes its own. A continue forks only at its first stream:
   * a later resume of it (after a pause) goes on from its own session.
   */
  forkOf: string | null
  budget: BudgetStream | null
  /** The approval view of each call that the decider deferred, by call id. */
  views: ReadonlyMap<string, ApprovalView>
  /**
   * True when `claude` runs in the sandbox, so its model requests pass the
   * model proxy of the run (M4 6.11).
   */
  proxied: boolean
  /**
   * The settle of the source lease at the checkpoint of a follow-up, after
   * its first step. The end of the stream waits for it.
   */
  checkpoint?: Promise<void>
  /** The command of each Bash call that has no result yet, by call id. */
  bashCommands: Map<string, string>
  /**
   * The kill count of the sandbox at the last Bash call that exited with
   * 137, so the next one counts only a newer kill.
   */
  oomKills: number | null
}

/** The longest last text of the model that a failed run keeps as its reason. */
const maxSaidLength = 2000

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/** The tries of the recovery of one run at one start. */
const recoveryAttempts = 3

// The step that a failure belongs to. A run that failed before its first
// step (no credential, tools that do not match) has none.
function failedStep(failure: RunFailure, stream: StreamState): number | null {
  switch (failure.kind) {
    case "start":
    case "init_tools":
      return null
    case "tool":
      return (
        (failure.toolUseId === null
          ? undefined
          : stream.stepOfTool.get(failure.toolUseId)) ?? stream.lastStep
      )
    case "result":
    case "model_api":
    case "process":
      return stream.lastStep
  }
}

type Resume = Pick<
  ResumeRunInput,
  "sessionId" | "mapperState" | "prompt" | "forkSession"
>

// A run that has a session before its first start is a retry from the
// failed step (spec 5.8), a continued ticket attempt, or a follow-up (interactive session 5.2):
// createRun stored the session and the mapper state to go on from. The
// first message of a follow-up is the text of the owner.
function forkOf(run: RunRecord): Resume | string {
  if (run.sessionId === null) return "The run has no session to fork."
  const mapperState = savedMapperState(run.mapperState)
  if (mapperState === null) return "The run has no valid saved stream state."
  // The failed stream stopped its background subagents, as a pause does.
  return {
    sessionId: run.sessionId,
    mapperState: resumedMapperState(mapperState),
    prompt: isFollowUpKind(run)
      ? followUpText(run.input)
      : [
          // A continued ticket attempt names its failure in the service's
          // own words (retry from a workspace spec 4.3).
          (isContinue(run) ? continuePrompt(causeOfContinue(run)) : null) ??
            retryPrompt,
          stoppedSubagentsPrompt(mapperState),
        ]
          .filter((part) => part !== "")
          .join("\n\n"),
    forkSession: true,
  }
}

export function createExecutor(deps: ExecutorDeps): Executor {
  const { db, runner, registry, liveRunLimit } = deps
  const clock = deps.now ?? (() => new Date())
  const log = deps.log ?? ((message: string) => console.warn(message))

  const queue: string[] = []
  const active = new Map<string, Promise<void>>()
  // For each promise of `active`: true when its claim held the run, so it
  // started no process.
  const claimHeld = new WeakMap<Promise<void>, () => boolean>()
  const runListeners = new Map<string, Set<(event: PlatformEvent) => void>>()
  const allListeners = new Set<(notice: ExecutorNotice) => void>()
  const idleWaiters: (() => void)[] = []
  const handles = new Map<string, RunHandle>()
  // Open from the take of a run out of the queue to the point where the
  // runner has a handle for it, or the start failed. A steer in that gap
  // waits for it.
  const starting = new Map<string, () => void>()
  const startGate = new Map<string, Promise<void>>()
  // The last steer of each run, so the steers of one run reach the model in
  // the order they came, also when a `/` steer waits for the skill list.
  const steerTails = new Map<string, Promise<unknown>>()
  // A cancel that came before the runner had a handle, as for a run that the
  // pump just took out of the queue.
  const stopRequested = new Set<string>()
  // The queued ids that are resumes of waiting runs, not starts.
  const resuming = new Set<string>()
  // The queued ids of runs that an earlier process left in `running`.
  const recovering = new Set<string>()
  // The held ids of runs whose pool is paused for its credential, with the
  // pool (credential health spec 4.3).
  const credentialHeld = new Map<string, Pool>()
  // The run profile of each claimed run with a workspace (run profile spec
  // 3.4). Admission reserves its memory, and the open of the workspace and
  // the limits of the run use the same one.
  const runProfiles = new Map<string, RunProfile>()
  const ledger = createLedger(db)
  // Resumes asked for while the run still held its slot: the answer came
  // after the new wait was stored and before the stream let go.
  const resumeAfter = new Set<string>()
  let closed = false
  // Set by suspend(): an interrupted stream keeps its run in `running`.
  let suspending = false
  // Aborts at suspend(): a reconcile that waits for a command stops its
  // wait, and the command goes on (M4 6.5).
  const suspended = new AbortController()
  const limits = { ...sandboxDefaults, ...deps.sandboxLimits }
  const skillLists =
    deps.skills ??
    createSkillLists({ db, registry, mirrors: deps.mirrors, log })
  const workspaces = createWorkspaces({
    db,
    sandbox: deps.sandbox,
    egress: deps.egress,
    mirrors: deps.mirrors,
    github: deps.github,
    commitIdentity: deps.commitIdentity,
    now: clock,
    log,
    keepDays: limits.keepDays,
    modelProxy: deps.modelProxy,
    onEvent: (run, event) => notifyEvent(run, event),
    streamLine,
    ...(deps.profileImages === undefined
      ? {}
      : { profileImages: deps.profileImages }),
  })
  // Writes a line of the service into the stream of a live run.
  function streamLine(runId: string, line: ServiceLineEvent): void {
    const handle = handles.get(runId)
    if (handle !== undefined) {
      handle.serviceLine?.(line)
      return
    }
    // `claude` attaches while the runner makes the handle.
    void startGate
      .get(runId)
      ?.then(() => handles.get(runId)?.serviceLine?.(line))
  }
  // The chat of a run for chat.show: the file goes into the attachment
  // store, and its event into the stream, from the host.
  function chatOf(run: { id: string; agentId: string }): ToolChat | undefined {
    const { attachments } = deps
    if (attachments === undefined) return undefined
    return {
      async show(file) {
        const ref = toRef(await attachments.show(run, file))
        streamLine(run.id, {
          type: "chat.show",
          toolUseId: file.toolUseId,
          file: ref,
          caption: file.caption,
        })
        return ref
      },
    }
  }
  // Counts the times that room or a group key became free. A claim that held its
  // run while this changed checks the run again.
  let freed = 0
  const diskRecheck = limits.diskRecheckMs ?? diskRecheckMs
  // Shorter than the wait for a recheck, so each recheck reads again.
  const diskKeep = Math.min(freeDiskKeepMs, diskRecheck / 2)
  const { onDiskHold } = deps
  const admission = createAdmission({
    sandbox: deps.sandbox,
    memoryTotalMb: limits.memoryTotalMb,
    minFreeDiskGb: limits.minFreeDiskGb,
    freeDiskKeepMs: diskKeep,
    onRoom: wake,
    ...(onDiskHold === undefined
      ? {}
      : {
          onDiskHold: () => {
            void onDiskHold().then(
              (removed) => {
                // The admission keeps its read of the free disk for
                // `diskKeep`, so the check after that sees the room.
                if (removed === 0) return
                scheduleRecheck(new Date(clock().getTime() + diskKeep))
              },
              () => undefined,
            )
          },
        }),
    log,
  })
  const leases = createSourceLeases({
    db,
    sandbox: deps.sandbox,
    egress: deps.egress,
    now: clock,
    log,
    onWorkspaceChange: workspaceChanged,
  })
  function noticeWorkspace(run: { id: string; agentId: string }): void {
    const notice: ExecutorNotice = {
      type: "workspace",
      runId: run.id,
      agentId: run.agentId,
    }
    for (const listener of allListeners) guarded(() => listener(notice))
  }
  // A change from outside knows only the run, so this reads its agent.
  async function workspaceChanged(runId: string): Promise<void> {
    try {
      const run = await getRun(db, runId)
      if (run !== null) noticeWorkspace(run)
    } catch (error) {
      log(
        `The workspace notice of the run ${runId} could not go: ${describeError(error)}`,
      )
    }
  }
  // The end of the workspace of a run, and of the lease that the run holds.
  async function endWorkspace(run: {
    id: string
    agentId: string
  }): Promise<void> {
    if (await workspaces.end(run.id)) noticeWorkspace(run)
    await leases.settle(run.id)
  }
  // The live runs whose sandbox runs, for the kill of a cancel.
  const sandboxed = new Set<string>()
  // The live runs whose workspace opens, for the stop of a cancel: a fetch
  // and a clone can take minutes.
  const opening = new Map<string, AbortController>()
  // The runs that passed their time limit or their disk limit, with the
  // message of their failure. Their interrupt is a failure.
  const breached = new Map<string, string>()
  // The limit record of each breach, for the failure cause.
  const breachedFacts = new Map<string, CauseFacts>()
  // The start of the stream of each live run, in the time of the database
  // records: the failure cause reads only the model requests of the stream.
  const streamStarts = new Map<string, Date>()
  // The memory counts of the sandbox of each live run at the last time that
  // claude was known to be alive, for the cause of a kill of claude.
  const memoryBaselines = new Map<string, Promise<SandboxMemory | undefined>>()
  // A newer read of the counts of each live run, taken at a tool result.
  // It is the baseline only from a later step start or tool result on.
  const memoryCandidates = new Map<string, MemoryRead>()
  // Creation and queueing happen one at a time, so the queue has the order
  // of the creation times.
  let tail: Promise<unknown> = Promise.resolve()
  let claimTail: Promise<unknown> = Promise.resolve()
  // The runs that the budget or the room of their sandbox holds, in queue
  // order. They are not in the queue, so they take no slot.
  const parked: string[] = []
  let recheckTimer: ReturnType<typeof setTimeout> | null = null
  let recheckAt: number | null = null
  const enforcer =
    deps.budget === undefined
      ? null
      : createEnforcer({
          db,
          planCeiling: deps.budget.planCeiling,
          agentPlanUsdPerWeek: deps.budget.agentPlanUsdPerWeek,
          apiCreditMonthlyUsd: deps.budget.apiCreditMonthlyUsd,
          ...(deps.modelProxy === undefined
            ? {}
            : { proxySpend: deps.modelProxy.pending }),
          now: clock,
          log,
          onAnswered(result) {
            notifyEvent(result.run, result.event)
            if (result.pendingLeft === 0) resumeRun(result.run.id)
          },
        })

  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work)
    tail = result.catch(() => undefined)
    return result
  }

  // A listener is outside code. Its failure must not touch the run.
  function guarded(call: () => void): void {
    try {
      call()
    } catch (error) {
      log(`A run listener failed: ${describeError(error)}`)
    }
  }

  function notifyState(
    run: RunRecord,
    notify?: boolean,
    ticket?: TicketClaim | null,
    findings?: FindingOutcome[],
  ): void {
    const notice: ExecutorNotice = {
      type: "state",
      run,
      notify,
      ...(ticket ? { ticket } : {}),
      ...(findings === undefined ? {} : { findings }),
    }
    for (const listener of allListeners) {
      guarded(() => listener(notice))
    }
  }

  function notifyEvent(
    run: { id: string; agentId: string },
    event: PlatformEvent,
    at?: Date,
  ): void {
    // A service event has the time of its row from the write that made it.
    if (at === undefined && "seq" in event) at = loggedAt(event)
    for (const listener of runListeners.get(run.id) ?? []) {
      guarded(() => listener(event))
    }
    for (const listener of allListeners) {
      guarded(() =>
        listener({
          type: "event",
          runId: run.id,
          agentId: run.agentId,
          event,
          ...(at === undefined ? {} : { at }),
        }),
      )
    }
  }

  function notifyBudget(
    run: { id: string; agentId: string; number?: number },
    budget: BudgetNotice,
  ): void {
    for (const listener of allListeners) {
      guarded(() =>
        listener({
          type: "budget",
          runId: run.id,
          agentId: run.agentId,
          ...(run.number === undefined ? {} : { runNumber: run.number }),
          budget,
        }),
      )
    }
  }

  // Takes a run out of the queue or out of the held runs. False when it was
  // in neither.
  function drop(runId: string): boolean {
    const index = queue.indexOf(runId)
    if (index !== -1) {
      queue.splice(index, 1)
    } else {
      const held = parked.indexOf(runId)
      if (held === -1) return false
      parked.splice(held, 1)
    }
    if (!active.has(runId)) {
      resuming.delete(runId)
      recovering.delete(runId)
    }
    credentialHeld.delete(runId)
    // A run that waited for memory can have blocked the ones behind it.
    admission.release(runId)
    enforcer?.forget(runId)
    settleIdle()
    return true
  }

  // Something that a held run can wait for became free.
  function wake(): void {
    freed++
    unpark()
  }

  // The held runs go back to the front of the queue, in their order, and
  // the claim checks each again.
  function unpark(): void {
    if (closed || parked.length === 0) return
    queue.unshift(...parked.splice(0))
    pump()
  }

  // One timer for all held runs, at the earliest time that one asked for.
  function scheduleRecheck(at: Date): void {
    if (closed) return
    if (recheckAt !== null && recheckAt <= at.getTime()) return
    if (recheckTimer !== null) clearTimeout(recheckTimer)
    recheckAt = at.getTime()
    recheckTimer = setTimeout(
      () => {
        recheckTimer = null
        recheckAt = null
        unpark()
      },
      Math.max(0, at.getTime() - clock().getTime()),
    )
    recheckTimer.unref?.()
  }

  function stopTimers(): void {
    stopCredentialWatch?.()
    if (recheckTimer !== null) clearTimeout(recheckTimer)
    recheckTimer = null
    recheckAt = null
    enforcer?.close()
  }

  function settleIdle(): void {
    if (active.size > 0 || queue.length > 0) return
    for (const resolve of idleWaiters.splice(0)) resolve()
  }

  function pump(): void {
    while (!closed && active.size < liveRunLimit && queue.length > 0) {
      const id = queue.shift()
      if (id === undefined) break
      startGate.set(
        id,
        new Promise<void>((resolve) => starting.set(id, resolve)),
      )
      // The count of releases before the claim of this run.
      let seen = freed
      const claimed = claimTail.then(() => {
        seen = freed
        return claim(id)
      })
      claimTail = claimed
      let held = false
      const done = claimed
        .then(async (work) => {
          if (work === "held") {
            held = true
            return
          }
          // A claim that failed a run frees its group key.
          if (work === null) return wake()
          await execute(work)
          // The end of a run frees its group key and the memory of its
          // sandbox. It can also free the budget of a held run: a new period,
          // or a ceiling sample that fell. A claim that held a run does not
          // come here, so this does not loop.
          admission.release(id)
          wake()
        })
        .finally(() => {
          starting.get(id)?.()
          starting.delete(id)
          startGate.delete(id)
          active.delete(id)
          stopRequested.delete(id)
          if (held) {
            // The run keeps its flags: it is still a resume or a recovery.
            // The claim covers a resume that was asked for meanwhile.
            resumeAfter.delete(id)
            parked.push(id)
            // Room that became free during the claim must not be missed.
            if (freed !== seen) unpark()
          } else {
            resuming.delete(id)
            recovering.delete(id)
            credentialHeld.delete(id)
            runProfiles.delete(id)
            // A claim that failed can have taken room.
            admission.release(id)
            if (resumeAfter.delete(id) && !closed) {
              resuming.add(id)
              queue.push(id)
            }
          }
          pump()
          settleIdle()
        })
      active.set(id, done)
      claimHeld.set(done, () => held)
    }
  }

  // Writes what one event changes. The event is in the log first, then the
  // rows of the steps. Returns the time that the log took the event.
  async function record(
    run: RunRecord,
    event: StoredEvent,
    stream: StreamState,
  ): Promise<Date | undefined> {
    const at = await appendEvent(db, run.id, event)
    switch (event.type) {
      case "step.start":
        // The first own step after `run.start` is the checkpoint of a
        // follow-up. The settle checks the store, and it is safe to repeat.
        if (
          event.reused === undefined &&
          stream.checkpoint === undefined &&
          isFollowUpKind(run)
        ) {
          stream.checkpoint = leases.settle(run.id)
        }
        if (event.parentToolUseId === undefined) {
          stream.lastStep = event.step
          if (event.kind === "tool") {
            stream.stepOfTool.set(event.toolUseId, event.step)
          }
        } else {
          stream.subagentSteps.add(event.step)
          // A call of a subagent fails as the main step above it.
          const root = stream.stepOfTool.get(event.parentToolUseId)
          if (event.kind === "tool" && root !== undefined) {
            stream.stepOfTool.set(event.toolUseId, root)
          }
        }
        await upsertStep(db, run.id, {
          step: event.step,
          kind: event.kind,
          status: "running",
          toolName: event.toolName && platformToolName(event.toolName),
          toolUseId: event.toolUseId,
          parentToolUseId: event.parentToolUseId,
        })
        break
      case "step.end":
        // The text of a subagent is not the reason of the main model.
        if (
          event.kind === "text" &&
          event.text?.trim() &&
          !stream.subagentSteps.has(event.step)
        ) {
          stream.lastText = event.text.trim()
        }
        await upsertStep(db, run.id, {
          step: event.step,
          kind: event.kind,
          status: event.status,
          durationMs: event.durationMs,
        })
        break
      case "step.usage":
        await addStepMetrics(db, run.id, event.step, {
          tokens: {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            cacheReadTokens: event.cacheReadTokens,
            cacheCreationTokens: event.cacheCreationTokens,
            thinkingTokens: event.thinkingTokens,
          },
        })
        break
      case "cost":
        for (const step of event.steps) {
          await addStepMetrics(db, run.id, step.step, {
            costUsd: step.costUsd,
          })
        }
        break
      default:
        break
    }
    return at
  }

  async function consume(
    run: RunRecord,
    handle: RunHandle,
    stream: StreamState,
  ): Promise<string | null> {
    try {
      const arrivals = numberArrivals(handle.events)
      for await (const item of arrivals.events) {
        if ("error" in item) throw item.error
        const { event, arrival } = item
        if (event.type === "step.start" || event.type === "tool.result") {
          promoteBaseline(run.id, arrival)
        }
        let at: Date | undefined
        if (isStored(event)) {
          try {
            at = await record(run, event, stream)
          } catch (error) {
            // A listener must never see an event that the log lacks: a live
            // client would move its lastSeq past the hole. So the run stops
            // here and ends as failed.
            const reason = `The run could not store its event ${event.seq}: ${describeError(error)}`
            log(`The run ${run.id}: ${reason}`)
            await handle.interrupt().catch(() => undefined)
            return reason
          }
          stream.budget?.observe(event)
        }
        notifyEvent(run, event, at)
        if (event.type === "tool.result") rebaseline(run.id, arrivals.count)
        noteBash(run, event, stream)
      }
      return null
    } catch (error) {
      return describeError(error)
    }
  }

  // Stores the blocks of a run (blocked attempts spec). A failed write
  // only logs: a block is a fact for the report, never a reason to stop.
  function recordBlocks(
    run: Pick<RunRecord, "id" | "agentId">,
    attempts: readonly BlockedAttempt[],
  ): void {
    if (attempts.length === 0) return
    void insertBlockedAttempts(
      db,
      { runId: run.id, agentId: run.agentId },
      attempts,
    ).catch((error: unknown) => {
      log(
        `The blocked attempts of the run ${run.id} were not stored: ${describeError(error)}`,
      )
    })
  }

  // A Bash call that exited with 127 lacks its command. One that exited
  // with 137 counts as a memory kill only when the kill count of the
  // sandbox rose: any SIGKILL gives 137.
  function noteBash(
    run: RunRecord,
    event: PlatformEvent,
    stream: StreamState,
  ): void {
    if (event.type === "tool.input") {
      const command = event.input.command
      if (event.toolName === "Bash" && typeof command === "string") {
        stream.bashCommands.set(event.toolUseId, command)
      }
      return
    }
    if (event.type !== "tool.result") return
    const command = stream.bashCommands.get(event.toolUseId)
    if (command === undefined) return
    stream.bashCommands.delete(event.toolUseId)
    const block = bashBlock({
      command,
      output: event.output ?? "",
      isError: event.isError,
      toolUseId: event.toolUseId,
    })
    if (block === null) return
    if (block.kind === "missing_command") {
      recordBlocks(run, [block])
      return
    }
    void (async () => {
      const memory = await readMemory(run.id, true)
      if (memory === undefined) return
      const before =
        stream.oomKills ?? (await memoryBaselines.get(run.id))?.oomKills ?? 0
      stream.oomKills = memory.oomKills
      if (memory.oomKills <= before) return
      const limitMb =
        memory.limitBytes === null
          ? null
          : Math.round(memory.limitBytes / (1024 * 1024))
      recordBlocks(run, [
        {
          kind: "memory_kill",
          subject: block.subject,
          detail: limitMb === null ? null : `limit ${limitMb} MB`,
          toolUseId: block.toolUseId,
        },
      ])
    })().catch((error: unknown) => {
      log(
        `The memory kill check of the run ${run.id} failed: ${describeError(error)}`,
      )
    })
  }

  // The memory of the sandbox of a run, or undefined when it has none or
  // gives no answer. A quiet read logs no failure: a run reads at each tool
  // result, and a host where the read fails would log each time.
  async function readMemory(
    runId: string,
    quiet = false,
  ): Promise<SandboxMemory | undefined> {
    if (deps.sandbox === undefined || !sandboxed.has(runId)) return undefined
    try {
      return await deps.sandbox.memory(runId)
    } catch (error) {
      if (!quiet)
        log(
          `The memory of the sandbox of the run ${runId} could not be read: ${describeError(error)}`,
        )
      return undefined
    }
  }

  // A tool result shows that claude lived through each kill so far, such
  // as the kill of a command at the memory limit. So it starts a read of
  // the counts. The read is not the baseline yet: claude can die while it
  // runs. It keeps the count of the events that had come when it ended.
  function rebaseline(runId: string, arrived: () => number): void {
    if (!memoryBaselines.has(runId) || memoryCandidates.has(runId)) return
    const candidate: MemoryRead = { memory: undefined, endArrival: null }
    memoryCandidates.set(runId, candidate)
    void readMemory(runId, true).then((memory) => {
      candidate.memory = memory
      candidate.endArrival = arrived()
    })
  }

  // A step start or a tool result that came after a read ended shows that
  // claude lived after the read. Only claude makes these two events. So
  // that read is the new baseline. An event that came before the end does
  // not count, even when consume handles it after the end.
  function promoteBaseline(runId: string, arrival: number): void {
    const candidate = memoryCandidates.get(runId)
    if (candidate?.endArrival == null || arrival <= candidate.endArrival) {
      return
    }
    memoryCandidates.delete(runId)
    if (candidate.memory !== undefined) {
      memoryBaselines.set(runId, Promise.resolve(candidate.memory))
    }
  }

  // The kill of a process of the sandbox of a run by the kernel, for want of
  // memory, since claude was last known to be alive. The counts of the
  // control group cover the whole life of the container, and a command kill
  // at the limit is part of a normal run, so only a rise over the baseline
  // counts.
  // The scope is "run" when the container reached its own limit, "pool"
  // when the pool of all sandboxes reached its limit, and "host" when the
  // kill came from the whole host. Undefined with no such kill, or when the
  // sandbox gives no answer: the run then keeps the cause of its process.
  async function memoryKill(
    runId: string,
  ): Promise<
    { scope: "run" | "pool" | "host"; peakMb: number | null } | undefined
  > {
    const memory = await readMemory(runId)
    if (memory === undefined) return undefined
    // With no baseline (its read failed), each count since the container
    // started counts.
    // The count of the pool covers all runs since the pool was made, so
    // with no baseline it tells nothing.
    const base = (await memoryBaselines.get(runId)) ?? {
      oomKills: 0,
      ooms: 0,
      pool: null,
    }
    if (memory.oomKills <= base.oomKills) return undefined
    // A read at a tool result that is not the baseline yet still counts
    // for the scope, when it ended before the kill: a command can reach the
    // limit after the baseline, and then the host can kill claude.
    const latest = memoryCandidates.get(runId)?.memory
    const since =
      latest !== undefined && latest.oomKills < memory.oomKills ? latest : base
    // The pool counts the events of all its runs. It names the kill only
    // when it reached its own limit, and each kill in it since came from a
    // limit (one kill at most each). A kill by the host has no limit event,
    // so then the kill stays "host".
    const now = memory.pool
    const then = since.pool
    const pool =
      now !== null &&
      then !== null &&
      now.ooms > then.ooms &&
      now.treeKills - then.treeKills <= now.treeOoms - then.treeOoms
    return {
      scope: memory.ooms > since.ooms ? "run" : pool ? "pool" : "host",
      peakMb:
        memory.peakBytes === null
          ? null
          : Math.round(memory.peakBytes / (1024 * 1024)),
    }
  }

  async function fail(
    run: RunRecord,
    message: string,
    step: number | null,
    source: {
      kind: FailureKind
      detail?: string | null
      facts?: CauseFacts
    } = {
      kind: "platform",
    },
  ): Promise<void> {
    const { facts, ...kept } = source
    // A limit of the run that it breached is the cause, unless the site
    // knows better.
    const cause = await readFailureCause(
      db,
      run.id,
      {
        kind: source.kind,
        facts: facts ?? breachedFacts.get(run.id) ?? {},
        sandboxed: sandboxed.has(run.id),
        since: streamStarts.get(run.id) ?? null,
      },
      log,
    )
    const ended = await endRun(db, run.id, "failed", {
      failure: { message, step, ...kept, cause },
    })
    for (const event of ended.events) notifyEvent(ended.run, event)
    notifyState(ended.run, undefined, ended.ticket)
    await endWorkspace(run)
  }

  // Pauses the pool of a run whose failure is a refused credential (spec
  // 4.4), and sends the notice when this run opened the pause. True when the
  // run can wait for the pool: it has a session and the pool is paused.
  // Never throws: a run that cannot wait fails as before.
  async function pauseForCredential(
    run: RunRecord,
    failure: RunFailure,
    sessionId: string | null,
  ): Promise<boolean> {
    const health = deps.credentialHealth
    if (health === undefined) return false
    try {
      const cause = await readFailureCause(
        db,
        run.id,
        {
          kind: failure.kind,
          facts: runFailureFacts(failure),
          sandboxed: sandboxed.has(run.id),
          since: streamStarts.get(run.id) ?? null,
        },
        log,
      )
      if (!isCredentialRefusal(cause)) return false
      if (await health.pause(run.pool, { runId: run.id, cause })) {
        const pause = health.paused(run.pool)
        if (pause !== null) notifyCredential(run, pause)
      }
      return sessionId !== null && health.paused(run.pool) !== null
    } catch (error) {
      log(
        `The pool of the run ${run.id} could not pause: ${describeError(error)}`,
      )
      return false
    }
  }

  function notifyCredential(run: RunRecord, pause: CredentialPause): void {
    const notice: ExecutorNotice = {
      type: "credential",
      action: "paused",
      pool: pause.pool,
      pause,
      runId: run.id,
      agentId: run.agentId,
      runNumber: run.number,
    }
    for (const listener of allListeners) guarded(() => listener(notice))
  }

  // The resume of a pool (credential health spec 4.5): the runs that
  // waited with a credential approval resume on their session, and the
  // queued runs of the pool go back to the queue in their order.
  async function resumeForCredential(
    change: Extract<CredentialChange, { type: "resumed" }>,
  ): Promise<void> {
    const pool = change.pause.pool
    let waiting: { runs: number; agents: string[] } = { runs: 0, agents: [] }
    try {
      waiting = await countCredentialWaiting(db, pool)
      for (const id of await listCredentialApprovalIds(db, pool)) {
        // The service approves for the owner: the credential works.
        const result = await answerApproval(db, id, {
          state: "approved",
          note: null,
        })
        if (result.kind !== "answered") continue
        notifyEvent(result.run, result.event)
        if (result.pendingLeft === 0) resumeRun(result.run.id)
      }
    } catch (error) {
      // A run that stays waiting keeps its approval. The owner can answer
      // it by hand.
      log(
        `The resume of the ${credentialName(pool)} could not resume each run: ${describeError(error)}`,
      )
    }
    wake()
    const notice: ExecutorNotice = {
      type: "credential",
      action: "resumed",
      pool,
      pause: change.pause,
      by: change.by,
      at: change.at,
      waiting,
    }
    for (const listener of allListeners) guarded(() => listener(notice))
  }
  const stopCredentialWatch = deps.credentialHealth?.subscribe((change) => {
    if (change.type !== "resumed" || closed) return
    void resumeForCredential(change)
  })

  // Closes the model proxy of a sandbox run: it cuts the replies that are
  // still open and waits for their records, so the run row holds the cost
  // of the run before it ends (M4 6.11). A failure here does not stop the
  // end of the run, and a record that waits still counts in the budget.
  async function closeModelProxy(runId: string): Promise<ModelProxyEnd> {
    const proxy = deps.modelProxy
    if (proxy === undefined) return { capRefused: false, spendUsd: null }
    try {
      return await proxy.close(runId)
    } catch (error) {
      log(
        `The close of the model proxy of the run ${runId} failed: ${describeError(error)}`,
      )
      return { capRefused: false, spendUsd: null }
    }
  }

  async function finish(
    run: RunRecord,
    agent: Agent,
    outcome: RunOutcome,
    stream: StreamState,
    streamError: string | null,
    usageBase: Usage | null,
  ): Promise<void> {
    if (outcome.sessionId !== null || outcome.status === "deferred") {
      await setRunSession(db, run.id, {
        sessionId: outcome.sessionId,
        mapperState: outcome.mapperState,
      })
    }
    // The cost and the tokens of a run whose `claude` runs in the sandbox
    // come from the records of its model proxy alone, in every end state
    // (M4 6.11): the insert of each record adds them to the run row. The
    // stream of the sandbox sets nothing. The proxy closes first, so the run
    // row holds the replies that were still open.
    const proxyEnd = stream.proxied ? await closeModelProxy(run.id) : null
    if (proxyEnd !== null) {
      // The cost is in the run row already. The close ended the requests
      // that were still open, after the stream took its last line, so the
      // spend without their worst cost goes into the log of the run here. A
      // run that waits or pauses shows it until it resumes.
      // A failed write leaves the last live figure, and does not stop the
      // end of the run.
      if (proxyEnd.spendUsd !== null) {
        try {
          const spend = await appendServiceEvents(db, run.id, [
            // No request is open after the close, so all of it is spent.
            {
              type: "model.spend",
              usd: proxyEnd.spendUsd,
              spentUsd: proxyEnd.spendUsd,
              heldUsd: 0,
            },
          ])
          for (const event of spend) notifyEvent(run, event)
        } catch (error) {
          log(
            `The spend of the run ${run.id} was not written into its log: ${describeError(error)}`,
          )
        }
      }
    } else if (outcome.result !== null) {
      await setRunUsage(
        db,
        run.id,
        usageAfter(
          {
            costUsd: outcome.result.totalCostUsd ?? 0,
            tokens: outcome.result.usage,
          },
          usageBase,
        ),
      )
    } else {
      // A stream with no result (a failure, a stop) still paid for the
      // queries that settled before it ended. The tokens are not known.
      const settled = stream.budget?.settledUsd() ?? 0
      if (settled > 0) await addRunCost(db, run.id, settled)
    }
    // The run row has the spend of the stream now.
    stream.budget?.close()
    const budgetStop = stream.budget?.stop(outcome) ?? null
    // A steer that the model never read has an open steer event. After a
    // defer it becomes a note for the answer of the owner, with the same
    // id. After the stop for a deploy the run goes on at the next start, and
    // the steer becomes a note for that resume. Else the run ended first,
    // and the steer is dropped. All come before the end marker of a cancel.
    const staysRunning =
      outcome.status === "interrupted" &&
      suspending &&
      !stopRequested.has(run.id)
    // The model proxy refused a model request for the spend cap of the run,
    // let no later one through, and the run failed on its result: the
    // refusal ended it. `claude` 2.1.332 ends on the refusal with a
    // model_api failure, and an older CLI with an error result. The run
    // fails with the reason of the proxy, as the result of the stream comes
    // from the sandbox (M4 6.11). Any other failure keeps its own reason,
    // and a run that ended by itself is a success, also past its cap. The
    // cap wins over a pause for the plan.
    const proxyFails = (refused: boolean | undefined) =>
      refused === true &&
      outcome.status === "failed" &&
      (outcome.failure.kind === "model_api" ||
        outcome.failure.kind === "result") &&
      !stopRequested.has(run.id) &&
      !breached.has(run.id)
    const capFails = proxyFails(proxyEnd?.capRefused)
    // The same for a request over the body cap of the proxy (interactive
    // session spec 5.5).
    const sizeFails = !capFails && proxyFails(proxyEnd?.tooLarge)
    // The model API refused the credential of the pool: the pool pauses,
    // and a run with a session waits for it (credential health spec 4.4).
    const credentialStop =
      outcome.status === "failed" &&
      budgetStop === null &&
      !capFails &&
      !sizeFails &&
      streamError === null &&
      !stopRequested.has(run.id) &&
      !breached.has(run.id) &&
      (await pauseForCredential(run, outcome.failure, outcome.sessionId))
    // A pause for the plan limit resumes on the same session, so its steers
    // stay as notes for that resume too.
    const pauses =
      outcome.status === "failed" &&
      ((budgetStop !== null && !capFails && !sizeFails) || credentialStop)
    if (outcome.undeliveredSteers.length > 0) {
      // A note keeps the attachments of its steer for the resume, and a
      // dropped steer gives them back and deletes its files (spec 5.5). A
      // steer that Send now pushed again does neither: the session holds its
      // first message.
      const asNotes = outcome.status === "deferred" || staysRunning || pauses
      const read = await readSteerIds(
        db,
        run.id,
        outcome.undeliveredSteers.map((steer) => steer.id),
      )
      const ended = await appendServiceEvents(
        db,
        run.id,
        outcome.undeliveredSteers.map(({ id, text, attachments }) =>
          asNotes
            ? {
                type: "note" as const,
                id,
                text,
                ...(attachments && !read.has(id) && { attachments }),
              }
            : { type: "steer.drop" as const, id },
        ),
      )
      for (const event of ended) notifyEvent(run, event)
      if (!asNotes) {
        const ids = outcome.undeliveredSteers
          .map((steer) => steer.id)
          .filter((id) => !read.has(id))
        // Before the release, so a failed release cannot keep the files,
        // and before the end or the pause of the workspace, so the container
        // still runs. A failed delete goes to the log and never throws.
        await Promise.all(
          ids.map((id) => deps.attachments?.removeSteerFiles(run.id, id)),
        )
        await releaseAttachments(db, run.id, ids)
      }
    }
    if ((capFails || sizeFails) && outcome.status === "failed") {
      const maxUsd = runMaxUsd(run, agent)
      await fail(
        run,
        sizeFails
          ? TOO_LARGE_MESSAGE
          : maxUsd === undefined
            ? "The run reached its model spend limit."
            : modelSpendLimitMessage(maxUsd),
        stream.lastStep,
        {
          kind: "model_api",
          detail: outcome.failure.message,
          facts: runLimitFacts("run_spend", maxUsd ?? null, null),
        },
      )
      return
    }
    // A stream that threw is a failure, also when the runner saw a result.
    if (streamError !== null && outcome.status !== "failed") {
      await fail(
        run,
        `The event stream failed: ${streamError}`,
        stream.lastStep,
        { kind: "process" },
      )
      return
    }
    switch (outcome.status) {
      case "finished": {
        // A run with a workspace links only the pull request that the
        // service opened. The model writes its result in the sandbox, so its
        // URL is not trusted (M4 6.7).
        const opened =
          agent.workspace === undefined
            ? undefined
            : await openedPullRequest(db, run.id)
        const result = await storeRunResult(db, run.id, {
          structuredOutput: outcome.result.structuredOutput,
          text: outcome.result.text,
          schema: agent.result,
          ...(opened === undefined ? {} : { url: opened }),
        })
        const ended = await endRun(
          db,
          run.id,
          "succeeded",
          {},
          undefined,
          result.url,
        )
        // Only a run that asks for a push needs its findings (spec 5.5). A
        // failed read sends the push as a run with no finding does.
        const findings = result.notify
          ? await sightingOutcomesOfRun(db, run.id).catch((error: unknown) => {
              log(`The findings of run ${run.id}: ${describeError(error)}`)
              return undefined
            })
          : undefined
        for (const event of ended.events) notifyEvent(ended.run, event)
        notifyState(ended.run, result.notify, ended.ticket, findings)
        await endWorkspace(run)
        return
      }
      case "failed": {
        // The plan rejected the run: it waits for the reset of the window,
        // then resumes on the same session.
        if (budgetStop !== null) {
          const opened = await openApprovals(db, run.id, [budgetStop.approval])
          for (const event of opened.events) notifyEvent(opened.run, event)
          notifyState(opened.run)
          notifyBudget(run, budgetStop.notice)
          const paused = opened.events.find(
            (event) => event.type === "approval",
          )
          if (paused !== undefined) {
            enforcer?.arm({
              id: paused.id,
              resumeAt: budgetStop.approval.resumeAt ?? null,
            })
          }
          await workspaces.pause(run.id, agent)
          return
        }
        // The pool waits for its credential, and the run with it. The
        // resume of the pool approves the approval.
        if (credentialStop) {
          const opened = await openApprovals(db, run.id, [
            credentialApproval(run.pool),
          ])
          for (const event of opened.events) notifyEvent(opened.run, event)
          notifyState(opened.run)
          await workspaces.pause(run.id, agent)
          return
        }
        const { failure } = outcome
        // A cancel or a limit kills the commands of the run before it
        // interrupts the stream. When `claude` runs in the sandbox, that
        // kill ends `claude` too, so its stream ends as a failed process.
        // The stop wins.
        if (
          failure.kind === "process" &&
          (stopRequested.has(run.id) || breached.has(run.id))
        ) {
          await endStopped(run, stream, false)
          return
        }
        // A run with no valid result shows the last words of the model, and
        // the error of the SDK moves to the detail (decision D). A failed
        // child keeps its full error and start facts in the detail.
        const said =
          failure.kind === "result" && failure.subtype !== "success"
            ? stream.lastText
            : null
        const detail =
          said !== null
            ? failure.message
            : failure.kind === "process"
              ? (failure.detail ?? null)
              : null
        // A kill by the kernel at the memory limit says only "exited with
        // code 137". The control group of the sandbox names the cause.
        const memoryMb = runProfiles.get(run.id)?.limits.memoryMb
        if (
          failure.kind === "process" &&
          failure.exitCode === KILLED_EXIT_CODE &&
          memoryMb !== undefined
        ) {
          const kill = await memoryKill(run.id)
          if (kill !== undefined) {
            await fail(
              run,
              kill.scope === "run"
                ? memoryLimitMessage(memoryMb)
                : kill.scope === "pool"
                  ? poolMemoryMessage(memoryMb, limits.memoryTotalMb)
                  : hostMemoryMessage(memoryMb),
              stream.lastStep,
              {
                kind: "process",
                detail: [failure.message, detail].filter(Boolean).join("\n\n"),
                facts:
                  kill.scope === "run"
                    ? runLimitFacts("run_memory", memoryMb, kill.peakMb)
                    : kill.scope === "pool"
                      ? poolMemoryFacts(
                          memoryMb,
                          kill.peakMb,
                          limits.memoryTotalMb,
                        )
                      : hostMemoryFacts(memoryMb, kill.peakMb),
              },
            )
            return
          }
        }
        // A continued attempt whose fork failed before its first own step:
        // the session did not resume (retry from a workspace spec 3.3). The
        // reused steps never reach the stream, so none of them counts. Only
        // a failure of the child counts: an error result, or a child that
        // exited before its system:init (the session is still the one it
        // forks). A start failure is the service's, so it keeps its own
        // message: a wrong "retry fresh" throws away the kept workspace.
        if (
          isContinue(run) &&
          stream.forkOf !== null &&
          stream.lastStep === null &&
          // A result with an API error status is a model API fault (an
          // older CLI ends a 429 or 529 so): the session did resume.
          ((failure.kind === "result" && (failure.status ?? null) === null) ||
            (failure.kind === "process" &&
              (outcome.sessionId === null ||
                outcome.sessionId === stream.forkOf)))
        ) {
          await fail(run, continueResumeFailedMessage(run), null, {
            kind: failure.kind,
            detail: [failure.message, detail].filter(Boolean).join("\n\n"),
            facts: runFailureFacts(failure),
          })
          return
        }
        // moveRun gives the failure message as the sentence of the run.
        await fail(
          run,
          said === null ? failure.message : clip(said, maxSaidLength),
          failedStep(failure, stream),
          { kind: failure.kind, detail, facts: runFailureFacts(failure) },
        )
        return
      }
      case "deferred": {
        // A deferred result with no deferred call would wait for an answer
        // that no one can give.
        if (outcome.deferred.length === 0 && budgetStop === null) {
          await fail(
            run,
            "The run deferred a call, but no call of an agent tool was deferred.",
            stream.lastStep,
          )
          return
        }
        // The calls that the budget deferred wait for the budget approval
        // alone. Their repeat after the answer meets the policy again.
        const calls = outcome.deferred.filter(
          (call) => budgetStop?.deferredIds.has(call.toolUseId) !== true,
        )
        // A stop for a deploy or a limit cut the view of a call off
        // (approvalDecider), so no card can open. The stream ends as a stop.
        if (
          (suspending || breached.has(run.id)) &&
          calls.some((call) => !stream.views.has(call.toolUseId))
        ) {
          await endStopped(run, stream, suspending)
          return
        }
        const opened = await openApprovals(db, run.id, [
          ...newApprovals(calls, stream.views),
          ...(budgetStop === null ? [] : [budgetStop.approval]),
        ])
        for (const event of opened.events) notifyEvent(opened.run, event)
        notifyState(opened.run)
        if (budgetStop !== null) notifyBudget(run, budgetStop.notice)
        await workspaces.pause(run.id, agent)
        return
      }
      case "interrupted": {
        await endStopped(run, stream, staysRunning)
        return
      }
    }
  }

  // The end of a stream that a stop cut off.
  async function endStopped(
    run: RunRecord,
    stream: StreamState,
    staysRunning: boolean,
  ): Promise<void> {
    // The stop for a deploy cut the stream off. The run stays in
    // `running`, and the next start recovers it. A cancel wins.
    if (staysRunning && !stopRequested.has(run.id)) {
      log(`The run ${run.id} stays running for the next start.`)
      return
    }
    // A limit of the run interrupted the stream. A cancel wins.
    const limit = breached.get(run.id)
    if (limit !== undefined && !stopRequested.has(run.id)) {
      await fail(run, limit, stream.lastStep)
      return
    }
    await settleCancelled(run.id, "running")
  }

  async function settleCancelled(
    runId: string,
    from: "queued" | "running" | "waiting",
  ): Promise<RunRecord> {
    // The move first: it throws for a run that has ended, and then no marker
    // is written. The marker comes before the state notice, so a stream
    // sends it before its end.
    // The marks of the open approvals come before the marker too.
    // The move names the state that the cancel saw, so a resume that
    // claimed the run in between is not ended without an interrupt.
    const {
      run: cancelled,
      events,
      ticket,
    } = await endRun(db, runId, "cancelled", {}, from)
    for (const event of events) notifyEvent(cancelled, event)
    const marker = await appendCancelMarker(db, runId, from)
    notifyEvent(cancelled, marker)
    notifyState(cancelled, undefined, ticket)
    // The canceller ends a waiting run that is held for room: it takes its
    // place in no queue after this.
    if (!active.has(runId)) drop(runId)
    // A cancel of a waiting run ends it with no stream, and frees its key.
    wake()
    await endWorkspace(cancelled)
    return cancelled
  }

  type Claimed = {
    run: RunRecord
    entry: Agent
    resume: Resume | null
    /** What comes off the totals of a fork, from its failed run. */
    usageBase: Usage | null
    /** True for a run that an earlier process left in `running`. */
    recovered?: boolean
  }

  // A fork, and each resume of a fork after an approval, reports totals
  // that go on from the failed session. A retry from the start has a new
  // session, so it has no base.
  // The totals of the session that the fork goes on from. A fork stores only
  // its own part, so the totals of the session are the sum along the chain
  // of step retries and follow-ups, back to the first run of the session.
  async function usageBaseOf(run: RunRecord): Promise<Usage | null> {
    let base: Usage | null = null
    let current = run
    const seen = new Set<string>()
    for (
      let source = copySourceOf(current);
      source !== null;
      source = copySourceOf(current)
    ) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      const failed = await getRun(db, source)
      if (failed === null) break
      const part: Usage = { costUsd: failed.costUsd, tokens: failed.tokens }
      base = base === null ? part : addUsage(base, part)
      current = failed
    }
    return base
  }

  // What a resume needs, from the database only: the session, the saved
  // mapper state, and the notes of the owner for the model.
  async function resumeOf(run: RunRecord): Promise<Resume | string> {
    if (run.sessionId === null) return "The run has no session to resume."
    const mapperState = savedMapperState(run.mapperState)
    if (mapperState === null) return "The run has no valid saved stream state."
    const prompt = [
      await answeredPrompt(db, run.id),
      stoppedSubagentsPrompt(mapperState),
    ]
      .filter((part) => part !== "")
      .join("\n\n")
    return {
      sessionId: run.sessionId,
      mapperState: resumedMapperState(mapperState),
      prompt,
    }
  }

  // The backstop behind submit(): a run that an earlier start of the service
  // took, and whose agent is broken now, fails before it calls the model.
  async function failBroken(run: RunRecord): Promise<boolean> {
    const missing = registry.missingEnv?.(run.agentId) ?? []
    if (missing.length === 0) return false
    await fail(run, missingEnvMessage(run.agentId, missing), null, {
      kind: "start",
    })
    return true
  }

  // A run that an earlier process left in `running`. The recovery rebuilds
  // its stream from the store and says how it goes on. Never throws.
  async function claimRecovered(runId: string): Promise<Claimed | null> {
    const run = await getRun(db, runId)
    // A cancel came first.
    if (run === null || run.state !== "running") return null
    if (await failBroken(run)) return null
    const entry = registry.getAgent(run.agentId)
    if (entry === undefined) {
      await fail(
        run,
        `The agent "${run.agentId}" is not in the registry, so the run cannot resume.`,
        null,
      )
      return null
    }
    // Each write of the recovery is safe to repeat, and an error at start is
    // often one that goes away (a reset connection, a lock timeout). So the
    // recovery tries again, and a run that still throws stays in `running`
    // for the next start. It is not failed: a failed run cannot resume.
    let plan: Awaited<ReturnType<typeof recoverRun>> | undefined
    let lastError: unknown
    for (let attempt = 1; attempt <= recoveryAttempts; attempt++) {
      try {
        plan = await recoverRun(db, run)
        break
      } catch (error) {
        lastError = error
      }
    }
    if (plan === undefined) {
      log(
        `The run ${run.id} could not recover after ${recoveryAttempts} tries, and stays running for the next start: ${describeError(lastError)}`,
      )
      return null
    }
    if (plan.kind !== "start" && plan.kind !== "fork") {
      for (const event of plan.events) notifyEvent(run, event)
    }
    const usageBase = await usageBaseOf(run)
    switch (plan.kind) {
      case "start":
        return { run, entry, resume: null, usageBase }
      case "fork": {
        const resume = forkOf(run)
        if (typeof resume === "string") {
          await fail(run, `The run could not resume: ${resume}`, null)
          return null
        }
        return { run, entry, resume, usageBase }
      }
      case "refork": {
        // A follow-up before its checkpoint: a new copy, and the same
        // message, with the steers that no stream read after it.
        const resume = forkOf(plan.run)
        if (typeof resume === "string") {
          await fail(plan.run, `The run could not resume: ${resume}`, null)
          return null
        }
        const prompt = [resume.prompt ?? "", plan.carried]
          .filter((part) => part !== "")
          .join("\n\n")
        return {
          run: plan.run,
          entry,
          resume: { ...resume, prompt },
          usageBase,
        }
      }
      case "resume":
        return {
          run: plan.run,
          entry,
          resume: {
            sessionId: plan.sessionId,
            mapperState: plan.mapperState,
            prompt: plan.prompt,
          },
          usageBase,
          recovered: true,
        }
      case "fail":
        await fail(run, plan.message, null)
        return null
    }
  }

  // `held` when the run waits for the room of its sandbox, and `fail` when
  // it can never fit. A run that is gone, or that left the state, waits for
  // nothing.
  async function roomFor(
    runId: string,
    expected: "queued" | "running" | "waiting",
  ): Promise<"go" | "held" | Extract<AdmissionAnswer, object>> {
    const run = await getRun(db, runId)
    const agent =
      run?.state === expected ? registry.getAgent(run.agentId) : undefined
    if (agent === undefined) {
      admission.release(runId)
      return "go"
    }
    let need: RoomNeed | undefined
    if (agent.workspace !== undefined && run !== null) {
      // A resume and a recovery keep the profile of their workspace row. A
      // new run takes the current approved one of its repository, in the
      // order of repositories that the open of the workspace reads.
      let read: Awaited<ReturnType<typeof runProfileOf>>
      try {
        read = await runProfileOf(
          db,
          run,
          agent.workspace.repository,
          copySourceOf(run),
        )
      } catch (error) {
        runProfiles.delete(runId)
        // An approved profile that fails its check fails the run. It would
        // fail the same way at each try.
        if (error instanceof RunProfileError) {
          admission.release(runId)
          return {
            fail: error.message,
            facts: { layer: "platform", status: "refused" },
          }
        }
        // A database error must not lose the run: the claim would leave it
        // queued with nothing that picks it up. Hold it and check it again.
        log(
          `The run profile of the run ${runId} could not be read: ${describeError(error)}`,
        )
        admission.release(runId)
        scheduleRecheck(
          new Date(clock().getTime() + (deps.budget?.retryMs ?? 5000)),
        )
        return "held"
      }
      const { profile, repository } = read
      runProfiles.set(runId, profile)
      need = {
        memoryMb: profile.limits.memoryMb,
        profileOf: profile.hash === null ? null : repository,
      }
    }
    const answer = await admission.admit(runId, need, {
      newStart: expected === "queued",
    })
    if (answer === "disk") {
      scheduleRecheck(new Date(clock().getTime() + diskRecheck))
    }
    if (answer === "go" || typeof answer === "object") return answer
    return "held"
  }

  // Holds a run of a paused pool (credential health spec 4.3). It sets no
  // recheck timer: the resume of the pool wakes the held runs. A run that
  // waits for its credential blocks no run that waits for memory.
  async function holdForCredential(runId: string): Promise<boolean> {
    const health = deps.credentialHealth
    if (
      health === undefined ||
      (health.paused("plan") === null && health.paused("api") === null)
    ) {
      return false
    }
    let pool: Pool
    try {
      const run = await getRun(db, runId)
      if (run === null || health.paused(run.pool) === null) return false
      pool = run.pool
    } catch (error) {
      // A database error must not lose the run, nor start it on a paused
      // pool. Hold it and check it again.
      log(
        `The pool of the run ${runId} could not be read: ${describeError(error)}`,
      )
      admission.release(runId)
      scheduleRecheck(
        new Date(clock().getTime() + (deps.budget?.retryMs ?? 5000)),
      )
      return true
    }
    credentialHeld.set(runId, pool)
    admission.release(runId)
    return true
  }

  // The open pause that holds a run, or null.
  function credentialHoldOf(runId: string): CredentialPause | null {
    const pool = credentialHeld.get(runId)
    if (pool === undefined) return null
    return deps.credentialHealth?.paused(pool) ?? null
  }

  // A run that waits for its group key blocks no run that waits for memory.
  function holdForGroup(runId: string): "held" {
    admission.release(runId)
    scheduleRecheck(new Date(clock().getTime() + groupRecheckMs))
    return "held"
  }

  // Moves a queued run, or a waiting run for its resume, to running. Never
  // throws. The pump claims one run at a time, so the runs start in the
  // order of the queue, also when two slots free up together. A run that
  // cannot start is failed or left, and the result is null. A run that the
  // budget, the room or its group key holds keeps its state, and the result
  // is "held".
  async function claim(runId: string): Promise<Claimed | "held" | null> {
    try {
      if (recovering.has(runId)) {
        const room = await roomFor(runId, "running")
        if (room === "held") return "held"
        if (room !== "go") {
          const run = await getRun(db, runId)
          if (run?.state === "running") {
            await fail(run, room.fail, null, {
              kind: "start",
              facts: room.facts,
            })
          }
          return null
        }
        return await claimRecovered(runId)
      }
      const isResume = resuming.has(runId)
      // The owner denied a budget approval: the run stops instead.
      if (
        isResume &&
        (enforcer !== null || deps.credentialHealth !== undefined) &&
        (await budgetDenied(db, runId))
      ) {
        try {
          await settleCancelled(runId, "waiting")
        } catch (error) {
          log(`The run ${runId} did not stop: ${describeError(error)}`)
        }
        return null
      }
      // Before the budget, so a paused pool sends no budget push. A resume
      // of a paused pool waits too, as an approve of the owner can come
      // first.
      if (await holdForCredential(runId)) return "held"
      if (!isResume && enforcer !== null) {
        try {
          const queued = await getRun(db, runId)
          const agent =
            queued === null ? undefined : registry.getAgent(queued.agentId)
          if (queued !== null && queued.state === "queued" && agent) {
            const check = await enforcer.checkStart(queued, agent)
            if (check.kind === "hold") {
              // A run that the budget holds blocks no run that waits for
              // memory.
              admission.release(runId)
              if (check.notice !== null) notifyBudget(queued, check.notice)
              scheduleRecheck(check.recheckAt)
              return "held"
            }
          }
        } catch (error) {
          // A database error must not lose the run: it stays `queued`, with
          // no stream, and nothing would pick it up before a restart. Hold
          // it and check it again.
          log(
            `The budget of the run ${runId} could not be read: ${describeError(error)}`,
          )
          admission.release(runId)
          scheduleRecheck(
            new Date(clock().getTime() + (deps.budget?.retryMs ?? 5000)),
          )
          return "held"
        }
      }
      // Before the room, so a run that waits for its key takes no memory. A
      // resume has its key already.
      if (!isResume && (await isGroupKeyTaken(db, runId))) {
        return holdForGroup(runId)
      }
      const room = await roomFor(runId, isResume ? "waiting" : "queued")
      if (room === "held") return "held"
      let run: RunRecord
      try {
        // Both lock the row and throw when the run is gone.
        if (isResume) {
          const claimed = await claimResume(db, runId)
          // A cancel came first, or the resume is not due.
          if (claimed === null) return null
          run = claimed
        } else {
          run = await moveRun(db, runId, "running")
        }
      } catch (error) {
        // Another worker started a run of this key after the check above.
        if (isGroupKeyConflict(error)) return holdForGroup(runId)
        // Someone moved the run first, for example a cancel of a queued run.
        log(`The run ${runId} did not start: ${describeError(error)}`)
        return null
      }
      notifyState(run)
      // A run can only end from running, so a run that can never fit fails
      // after its claim.
      if (room !== "go") {
        await fail(run, room.fail, null, { kind: "start", facts: room.facts })
        return null
      }
      if (await failBroken(run)) return null
      const entry = registry.getAgent(run.agentId)
      if (entry === undefined) {
        await fail(
          run,
          `The agent "${run.agentId}" is not in the registry, so the run cannot start.`,
          null,
        )
        return null
      }
      const usageBase = await usageBaseOf(run)
      if (!isResume && run.sessionId === null) {
        return { run, entry, resume: null, usageBase }
      }
      const resume = isResume ? await resumeOf(run) : forkOf(run)
      if (typeof resume === "string") {
        // A continued ticket attempt says which attempt to retry fresh
        // (retry from a workspace spec 3.3), and keeps the reason as detail.
        if (!isResume && isContinue(run)) {
          await fail(run, continueResumeFailedMessage(run), null, {
            kind: "start",
            detail: resume,
          })
        } else {
          await fail(run, `The run could not resume: ${resume}`, null)
        }
        return null
      }
      return { run, entry, resume, usageBase }
    } catch (error) {
      log(`The run ${runId} could not be claimed: ${describeError(error)}`)
      return null
    }
  }

  // A follow-up and a retry inherit their model (model pick spec 6), so only
  // a first run of a chat calls the router. A failed store keeps the run on
  // the default of its agent, as a failed router does.
  async function firstStreamPick(
    run: RunRecord,
    entry: Agent,
  ): Promise<RunRecord> {
    const pickModel = deps.pickModel
    if (
      pickModel === undefined ||
      entry.modelPick === undefined ||
      run.model !== null ||
      run.continues !== null ||
      run.retryOf !== null
    ) {
      return run
    }
    try {
      const pick = await pickModel(
        entry,
        {
          text: taskText(entry, run),
          ...(run.repository === null &&
          entry.workspace?.repository === undefined
            ? {}
            : { repository: run.repository ?? entry.workspace?.repository }),
          trigger: run.trigger.kind,
        },
        "first_stream",
      )
      return await storeRunPick(db, run.id, {
        model: pick.model,
        effort: pick.effort,
        modelPickId: pick.id,
      })
    } catch (error) {
      log(`The model pick of the run ${run.id} failed: ${describeError(error)}`)
      return run
    }
  }

  // Never throws: a failure of a run is a failed run.
  async function execute({
    run: claimedRun,
    entry,
    resume: claimed,
    usageBase,
    recovered = false,
  }: Claimed): Promise<void> {
    let run = claimedRun
    const runId = run.id
    let budget: BudgetStream | null = null
    // True after a stream of the sandbox opened. A failure that skips finish()
    // still closes the model proxy, so the run row holds its cost.
    let proxiedStream = false
    // The start of the `running` time of this stream, and the timer of the
    // time limit (M4 6.9). A clock that a test sets must not move them.
    let began: number | null = null
    let timeLimit: ReturnType<typeof setTimeout> | null = null
    let disk: DiskWatch | null = null
    // A limit also stops the settle and the reruns of a resume.
    const limitStop = new AbortController()
    // A limit stops the run one time: its commands first, then its stream.
    // The end of this execute waits for that work, so a late interrupt
    // cannot reach the next stream of the run.
    let breachWork: Promise<void> | null = null
    let streamState: StreamState | null = null
    const breach = (message: string, facts: CauseFacts) => {
      if (breached.has(runId)) return
      breached.set(runId, message)
      breachedFacts.set(runId, facts)
      limitStop.abort()
      breachWork = (async () => {
        await workspaces.kill(runId)
        await handles
          .get(runId)
          ?.interrupt()
          .catch(() => undefined)
      })()
    }
    try {
      let resume = claimed
      // The stop for a deploy came during the claim. The run stays in
      // `running`, and the next start recovers it. This comes before the
      // reruns: a write handler must not start when the process is about
      // to exit, as the exit could cut it off.
      if (suspending) return
      began = performance.now()
      await markRunningSince(db, runId)
      const limitMs = entry.limits.maxMinutes * 60_000
      const usedMs = await getRunningMs(db, runId)
      if (usedMs >= limitMs) {
        await fail(run, timeLimitMessage(entry.limits.maxMinutes), null, {
          kind: "platform",
          facts: runLimitFacts(
            "run_time",
            entry.limits.maxMinutes,
            usedMs / 60_000,
          ),
        })
        return
      }
      // The first-stream rule (model pick spec 6): a run with no model of
      // an agent with a model pick gets one from the router before its first
      // stream. A resume reads the stored pick and does not call it again.
      run = await firstStreamPick(run, entry)
      // A run that picked a model keeps it while it is queued or waits, and
      // the agent can drop it in that time. Before the workspace opens, so
      // the run fails with the model message and starts no proxy.
      let model: string
      try {
        model = assertRunModel(entry, run.model)
      } catch (error) {
        if (!(error instanceof RunModelError)) throw error
        await fail(run, error.message, null)
        return
      }
      // Before the calls settle: the reconcile and the rerun of a call of a
      // workspace tool need the sandbox.
      let sandbox: ToolSandbox | undefined
      let container: RunContainer | undefined
      let kept: string | null = null
      let fresh = false
      const cancel = new AbortController()
      if (stopRequested.has(runId)) cancel.abort()
      opening.set(runId, cancel)
      try {
        // A retry from the failed step starts on a copy of the failed
        // workspace (M4 6.5), and a follow-up on a copy of the workspace of
        // the run that it continues (interactive session 5.2).
        const copyFrom = copySourceOf(run)
        const reserved = runProfiles.get(runId)
        const opened = await workspaces.open({ ...run, model }, entry, {
          ...(copyFrom === null ? {} : { copyFrom }),
          ...(reserved === undefined ? {} : { profile: reserved }),
          signal: AbortSignal.any([cancel.signal, suspended.signal]),
        })
        if (opened !== undefined) runProfiles.set(runId, opened.profile)
        // The copy and its pins are done, so a retry from the step lets the
        // workspace of the failed run go at its own keep time.
        if (copyFrom !== null && isStepRetry(run)) {
          await leases.settle(run.id)
        }
        sandbox = opened?.sandbox
        if (sandbox !== undefined) {
          sandbox.chat = chatOf(run)
          const check =
            opened === undefined || deps.sandbox === undefined
              ? undefined
              : runCheckOf(
                  {
                    db,
                    sandbox: deps.sandbox,
                    streamLine,
                    end: (message) => breach(message, { layer: "tool" }),
                  },
                  runId,
                  opened.profile,
                )
          if (check !== undefined) sandbox.check = check
        }
        container = opened?.container
        fresh = opened?.fresh ?? false
        // The session files are in the volume, and its row keeps the id of
        // the last system:init (M4 6.5). A fork names its source session.
        kept = opened?.sessionId ?? null
        if (resume !== null && resume.forkSession !== true && kept) {
          resume = { ...resume, sessionId: kept }
        }
      } catch (error) {
        // A cancel stopped the open, so no stream ends the run. A cancel
        // wins over a stop for a deploy.
        if (cancel.signal.aborted) {
          await settleCancelled(runId, "running")
          return
        }
        // The stop for a deploy cut the open off. The run stays in
        // `running`, and the next start recovers it.
        if (suspending) return
        await fail(
          run,
          `The workspace could not start: ${describeError(error)}`,
          null,
          {
            kind: "start",
            facts: { layer: "sandbox" },
            // The end of a failed build of the profile image (run profile
            // spec 3.6).
            ...(error instanceof ProfileImageError && error.output !== ""
              ? { detail: error.output }
              : {}),
          },
        )
        return
      } finally {
        opening.delete(runId)
      }
      if (sandbox !== undefined) sandboxed.add(runId)
      // The session files of a `claude` in the sandbox are in the volume,
      // and its row names them. A new volume has none, and a session that
      // `claude` made on the host is not there, so that session cannot go on.
      if (container !== undefined && resume !== null && kept === null) {
        // A paused continue resumes its own session, so only its fork says
        // which attempt to retry fresh.
        const forked = resume.forkSession === true && isContinue(run)
        await fail(
          run,
          forked ? continueResumeFailedMessage(run) : sandboxSessionLostMessage,
          null,
          {
            kind: "start",
            ...(forked ? { detail: sandboxSessionLostMessage } : {}),
          },
        )
        return
      }
      // The skills of the agent project go into the skill folder of the run
      // before `claude` starts (decision 0004). Only a `claude` in the
      // sandbox loads them: a service with no model proxy runs `claude` on
      // the host, so the run fails rather than go on without its skills.
      const names = entry.workspace?.skills ?? []
      if (names.length > 0) {
        try {
          if (deps.sandbox === undefined) {
            throw new Error("the service has no sandbox")
          }
          if (container === undefined) {
            throw new Error(
              "`claude` runs on the host, as the service has no model proxy",
            )
          }
          const skills = registry.agentSkills?.(entry.id) ?? []
          if (skills.length !== names.length) {
            throw new Error("the registry did not load them")
          }
          const plugin = await placeAgentSkills(deps.sandbox, runId, skills)
          if (plugin !== undefined) container = { ...container, plugin }
        } catch (error) {
          if (suspending) return
          await fail(
            run,
            `The skills of the agent (${names.join(", ")}) could not be placed in the sandbox: ${describeError(error)}`,
            null,
            { kind: "start", facts: { layer: "sandbox" } },
          )
          return
        }
      }
      // The timer starts before the settle and the reruns of a resume, so a
      // command that the recovery waits for cannot pass the limit.
      timeLimit = setTimeout(
        () =>
          breach(
            timeLimitMessage(entry.limits.maxMinutes),
            runLimitFacts(
              "run_time",
              entry.limits.maxMinutes,
              entry.limits.maxMinutes,
            ),
          ),
        Math.max(0, limitMs - usedMs - (performance.now() - began)),
      )
      timeLimit.unref?.()
      const diskGb = runProfiles.get(runId)?.limits.diskGb
      if (diskGb !== undefined && deps.sandbox !== undefined) {
        disk = watchDisk({
          sandbox: deps.sandbox,
          runId,
          limitBytes: diskGb * GIB,
          intervalMs: limits.diskCheckMs ?? DISK_CHECK_MS,
          log,
          onMeasure: (bytes) => {
            recordWorkspaceDisk(db, runId, bytes).catch((error: unknown) => {
              log(
                `The disk measure of the run ${runId} was not saved: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              )
            })
          },
          onOver: () =>
            breach(
              diskLimitMessage(diskGb),
              runLimitFacts("sandbox_disk", diskGb, null),
            ),
        })
      }
      // What the code of a tool gets for a reconcile, a rerun or an approval
      // view of this run.
      const reminders = createRunReminders(db, {
        agent: entry,
        runId,
        pushOn: deps.pushOn ?? false,
      })
      const findings = createRunFindings(db, {
        runId,
        agentId: entry.id,
        agents: () => registry.agents(),
      })
      const interactive = await isInteractive(run, (id) => getRun(db, id))
      const scope = {
        runNumber: run.number,
        ticketRun: run.trigger.kind === "ticket",
        interactive,
        reminders,
        findings,
        ...(sandbox === undefined ? {} : { sandbox }),
        // A passed time limit also stops a settle or a view.
        signal: AbortSignal.any([suspended.signal, limitStop.signal]),
      }
      // A resume of this run, not a fork: the calls that a crash
      // interrupted settle, get their reruns, and the model gets their
      // results.
      if (resume !== null && resume.forkSession !== true) {
        const settled = await settleInterruptedCalls(db, entry, runId, scope)
        if (settled.next === "stopped") {
          // A limit stopped the settle: the run fails with it.
          const limit = breached.get(runId)
          if (limit !== undefined) await fail(run, limit, null)
          // Else a stop for a deploy: the calls that no check settled stay
          // open for the next start.
          return
        }
        if (settled.next === "waiting") {
          for (const event of settled.events) notifyEvent(settled.run, event)
          notifyState(settled.run)
          await workspaces.pause(runId, entry)
          return
        }
        const reran = await runReruns(
          db,
          entry,
          { id: runId, number: run.number },
          () => suspending || breached.has(runId),
          scope,
        )
        if (reran.failure !== null) {
          // A limit that killed the command of the rerun is the real reason.
          await fail(
            run,
            breached.get(runId) ??
              `The rerun of an interrupted call failed: ${reran.failure}`,
            null,
          )
          return
        }
        const notes = await interruptedCallNotes(
          db,
          entry,
          runId,
          resume.mapperState.waitingTools.map((tool) => tool.toolUseId),
        )
        if (notes.failure !== null) {
          // The call failed in a tool that returns no errors, and the process
          // died before the run could stop for it.
          await fail(run, `An interrupted call failed: ${notes.failure}`, null)
          return
        }
        // The model learns how the stop left the workspace (M4 6.5). A new
        // volume at a resume means the old one was gone.
        const line =
          sandbox === undefined
            ? ""
            : fresh
              ? lostWorkspaceLine
              : recovered
                ? container === undefined
                  ? workspaceLine
                  : sandboxRecoveryPrompt
                : ""
        const prompt = [notes.text, resume.prompt ?? "", line]
          .filter((part) => part !== "")
          .join("\n\n")
        if (prompt !== (resume.prompt ?? "")) resume = { ...resume, prompt }
      }
      // The stop came while the reruns or the notes ran.
      if (suspending) return
      // A limit passed before the stream: the run has no handle to stop.
      const early = breached.get(runId)
      if (early !== undefined) {
        await fail(run, early, null)
        return
      }
      // The state check of a continue (retry from a workspace spec 3.3),
      // before the first model call: a memory kill can leave a stale git
      // lock. A check that fails goes to the log, and the run goes on: the
      // first message tells the model to check `git status` itself.
      if (
        sandbox !== undefined &&
        resume?.forkSession === true &&
        isContinue(run)
      ) {
        const checked = await stateCheckOf(
          sandbox,
          resume.sessionId,
          scope.signal,
        ).catch((error: unknown) => {
          // A pause or a limit aborts the check, and a stop kills its
          // command: neither is a failure of the check.
          if (!scope.signal.aborted && !stopRequested.has(runId)) {
            log(
              `The state check of the run ${runId} failed: ${describeError(error)}`,
            )
          }
          return null
        })
        if (checked !== null) {
          log(
            `The state check of the run ${runId}: ${describeStateCheck(checked)}`,
          )
        }
        if (suspending) return
        // A limit that passed while the check ran.
        const late = breached.get(runId)
        if (late !== undefined) {
          await fail(run, late, null)
          return
        }
      }
      // The slash rule (interactive session spec 5.4). The list of the run
      // is known after the open. A first message that `claude` must not run
      // as a command is stored as text before the first query.
      const skillNames = await skillLists.open(runId, entry)
      // A list that could not be read still holds the skills of the agent,
      // which do not come from the mirror.
      const ruleNames = skillNames ?? skillLists.ofAgentOnly(entry.id)
      const now = clock()
      let firstInput = run.input
      if (resume === null && typeof firstInput === "string") {
        const escaped = escapedInput(
          entry,
          { now, input: firstInput, runNumber: run.number },
          ruleNames,
        )
        if (escaped !== firstInput) {
          // A list that could not be read escapes every `/`. The stored
          // input stays as the owner wrote it, so a retry checks it again.
          if (skillNames !== null) await setRunInput(db, runId, escaped)
          firstInput = escaped
        }
      }
      // The first message of a follow-up is the text of the owner, at the
      // start of the prompt of its fork. A note of a recovery before it
      // keeps the text from the start, so no `/` there can call a command.
      const followUp = resume?.prompt ?? ""
      if (
        resume?.forkSession === true &&
        isFollowUpKind(run) &&
        typeof run.input === "string" &&
        followUp.startsWith(run.input)
      ) {
        const escaped = slashRule(run.input, ruleNames)
        if (escaped !== run.input) {
          if (skillNames !== null) await setRunInput(db, runId, escaped)
          resume = {
            ...resume,
            prompt: escaped + followUp.slice(run.input.length),
          }
        }
      }
      if (suspending) return
      const views = new Map<string, ApprovalView>()
      const approvedCalls = new Map<string, ApprovedCall>()
      const decide = approvalDecider(
        db,
        entry,
        run.id,
        scope,
        views,
        approvedCalls,
      )
      const proxy = container === undefined ? undefined : deps.modelProxy
      const proxied = proxy !== undefined
      proxiedStream = proxied
      streamStarts.set(runId, new Date())
      // The memory counts before claude starts. The read runs beside the
      // start of claude, which takes seconds before its first command.
      if (sandboxed.has(runId)) memoryBaselines.set(runId, readMemory(runId))
      budget =
        enforcer?.openStream(run, entry, decide, { costFromProxy: proxied }) ??
        null
      const stream: StreamState = {
        stepOfTool: new Map(),
        lastStep: null,
        subagentSteps: new Set(),
        lastText: null,
        forkOf: resume?.forkSession === true ? resume.sessionId : null,
        budget,
        views,
        proxied,
        bashCommands: new Map(),
        oomKills: null,
      }
      streamState = stream
      // After the events that the service wrote since the saved state, as
      // the `sandbox` event of the open.
      const firstSeq = await nextEventSeq(db, runId)
      let handle: RunHandle
      try {
        // Images as blocks, and files in the sandbox (spec 5.5).
        const attached = await deps.attachments?.forStream(
          run,
          resume === null
            ? "start"
            : resume.forkSession !== true
              ? "resume"
              : isFollowUpKind(run)
                ? "follow-up"
                : "fork",
        )
        const input = {
          agent: entry,
          run: {
            id: run.id,
            number: run.number,
            model,
            effort: run.effort,
            handoffFrom: await handoffSourceOf(db, run),
            reminderNote:
              resume === null
                ? await reminderNoteOf(db, run, deps.publicOrigin)
                : null,
          },
          context: { now, input: firstInput, runNumber: run.number },
          decide: budget?.decide ?? decide,
          onBlocked: (attempt: BlockedAttempt) => recordBlocks(run, [attempt]),
          approvals: callApprovals(db, entry, run.id, approvedCalls),
          ledger,
          store: createAgentStore(db, entry.id),
          reminders,
          findings,
          interactive,
          firstSeq,
          ...(sandbox === undefined ? {} : { sandbox }),
          ...(container === undefined ? {} : { container }),
          ...(attached === undefined ? {} : { attachments: attached }),
        }
        handle =
          resume === null
            ? runner.start(input)
            : runner.resume({
                ...input,
                ...resume,
                // The saved state was read before the open wrote its events.
                mapperState: {
                  ...resume.mapperState,
                  nextSeq: Math.max(resume.mapperState.nextSeq, firstSeq),
                },
              })
      } catch (error) {
        if (proxiedStream) await closeModelProxy(run.id)
        await fail(
          run,
          `The run could not ${resume === null ? "start" : "resume"}: ${describeError(error)}`,
          null,
        )
        return
      }
      handles.set(runId, handle)
      starting.get(runId)?.()
      // A limit that passed while the runner made the handle did not stop it.
      if (stopRequested.has(runId) || breached.has(runId)) {
        await handle.interrupt().catch(() => undefined)
      } else if (suspending) {
        await handle.interrupt({ now: true }).catch(() => undefined)
      }
      const streamError = await consume(run, handle, stream)
      let outcome: RunOutcome
      try {
        outcome = await handle.outcome
      } catch (error) {
        if (proxiedStream) await closeModelProxy(run.id)
        else {
          // As for a stream with no result: the queries that settled before
          // the runner failed were paid for (finish does the same).
          const settled = budget?.settledUsd() ?? 0
          if (settled > 0) await addRunCost(db, run.id, settled)
        }
        await fail(
          run,
          `The runner failed: ${describeError(error)}`,
          stream.lastStep,
        )
        return
      }
      await finish(run, entry, outcome, stream, streamError, usageBase)
    } catch (error) {
      log(`The run ${runId} hit an error: ${describeError(error)}`)
      try {
        if (proxiedStream) await closeModelProxy(runId)
        await fail(run, `The run failed: ${describeError(error)}`, null)
      } catch (secondError) {
        // The database is out. The run stays as it is, and recovery (T31) finds it.
        log(
          `The run ${runId} could not be marked failed: ${describeError(secondError)}`,
        )
      }
    } finally {
      budget?.close()
      // The removal at the checkpoint ends before the run lets go of its
      // slot, so a close of the service waits for it.
      await streamState?.checkpoint
      // No new limit can pass after this. The work of one that passed ends
      // before its handle and its message go.
      if (timeLimit !== null) clearTimeout(timeLimit)
      disk?.stop()
      await breachWork
      handles.delete(runId)
      breached.delete(runId)
      breachedFacts.delete(runId)
      streamStarts.delete(runId)
      memoryBaselines.delete(runId)
      memoryCandidates.delete(runId)
      sandboxed.delete(runId)
      skillLists.close(runId)
      if (began !== null) {
        const ms = performance.now() - began
        await addRunningMs(db, runId, ms).catch((error: unknown) => {
          log(
            `The running time of the run ${runId} was not stored: ${describeError(error)}`,
          )
        })
      }
    }
  }

  function resumeRun(runId: string): void {
    if (closed) return
    // A resume in the queue, or one that is held, covers this one.
    if (queue.includes(runId) || parked.includes(runId)) return
    if (active.has(runId)) {
      resumeAfter.add(runId)
      return
    }
    resuming.add(runId)
    queue.push(runId)
    pump()
  }

  function safeTitle(agent: Agent, input: unknown): string {
    try {
      const title = agent.title({ now: clock(), input })
      if (title.trim() !== "") return title
    } catch (error) {
      log(`The title of the agent ${agent.id} failed: ${describeError(error)}`)
    }
    return agent.id
  }

  // The checks and the queue of submit and submitWith. `create` stores the
  // run, or stores none and returns null. `queued` runs before the start.
  async function submitThrough(
    input: Pick<
      SubmitInput,
      | "agentId"
      | "input"
      | "groupKey"
      | "model"
      | "effort"
      | "modelPickId"
      | "maxUsd"
      | "repository"
      | "handoffFrom"
    >,
    create: (run: NewSubmittedRun) => Promise<RunRecord | null>,
    queued?: (run: RunRecord) => void,
  ): Promise<RunRecord | null> {
    if (closed) throw new RunRejectedError("closed", input.agentId)
    const entry = registry.get(input.agentId)
    if (entry === undefined) {
      throw new RunRejectedError("unknown_agent", input.agentId)
    }
    if (entry.kind !== "agent") {
      throw new RunRejectedError("placeholder", input.agentId)
    }
    const missing = registry.missingEnv?.(entry.id) ?? []
    if (missing.length > 0) {
      throw new RunRejectedError("missing_env", entry.id, missing)
    }
    const repository = repositoryOfStart(entry, input.repository)
    // Before the run row: a run on a repository that the App cannot reach
    // would only fail at its clone (M4 6.7).
    if (repository !== undefined && deps.github !== undefined) {
      let installed: boolean
      try {
        installed = await deps.github.installed(repository)
      } catch (error) {
        // A 5xx, a rate limit or a timeout says nothing about the App.
        log(
          `The App installation lookup of ${repository} failed: ${describeError(error)}`,
        )
        throw new RunRejectedError("unavailable", entry.id, [repository])
      }
      if (!installed) {
        throw new RunRejectedError("not_installed", entry.id, [repository])
      }
    }
    // The route checked it already. The agent may have changed since: the
    // RunModelError then goes to the route.
    const model = pickRunModel(entry, input.model)
    const title = safeTitle(entry, input.input ?? null)
    return serial(async () => {
      // close() may have run while this call waited its turn.
      if (closed) throw new RunRejectedError("closed", input.agentId)
      const run = await create({
        agentId: entry.id,
        input: input.input,
        groupKey: input.groupKey,
        title,
        pool: entry.pool,
        ...(model === null ? {} : { model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        ...(model === null || input.modelPickId === undefined
          ? {}
          : { modelPickId: input.modelPickId }),
        ...(input.maxUsd === undefined ? {} : { maxUsd: input.maxUsd }),
        ...(repository === undefined ? {} : { repository }),
        ...(input.handoffFrom === undefined
          ? {}
          : { handoffFrom: input.handoffFrom }),
      })
      if (run === null) return null
      queue.push(run.id)
      notifyState(run)
      queued?.(run)
      pump()
      return run
    })
  }

  return {
    steer(runId, text, prepare) {
      const result = (steerTails.get(runId) ?? Promise.resolve()).then(
        async () => {
          // A run that the pump took, whose runner has no handle yet.
          if (!handles.has(runId)) await startGate.get(runId)
          if (!handles.has(runId)) return null
          const message = await prepare?.()
          // Only a text that starts with `/` needs the list.
          const names = text.startsWith("/")
            ? await skillLists.names(runId)
            : new Set<string>()
          const handle = handles.get(runId)
          return handle === undefined
            ? null
            : handle.steer(slashRule(text, names), message)
        },
      )
      const tail = result.catch(() => undefined)
      steerTails.set(runId, tail)
      void tail.then(() => {
        if (steerTails.get(runId) === tail) steerTails.delete(runId)
      })
      return result
    },
    serviceLine(runId, line) {
      handles.get(runId)?.serviceLine?.(line)
    },
    async removeSteer(runId, steerId) {
      const handle = handles.get(runId)
      return handle === undefined ? null : handle.removeSteer(steerId)
    },
    async sendNow(runId, steerId, held) {
      const handle = handles.get(runId)
      if (handle === undefined) return null
      // A runner with no turns of its own takes no Send now.
      return handle.sendNow === undefined
        ? "not_live"
        : handle.sendNow(steerId, held)
    },
    async addNote(runId, text, message) {
      const [note] = await appendServiceEvents(
        db,
        runId,
        [{ type: "note", id: message?.id ?? randomUUID(), text, ...message }],
        { inState: "waiting" },
      )
      if (note?.type !== "note") throw new Error("The note was not written.")
      const run = await getRun(db, runId)
      if (run !== null) notifyEvent(run, note)
      return note
    },
    async submit(input, lock) {
      const run = await submitThrough(
        input,
        (prepared) => {
          const newRun: NewRun = {
            ...prepared,
            trigger: input.trigger,
            retryOf: input.retryOf,
            fork: input.fork,
            ticket: input.ticket,
            issue: input.issue,
            continues: input.continues,
            chain: input.chain,
            ...(input.subject === undefined ? {} : { subject: input.subject }),
          }
          if (lock === undefined) return createRun(db, newRun)
          // The locks of the check come before the lock of the run counter.
          return inTransaction(db, async (client) => {
            await lock.before(client)
            const created = await createRunIn(client, newRun)
            await lock.after?.(client, created)
            return created
          })
        },
        // The copied steps of a fork are in the log before the run starts.
        (created) => {
          for (const event of input.fork?.events ?? []) {
            notifyEvent(created, event)
          }
        },
      )
      if (run === null) throw new Error("The create of the run stored none.")
      return run
    },

    submitWith: (input, create) =>
      submitThrough(input, create, (created) => {
        for (const event of input.fork?.events ?? []) {
          notifyEvent(created, event)
        }
      }),

    async recover() {
      return serial(async () => {
        const known = new Set([...queue, ...parked, ...active.keys()])
        // The runs that were live go first: they started before the rest.
        const recovered = (await listRunsInState(db, "running"))
          .filter((run) => !known.has(run.id))
          .map((run) => run.id)
        for (const id of recovered) {
          recovering.add(id)
          queue.push(id)
        }
        const queued = (await listRunsInState(db, "queued")).filter(
          (run) => !known.has(run.id),
        )
        for (const run of queued) queue.push(run.id)
        const resumed = (await listResumableRuns(db)).filter(
          (id) => !known.has(id),
        )
        for (const id of resumed) {
          resuming.add(id)
          queue.push(id)
        }
        // The runs that a rejection by the plan paused get their timers.
        await enforcer?.recover()
        pump()
        return {
          recovered,
          requeued: queued.map((run) => run.id),
          resumed,
        }
      })
    },

    resume: resumeRun,

    announce(run, events) {
      for (const event of events) notifyEvent(run, event)
    },

    subscribe(runId, listener) {
      let set = runListeners.get(runId)
      if (set === undefined) {
        set = new Set()
        runListeners.set(runId, set)
      }
      set.add(listener)
      return () => {
        const current = runListeners.get(runId)
        current?.delete(listener)
        if (current?.size === 0) runListeners.delete(runId)
      }
    },

    subscribeAll(listener) {
      allListeners.add(listener)
      return () => {
        allListeners.delete(listener)
      }
    },

    workspaceChanged,

    async interrupt(runId) {
      const done = active.get(runId)
      if (done === undefined) return false
      stopRequested.add(runId)
      opening.get(runId)?.abort()
      // A handler that waits for a command returns only when the command
      // ends, so the kill comes first (D15). The stop for a deploy does not
      // come here: its commands must live on.
      if (sandboxed.has(runId)) await workspaces.kill(runId)
      await handles
        .get(runId)
        ?.interrupt()
        .catch(() => undefined)
      await done
      // A claim that held the run started no process: the run leaves the
      // held runs, and the caller ends it.
      if (claimHeld.get(done)?.() === true) {
        drop(runId)
        return false
      }
      // A resume that was asked for during the stream put the run back in
      // the queue. The stream ended at this interrupt, so that resume has
      // nothing to go on with.
      drop(runId)
      return true
    },

    dequeue: drop,

    holdReason: (runId) => {
      const pause = credentialHoldOf(runId)
      if (pause !== null) return credentialHoldSentence(pause.pool)
      return (
        admission.reason(runId) ?? budgetHoldSentence(enforcer?.hold(runId))
      )
    },

    hold: (runId) => {
      const pause = credentialHoldOf(runId)
      if (pause !== null) return credentialHoldCause(pause)
      return admission.hold(runId) ?? enforcer?.hold(runId) ?? null
    },

    async overrideBudget(runId, by) {
      const run = await getRun(db, runId)
      if (run === null) return { kind: "not_found" }
      const reason =
        run.state === "queued" ? enforcer?.heldReason(runId) : undefined
      if (reason === undefined) return { kind: "not_held" }
      await insertBudgetOverride(db, { runId, reason, by })
      // The run list and the page read the hold again. A queued run has no
      // event log yet (its first stream takes seq 1), so this is a state
      // notice, and the override row is the record.
      notifyState(run)
      wake()
      return { kind: "overridden", run }
    },

    liveSandboxes: () => admission.reserved(),

    settleCancelled,

    slots: () => ({ live: active.size, queued: queue.length + parked.length }),

    liveSpend: enforcer?.liveSpend ?? noLiveSpend,

    // A held run waits for its budget or for room, not for a slot, so idle()
    // does not wait for it.
    async idle() {
      await tail
      if (active.size === 0 && queue.length === 0) return
      await new Promise<void>((resolve) => idleWaiters.push(resolve))
    },

    async close() {
      closed = true
      stopTimers()
      await tail
      await Promise.allSettled(active.values())
    },

    async suspend() {
      closed = true
      suspending = true
      suspended.abort()
      stopTimers()
      await tail
      const held = [...active.keys()]
      // A run whose claim is still going has no handle yet. execute() sees
      // the flag and does not start its stream.
      await Promise.allSettled(
        [...handles.values()].map((handle) => handle.interrupt({ now: true })),
      )
      await Promise.allSettled(active.values())
      return held
    },
  }
}

/**
 * The run whose suggestion the owner started this run from, for the prompt
 * (M4 6.16). Null when no handoff started it, or when that run is gone.
 */
async function handoffSourceOf(
  db: Db,
  run: Pick<RunRecord, "handoffFrom">,
): Promise<HandoffSource | null> {
  if (run.handoffFrom === null) return null
  const source = await getRun(db, run.handoffFrom)
  return source === null
    ? null
    : { agentId: source.agentId, number: source.number }
}

/**
 * The repository of a new run of the agent (M4 6.15), or undefined for an
 * agent with no workspace. A fixed repository wins: a retry or a follow-up
 * names the repository of its chat, and the chat check refuses a chat on
 * another one with a better message. An agent with no fixed repository
 * needs one.
 */
function repositoryOfStart(
  agent: Agent,
  requested: string | undefined,
): string | undefined {
  const { workspace } = agent
  if (workspace === undefined) return undefined
  if (workspace.repository !== undefined) return workspace.repository
  if (requested === undefined || !repositoryPattern.test(requested)) {
    throw new RunRejectedError("no_repository", agent.id)
  }
  return requested
}

/** The first message of a follow-up: the text of the owner, as stored. */
function followUpText(input: Json | null): string {
  return typeof input === "string" ? input : ""
}

// A read of the memory of a sandbox, and the count of the events of the
// stream that had come when it ended (null while it runs).
type MemoryRead = {
  memory: SandboxMemory | undefined
  endArrival: number | null
}

// The runner buffers its events, and consume stores each one before it
// takes the next, so consume can lag behind claude. This takes each event
// as it comes and numbers it, so the number is the order of arrival, not
// the order of handling.
function numberArrivals<T>(source: AsyncIterable<T>): {
  count: () => number
  events: AsyncIterable<{ event: T; arrival: number } | { error: unknown }>
} {
  const out = createEventChannel<
    { event: T; arrival: number } | { error: unknown }
  >()
  let count = 0
  void (async () => {
    try {
      for await (const event of source) {
        count += 1
        out.push({ event, arrival: count })
      }
    } catch (error) {
      out.push({ error })
    } finally {
      out.close()
    }
  })()
  return { count: () => count, events: out.iterable }
}
