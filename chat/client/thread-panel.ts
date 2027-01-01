// The view model of the thread panel (thread screens spec 5.7, issue 05):
// the pull requests with their open card, the changes, the child threads,
// and the details (spent and context). Pure: no React, no DOM, no clock.
// The panel in the web app draws what these functions give.
import { commitShaSchema, copiedOf, isCopied, spentOf } from "../protocol"
import { pullRequestStatus, type PullRequestView } from "./owner-label"
import { runningTurnOf } from "./thread-turns"
import { shortAge } from "./threads/band"
import { byStart } from "./threads/tree"

import type {
  Entry,
  GithubSignIn,
  PlaceChanges,
  PlaceFile,
  StepStartEvent,
  StepUsageEvent,
  ThreadPlace,
  ThreadSpent,
  ThreadTask,
} from "../protocol"
import type { ThreadRow } from "./threads/gaps"

// --- Pull requests ------------------------------------------------------------

/** The state of one pull request in the panel. */
export type PullRequestPanelState =
  | "waits-on-you"
  | "agent-fixing"
  | "ready"
  | "running"
  | "merged"
  | "closed"

/** The turn that runs, and who sent the message that started it. */
export type RunningTurn = { id: string; from: unknown }

/** The turn that runs and the sender of its first message, or null. */
export function runningTurnStart(
  entries: readonly {
    turn?: string | null
    event: { type: string; from?: unknown }
  }[],
): RunningTurn | null {
  const id = runningTurnOf(entries)
  if (id === null) return null
  // One message starts a turn. A steer of the owner is no `user.message`.
  const first = entries.find(
    (entry) => entry.turn === id && entry.event.type === "user.message",
  )
  return { id, from: first?.event.from }
}

/**
 * The turn of the fix notice of a pull request while it runs, or null: the
 * turn that runs started with the notice of the watch for this pull
 * request. A turn that the owner started is never a fix turn.
 */
export function fixTurnOf(
  pr: PullRequestView,
  running: RunningTurn | null,
): string | null {
  const from = running?.from
  if (running === null || typeof from !== "object" || from === null) return null
  const watch = from as {
    kind?: unknown
    repository?: unknown
    number?: unknown
  }
  if (watch.kind !== "watch" || watch.number !== pr.number) return null
  if (
    pr.repository !== undefined &&
    typeof watch.repository === "string" &&
    watch.repository.toLowerCase() !== pr.repository.toLowerCase()
  )
    return null
  return running.id
}

/**
 * The state of a pull request. A failed check is "agent-fixing" only while
 * the fix turn of its notice runs, as `ownerOf` says "Agent fixing" only
 * then: once the fix stops, or while another turn runs, the failed check
 * waits on the owner.
 */
export function pullRequestPanelState(
  pr: PullRequestView,
  fixTurn: string | null,
): PullRequestPanelState {
  if (pr.state === "merged") return "merged"
  if (pr.state === "closed") return "closed"
  const status = pullRequestStatus(pr)
  if (status === "failed") {
    return pr.fixer === "agent" && fixTurn !== null
      ? "agent-fixing"
      : "waits-on-you"
  }
  return status
}

/** The command of the card, bound to the repository and commit on screen. */
export function pullRequestAction({
  pr,
  state,
}: Pick<PullRequestItem, "pr" | "state">) {
  if (pr.state !== "open" || !pr.repository) return null
  const target = { repository: pr.repository, number: pr.number }
  if (pr.mergeWhenGreen)
    return { type: "pr.merge", ...target, when: "off" } as const
  if (pr.draft) return { type: "pr.ready", ...target } as const
  if (state !== "ready" && state !== "running") return null
  if (
    !pr.head ||
    !commitShaSchema.safeParse(pr.head).success ||
    pr.merge === "conflicts"
  )
    return null
  const green =
    state === "running" ||
    pr.merge === "blocked" ||
    pr.checks.some((c) => c.state !== "passed")
  return {
    type: "pr.merge",
    ...target,
    when: green ? "green" : "now",
    head: pr.head,
  } as const
}

