// Plain types only. The web app imports this file with `import type`, so
// nothing here may pull in server code.

import type {
  ACCESS_REFUSAL,
  ApiOutputFormat,
  ApprovalPullRequest,
  ApprovalState,
  ChangeSummary,
  FileChange,
  RunState,
} from "@jrnxf/tiller/chat/protocol"

import type { AutomationErrorCode } from "../automations/limits"
import type { DiagramModel } from "../diagram/types"
import type { Effort } from "../effort"

// The effort of a run (interactive session spec 5.6). None: `claude` picks
// its default, "medium" in 2.1.332.
export type { Effort }

// The one shape of every error body (spec 5.14).
export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  // A delete of the copy of a runner that is not removed (hub copy spec
  // 5.9). A 409.
  | "runner_not_removed"
  | "method_not_allowed"
  | "payload_too_large"
  | "unsupported_media_type"
  | "unavailable"
  | "internal"
  // An upload with no Content-Length (interactive session spec 4.3).
  | "length_required"
  // An image over 8000 px on a side (spec 8).
  | "unprocessable_entity"
  // Over 10 model picks a minute for one agent (model pick spec 10).
  | "too_many_requests"
  // The pending uploads or the free disk of the service (spec 4.3).
  | "insufficient_storage"
  // A send names an attachment that is gone or that another send took.
  | "attachment_taken"
  // A send would pass a limit of a message or of a chat (spec 8).
  | "attachment_limit"
  // The conflicts of Send now (interactive session spec 6.1).
  | "not_live"
  | "read"
  | "removed"
  | "dropped"
  | "in_flight"
  | "files_gone"
  // The refusals of a follow-up, and of a retry of a run of a chat
  // (interactive session 5.2). Each is a 409.
  | "not_ended"
  | "ticket_run"
  | "workspace_gone"
  | "not_newest"
  | "repository_changed"
  | "no_session"
  | "too_large"
  // A continue of a ticket attempt whose run did not fail (retry from a
  // workspace spec 4.1). A 409.
  | "not_failed"
  // The refusals of a run profile approval (run profile spec 3.2). Each is
  // a 409: the default branch holds other content than the page showed, or
  // content that fails a check.
  | "profile_changed"
  | "profile_refused"
  // The refusals of a put of a runner file (hub copy spec 5.10): bytes of
  // another hash (400), and a file that no entry of the runner names (409).
  | "hash_mismatch"
  | "file_unnamed"
  // A file of the hub whose body did not come in its time (hub copy spec
  // 5.10), a 408.
  | "timeout"
  // The refusals of sign-in (sign-in spec 5.12): signin_required,
  // credential_kind and the pairing codes.
  | (typeof ACCESS_REFUSAL)[keyof typeof ACCESS_REFUSAL]
  // The refusals of a save of an automation (automations spec 5.14). Each is
  // a 400.
  | AutomationErrorCode

export type ApiError = { error: { code: ApiErrorCode; message: string } }

export type ApiTrigger =
  | {
      kind: "schedule"
      cron: string
      timeZone: string
      catchUp: string
      catchUpMs: number
    }
  | {
      kind: "webhook"
      // The webhook that more than one agent reads, or null for the webhook
      // of this agent alone.
      source: string | null
      signatureHeader: string
      deliveryIdHeader: string
      // The body schema stays on the server. The UI only needs to know that
      // the webhook checks one.
      checksInput: boolean
      // The label and the repository of an issue label trigger (M4 6.13),
      // or null for another webhook.
      // `repository` null: the repository of each issue, of the owner.
      issueLabel: { label: string; repository: string | null } | null
    }
  | {
      kind: "manual"
      input: { label: string; required: boolean } | null
    }
  | {
      kind: "tickets"
      // Each one as "owner/name". Null: each repository of the GitHub App
      // (model pick spec 8).
      repositories: string[] | null
      // Where pr.open of a ticket run needs no card (ticket loop spec 5.5).
      openPullRequestsWithoutCard: string[]
    }
  | {
      // The agent takes wakes of reminders (reminders spec 4.2). The input
      // schema stays on the server.
      kind: "reminder"
      checksInput: boolean
    }
  | {
      // A finding that repeats starts a run (findings spec 5.6).
      kind: "finding"
      kinds: string[]
      atCount: number
      // Each one as "owner/name". Null: each repository, and none.
      repositories: string[] | null
    }

// How the UI shows the result and the live output of a tool: part of the
// chat protocol (chat/protocol/stream.ts).
export type { ApiOutputFormat }

export type ApiTool = {
  // The `server.tool` form, never the SDK form.
  name: string
  description: string
  effect: "read" | "write"
  output: ApiOutputFormat
}

export type ApiAtBudget = "ask" | "queue"

type ApiAgentBase = {
  kind: "agent"
  id: string
  description: string
  // The definition file, from the working folder of the service.
  file: string
  model: string
  // The models that a run may use, the default first (interactive session
  // spec 5.6). The start, follow-up and retry bodies name one of them.
  models: string[]
  // The same models, from the weakest to the strongest by input price (model
  // pick spec 7). The selects of a pick list them in this order.
  modelsByStrength: string[]
  // The efforts that a run may use.
  efforts: Effort[]
  // True when a router picks the model and the effort of each run (model
  // pick spec 4). The start form then asks for a pick.
  modelPick: boolean
  triggers: ApiTrigger[]
  tools: ApiTool[]
  // The rule of each tool by name, after the defaults of spec 5.7.
  policy: Record<string, "auto" | "ask">
  // `maxMinutes` is the time in the state `running` (M4 6.9).
  limits: { maxTurns: number; maxMinutes: number }
  // The sandbox of each run (M4 7, 8 E3). Null for an agent with none.
  workspace: ApiWorkspace | null
  // Set when a tool of the agent requires an env variable that is not set.
  // The agent is then broken, and no run of it starts.
  missingEnv?: string[]
  // What the Diagram tab draws: the boxes and their rows, from the
  // definition. platform/diagram lays them out.
  diagram: DiagramModel
}

export type { DiagramModel }

// What the sandbox of a run reaches (M4 6.15). `none`: nothing. `limited`:
// the package registries and GitHub downloads. `full`: any public host.
export type ApiNetworkLevel = "none" | "limited" | "full"

export type ApiWorkspace = {
  // "owner/name". Null: each run gets its repository at its start (M4 6.15).
  repository: string | null
  // The branch of a run, with `<run>` in place of the run number. An agent
  // with a tickets trigger also names the branch of a ticket run.
  branch: string
  // The rule of the call that opens the pull request of a run. Null for an
  // agent that opens none.
  pullRequest: "auto" | "ask" | null
  // The hosts that the agent file adds to the list of level `limited`.
  egress: string[]
  // The highest network level that a run of the agent gets (M4 6.15).
  maxNetwork: ApiNetworkLevel
  // The limits of the sandbox come from the run profile of the repository
  // of each run (run profile spec 3.4), not from the agent.
  limits: {
    // The spend cap of a run, in USD at API prices (`limits.maxUsd` of the
    // definition). A run that reaches it fails.
    maxUsd: number
  }
  // The days that an ended run keeps its workspace (`SANDBOX_KEEP_DAYS`).
  keepDays: number
}

export type ApiAgent = ApiAgentBase &
  (
    | { pool: "plan"; budget: { usdPerWeek: number; atBudget: ApiAtBudget } }
    | { pool: "api"; budget: { usdPerMonth: number; atBudget: ApiAtBudget } }
  )

export type ApiPlaceholder = {
  kind: "placeholder"
  id: string
  description: string
  file: string
  // Place in the build order, starting at 1.
  order: number
}

export type ApiAgentEntry = ApiAgent | ApiPlaceholder

export type AgentListResponse = {
  agents: ApiAgentEntry[]
  // The agents folder, relative to the working folder of the service when it
  // is inside it, such as "agents/", else from the home folder, such as
  // "~/.config/tiller/agents/". Null for any other folder.
  folder: string | null
}
export type AgentResponse = ApiAgentEntry
// GET /api/agents/:id/workspace-tools: the tools in the image of the
// workspace, from the label that the image build writes. A Podman read, so
// the agent list and the agent do not wait for it. Null when the image is
// not on the machine, has no label, or Podman does not answer.
export type WorkspaceToolsResponse = { tools: string[] | null }

// GET /api/agents/:id/skills: the skills at the head of the default branch
// in the mirror. GET /api/runs/:id/skills: at the base commit of the chat
// (interactive session spec 5.4). A skill that `claude` cannot run from a
// slash, or that has the name of a built-in command, is not in the list.
/**
 * A skill of the `/` menu. `repository`: a skill of `.claude/skills` in the
 * repository. `agent`: a skill of the agent project, named `shared:<name>`.
 */
export type ApiSkill = {
  name: string
  description: string
  source: "repository" | "agent"
}
/**
 * `repositorySkills` says why the list holds skills of the repository or
 * not: `listed` (read at `commit`), `at_start` (an agent with no fixed
 * repository, before its run), `no_repository` (an ended run with no
 * repository) or `no_mirror` (the service reads no
 * repository). The commit is null unless the skills are `listed`.
 */
export type SkillsResponse =
  | { commit: string; repositorySkills: "listed"; skills: ApiSkill[] }
  | {
      commit: null
      repositorySkills: "at_start" | "no_repository" | "no_mirror"
      skills: ApiSkill[]
    }

// A repository that the GitHub App reaches, for the picker (M4 6.15).
export type ApiRepository = {
  // "owner/name".
  name: string
  private: boolean
  description: string | null
  // The last push. ISO 8601. Null for an empty repository.
  pushedAt: string | null
  // The level that the owner set for the repository.
  network: ApiNetworkLevel
}
// Newest push first. No archived repository.
export type RepositoriesResponse = { repositories: ApiRepository[] }

// The mark of one repository in the sidebar (needs-you sidebar, issue 06):
// each repository that a thread names, and each one with a mark. The image
// is at /api/repositories/<owner>/<name>/mark?v=<version>.
export type ApiRepositoryMark = {
  repository: string
  // `upload` for an image of the owner, `repo` for a file of the repository.
  // Null when no lookup has run yet.
  source: "upload" | "repo" | null
  // The file of the repository that the lookup found, as `public/favicon.svg`.
  path: string | null
  // A hash of the bytes. Null when the repository has no image, so the app
  // draws two letters.
  version: string | null
}

export type ApiProfileImage =
  | { state: "none" }
  | { state: "building" }
  | { state: "ready"; createdAt: string }

// GET /api/repository-marks?images=1. Keys are lowercase repository names.
// A repository without an approved profile has no entry.
export type RepositoryImagesResponse = {
  images: Record<string, ApiProfileImage>
}

// GET /api/repository-marks. `profiled` names each repository with an
// approved run profile (lowercase, as the host stores it), so the
// Repositories row counts it with no Podman read (desktop shell issue 22).
export type RepositoryMarksResponse = {
  marks: ApiRepositoryMark[]
  profiled: string[]
}
// GET /api/repositories/:owner/:name/workflows: the workflow warning of the
// start form (M4 6.15, S12). `secretWorkflows` names the files of
// `.github/workflows/` on the default branch that run on pull_request,
// pull_request_target, create, workflow_run, or a push that an agent/ branch
// can match, and may name a secret other than GITHUB_TOKEN. A text match, so
// it can warn too often. Sorted. Empty: no warning.
export type RepositoryWorkflowsResponse = {
  repository: string
  // The head commit of the default branch that the scan read. Empty for an
  // empty repository.
  commit: string
  secretWorkflows: string[]
}

// The run profile of a repository (docs/specs/run-profile/spec.md 3.2). The
// text of its two files, as the profiles table keeps it.
export type ApiProfileFiles = {
  // `profile.jsonc` or `profile.json`, in `.tiller/`.
  fileName: "profile.jsonc" | "profile.json"
  profile: string
  // Null when the repository has no `.tiller/Containerfile`.
  containerfile: string | null
}
// The limits of a profile, with the platform default for each missing one.
export type ApiProfileLimits = {
  memoryMb: number
  cpus: number
  pids: number
  diskGb: number
  commandSec: number
}
// The profile at the head of the default branch.
export type ApiHeadProfile = {
  // Null when the files cannot be told apart (two profile files) or read.
  files: ApiProfileFiles | null
  // The hash that Approve sends. Null with no files.
  hash: string | null
  // Null for files that fail a check.
  limits: ApiProfileLimits | null
  // The names of the check steps, in order.
  check: string[]
  // Why the service refuses the profile: a check of the loader, or memory
  // over the pool. Empty for a profile that the owner can approve.
  problems: string[]
}
// The approved profile of the repository.
export type ApiApprovedProfile = {
  files: ApiProfileFiles
  hash: string
  approvedAt: string
  limits: ApiProfileLimits | null
  // True when its memory is over SANDBOX_MEMORY_TOTAL_MB now: its runs fail
  // at their start (spec 3.4).
  overPool: boolean
}
// `approved`: the head holds the approved content. `changed`: the head
// holds other content than the approved one. `waits`: profile files and no
// approval yet. `removed`: no profile file on the default branch, and an
// approved profile that runs still use until the owner approves the
// removal. `none`: no profile file and no approval.
export type ApiProfileStatus =
  | "approved"
  | "changed"
  | "waits"
  | "removed"
  | "none"
// GET /api/repositories/:owner/:name/profile reads the head of the default
// branch from the mirror of the service, never from a workspace.
// POST /api/repositories/:owner/:name/profile/approve answers with it too.
export type RepositoryProfileResponse = {
  repository: string
  // The head commit of the default branch that the service read.
  commit: string
  status: ApiProfileStatus
  // Null with status `none`.
  head: ApiHeadProfile | null
  approved: ApiApprovedProfile | null
  // True when the page shows Approve.
  canApprove: boolean
  // SANDBOX_MEMORY_TOTAL_MB: the memory of all sandboxes together.
  poolMb: number
}
// POST /api/repositories/:owner/:name/profile/approve. `hash` is the hash
// that the page showed. The service answers 409 `profile_changed` when the
// default branch holds other content now, and 409 `profile_refused` when
// the content fails a check.
export type ApproveProfileRequest = { hash: string }
// POST /api/repositories/:owner/:name/profile/remove approves the removal
// of the profile files. `hash` is the approved hash that the page showed.
// The service answers 409 `profile_changed` when the default branch holds
// profile files again or the approved profile changed, and answers with
// the new read, whose status is `none`.
export type RemoveProfileRequest = { hash: string }
// A run profile that waits for the owner: a row of Needs you.
export type ApiProfileNeed = {
  repository: string
  // `invalid`: the files fail a check, so the page shows why. `removed`:
  // the default branch has no profile file, and a profile is approved.
  state: "valid" | "invalid" | "removed"
  // True when the repository has an approved profile.
  changed: boolean
  // When the head took this content. ISO 8601.
  since: string
}
// PUT /api/repositories/:owner/:name/network. Only the owner sets a level.
export type SetRepositoryNetworkRequest = { level: ApiNetworkLevel }
export type SetRepositoryNetworkResponse = {
  repository: string
  network: ApiNetworkLevel
}
// GET /api/agents/:id/source. The files of the agent folder, with no text.
export type AgentSourceResponse = {
  // The agent folder, such as agents/ci-triage.
  folder: string
  // The path of its agent.ts, the file the Console opens first.
  entry: string
  files: ApiSourceFile[]
}
export type ApiSourceFile = {
  path: string
  size: number
  // The highlighter language, or null for plain text.
  language: string | null
  // False for a binary file or a file too large to show.
  viewable: boolean
}
// GET /api/agents/:id/source/file?path=<path of the list>
export type AgentSourceFileResponse = {
  path: string
  language: string | null
  text: string
}

export type ApiJson =
  | null
  | boolean
  | number
  | string
  | ApiJson[]
  | { [key: string]: ApiJson }

export type ApiRunState = RunState

export type ApiTokens = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  thinkingTokens: number
}

export type ApiRun = {
  id: string
  agentId: string
  // Counts up for each agent.
  number: number
  state: ApiRunState
  trigger: {
    kind: ApiTriggerKind
    detail: ApiJson | null
  }
  retryOf: string | null
  // The run that this follow-up continues. Null for the first run of a chat.
  continues: string | null
  // The first run of the chat. The first run names itself.
  chain: string
  input: ApiJson | null
  // The title of the run. A first run shows the title of its thread, which
  // a title call or the owner can change.
  title: string
  pool: "plan" | "api"
  resultSentence: string | null
  label: string | null
  // The model and the effort of the run (interactive session spec 5.6). The
  // model is null when the run picked none: each stream of it uses the model
  // that its agent has then. The effort is null when the run sends none.
  model: string | null
  effort: Effort | null
  // The spend cap of this run, in USD at API prices, when a ticket retry set
  // one (retry from a workspace spec 4.4). Null: the run has the cap of its
  // agent (`limits.maxUsd`).
  maxUsd: number | null
  // What the agent found: "ok", "warn" or "alert". Null when the agent gave
  // no level. The feed icon of a passed run shows it.
  resultLevel: "ok" | "warn" | "alert" | null
  // The link of the result, such as a pull request (M4 8, E4). An https URL,
  // or null. A list and a detail of runs give it. The answer of a control
  // has null.
  resultUrl: string | null
  // The pull request of the chat, from the workspace row of the run
  // (interactive session spec 5.8). A follow-up and a retry copy it, so each
  // run of a chat names the same one, also a run that failed. Null before the
  // first pull request of the chat, for a run with no workspace, and for a row
  // from before migration 0043, which has no repository.
  pullRequest: ApiPullRequest | null
  // The start form of another agent that a passed run offers, filled in
  // (M4 6.14). Null when the agent has no handoff, the result gave none,
  // or the target agent cannot take it. A list and a detail of runs give it.
  // The answer of a control has null.
  handoff: ApiRunHandoff | null
  // The run whose handoff started this run (M4 6.16), so the run page can
  // link the source. A retry keeps it. Null for a run that no handoff
  // started.
  handoffFrom: string | null
  // The router's pick of the run, with its reason (model pick spec 10). Null
  // for a run that no pick started, and in the answer of a control or a
  // start. `router` is the model that made the pick.
  modelPick: {
    reason: string
    router: string
    fallback: boolean
    overridden: boolean
  } | null
  // What is left of the workspace of the run. Null for a run with none, and
  // in the answer of a control.
  workspace: ApiRunWorkspace | null
  // The attachments of the first message (interactive session spec 5.5). A
  // retry from the start has those of the run that it retries. A list and a
  // detail of runs give them. The answer of a control has an empty list.
  attachments: ApiAttachment[]
  // The failed step of a failed run, or null when it failed before step 1.
  failedStep: number | null
  failureMessage: string | null
  // Where the failure came from. Null for a run that is not failed, or that
  // failed before the kind was kept. "result" means no valid result: then the
  // message is the last text of the model and the detail is the SDK error.
  // "model_api" means the model API refused a request: the message is its
  // error text.
  failureKind:
    | "start"
    | "init_tools"
    | "tool"
    | "result"
    | "model_api"
    | "process"
    | "platform"
    | null
  failureDetail: string | null
  // The typed cause of a failed run (docs/specs/run-failure.md). Null for a
  // run that is not failed, or that failed before the cause was kept.
  failureCause: ApiFailureCause | null
  // Why a queued run waits: a budget limit, the sandbox memory or the free
  // disk. A waiting run that resumes can wait for the sandbox memory. Null for a run that does not wait for one, and in a read that
  // does not know.
  hold: ApiFailureCause | null
  // The cost is an estimate (spec risk R8).
  costUsd: number
  tokens: ApiTokens
  // ISO 8601, in UTC.
  createdAt: string
  startedAt: string | null
  endedAt: string | null
}