/** The short state of a compact row: "Agent fixing", "Waits on you". */
export function pullRequestRowWord(state: PullRequestPanelState): string {
  switch (state) {
    case "waits-on-you":
      return "Waits on you"
    case "agent-fixing":
      return "Agent fixing"
    case "running":
      return "Checks run"
    case "ready":
      return "Ready"
    case "merged":
      return "Merged"
    case "closed":
      return "Closed"
  }
}

/**
 * The order that picks the open card (spec 5.7): a failed check that waits
 * on the owner, then one that the agent fixes, then a pull request that is
 * ready, then one whose checks run.
 */
const PICK_ORDER: readonly PullRequestPanelState[] = [
  "waits-on-you",
  "agent-fixing",
  "ready",
  "running",
]

/** A pull request of the panel with its state. */
export type PullRequestItem = {
  pr: PullRequestView
  state: PullRequestPanelState
  /** The fix turn of this pull request while it runs: "Stop the fix" cancels it. */
  fixTurn: string | null
}

export type PullRequestPanel = {
  /** Each pull request of the thread, merged ones too. */
  count: number
  /** The open pull requests by their state, for the sum of the head. */
  failing: number
  checking: number
  ready: number
  /** The pull request of the open card, or null with no open one. */
  open: PullRequestItem | null
  /**
   * The open pull requests in their order. The one of the open card keeps
   * its place here (round 12): the panel draws it as the card.
   */
  items: PullRequestItem[]
  /** The merged pull requests, which fold into "N merged". */
  merged: PullRequestItem[]
  /**
   * The merged ones show open: no open pull request is left, so the fold
   * would hide the whole list.
   */
  mergedOpen: boolean
}

/**
 * The pull requests of a thread as the panel lists them. `picked` is the
 * number that the owner opened with a click; it wins while it is open.
 * `running` is the turn of the thread that runs now, from
 * `runningTurnStart`. A closed pull request that was not merged leaves the
 * list.
 */
export function pullRequestPanel(
  prs: readonly PullRequestView[],
  {
    picked = null,
    running,
  }: { picked?: number | null; running: RunningTurn | null },
): PullRequestPanel {
  const items = (state: PullRequestView["state"]) =>
    prs
      .filter((pr) => pr.state === state)
      .map((pr) => {
        const fixTurn = fixTurnOf(pr, running)
        return { pr, state: pullRequestPanelState(pr, fixTurn), fixTurn }
      })
  const open = items("open")
  const merged = items("merged")
  let card: PullRequestItem | null =
    picked === null
      ? null
      : (open.find((item) => item.pr.number === picked) ?? null)
  for (const state of PICK_ORDER) {
    if (card !== null) break
    card = open.find((item) => item.state === state) ?? null
  }
  const count = (...which: PullRequestPanelState[]) =>
    open.filter((item) => which.includes(item.state)).length
  return {
    count: open.length + merged.length,
    failing: count("waits-on-you", "agent-fixing"),
    checking: count("running"),
    ready: count("ready"),
    open: card,
    items: open,
    merged,
    mergedOpen: open.length === 0,
  }
}

/** The color of a part of a line: a failed, a passed or a running thing. */
export type Tone = "fail" | "pass" | "live" | null

/** A part of a line with its color. */
export type TonedPart = { text: string; tone: Tone }

/** The sum at the end of the head: "1 failing", "1 checking", "1 ready". */
export function pullRequestSum(panel: PullRequestPanel): TonedPart[] {
  const parts: TonedPart[] = []
  if (panel.failing > 0) {
    parts.push({ text: `${panel.failing} failing`, tone: "fail" })
  }
  if (panel.checking > 0) {
    parts.push({ text: `${panel.checking} checking`, tone: null })
  }
  if (panel.ready > 0) parts.push({ text: `${panel.ready} ready`, tone: null })
  return parts
}