export type ApiTriggerKind =
  | "schedule"
  | "webhook"
  | "manual"
  | "retry"
  | "ticket"
  | "followup"
  | "reminder"
  | "finding"

// Where in the call chain a failure was made.
export type ApiFailureLayer =
  | "model_api"
  | "model_proxy"
  | "sandbox"
  | "tool"
  | "github"
  | "budget"
  | "schema"
  | "platform"

// The status class picks the next action. "limit": wait for the reset, go
// on past the limit, or change the setting. "credential": fix the
// credential of the layer, then retry. "unreachable": retry now. "input":
// read the raw error and the last message of the agent, then fix the input.
export type ApiFailureClass = "credential" | "limit" | "unreachable" | "input"

export type ApiLimitRecord = {
  limit:
    | "agent_budget"
    | "agent_share"
    | "api_cap"
    | "plan_ceiling"
    | "plan_window"
    | "run_spend"
    | "run_time"
    | "sandbox_disk"
    | "run_memory"
    | "sandbox_memory"
    | "host_memory"
    | "pool_memory"
    | "free_disk"
  scope: "run" | "agent" | "pool" | "account" | "host"
  // True for the limit that holds or failed the run. Else context, such as
  // the budget of the agent while the account ceiling holds it.
  held: boolean
  used: number | null
  max: number | null
  // "fraction" is 0 to 1. For free_disk, used is the free disk and max is
  // the free disk that a start needs.
  unit: "usd" | "fraction" | "mb" | "gb" | "minutes"
  // The room that the run needs, for sandbox_memory.
  need: number | null
  // A plan window ("five_hour", "seven_day") or a period ("week", "month").
  window: string | null
  // ISO 8601. When the limit frees up by itself.
  resetsAt: string | null
  // The settings that change the limit: in the agent file, in the env of
  // the host, or in the body of a ticket retry (`maxUsd`).
  settings: {
    key: string
    where: "agent" | "host" | "retry" | "repository"
    change: "raise" | "lower"
  }[]
  // True when POST /api/runs/:id/budget-override can pass it.
  overridable: boolean
  // Set when the owner started this run past this limit.
  override: { by: string; at: string } | null
  // For a hold: the other agents whose runs this limit holds now.
  holds: string[]
}

export type ApiFailureCause = {
  layer: ApiFailureLayer
  class: ApiFailureClass
  // The HTTP status of the layer, "refused" for a start that the service
  // refused, or null.
  status: number | "refused" | null
  // The error.type of the JSON error body, or the subtype of an error
  // result.
  errorType: string | null
  // The request_id of the failed model request record.
  requestId: string | null
  // The request-id reply header of the model API.
  upstreamRequestId: string | null
  limits: ApiLimitRecord[]
}

// POST /api/runs/:id/budget-override: the queued run, which the executor
// checks again at once.
export type BudgetOverrideResponse = { run: ApiRun }

// The model request that failed the run, with its raw error text.
export type ApiFailedRequest = {
  requestId: string
  at: string
  path: string
  model: string | null
  status: number
  refusal: "endpoint" | "model" | "feature" | "cap" | "busy" | null
  pool: "plan" | "api" | null
  errorType: string | null
  upstreamRequestId: string | null
  error: string | null
}

export type ApiPullRequest = {
  number: number
  // https://github.com/<repository>/pull/<number>
  url: string
  branch: string
}

export type ApiRunHandoff = {
  // The agent whose start form opens. The definition of the run's agent
  // names it, never the model.
  agentId: string
  // The text of the button, such as "Fix it".
  label: string
  // The workspace repository of the target agent, or null when it has none.
  repository: string | null
  // The task, as the start form gets it. The owner can edit it there.
  task: string
  // Where the offer stands (findings spec 5.9): open, taken by a run that
  // names it in `handoffFrom`, dismissed by the owner, or old (over 7d).
  state: "open" | "taken" | "dismissed" | "old"
  // The first run that took the offer. Null unless the state is `taken`.
  takenBy: { runId: string; number: number } | null
}

// GET /api/handoffs (findings spec 5.9): the passed runs with an open
// handoff offer of the last 7d, newest first. Home lists them under
// "Waiting for you".
export type HandoffsResponse = { runs: ApiRun[] }

export type ApiRunWorkspace = {
  // `live` while the run can still use it, `kept` after its end, `removed`
  // when the volume is gone.
  state: "live" | "kept" | "removed"
  // The time that a kept volume may go. ISO 8601.
  keepUntil: string | null
  // Why a removed volume went: its keep time, low disk, or a follow-up that
  // went on in a copy of it. Null for a volume that is there, and for one
  // that went before the service kept the reason.
  removedReason: "keep_time" | "disk" | "follow_up" | null
  // The container of a `live` workspace, from the last `sandbox` event of
  // the run (interactive session 5.7). Null for a workspace that is not
  // live, as the end of a run removes its container, and for a run with no
  // such event.
  container: "starting" | "running" | "stopped" | null
  // If a retry from the failed step can copy the volume (M4 6.5). `gone`: no
  // volume is left. `over_limit`: the volume is over the disk limit of the
  // agent, so its copy would fail at once. With both, only a retry from the
  // start can run.
  copy: "ok" | "gone" | "over_limit"
  // "owner/name" of the chat. Null for a row from before its record.
  repository: string | null
  // The network level of the last start of the sandbox (M4 6.15). Null
  // before the first start.
  network: ApiNetworkLevel | null
  // The memory of the sandbox, read before its container stops or goes
  // (migration 0059). `kills` counts each process that the kernel killed for
  // memory, also a command that left claude alive. Null before the first
  // read: a live run that has not paused yet, or a row from before it.
  memory: {
    peakBytes: number | null
    limitBytes: number | null
    kills: number
  } | null
}

export type ApiStep = {
  step: number
  kind: "text" | "thinking" | "tool"
  status: "running" | "done" | "error" | "dropped" | "stopped"
  toolName: string | null
  toolUseId: string | null
  // The Agent call of a step of a subagent (M4 8, E6). Null for a step of
  // the main loop.
  parentToolUseId: string | null
  // The format of a tool step, from the current definition of its tool.
  // "text" for a tool that the agent no longer has. Null for a text or
  // thinking step.
  output: ApiOutputFormat | null
  durationMs: number | null
  tokens: ApiTokens | null
  costUsd: number | null
}

// POST /api/runs. `input` is the text of the input of the manual trigger.
// `model` is one of `ApiAgent.models`, the first by default. `effort` is one
// of `ApiAgent.efforts`, none by default. A 400 names a model that the agent
// does not allow. `attachments` names uploads for the first message (spec 5.5).
export type StartRunRequest = {
  agentId: string
  input?: string
  model?: string
  effort?: Effort
  attachments?: string[]
  // "owner/name" for an agent with no fixed repository (M4 6.15). An agent
  // with a fixed repository ignores it.
  repository?: string
  // The run whose handoff button opened the form (M4 6.16). A 409 when that
  // run offers no handoff to this agent, or offers it for another repository.
  // The new run keeps it.
  handoffFrom?: string
}
export type RunResponse = { run: ApiRun }
// POST /hooks/:agent answers with a RunResponse, or with this when the filter
// of the agent has no interest in the event. Then no run starts.
export type IgnoredDeliveryResponse = { ignored: true }
// POST /api/runs/:id/cancel. The run is `cancelled` in the answer.
export type CancelRunResponse = { run: ApiRun }
// POST /api/runs/:id/steer. A running run gets a steer for the running query.
// A waiting run gets a note for the coming answer of the owner. `id` is the id
// of the steer or note event in the event stream.
// `attachments` names uploads for the message. The text can be empty when
// it names one. A run that takes no message (queued, or ended) gets 409
// "not_live".
export type SteerRunRequest = { text: string; attachments?: string[] }
export type SteerRunResponse = { id: string; kind: "steer" | "note" }
// DELETE /api/runs/:id/steer/:steerId. Takes a steer back before the model
// reads it. A 409 after the read, or after the run gave its last answer.
export type RemoveSteerResponse = { id: string; state: "removed" }
// POST /api/runs/:id/steer/:steerId/now (interactive session spec 5.3). No
// body. 404: no run or no steer. 409 with the code "not_live", "read",
// "removed", "dropped" or "in_flight". A held steer takes the route too: the
// runner sends it again with no interrupt. A held steer with images only
// whose files are gone gets 409 "files_gone", and nothing goes.
export type SendNowResponse = { id: string; state: "sending" }
// POST /api/runs/:id/retry (spec 5.8). Only a failed run. "step" forks the
// failed session and reuses the steps before the failed step. "start" is a
// new session with the same input. The new run is in the answer, queued.
// `model` and `effort` default to those of the failed run. A 400 names a
// model that the agent does not allow, and a 409 a model of the failed run
// that the agent no longer allows when the body names none.
export type RetryRunRequest = {
  from: "step" | "start"
  model?: string
  effort?: Effort
}
export type RetryRunResponse = { run: ApiRun }
// POST /api/runs/:id/follow-up (interactive session 5.2). A new run goes on
// with the session and a copy of the workspace of an ended run. `text` is 1
// to 10 000 characters, as a steer. 201 with the new run, queued. A 409 has
// the code of the check that refused it. `model` and `effort` default to
// those of that run, with the 400 and the 409 of a retry. `attachments`
// names uploads for the first message (spec 5.5). The text can be empty when
// it names one.
export type FollowUpRequest = {
  text: string
  model?: string
  effort?: Effort
  attachments?: string[]
}
export type FollowUpResponse = { run: ApiRun }
// The trigger detail of a run with the trigger `retry`, and the part of a
// continued ticket attempt (`ticket` with `from: "continue"`, retry from a
// workspace spec 3.2) that its marker reads.
export type ApiRetryDetail = {
  from: "step" | "start" | "continue"
  retryOfNumber: number
  // The failed step that the new attempt starts at. Null from the start.
  step: number | null
  // The step numbers that the new run copied from the failed run.
  reusedSteps: number[]
}
// A retry of a run: the other end of `retryOf`.
export type ApiRetryLink = { id: string; number: number; state: ApiRunState }
// A run of a chat, for the list of its runs.
export type ApiChainRun = {
  id: string
  number: number
  // The title of the run. The first run of the chain names the thread.
  title: string
  state: ApiRunState
  trigger: ApiTriggerKind
  // ISO 8601, in UTC.
  createdAt: string
}
// `retries` lists the retries of this run, oldest first. `chain` lists the
// runs of its chat, in the order of creation.
export type RunDetailResponse = {
  run: ApiRun
  steps: ApiStep[]
  retries: ApiRetryLink[]
  chain: ApiChainRun[]
  // The run of the chain that takes the next follow-up. It skips a later run
  // that ended with no step of its own, as the follow-up route does.
  tip: string | null
  // The record of run.failureCause.requestId, or null.
  failedRequest: ApiFailedRequest | null
  // The reminder that started this run, or null for another trigger.
  reminder: ApiRunReminder | null
}

// The reminder of a wake run (reminders spec 4.9): who set it, and its note.
export type ApiRunReminder = {
  id: string
  text: string
  note: string | null
  from: ApiReminderSource
}

// Who set a reminder: run A, "owner" when a person set it, or "gone" when
// run A no longer exists.
export type ApiReminderSource =
  | { runId: string; number: number }
  | "owner"
  | "gone"

// An approval of an `ask` call (spec 5.7). The transcript gets the same
// data from the `approval` and `approval.update` events.
export type ApiApproval = {
  id: string
  runId: string
  // The wait of the run that opened it: 1 for the first wait.
  wait: number
  step: number | null
  toolName: string
  toolUseId: string
  // The input without `reason`.
  input: ApiJson
  reason: string | null
  question: string
  effect: string
  fields: { label: string; value: string }[]
  body: string | null
  // The pull request of a `pr.open` card, or null.
  pullRequest: ApprovalPullRequest | null
  // The size of the changed files of the card, or null with none. GET
  // /api/approvals/:id/changes gives the files.
  changes: ChangeSummary | null
  // The calls of the turn that this one answer covers.
  calls: number
  uses: number
  state: ApprovalState
  note: string | null
  // ISO 8601, in UTC.
  createdAt: string
  answeredAt: string | null
}

// POST /api/approvals/:id. A 409 for an approval that has an answer, and
// for an approval of a run that ended. The run in the answer is `waiting`.
export type AnswerApprovalRequest = {
  decision: "approve" | "deny"
  note?: string
}
export type AnswerApprovalResponse = { approval: ApiApproval; run: ApiRun }
// GET /api/approvals/:id/changes: the changed files of a card, for its
// review, in the order of the paths. Empty for a card with no changes. A 404
// for an approval that does not exist.
export type ApprovalChangesResponse = { files: FileChange[] }
export type { ApprovalPullRequest, ChangeSummary, FileChange }
// Slots that the service did not run because it was down past the catch-up
// window (spec 5.9). One entry for each stop that skipped slots of the agent.
// The feed shows an entry with its reason: the service was down from `from` to
// `to`, and `slotCount` slots fell outside the window.
export type ApiMissedSlots = {
  id: string
  agentId: string
  // "down": the service was down past the window. "skipped": the owner
  // skipped the slot on the Schedule screen.
  cause: "down" | "skipped"
  // ISO 8601, in UTC. The last heartbeat before the stop. For a skipped
  // slot, the time the owner set the skip.
  from: string
  // ISO 8601, in UTC. The start of the service that found the slots. For a
  // skipped slot, the time of the slot.
  to: string
  slotCount: number
  // Local slot keys of the first and the last missed slot, such as
  // "2026-06-11T07:00[Europe/Berlin]".
  firstSlot: string
  lastSlot: string
}

// The filters of the feed (spec 7, Run feed). `all` keeps every entry.
export type ApiFeedFilter = "all" | ApiRunState | "missed"

// Counts over the whole feed of the agent, not over the filtered part. Each
// run counts once. `missed` counts missed entries (one for
// each stop), not slots. `all` is the number of runs.
export type ApiFeedCounts = Record<ApiFeedFilter, number>

// One entry of the feed, newest first.
// - `run`: one run. A failed or waiting run is open in the UI.
// - `queued`: a queued run. It looks like a scheduled entry with its reason
//   (assumption A9).
// - `missed`: slots that the service did not run, with the reason.
export type ApiFeedEntry =
  | { kind: "run"; run: ApiRun }
  | { kind: "queued"; run: ApiRun; reason: string }
  | { kind: "missed"; missed: ApiMissedSlots; reason: string }

// `nextCursor` is the `before` value of the next page, null on the last page.
// `missed` holds the missed entries of the agent, newest first. Only the first
// page (no `before`) carries them. The later pages have an empty list.
// `feed` is built from the runs of this page and the missed entries, then cut
// to the `filter` query (default `all`). `counts` cover all runs of the agent.
export type RunListResponse = {
  runs: ApiRun[]
  nextCursor: number | null
  missed: ApiMissedSlots[]
  feed: ApiFeedEntry[]
  counts: ApiFeedCounts
}

// GET /api/runs: the feed of all agents, the same as RunListResponse with a
// cursor of its own. The query holds `limit`, `before` (the cursor), `filter`
// (as above), `agent` (one agent id) and `trigger` (schedule, webhook, manual
// or retry). The counts cover the runs of the agent and the trigger, with
// every filter. The missed slots
// are those of all agents, or of the one `agent`. They show on the first
// page only, and a `trigger` other than `schedule` hides them.
export type AllRunsResponse = Omit<RunListResponse, "nextCursor"> & {
  // The `before` value of the next page, null on the last page.
  nextCursor: string | null
}

// The thread feed of the Runs screen and the agent page. A thread is a first
// run and its follow-ups: the runs that share `chain`.
// A view is a preset of the feed:
// - `needs-you`: the newest run waits for the owner, or it failed after the
//   owner last opened the thread.
// - `failed`: the newest run failed.
// - `pull-request`: a run of the thread opened a pull request.
export type ApiThreadView = "all" | "needs-you" | "failed" | "pull-request"

// The status of a thread: `needs-you` when it needs the owner (a waiting run
// always does), else the state of its newest run. `missed` is the status of a
// missed entry.
export type ApiThreadStatus =
  | "needs-you"
  | "running"
  | "queued"
  | "failed"
  | "succeeded"
  | "cancelled"
  | "missed"

export type ApiThreadGroupBy = "status" | "day" | "agent" | "none"
export type ApiThreadOrder = "newest" | "oldest"

// The state from the last GitHub read. Null before the first read, or when
// the service has no GitHub App.
export type ApiThreadPullRequest = ApiPullRequest & {
  repository: string
  state: "open" | "closed" | "merged" | null
}

// Why a thread needs the owner. `answer`: its newest run waits. `failed`:
// its newest run failed after the owner last opened the thread. `host`: the
// sandbox refused a run of it a host that no earlier run was refused, after
// the owner last opened the thread. `offer`: a run of it has an open handoff
// offer. The first that holds wins. `since` is when the need began. `offer`
// names the run that offers, and from the agent of that run the label of its
// button and the agent that takes the handoff (each null when the agent is
// gone). `host` names the run and the refused `host:port`.
export type ApiThreadNeed = {
  kind: "answer" | "failed" | "host" | "offer"
  since: string
  host: { runId: string; name: string } | null
  offer: {
    runId: string
    label: string | null
    agentId: string | null
  } | null
  // What the agent said, for the hover card of the sidebar: the open
  // question of an answer, else the last message of the run that failed or
  // that offers. Only GET /api/threads/sidebar fills it. Else null.
  words: string | null
}