/**
 * The line that sums the checks of a pull request, in parts with a color:
 * "e2e failed" and "3 of 4 pass", "3 of 4 pass" and "e2e runs", "All 4
 * checks pass", or null with no check. The panel joins the parts with " · ".
 */
export function checkLine(pr: PullRequestView): TonedPart[] | null {
  const { checks } = pr
  if (checks.length === 0) return null
  const passed = checks.filter((check) => check.state === "passed").length
  const failed = checks.find((check) => check.state === "failed")
  const running = checks.find((check) => check.state === "running")
  const of: TonedPart = {
    text: `${passed} of ${checks.length} pass`,
    tone: null,
  }
  if (failed !== undefined) {
    return [{ text: `${failed.name} failed`, tone: "fail" }, of]
  }
  if (running !== undefined) {
    return [of, { text: `${running.name} runs`, tone: null }]
  }
  return [
    {
      text:
        checks.length === 1
          ? "The check passes"
          : `All ${checks.length} checks pass`,
      tone: "pass",
    },
  ]
}

/**
 * The owner box of the open card (spec 5.7), from its state. Null for a
 * pull request with no failed check.
 */
export function fixBox(
  pr: PullRequestView,
  state: PullRequestPanelState,
): { who: "agent" | "you"; lead: string; text: string } | null {
  if (state === "agent-fixing") {
    const of = pr.triesLimit === null ? "" : ` of ${pr.triesLimit}`
    const tries = pr.tries > 0 ? ` Try ${pr.tries}${of}.` : ""
    return {
      who: "agent",
      lead: "The agent fixes it now.",
      text: `${tries.trim()} You can leave it.`.trim(),
    }
  }
  if (state === "waits-on-you") {
    const tries = pr.tries === 1 ? "1 try" : `${pr.tries} tries`
    return {
      who: "you",
      lead: "It waits on you.",
      text:
        pr.tries > 0
          ? `The agent stopped after ${tries}.`
          : "No agent fixes it.",
    }
  }
  return null
}

// --- Changes ------------------------------------------------------------------

/** One changed file of the place of a thread. */
export type ChangedFile = {
  /** The path from the root of the place. */
  path: string
  added: number
  removed: number
  /** The file is new. */
  isNew: boolean
  /** The file is gone. */
  isDeleted: boolean
  /** A binary file: no line counts. */
  binary: boolean
  /** A file whose lines the runner did not count, new or not: no line counts. */
  uncounted: boolean
  /** The branch view only: the file has changes that are not committed. */
  uncommitted: boolean
  /**
   * The name is not UTF-8, starts with `"` or holds a control byte: `path`
   * is as git quotes it.
   */
  unreadable: boolean
  /** The runner cannot search the folder of the file: it cannot open. */
  unsearchable: boolean
  /** With `unsearchable`: the index lacks the file, so a commit removes it. */
  stagedRemoval: boolean
  /** The deleted file that this new one came from, and the lines between. */
  moved?: PlaceFile["moved"]
}

/**
 * An owner commit can take the file (owner git spec 5.2): its name is valid
 * text, and git can stat it, or its change is a staged removal that needs
 * no stat. The commit dialog lists only these files.
 */
export function committable(file: ChangedFile): boolean {
  return !file.unreadable && (!file.unsearchable || file.stagedRemoval)
}

/**
 * The views of the changes (thread screens spec 5.7): the branch against
 * its base branch, or the work that is not committed.
 */
export type ChangesView = "branch" | "uncommitted"

/** The changes of one view, as the panel lists them. */
export type ThreadChanges = {
  files: readonly ChangedFile[]
  /** The files past the cap of the runner. */
  more: number
}

/**
 * The changes of the place of a thread, with the views that it has. `reading`:
 * the source has no successful read yet. The panel shows a skeleton,
 * then a retry notice if the wait continues.
 */