// Where a thread works: a repository, with its branch or pull request when
// a run names one. A thread with no repository names the agent and the
// trigger of its first run.
export type ApiThreadWhere =
  | {
      kind: "repository"
      repository: string
      branch: string | null
      pullRequest: number | null
    }
  | { kind: "agent"; agentId: string; trigger: ApiTriggerKind }

export type ApiThread = {
  // The id of the first run. The thread page is /threads/<chain>.
  chain: string
  // The title of the thread: its own, else the title of the first run.
  title: string
  // True while a title call works on a thread with no generated title yet.
  // The row shows a skeleton line.
  titlePending: boolean
  // The newest run, which gives the state of the thread.
  run: ApiRun
  // The hue of the agent tag of the newest run, from 0 to 359: the `color`
  // of the agent file, else a hash of the agent id.
  agentHue: number
  runs: number
  costUsd: number
  // The time of each run that ended, from its start to its end. The client
  // adds the newest run while it has not ended.
  endedMs: number
  needsYou: boolean
  // Null when the thread does not need the owner.
  need: ApiThreadNeed | null
  // The section of the sidebar (needs-you sidebar, spec 4.2).
  section: ApiThreadSection
  // The end of the snooze, while the thread is snoozed. Else null.
  snoozedUntil: string | null
  where: ApiThreadWhere
  pullRequest: ApiThreadPullRequest | null
  // Why the newest run waits in the queue. Null when it is not queued.
  queuedReason: string | null
}

// `group` is the key of the group of the entry: a status, an agent id, a day
// (YYYY-MM-DD in the zone of the query) or `all` with no grouping.
export type ApiThreadEntry =
  | { kind: "thread"; group: string; thread: ApiThread }
  | { kind: "missed"; group: string; missed: ApiMissedSlots; reason: string }

// One group of the feed over all pages: its threads and missed entries, the
// cost of their runs, and the median time of the threads that passed or
// failed (null with none).
export type ApiThreadGroup = {
  key: string
  count: number
  costUsd: number
  medianMs: number | null
}

// The entries of the view for each value of a filter field. Each field counts
// under the other filters, not its own, so the counts say what a pick adds.
export type ApiThreadFacets = {
  status: Partial<Record<ApiThreadStatus, number>>
  agent: Record<string, number>
  trigger: Record<string, number>
}

// GET /api/threads. The query holds:
// - `view` (above), `group` (status by default) and `order` (newest by
//   default). `tz` is the IANA zone of the day groups, UTC by default.
// - The filters: `status`, `agent` and `trigger` (of the first run), each one
//   repeated for several values. `not` names a field whose values the feed
//   leaves out, such as `not=agent`.
// - `limit` and `before` (the cursor).
// The service pages by thread in the order of the feed: by group, then by
// the creation of the newest run, so one thread never splits across two
// pages. A missed entry comes on the page that holds its place. A missed
// entry shows in the `all` view only, under the filters, as a schedule
// trigger. `groups` holds every group over all pages, in order.
export type ThreadFeedResponse = {
  feed: ApiThreadEntry[]
  groups: ApiThreadGroup[]
  facets: ApiThreadFacets
  nextCursor: string | null
}

// The section of the sidebar that a thread sits in. Each thread is in
// exactly one: Working when its newest run runs or is queued, else Snoozed
// while its snooze has not ended, else Needs you when it has a need, else
// Settled (needs-you sidebar, spec 4.2).
export type ApiThreadSection = "needs-you" | "working" | "snoozed" | "settled"

// GET /api/threads/sidebar. Every thread that needs the owner, every
// working and every snoozed thread (up to 200 of each kind together), the
// 5 newest settled threads, and the total of each section. Each list is
// newest first. `settledCursor` pages the rest of Settled with
// GET /api/threads?section=settled&before=<cursor>.
export type ThreadSidebarResponse = {
  needsYou: ApiThread[]
  // The run profiles that wait for the owner, newest wait first. They lead
  // Needs you, and are not in `totals`.
  profiles: ApiProfileNeed[]
  working: ApiThread[]
  snoozed: ApiThread[]
  settled: ApiThread[]
  totals: Record<ApiThreadSection, number>
  settledCursor: string | null
}

// GET /api/threads?section=<section>: the threads of one section, newest
// first. `limit` and `before` page it, as in the feed.
export type ThreadSectionResponse = {
  threads: ApiThread[]
  nextCursor: string | null
}

// POST /api/threads/:chain/snooze with `{ until }` (ISO 8601, in the future)
// snoozes the thread. DELETE ends the snooze now. A new run of the thread
// ends it too.
export type ThreadSnoozeRequest = { until: string }
export type ThreadSnoozeResponse = {
  chain: string
  snoozedUntil: string | null
}

// PUT /api/threads/:chain/title with `{ title }`: the owner names the thread
// (1 to 60 characters). The title is locked: a title call skips it.
export type ThreadTitleRequest = { title: string }
// POST /api/threads/:chain/title/generate: a title call now, from the task
// and the newest result. It removes the lock. A call that fails answers 502
// and keeps the title.
export type ThreadTitleResponse = { chain: string; title: string }

// POST /api/threads/:chain/settle: the owner dismissed the thread. A failure
// is seen and each open offer is dismissed, so the thread moves to Settled.
// A thread that waits for an answer answers 409.
export type ThreadSettleResponse = { chain: string }

// POST /api/threads/:chain/seen. The owner opened the thread, so a failed
// thread leaves "Needs you" until a newer run fails.
export type ThreadSeenResponse = { chain: string }

// GET /api/usage (spec 5.10). Every dollar value is a sum of `total_cost_usd`,
// which the SDK calls a client-side estimate (risk R8), so each one carries
// `costIsEstimate`.

// One plan window, from the newest rate_limit_event that named it. Only the
// windows that this stable source gave are here (risk R5): check C2 saw only
// `seven_day`.
export type ApiPlanWindow = {
  // The name in the event, such as "seven_day".
  name: string
  // The used share of the window, a fraction from 0 to 1. It moves in
  // whole-percent steps, and the other sessions of the owner move it too.
  // Null when the event held no value.
  utilization: number | null
  // "allowed", "allowed_warning" or "rejected", as the event gives it.
  status: string
  // ISO 8601, in UTC. Null when the event gave no reset time.
  resetsAt: string | null
  // ISO 8601, in UTC. When the service stored the event.
  sampledAt: string
  // The window reset after the sample, so the value is old.
  expired: boolean
}

export type ApiAgentBudget = {
  agentId: string
  pool: "plan" | "api"
  // The plan pool counts each 7-day window, the API pool each month.
  period: "week" | "month"
  limitUsd: number
  atBudget: ApiAtBudget
  // The sum of the run cost of this agent in this pool in the period.
  spentUsd: number
  costIsEstimate: true
  // ISO 8601, in UTC. The period is [periodStart, periodEnd).
  periodStart: string
  periodEnd: string
  // True when the week is the 7-day window of the plan. False for a month,
  // and for the last 7 days or a week rolled forward from an old window
  // when no current plan window is known.
  periodFollowsPlan: boolean
}

export type ApiStoreEntry = {
  key: string
  value: unknown
  updatedAt: string
  // Who wrote the value last: the owner (the UI or the store command) or the
  // agent (kv.set). Null for a value from before the service kept it.
  writtenBy: "owner" | "agent" | null
}

// GET /api/agents/:id/store (spec 5.14)
export type StoreResponse = { entries: ApiStoreEntry[] }

// POST /api/agents/:id/store (spec 5.14). expectedUpdatedAt is the updatedAt
// of the value the owner read, or null for a new key. A value that changed
// since then gets 409, and the store keeps the newer value.
export type StoreSetRequest = {
  key: string
  value: unknown
  expectedUpdatedAt: string | null
}
export type StoreSetResponse = { entry: ApiStoreEntry }

// DELETE /api/agents/:id/store (spec 5.14). The same check as a set.
export type StoreDeleteRequest = { key: string; expectedUpdatedAt: string }
export type StoreDeleteResponse = { key: string }

// A pool whose credential the model API refused (credential health spec
// 4.7). Only an open pause is an ApiCredentialPause.
export type ApiCredentialPause = {
  pool: "plan" | "api"
  /** The env key that holds the credential. */
  variable: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"
  pausedAt: string
  status: number
  runId: string | null
  /** The runs that wait for the pool: queued or paused. */
  waiting: { runs: number; agents: string[] }
  checkedAt: string | null
  /** The HTTP status of the last check, "error" or "missing". */
  checkResult: string | null
}

// GET /api/credentials: the open pauses only.
export type CredentialsResponse = { pools: ApiCredentialPause[] }

// POST /api/credentials/:pool/check: the state of the pool after the check.
// `pause` is null when the pool runs. `result` is null when no check ran,
// as the pool was not paused.
export type CredentialCheckResponse = {
  pause: ApiCredentialPause | null
  result: string | null
}

export type UsageResponse = {
  // Runs created in each of the seven 24h intervals starting at agentShare.periodStart.
  runsPerDay: number[]
  plan: {
    windows: ApiPlanWindow[]
    // The safety stop: the used share of a plan window (the owner and the
    // agents together) at which no plan-pool run starts. A fraction.
    ceiling: number
    // The plan-pool runs of all agents in the 7-day period, against the
    // dollar cap that stands for the share of the plan given to the agents.
    agentShare: {
      spentUsd: number
      // AGENT_PLAN_USD_PER_WEEK. Null when the config sets none.
      capUsd: number | null
      costIsEstimate: true
      // ISO 8601, in UTC. The period is [periodStart, periodEnd).
      periodStart: string
      periodEnd: string
      // True when the period is the 7-day window of the plan.
      periodFollowsPlan: boolean
    }
    // The only source in V1. The experimental usage call is not used.
    source: "rate_limit_event"
  }
  api: {
    // The cap of the API pool for the month: API_CREDIT_MONTHLY_USD, 100 by
    // default. At the cap no API-pool run starts.
    monthlyCreditUsd: number
    // The sum of the run cost of the API pool in the month, all agents.
    spentUsd: number
    costIsEstimate: true
    // ISO 8601, in UTC: the calendar month in UTC.
    periodStart: string
    periodEnd: string
  }
  // One entry for each agent of the registry, placeholders left out.
  budgets: ApiAgentBudget[]
}

// The two SSE streams (spec 5.4). Each frame has an `event:` name and a JSON
// `data:` line. Only the stored events of a run have an `id:`, and it is
// their seq, so a delta never moves Last-Event-ID.

// The stored events are the platform events of the runtime. That file holds
// plain types and imports nothing, so the browser build gets no server code.
export type {
  ApprovalEvent,
  ApprovalRequestEvent,
  AttachmentRef,
  ApprovalState,
  ApprovalUpdateEvent,
  CostEvent,
  NoteEvent,
  ResultEvent,
  RunStartEvent,
  SteerDropEvent,
  SteerEvent,
  SteerReadEvent,
  SteerRemoveEvent,
  StepEndEvent,
  StepStartEvent,
  StepUsageEvent,
  StoredEvent,
  ToolInputEvent,
  ToolResultEvent,
} from "@jrnxf/tiller/chat/protocol"

// GET /api/runs/:id/events: the frames of the run stream are part of the
// chat protocol (chat/protocol/stream.ts).
export type {
  ApiClock,
  ApiLogged,
  ApiRunDelta,
  ApiLive,
  ApiReset,
  ApiRunEnd,
  ApiSession,
  ApiSnapshot,
  ApiStepStart,
  ApiToolInput,
  ApiToolOutput,
} from "@jrnxf/tiller/chat/protocol"

// GET /api/events.
// - `snapshot`: the first frame. All runs in `queued`, `running`, `waiting`.
// - `run`: a run changed its state. A run that ended has the state of its
//   end, and the client drops it from the live list.
// - `step`: a running run started a step.
// - `tickets`: a write changed a ticket list, a claim or a blocker card
//   (ticket loop spec 5.1). It holds no ticket text: the client reads the
//   ticket routes again.
// - `workspace`: the workspace row of a run changed. The end of a run kept
//   it (after the `run` frame of the end), a lease moved its keep time, or
//   the sweeper or a follow-up removed it. The client reads the run again.
// - `credentials`: the open pauses of the pools (credential health spec
//   4.7), after the `snapshot`, and again on each pause, check and resume,
//   and when the runs that wait for a paused pool change. Each frame holds
//   all open pauses: an empty list means no pool is paused. A service with
//   no credential health sends none.
export type ApiLiveRun = {
  id: string
  agentId: string
  number: number
  title: string
  state: ApiRunState
  // The step that runs now, when the service knows it.
  step: number | null
  startedAt: string | null
  // A queued run has no start yet, so this is its place in a sort.
  createdAt: string
  // The thread of the run: its first run, the title of that run, and the
  // number of runs of the thread up to this one.
  chain: string
  threadTitle: string
  threadRuns: number
  // The run that this follow-up continues. Null for a run that continues
  // none. The client reads its row again, as the tip of the thread moved.
  continues: string | null
}

export type ApiLiveSnapshot = { type: "snapshot"; runs: ApiLiveRun[] }
export type ApiLiveRunChange = { type: "run"; run: ApiLiveRun }
export type ApiLiveStep = { type: "step"; runId: string; step: number }
export type ApiLiveTickets = {
  type: "tickets"
  change: "list" | "claim" | "card"
}
// A write of a thread: a snooze, its end or a settle. Each open tab reads
// the sidebar again.
export type ApiLiveThread = { type: "thread"; chain: string }
// A mark of a repository changed: an upload, a removal, or a lookup that
// found a new file. The app reads the marks again.
export type ApiLiveMarks = { type: "marks" }
// A run profile started or stopped waiting for the owner. The app reads the
// sidebar again.
export type ApiLiveProfiles = { type: "profiles" }
// An automation, a run of one or their settings changed. The app reads the
// automations again.
export type ApiLiveAutomations = { type: "automations" }
export type ApiLiveWorkspace = {
  type: "workspace"
  runId: string
  agentId: string
}
export type ApiLiveCredentials = {
  type: "credentials"
  pools: ApiCredentialPause[]
}
export type ApiLiveFrame =
  | ApiLiveSnapshot
  | ApiLiveRunChange
  | ApiLiveStep
  | ApiLiveTickets
  | ApiLiveThread
  | ApiLiveWorkspace
  | ApiLiveCredentials
  | ApiLiveMarks
  | ApiLiveProfiles
  | ApiLiveAutomations

// GET /api/machine (spec 7). Sizes are in bytes, times are ISO 8601 in UTC.
// A reading that the host cannot give is null.
export type ApiMachineSample = {
  at: string
  // The load average of 1 minute.
  load1: number
  freeMemoryBytes: number
  diskFreeBytes: number | null
  dbBytes: number | null
  liveRuns: number
  queuedRuns: number
}

export type ApiSandboxes = {
  // The sandboxes that run now, each with the memory that it holds.
  live: { runId: string; memoryMb: number }[]
  // `SANDBOX_MEMORY_TOTAL_MB`.
  memoryTotalMb: number
  // How many sandboxes fit under the memory total: the live ones, and as
  // many more of the largest agent memory as fit beside them.
  fits: number
  // The memory of one sandbox: the smallest and the largest of the agents.
  memoryMb: { min: number; max: number }
  // The disk of the container storage: what the storage holds, and the disk
  // that it sits on. Null when Podman does not answer.
  disk: { usedBytes: number; totalBytes: number; freeBytes: number } | null
}

// The outcome of one message of the relay: the outcomes of the receive steps
// (M2 spec 5.2), and `error` for a message that could not be handled.
export type ApiRelayOutcome =
  | "started"
  | "repeat"
  | "ignored"
  | "rejected"
  | "busy"
  | "error"

// The state of the puller of the relay (M2 spec 5.2), for the Relay card. It
// lives in the memory of the service, so it starts new with the service.
export type ApiRelay =
  // The service has no relay settings, so no puller runs.
  | { status: "off" }
  | {
      status: "on"
      // The end of the last pull that the queue API took. Null before it.
      lastGoodPullAt: string | null
      // The messages of the last hour, by outcome.
      lastHour: Record<ApiRelayOutcome, number>
      // The last failure of the puller. The text holds no secret and no body.
      lastError: { at: string; text: string } | null
      // The start of a refusal of the queue API that goes on now.
      refusedSince: string | null
      // The pull alone. `failing` holds the HTTP status of the last failed
      // pull, or null when no answer came or the answer held no list of
      // messages.
      pull:
        | { state: "waiting" }
        | { state: "working" }
        | { state: "failing"; since: string; httpStatus: number | null }
    }

export type MachineResponse = {
  at: string
  cpu: { cpus: number; load1: number; load5: number; load15: number }
  memory: {
    totalBytes: number
    // The memory that a process can still take, with the file cache counted.
    freeBytes: number
    // The memory of the service process.
    serviceBytes: number
  }
  // The disk of the data folder.
  disk: { totalBytes: number; freeBytes: number } | null
  postgres:
    | {
        up: true
        version: string
        sizeBytes: number
        connections: number
        maxConnections: number
      }
    | {
        up: false
        version: null
        sizeBytes: null
        connections: null
        maxConnections: null
      }
  // Runs in `running` against `LIVE_RUN_LIMIT`.
  runs: { live: number; limit: number }
  // The sandboxes of the runs (M4 8, E5). Null when no agent has a workspace.
  sandboxes: ApiSandboxes | null
  queue: { queued: number; oldestWaitSeconds: number | null }
  uptime: { startedAt: string; seconds: number }
  // Null when the service does not know its version.
  version: string | null
  relay: ApiRelay
  // The last 24 hours, oldest first, one sample every 5 minutes.
  samples: ApiMachineSample[]
}

// GET /api/schedule and the controls (spec 7).
export type ApiScheduleSlot = {
  // The minute of the slot, ISO 8601 in UTC.
  at: string
  // The local slot key, for example `2026-11-29T07:00[Etc/UTC]`.
  key: string
}