export type ChangesPanel =
  | { reading: true }
  | {
      reading: false
      /** The view that the list shows. */
      view: ChangesView
      /** The views that the switch offers: none when the place has one view. */
      views: readonly ChangesView[]
      /** The base branch of the branch view, or null with no branch view. */
      base: string | null
      list: ThreadChanges
      /** The text of an empty list. */
      empty: string
    }

const NO_FILES: ThreadChanges = { files: [], more: 0 }

const NO_CHANGES = "No changes yet."

function fileOf(file: PlaceFile): ChangedFile {
  return {
    path: file.path,
    added: file.added,
    removed: file.removed,
    isNew: file.new === true,
    isDeleted: file.deleted === true,
    binary: file.binary === true,
    uncounted: file.uncounted === true,
    uncommitted: file.uncommitted === true,
    unreadable: file.unreadable === true,
    unsearchable: file.unsearchable === true,
    stagedRemoval: file.stagedRemoval === true,
    ...(file.moved === undefined ? {} : { moved: file.moved }),
  }
}

/**
 * The changes of a thread from the `changes` field of its state. The
 * branch view shows first (as Vibe Kanban, Claude Code desktop and Cursor
 * do, so a commit does not empty it). `picked` is the view that the owner
 * picked; a place with no base branch has the uncommitted view only. No
 * state yet, or `"reading"`, means the first read is pending. A state with
 * no field (no git, or a source that does not read changes) gives an empty list.
 */
export function changesPanel(
  changes: PlaceChanges | "reading" | undefined,
  picked: ChangesView | null = null,
): ChangesPanel {
  if (changes === "reading") return { reading: true }
  if (changes === undefined) {
    return {
      reading: false,
      view: "uncommitted",
      views: [],
      base: null,
      list: NO_FILES,
      empty: NO_CHANGES,
    }
  }
  const { branch, uncommitted } = changes
  if (branch === undefined) {
    return {
      reading: false,
      view: "uncommitted",
      views: [],
      base: null,
      list: { files: uncommitted.files.map(fileOf), more: uncommitted.more },
      empty: NO_CHANGES,
    }
  }
  const view = picked ?? "branch"
  const shown = view === "branch" ? branch : uncommitted
  return {
    reading: false,
    view,
    views: ["branch", "uncommitted"],
    base: branch.base,
    list: { files: shown.files.map(fileOf), more: shown.more },
    // "Each change is committed" only when the branch has changes.
    empty:
      view === "uncommitted" && branch.files.length > 0
        ? "Each change is committed."
        : NO_CHANGES,
  }
}

/**
 * The branch lines under the Changes head: the name, and one line with its
 * commits past the base and where the thread works. `name` is null when no
 * branch is checked out, and `none` is then the line in its place.
 */
export type BranchLines = {
  name: string | null
  none?: string
  detail: string
}

/**
 * Before the first read, the place of the thread says what it can. Null when
 * nothing names a branch yet, or the folder has no git.
 */
export function branchLines(
  changes: PlaceChanges | "reading" | undefined | null,
  place: Pick<ThreadPlace, "branch" | "worktree"> | undefined,
): BranchLines | null {
  if (changes === undefined) return null
  const read = changes === null || changes === "reading" ? null : changes
  const name = read === null ? place?.branch : read.current
  if (read === null && name === undefined) return null
  const where =
    read?.linked === true || place?.worktree !== undefined
      ? "in a worktree"
      : "in the checkout"
  const past = read === null ? null : commitsWords(read)
  return {
    name: name ?? null,
    ...(name === undefined && {
      none:
        read?.rebasing === undefined
          ? "No branch checked out"
          : `Rebasing ${read.rebasing}`,
    }),
    detail:
      past === null
        ? `${where[0]?.toUpperCase()}${where.slice(1)}`
        : `${past} · ${where}`,
  }
}