export type ApiSchedule = {
  // `<agent id>-s<index of the trigger>`. The paths of the controls use it.
  id: string
  agentId: string
  cron: string
  timeZone: string
  // The cron in words, with the time zone.
  words: string
  catchUp: string
  catchUpMs: number
  paused: boolean
  // Set when the agent is broken (`missingEnv` of ApiAgent), so no slot makes
  // a run.
  broken?: true
  // The next slot, also when the owner skipped it.
  next: (ApiScheduleSlot & { skipped: boolean }) | null
  // The next slot that makes a run. Null while the schedule is paused or the
  // agent is broken.
  nextRun: ApiScheduleSlot | null
}

export type ApiMissedSlot =
  | {
      // The slots that no run covers (spec 5.9).
      kind: "not_run"
      agentId: string
      slotCount: number
      firstSlot: string
      lastSlot: string
      // The stop of the service: the last heartbeat and the start.
      downFrom: string
      downTo: string
    }
  | {
      // A slot that the queue ran after a restart.
      kind: "ran_late"
      agentId: string
      slot: string
      slotAt: string
      runId: string
      runNumber: number
      startedAt: string
    }
  | {
      // A slot that the owner skipped. It made no run.
      kind: "skipped"
      agentId: string
      slot: string
      slotAt: string
      // The time the owner set the skip.
      skippedAt: string
    }

export type ApiUnscheduled = {
  agentId: string
  triggers: Array<"manual" | "webhook" | "tickets" | "reminder" | "finding">
}

export type ScheduleResponse = {
  now: string
  schedules: ApiSchedule[]
  // Agents with no schedule, each with the other ways it can start.
  unscheduled: ApiUnscheduled[]
  // The last 7 days, newest first.
  missed: ApiMissedSlot[]
}

// POST /api/schedule/:id/pause, /resume and /skip, and DELETE
// /api/schedule/:id/skip, which takes back the skip of one slot.
export type UnskipRequest = {
  // The local slot key, such as "2026-12-01T07:00[Etc/UTC]".
  slot: string
}
export type ScheduleControlResponse = { schedule: ApiSchedule }

// POST /api/schedule/:id/run: the run has the trigger `schedule` with the
// detail `{ runNow: true, schedule: <id> }`.
export type ScheduleRunResponse = { run: ApiRun }

// A reminder (reminders spec 4.8). Times are ISO strings. The note and the
// input are null after a cancel. Only the owner gets them: a caller with the
// runs token gets neither field, as the note is for run B and the owner alone
// (spec section 3).
export type ApiReminder = {
  id: string
  kind: "push" | "wake"
  fireAt: string
  text: string
  url: string | null
  agentId: string | null
  input?: ApiJson | null
  note?: string | null
  // The repository of the run of a wake, for an agent with no fixed
  // repository. Null for a push and for any other agent.
  repository: string | null
  // Run A, or null when the owner, the CLI or the API set it.
  createdByRunId: string | null
  // Who set it, with the number of run A for a link.
  from: ApiReminderSource
  status: "pending" | "fired" | "cancelled" | "missed" | "failed"
  failure: string | null
  // Run B of a wake that fired.
  firedRunId: string | null
  createdAt: string
  firedAt: string | null
}

// GET /api/reminders: every pending reminder, soonest first, then the ones
// that ended in the last 7 days, newest first.
export type RemindersResponse = { now: string; reminders: ApiReminder[] }

// POST /api/reminders, PATCH and DELETE /api/reminders/:id.
export type ReminderResponse = { reminder: ApiReminder }

// GET /api/push/key: the VAPID public key for `pushManager.subscribe`, or
// null when the service has no VAPID keys (push is off).
export type PushKeyResponse = { publicKey: string | null }

// POST /api/push/subscriptions.
export type PushSubscribeResponse = { subscribed: true }

// DELETE /api/push/subscriptions. `removed` is false for an unknown endpoint.
export type PushUnsubscribeResponse = { removed: boolean }

// GET /api/push/devices: how many devices have notifications on. At 0, every
// push reaches nobody, so the console warns.
export type PushDevicesResponse = { count: number }

// GET and PUT /api/push/settings: what the hub pushes to each device.
// `threadEnd` is "Push when a thread ends", off by default.
export type PushSettingsRequest = { threadEnd: boolean }
export type PushSettingsResponse = { threadEnd: boolean }

// POST /api/push/watching: the run that a page has visible and focused, or
// null when it has none, with the push endpoint of its device. A page reports
// again while it keeps the run in view. That device gets no push about the
// run. `seq` counts the reports of one page load (`page`), so an older report
// that arrives late is ignored.
export type PushWatchingRequest = {
  endpoint: string
  runId: string | null
  seq: number
  page: string
}
export type PushWatchingResponse = { ok: true }

// The ticket loop (ticket loop spec 8). A list holds no body text: the card
// shows the title and the blockers of each ticket.
export type ApiTicketListState = "pending" | "approved" | "denied" | "closed"

export type ApiTicketBlocker = { repository: string; number: number }

// `released`: the owner let go of the ticket at `needs_human`. It never runs
// again from the loop, and its list counts it as ended.
export type ApiTicketClaimState =
  | "running"
  | "pr_open"
  | "needs_human"
  | "done"
  | "released"

// One attempt of a claimed ticket: its branch and its run.
export type ApiTicketAttempt = {
  attempt: number
  // `agent/<agent id>/issue-<n>-<attempt>` (spec 5.3).
  branch: string
  run: {
    id: string
    agentId: string
    number: number
    state: ApiRunState
    // Null: the run used the default of its agent (model pick spec 10).
    model: string | null
    effort: Effort | null
    startedAt: string | null
    endedAt: string | null
  }
}

// The check state of the pull request of a claim at `pr_open`, from the last
// tick: a check runs, a check failed, it conflicts with its base, every check
// passed and GitHub can merge it, or GitHub has not checked the merge yet.
export type ApiPullChecks =
  | "running"
  | "failed"
  | "conflict"
  | "ready"
  | "unknown"

// The claim of a ticket (spec 5.3). A retry or a release names `attempt`.
export type ApiTicketClaim = {
  repository: string
  issue: number
  state: ApiTicketClaimState
  attempt: number
  // The run of the current attempt.
  runId: string
  // Why the ticket needs the owner. Set only at `needs_human`.
  reason: string | null
  prUrl: string | null
  // Set only at `pr_open`, after a tick read the pull request.
  checks: ApiPullChecks | null
  updatedAt: string
  // Each attempt, the first one first. The last one is the current attempt.
  attempts: ApiTicketAttempt[]
  // At `needs_human`: the model and the effort that the retry button
  // preselects, one step up from the last attempt (model pick spec 7).
  stepUp: { model: string; effort: Effort } | null
  // At `needs_human`: the facts of the last attempt that the retry row of
  // the card shows (retry from a workspace spec 5). Null at another state,
  // or when its run is gone.
  failed: ApiFailedAttempt | null
}

// Why a continue of the last attempt cannot run (retry from a workspace spec
// 4.1). A fresh retry still can.
export type ApiContinueRefusal = "not_failed" | "no_session" | "workspace_gone"

// The last attempt of a claim at `needs_human` (retry from a workspace spec 5).
export type ApiFailedAttempt = {
  costUsd: number
  // The spend cap of the run: its own, else the one of its agent. Null: none.
  maxUsd: number | null
  // The bounds of the spend cap of a retry: the cap of the agent now, to 4
  // times it (spec 3.4). Null: the agent has none, so a retry cannot set one.
  retryCap: { min: number; max: number } | null
  // The class of the failure: it picks the cause line and the first message
  // of a continue (spec 4.3).
  cause: "memory" | "run_spend" | "platform" | "other"
  // The memory limit of the sandbox in MB, after a memory kill. Null when
  // no record or setting names it.
  memoryMb: number | null
  // When the sweeper may remove the kept workspace. Null: the workspace is
  // gone, or it has no keep time yet.
  keepUntil: string | null
  // Why a continue cannot run. Null: it can.
  noContinue: ApiContinueRefusal | null
}

export type ApiTicket = {
  number: number
  title: string
  // The first paragraph of the pinned body, cut to 280 characters.
  summary: string
  // `released`: the owner marked the blocker done for this list, on a
  // blocker card (spec 5.4).
  blockers: (ApiTicketBlocker & { released: boolean })[]
  cancelledAt: string | null
  // Set when the ticket changed since approval. It never runs from this list.
  stoppedAt: string | null
  stopReason: string | null
  // The claim of the ticket, from this list or an older one. Null when the
  // loop has not claimed it.
  claim: ApiTicketClaim | null
  // The pinned model and effort of the ticket, from the router at propose or
  // the owner at approval (model pick spec 6). Null for a list made before
  // model picks, or of an agent with no modelPick. `reason` is null when the
  // pick row is gone.
  pick: {
    model: string
    effort: Effort
    reason: string | null
    fallback: boolean
  } | null
  // When the owner paused the ticket in the console (ticket loop spec 5.2).
  // The dispatcher does not claim it. Null: not paused.
  pausedAt: string | null
  // What the last tick of the dispatcher found, for a ticket with no claim.
  // `reason` is null when it was ready. Null when no tick read it yet.
  dispatch: { reason: string | null; checkedAt: string } | null
}