function commitsWords({ branch, current, unborn }: PlaceChanges) {
  if (unborn === true) return "No commits yet"
  if (branch?.commits === undefined) return null
  // On `main` itself the base is `origin/main`, and its whole name shows.
  const short = branch.base.replace(/^origin\//, "")
  const base = short === current ? branch.base : short
  if (branch.commits === 0) return `No commits ahead of ${base}`
  return `${branch.commits} ${branch.commits === 1 ? "commit" : "commits"} ahead of ${base}`
}

export function changesSum(changes: ThreadChanges): {
  added: number
  removed: number
} {
  let added = 0
  let removed = 0
  for (const file of changes.files) {
    added += file.added
    removed += file.removed
  }
  return { added, removed }
}

/** The name and the folder of a path: `split.ts` and `src/race`. */
export function splitPath(path: string): { name: string; folder: string } {
  const cut = path.lastIndexOf("/")
  return cut < 0
    ? { name: path, folder: "" }
    : { name: path.slice(cut + 1), folder: path.slice(0, cut) }
}

// --- The owner's git step -----------------------------------------------------

/**
 * The stable ids of the owner's git steps (owner git spec 5.1), in the form
 * of the ids of `web/src/lib/keys.ts`. They bind no key, so that table has
 * no row for them.
 */
export type GitStepId = "git-commit" | "git-push" | "pr-create"

const STEP_LABEL: Readonly<Record<GitStepId, string>> = {
  "git-commit": "Commit",
  "git-push": "Push",
  "pr-create": "Create PR",
}

const STEP_WAITS: Readonly<Record<GitStepId, string>> = {
  "git-commit": "The agent is working. You can commit when the turn ends.",
  "git-push": "The agent is working. You can push when the turn ends.",
  "pr-create":
    "The agent is working. You can create the pull request when the turn ends.",
}

/** The line in place of the step when a changed path has a git filter. */
export const FILTERED_LINE =
  "A changed file uses a git filter, so commit it from a terminal."

/** Why a place with work to ship has no git step. */
export type GitBlock = "operation" | "filtered" | "base" | "detached" | "unborn"

/**
 * The git step of the Changes head (owner git spec 5.1 and 5.5).
 * - none: no step. The place has no git, has an open pull request (the
 *   "Open PR" link shows), has nothing to do, or has only a push or a pull
 *   request left with no `origin` on github.com, or with no sign-in of `gh`.
 *   The pull request card then says why.
 * - blocked: there is work to ship, and no button of the app can ship it.
 *   The line shows in place of the step, and says why and the way out. A
 *   merge or a rebase is in progress (with or without changed files), a
 *   changed path has a git filter (decision 6.2.2), the base branch or no
 *   branch is checked out, or the branch has no commit yet.
 * - step: the next step, with the `head` that its command sends back.
 *   `waits` is the line under the step while a turn runs: the step then
 *   shows at half opacity and does not act.
 */
export type GitStep =
  | { kind: "none" }
  | { kind: "blocked"; by: GitBlock; line: string }
  | {
      kind: "step"
      id: GitStepId
      label: string
      head: string
      waits: string | null
    }

const NO_STEP: GitStep = { kind: "none" }

/** The files of a view, with those past its cap. */
const filesIn = (list: { files: readonly unknown[]; more: number }) =>
  list.files.length + list.more

/**
 * The step of a place with no `head`: the runner refuses an owner commit
 * and push there. With changed files, or commits past the base branch, the
 * line says why.
 */
function headlessStep(changes: PlaceChanges): GitStep {
  const { uncommitted, branch, current, unborn } = changes
  const work =
    filesIn(uncommitted) > 0 || (branch !== undefined && filesIn(branch) > 0)
  if (!work) return NO_STEP
  if (unborn === true)
    return {
      kind: "blocked",
      by: "unborn",
      line: "This branch has no commit yet. Make the first one from a terminal.",
    }
  if (current === undefined)
    return {
      kind: "blocked",
      by: "detached",
      line: "No branch is checked out. Make one for this work with git switch -c <name>.",
    }
  return {
    kind: "blocked",
    by: "base",
    line: `Commit and Push are off on ${current}. Make a branch for this work with git switch -c <name>.`,
  }
}

/**
 * The next git step of a place. `busy`: the session state is `running` or
 * `waiting`. `openPullRequest`: the thread has an open pull request.
 * `mergedHeads`: the head commits of its merged pull requests. After a
 * squash merge the branch view still lists files, so a head that a merged
 * pull request holds gets no "Create PR". `github`: the sign-in of `gh` on
 * the machine of the thread. With none, only the commit can work.
 */
export function gitStep(
  changes: PlaceChanges | "reading" | undefined | null,
  {
    busy,
    openPullRequest,
    github,
    mergedHeads = [],
  }: {
    busy: boolean
    openPullRequest: boolean
    github: GithubSignIn | "unknown"
    mergedHeads?: readonly string[]
  },
): GitStep {
  if (changes === null || changes === undefined || changes === "reading")
    return NO_STEP
  if (openPullRequest) return NO_STEP
  const { head, ahead = 0, operation } = changes
  if (operation !== undefined)
    return {
      kind: "blocked",
      by: "operation",
      line: `A ${operation} is in progress. Finish it from a terminal first.`,
    }
  if (head === undefined) return headlessStep(changes)
  const { uncommitted, branch } = changes
  let id: GitStepId
  // Only a row that the commit dialog lists keeps the commit step: a
  // staged edit in a closed folder alone would open a dialog of 0 files.
  if (
    uncommitted.files.some((file) => committable(fileOf(file))) ||
    uncommitted.more > 0
  ) {
    if ((changes.filtered?.length ?? 0) > 0)
      return { kind: "blocked", by: "filtered", line: FILTERED_LINE }
    id = "git-commit"
  } else if (
    changes.offGithub === true ||
    github === "signed_out" ||
    github === "missing"
  )
    return NO_STEP
  else if (ahead > 0) id = "git-push"
  // With nothing to commit or push, the branch view lists the commits
  // ahead of the base branch.
  else if (
    branch !== undefined &&
    branch.files.length + branch.more > 0 &&
    !mergedHeads.includes(head)
  )
    id = "pr-create"
  else return NO_STEP
  return {
    kind: "step",
    id,
    label: STEP_LABEL[id],
    head,
    waits: busy ? STEP_WAITS[id] : null,
  }
}

/**
 * The title of the commit dialog (owner git spec 5.2): "Commit 4 files",
 * and "Commit 4 of 5 files" once the owner unticks one.
 */
export function commitTitle(ticked: number, total: number): string {
  if (ticked === total)
    return `Commit ${total} ${total === 1 ? "file" : "files"}`
  return `Commit ${ticked} of ${total} ${total === 1 ? "file" : "files"}`
}

/**
 * The line under a draft (owner git spec 5.4): what the model read, and the
 * files whose text it did not read in full. Null while the draft runs.
 */
export function draftLine(
  draft: {
    kind: "commit" | "pr"
    state: "drafting" | "ready" | "failed"
    paths?: readonly string[]
    cut?: readonly string[]
    model?: string
  },
  modelName: (id: string) => string,
): string | null {
  if (draft.state === "drafting") return null
  if (draft.state === "failed")
    return draft.kind === "commit"
      ? "The draft failed. Write the message yourself."
      : "The draft failed. Write the title and the body yourself."
  const model = draft.model === undefined ? "a model" : modelName(draft.model)
  const count = draft.paths?.length ?? 0
  const from =
    draft.kind === "pr"
      ? "the commits of the branch"
      : count === 1
        ? "the ticked file"
        : `the ${count} ticked files`
  const cut = draft.cut ?? []
  const cutText =
    cut.length === 0
      ? ""
      : cut.length === 1
        ? ` It read only part of ${cut[0]}.`
        : ` It read only part of ${cut[0]} and ${cut.length - 1} more ${cut.length === 2 ? "file" : "files"}.`
  return `Drafted by ${model} from ${from}.${cutText}`
}

// --- Child threads ------------------------------------------------------------

/**
 * The child threads of a thread: the summaries whose `parent` is it, the
 * oldest start first, as in the sidebar (thread tools spec 5.7). `GET
 * /v1/threads` has no filter by parent, so this reads the joined list.
 */
export function childThreadsOf(
  summaries: Iterable<ThreadRow>,
  thread: string,
): ThreadRow[] {
  return [...summaries]
    .filter((summary) => summary.parent === thread)
    .toSorted(byStart)
}

/**
 * The turn that "Stop" of a child row cancels: the active turn of the
 * summary of the child (spec 5.7), while the child runs or waits. Null when
 * the summary names no turn: then the panel cannot send Stop.
 */
export function childStopTurn(
  child: Pick<ThreadRow, "state" | "turn">,
): string | null {
  if (child.state !== "running" && child.state !== "waiting") return null
  return child.turn === undefined || child.turn === "" ? null : child.turn
}

// --- Background tasks ---------------------------------------------------------

/** One row of "Background tasks" (thread screens issue 13). */
export type TaskRow = {
  id: string
  /** `shell` or `agent`, or null for a kind that the app does not know. */
  kind: "shell" | "agent" | null
  description: string
  /** The age from the start of the task: "12s", "4m". */
  age: string
  /** The owner sent `task.stop`, and the summary still lists the task. */
  stopping: boolean
}

/**
 * The rows of the live tasks of a thread, in the order of the summary.
 * `stopping` holds the ids whose stop went: such a row shows as pending
 * until the summary drops the task. `now` is on the clock of the runner.
 */
export function taskRows(
  tasks: readonly ThreadTask[] | undefined,
  stopping: ReadonlySet<string>,
  now: number,
): TaskRow[] {
  return (tasks ?? []).map((task) => ({
    id: task.id,
    kind: task.kind === "shell" || task.kind === "agent" ? task.kind : null,
    description: task.description,
    age: shortAge(now - task.startedAt),
    stopping: stopping.has(task.id),
  }))
}

/**
 * The stops that still wait for the summary to drop their task. A task that
 * the list of the summary no longer holds leaves the set, so the set never
 * grows. A summary with no list has no live task: the runner leaves `tasks`
 * out then. The panel drops a stop that waits past its deadline.
 */
export function keptStops(
  stopping: ReadonlySet<string>,
  tasks: readonly ThreadTask[] | undefined,
): ReadonlySet<string> {
  const live = new Set((tasks ?? []).map((task) => task.id))
  const kept = [...stopping].filter((id) => live.has(id))
  return kept.length === stopping.size ? stopping : new Set(kept)
}

/** "1 task", "2 tasks": the mark of a thread with live tasks, or null. */
export function taskMark(
  tasks: readonly ThreadTask[] | undefined,
): string | null {
  const count = tasks?.length ?? 0
  if (count === 0) return null
  return count === 1 ? "1 task" : `${count} tasks`
}

// --- Spent --------------------------------------------------------------------

/** The parts of a log entry that the details read. */
type PanelEntry = { event: { type: string } }

function isStepStart(event: { type: string }): event is StepStartEvent {
  return event.type === "step.start"
}

function isStepUsage(event: { type: string }): event is StepUsageEvent {
  return event.type === "step.usage"
}

/**
 * What the thread spent, for the Spent row. The `spent` of the summary
 * (protocol 5.17) holds the whole thread, so a view that holds only a tail
 * shows it from the first frame, and the number stays when a page loads.
 * A source with no `spent` gets the same fold of the log, once the log
 * reaches `seq` 1. Null: the view cannot know it yet.
 */
export function threadSpent(
  summary: ThreadSpent | undefined,
  entries: readonly Pick<Entry, "seq" | "event">[],
  tail: boolean,
): ThreadSpent | null {
  if (summary !== undefined) return summary
  if (tail) return null
  // The first thread spent what a branch copied from it.
  const copied = copiedOf(entries)
  return spentOf(
    entries.filter((e) => !isCopied({ copied }, e)).map((e) => e.event),
  )
}

/** "$0.84 · 3 steps". A thread with no cost leaves the dollars out. */
export function spentText(spent: ThreadSpent): string {
  const parts = [
    spent.usd === null ? null : formatUsd(spent.usd),
    stepsText(spent.steps),
  ].filter((part) => part !== null)
  return parts.length === 0 ? "None" : parts.join(" · ")
}

/** "3 steps", "1 step". Null for no step: a plain text reply has none. */
export function stepsText(steps: number): string | null {
  if (steps === 0) return null
  return `${steps} ${steps === 1 ? "step" : "steps"}`
}

/** "$0.84": cents, or "<$0.01" for a cost above 0 that rounds to none. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return "<$0.01"
  return `$${usd.toFixed(2)}`
}

// --- Context ------------------------------------------------------------------

/**
 * The context window of each model, in tokens. The drivers spec owns the
 * list of models and their limits (spec 5.14). Until it gives them, this
 * one constant does.
 */
export const CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  "claude-fable-5-2": 1_000_000,
  "claude-opus-5-5": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  "claude-haiku-5-5": 200_000,
}