export type ApiTicketList = {
  id: string
  repository: string
  // The agent that runs the tickets of the repository now. Null when no
  // agent has a tickets trigger for it.
  agentId: string | null
  specIssue: number
  // "service": the dispatcher proposed the list when the spec got its
  // sub-issues (ticket loop spec 5.1.1). "owner": the CLI or the API.
  proposedBy: "owner" | "service"
  state: ApiTicketListState
  // An answer names this version. A stale one gets 409.
  version: number
  note: string | null
  answeredAt: string | null
  createdAt: string
  closedAt: string | null
  // The close of the spec issue after the list ended. Null until tried.
  // `state` is `blocked` only when GitHub refused the write (a 403). It is
  // null after a write that failed for another reason, and the next tick
  // tries again. `note` says why the spec stays open or what the owner must
  // change.
  // `closedAt` is when the service closed it, null when it did not.
  // `failure` says why the last write failed: `denied` (a 403, the owner must
  // act) or `failed` (the next tick tries again). Null when none failed.
  // `readFailed`: the last read of the spec failed, and the next tick tries
  // again. It leaves the note and the failure as they were.
  specClose: {
    state: "commented" | "closed" | "kept" | "blocked" | null
    note: string | null
    closedAt: string | null
    failure: "denied" | "failed" | null
    readFailed: boolean
  } | null
  tickets: ApiTicket[]
}

// GET /api/ticket-lists?state=pending: the newest lists first.
// GET /api/ticket-lists?state=closed&recent=true: the closed lists that the
// Tickets card shows, the ones whose spec close is not settled and the ones
// that closed within the last day.
export type TicketListsResponse = { lists: ApiTicketList[] }

// POST /api/ticket-lists. A refused list gets 400, with one sentence per
// issue in the message.
export type ProposeTicketListRequest = {
  repository: string
  specIssue: number
  issues: number[]
}
export type ProposeTicketListResponse = { list: ApiTicketList }

// POST /api/ticket-lists/:id/answer. 409 when the version changed or the
// list was answered. 400 when the kept tickets do not fit the list.
export type AnswerTicketListRequest = {
  answer: "approve" | "deny"
  version: number
  note?: string
  /**
   * Approve only: the tickets to keep. The others leave the list as
   * cancelled. 400 when a kept ticket waits on a ticket of the list that is
   * left out. Absent: every ticket.
   */
  issues?: number[]
  /**
   * Approve only: the changed picks, by issue number (model pick spec 6).
   * 400 when a model is not one that the agent allows.
   */
  picks?: Record<string, { model: string; effort: Effort }>
}
export type AnswerTicketListResponse = { list: ApiTicketList }

// POST /api/ticket-lists/:id/tickets/:issue/pause (ticket loop spec 5.2).
export type PauseTicketRequest = { paused: boolean }
export type PauseTicketResponse = { list: ApiTicketList }

// POST /api/ticket-claims/retry and /api/ticket-claims/release: the owner's
// answer on a ticket at `needs_human` (spec 5.3). 404 for a ticket with no
// claim. 409 when the claim moved, when a check of the retry fails (the
// message says which, with the link of an open pull request), or when the
// loop has a live run. 502 when GitHub fails.
// POST /api/agents/:id/model-pick: the router's pick for the task of the
// start form (model pick spec 10). 404 for an agent with no modelPick, 429
// past 10 calls a minute for one agent.
export type ModelPickRequest = { input?: string; repository?: string }
export type ApiModelPick = {
  // Send it with the start as `modelPickId`.
  id: string
  model: string
  effort: Effort
  reason: string
  fallback: boolean
}
export type ModelPickResponse = { pick: ApiModelPick }

export type TicketClaimRequest = {
  repository: string
  issue: number
  attempt: number
  // Retry only: the model and the effort of the next attempt. With none, it
  // inherits the ones of the failed attempt (model pick spec 7).
  model?: string
  effort?: Effort
  // Retry only: `continue` goes on from the failed attempt, on a copy of its
  // workspace and a fork of its session. The default is `fresh` (retry from
  // a workspace spec 4.1). A continue that cannot run is a 409 with the code
  // `not_failed`, `no_session` or `workspace_gone`: retry it fresh then.
  from?: "continue" | "fresh"
  // Retry only: the spend cap of the new run in USD, from the cap of the
  // agent to 4 times it (retry from a workspace spec 3.4). A value out of
  // bounds is a 400.
  maxUsd?: number
}
export type TicketClaimResponse = { claim: ApiTicketClaim }

// A card for a blocker that closed with no merged pull request (spec 5.4).
export type ApiTicketCard = {
  id: string
  listId: string
  repository: string
  blocker: ApiTicketBlocker
  closeReason: "not_planned" | "duplicate" | "no_merged_pull_request"
  // `closed`: it ended with no answer, as the blocker opened again.
  state: "pending" | "answered" | "closed"
  // An answer names this version. A stale one gets 409.
  version: number
  answer: "release" | "cancel" | null
  note: string | null
  answeredAt: string | null
  createdAt: string
  // The tickets of the list that wait on the blocker, directly or through
  // others, in list order.
  dependents: number[]
}

// GET /api/ticket-cards?state=pending: the oldest cards first.
export type TicketCardsResponse = { cards: ApiTicketCard[] }

// POST /api/ticket-cards/:id/answer. Release marks the blocker done for its
// list. Cancel drops each ticket that waits on the blocker, directly or
// through others, and has no claim. 409 when the version
// changed or the card was answered.
export type AnswerTicketCardRequest = {
  answer: "release" | "cancel"
  version: number
  note?: string
}
export type AnswerTicketCardResponse = { card: ApiTicketCard }

// POST /api/attachments?name=<file name>, with the bytes of the file as the
// body and a Content-Length (interactive session spec 4.3). GET
// /api/attachments/:id gives the bytes back: an image with its type, every
// other file as a download. 404 when removed.
export type ApiAttachment = {
  id: string
  // The name from the browser. Show it as text only.
  name: string
  kind: "image" | "file"
  // The type that the service found in the first bytes. Null for a file.
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null
  bytes: number
  width: number | null
  height: number | null
  // The sweep removed the bytes (spec 8).
  removed: boolean
}
export type UploadAttachmentResponse = { attachment: ApiAttachment }

// The outcomes of the runs of one agent in a window (run outcomes spec 5.4).
// The window selects runs by their creation time, and every number comes
// from those runs. Times are milliseconds, cost is USD.
export type ApiAgentOutcomes = {
  agentId: string
  runs: {
    total: number
    succeeded: number
    failed: number
    cancelled: number
    // Queued, running or waiting.
    live: number
  }
  costUsd: number
  // Distinct pull requests of the runs, by their stored state. Unknown has
  // no stored state yet.
  pullRequests: {
    merged: number
    closed: number
    open: number
    unknown: number
  }
  // Null with no merged pull request.
  usdPerMergedPullRequest: number | null
  time: {
    queuedMs: number
    workedMs: number
    waitedOnOwnerMs: number
    waitedOnBudgetMs: number
    // Wall clock minus the four above: a stop of the service, a resume.
    otherMs: number
  }
  // Offered: runs with a handoff. Taken: offered runs that a run started
  // from, each counted once.
  handoffs: { offered: number; taken: number }
}

// GET /api/outcomes: each agent with a run in the window, removed agents
// too.
export type OutcomesResponse = {
  from: string
  to: string
  agents: ApiAgentOutcomes[]
}

// GET /api/agents/:id/outcomes.
export type AgentOutcomesResponse = {
  from: string
  to: string
  outcomes: ApiAgentOutcomes
}

// The Known issues screen (findings spec 5.8).

export type ApiFindingState = "open" | "known" | "fixed"

// One run that saw a finding (findings spec 5.2).
export type ApiFindingSighting = {
  runId: string
  // Null when the run is gone.
  runNumber: number | null
  agentId: string
  // ISO 8601.
  seenAt: string
  // What the report did to the finding.
  outcome: "new" | "repeat" | "reopened"
  pullRequest: number | null
  commit: string | null
  url: string | null
  detail: string | null
}

export type ApiFinding = {
  id: string
  kind: string
  // "owner/name", or null for a finding of no repository.
  repository: string | null
  signature: string
  title: string
  state: ApiFindingState
  // The number of sightings.
  count: number
  // ISO 8601.
  firstSeenAt: string
  lastSeenAt: string
  stateChangedAt: string
  // Why the state changed, such as "Ticket #301".
  stateNote: string | null
  // The ticket or the pull request that works on it.
  link: string | null
  reopenedCount: number
  // The handoff of the newest sighting run, while its offer is open. Null
  // when that run offers none, or the offer was taken, dismissed or is old.
  offer: {
    from: { runId: string; agentId: string; number: number }
    handoff: ApiRunHandoff
  } | null
}

// GET /api/findings. Takes `state` (a comma list of states, default
// open,known), `kind`, `repository` (or `none` for no repository) and
// `limit` (default 200, at most 500). The order is open, known, fixed, and
// in each state the newest sighting first. `counts` counts all findings,
// with no filter.
export type FindingsResponse = {
  findings: ApiFinding[]
  counts: Record<ApiFindingState, number>
}

// GET /api/findings/:id and PATCH /api/findings/:id. The sightings are
// newest first.
export type FindingResponse = {
  finding: ApiFinding
  sightings: ApiFindingSighting[]
}

// PATCH /api/findings/:id. Null clears the note or the link.
export type UpdateFindingRequest = {
  state?: ApiFindingState
  note?: string | null
  link?: string | null
}