/** The window of a model, or null for a model that the table does not know. */
export function contextWindowOf(model: string | null): number | null {
  if (model === null) return null
  // A model id with a context suffix, as `claude-opus-5-5[1m]`.
  return CONTEXT_WINDOWS[model.replace(/\[.*\]$/, "")] ?? null
}

/** At this share of the window or more, the bar turns to the warning color. */
export const CONTEXT_WARN = 0.8

/**
 * The tokens in the context of the main thread now (spec 5.7): the input,
 * cache read and cache creation tokens of the last `step.usage` whose input
 * or cache tokens are above 0, and whose `step.start` has no
 * `parentToolUseId`. The mapper gives these tokens only to the first step
 * of a model call, so a later step of the call shows 0 and does not count.
 * The output tokens are not in the context of the next call's input count,
 * so they do not count either. Null before the first such step.
 */
export function contextUsed(entries: readonly PanelEntry[]): number | null {
  const subagent = new Set<number>()
  let used: number | null = null
  for (const { event } of entries) {
    if (isStepStart(event) && event.parentToolUseId !== undefined) {
      subagent.add(event.step)
    } else if (isStepUsage(event) && !subagent.has(event.step)) {
      const tokens =
        event.inputTokens + event.cacheReadTokens + event.cacheCreationTokens
      if (tokens > 0) used = tokens
    }
  }
  return used
}

export type ContextUse = {
  used: number
  /** The window of the model, or null when the table does not know it. */
  window: number | null
  /** The share of the window, from 0 to 1, or null with no window. */
  share: number | null
  /** The share is at `CONTEXT_WARN` or more. */
  warn: boolean
}

export function contextUse(
  entries: readonly PanelEntry[],
  model: string | null,
): ContextUse | null {
  const used = contextUsed(entries)
  if (used === null) return null
  const window = contextWindowOf(model)
  const share = window === null ? null : Math.min(1, used / window)
  return { used, window, share, warn: share !== null && share >= CONTEXT_WARN }
}

/** "412k", "1M", "950": a count of tokens, short. */
export function formatTokens(tokens: number): string {
  if (tokens >= 999_500) {
    // 999 500 rounds to "1M", not "1.0M".
    return `${Number((tokens / 1_000_000).toFixed(1))}M`
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`
  return String(tokens)
}
