// The new thread page as plain data (thread screens spec 5.13, issue 06):
// the items of the repository chip, the picks before a thread exists,
// and the `thread.create` that Send makes. Pure, so `bun test` covers it.
import { effortOption } from "../protocol"
import { worktreeOf, type BranchPick } from "./branch-chip"
import { withEffort } from "./composer"
import { modelNameIn, modelRows } from "./providers"
import { projectFolder, repositoryLabel } from "./thread-turns"
import { deviceZone } from "./time-zone"
import { needsTrust } from "./trust"

import type {
  AttachmentRef,
  Command,
  ProviderInfo,
  Repository,
  RepositorySetup,
  ThreadPlace,
  ThreadSummary,
} from "../protocol"
import type { MakeId, PickView } from "./composer"

/** One item of the repository chip, keyed by its folder. */
export type RepositoryItem = {
  folder: string
  /** The `repository` of the place of the newest thread in the folder. */
  repository?: string
  /** The repository, else the last part of the folder path. */
  label: string
  /**
   * "No project": the thread runs in an empty folder of its own, in the
   * sandbox (no-folder threads spec 4.1). `folder` is then empty.
   */
  none?: true
}

/** The "No project" item of the repository chip. */
export const NO_FOLDER: RepositoryItem = {
  folder: "",
  label: "No project",
  none: true,
}

/**
 * The items of the repository chip: the project folder of each summary,
 * once, then each folder of the runner's list that no summary
 * names (thread screens issue 12). The folder of the thread with the newest
 * last entry comes first, as the owner used it last. A thread with no
 * folder gives no item, and a row whose folder is gone gives none.
 */
export function repositoryItems(
  summaries: readonly ThreadSummary[],
  rows: readonly Repository[] = [],
): RepositoryItem[] {
  const newest = new Map<string, ThreadSummary>()
  for (const summary of summaries) {
    const folder = projectFolder(summary.place)?.trim()
    if (folder === undefined || folder === "") continue
    const seen = newest.get(folder)
    if (seen === undefined || (summary.lastAt ?? 0) > (seen.lastAt ?? 0)) {
      newest.set(folder, summary)
    }
  }
  const items = [...newest.entries()]
    .toSorted(([, a], [, b]) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    .map(([folder, summary]) =>
      itemOf(folder, summary.place.repository ?? undefined),
    )
  const named = new Set(items.map((item) => item.folder))
  for (const row of rows) {
    if (!row.exists || named.has(row.folder)) continue
    named.add(row.folder)
    items.push(itemOf(row.folder, row.repository ?? undefined))
  }
  return items
}

/** The item of a folder, with the repository that it is a checkout of. */
export function itemOf(
  folder: string,
  repository: string | undefined,
): RepositoryItem {
  const name = repository?.trim()
  const place =
    name === undefined || name === ""
      ? { folder }
      : { folder, repository: name }
  return { ...place, label: repositoryLabel(place) ?? folder }
}

/** The item of a folder that "Choose a folder" gave: no repository. */
export function folderItem(folder: string): RepositoryItem {
  return { folder, label: repositoryLabel({ folder }) ?? folder }
}

/**
 * The place of `thread.create` for an item: its folder, and no branch.
 * "No project" has no folder and no repository.
 */
export function placeOf(item: RepositoryItem): ThreadPlace {
  if (item.none === true) return {}
  return item.repository === undefined
    ? { folder: item.folder }
    : { folder: item.folder, repository: item.repository }
}

/**
 * Why a provider starts no thread with "No project", or null (no-folder
 * threads spec 4.4). The item promises a sandboxed folder: Claude gives one
 * where its sandbox can start, and an ACP agent has no sandbox of its own.
 */
export function noFolderOff(
  provider: Pick<ProviderInfo, "kind" | "noSandbox"> | undefined,
): string | null {
  if (provider === undefined) return null
  if (provider.kind === "acp") return "This agent has no sandbox"
  return provider.noSandbox ?? null
}

/** What Send does first: the trust step, the setup step, or the start. */
export type SendStep = "trust" | "setup" | "start"

/**
 * The first step of a Send. A folder that the owner does not trust gets the
 * trust step, then a setup script that the owner has not approved gets the
 * setup step when the thread gets a new worktree: no other thread runs the
 * script. "No project" has neither: the thread starts in an empty folder.
 */
export function sendStep(
  item: RepositoryItem,
  trusted: readonly string[],
  setup: { setup: RepositorySetup } | null,
  pick: BranchPick,
): SendStep {
  if (item.none === true) return "start"
  if (needsTrust(item.folder, trusted)) return "trust"
  if (pick.worktree && setup !== null && !setup.setup.approved) return "setup"
  return "start"
}

/** Model ids, including the empty default, can occur under several providers. */
export function newThreadProviderPick(
  providers: readonly ProviderInfo[],
  provider: ProviderInfo,
): PickView {
  return {
    option: "provider",
    value: provider.id,
    label: provider.label,
    choices: providers.map(({ id, label }) => ({ value: id, label })),
    waiting: null,
  }
}

export function newThreadModePick(
  provider: ProviderInfo,
  mode: string | null,
): PickView {
  const value = mode ?? provider.defaultMode
  return {
    option: "permissionMode",
    value,
    label: provider.modes.find((m) => m.value === value)?.label ?? value,
    choices: provider.modes,
    waiting: null,
  }
}

export function newThreadModelPick(
  provider: ProviderInfo,
  model: string | null,
  effort?: string,
): PickView {
  const value = model ?? provider.defaultModel
  const current = provider.models.find((m) => m.value === value)
  return withEffort(
    {
      option: "model",
      value,
      label: modelNameIn(provider.models, value),
      choices: modelRows(provider.models, value),
      waiting: null,
    },
    effortOption(current, effort),
  )
}

export type NewThreadDraft = {
  /** The id of the runner that will own the thread. */
  runner: string
  place: ThreadPlace
  /** The checkout, or a new worktree. */
  pick: BranchPick
  /** What the branch chip showed (`expectsOf`). Absent: it did not show. */
  expects?: ThreadCreate["expects"]
  provider: ProviderInfo
  model: string
  effort?: string
  /** The picked mode, or the mode of the repository. Null: neither. */
  mode: string | null
  text: string
  /** The files of the first message, once they are at the runner. */
  attachments?: readonly AttachmentRef[]
}

export type ThreadCreate = Extract<Command, { type: "thread.create" }>

const uuid: MakeId = () => crypto.randomUUID()

const modeOf = ({ mode, provider }: NewThreadDraft): string =>
  mode ?? provider.defaultMode

/**
 * `thread.create` of a draft: a thread id that the app makes, the runner,
 * the place, the provider of the model, the model, a mode and the first
 * message. A draft with no mode names the default mode of the provider (spec
 * 5.14). A provider whose modes the app does not know names none: the runner
 * takes the default of the agent (protocol 5.20).
 */
export function createCommand(
  draft: NewThreadDraft,
  makeId: MakeId = uuid,
): ThreadCreate {
  const { provider, attachments = [] } = draft
  const mode = modeOf(draft)
  const worktree = worktreeOf(draft.pick)
  return {
    type: "thread.create",
    id: makeId(),
    thread: makeId(),
    runner: draft.runner,
    place: draft.place,
    ...(worktree === undefined ? {} : { worktree }),
    ...(draft.expects === undefined ? {} : { expects: draft.expects }),
    provider: provider.id,
    model: draft.model,
    ...(draft.effort ? { effort: draft.effort } : {}),
    ...(mode === "" ? {} : { permissionMode: mode }),
    message: {
      id: makeId(),
      text: draft.text.trim(),
      ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
      ...deviceZone(),
    },
  }
}

/**
 * True when a kept `thread.create` holds the same draft. `expects` is no part
 * of it: a command id with another body is refused.
 */
function sameDraft(kept: ThreadCreate, draft: NewThreadDraft): boolean {
  const { provider, attachments = [] } = draft
  const files = kept.message.attachments ?? []
  const worktree = worktreeOf(draft.pick)
  return (
    kept.runner === draft.runner &&
    kept.place.folder === draft.place.folder &&
    kept.place.repository === draft.place.repository &&
    (kept.worktree === undefined) === (worktree === undefined) &&
    kept.worktree?.base === worktree?.base &&
    kept.provider === provider.id &&
    kept.model === draft.model &&
    kept.effort === draft.effort &&
    (kept.permissionMode ?? "") === modeOf(draft) &&
    kept.message.text === draft.text.trim() &&
    files.length === attachments.length &&
    files.every((file, at) => {
      const other = attachments[at]
      return file.id === other?.id && file.name === other.name
    })
  )
}

/**
 * The `thread.create` of a Send. A send that failed may have reached the
 * runner, so while the draft stays the same, the next Send sends the kept
 * command again, with its ids: the runner answers a command id it knows
 * with its kept receipt, and starts no second thread. A changed draft makes
 * a new command.
 */
export function createOrRetry(
  kept: ThreadCreate | null,
  draft: NewThreadDraft,
  makeId: MakeId = uuid,
): ThreadCreate | null {
  if (!draft.provider.ready) return null
  return kept !== null && sameDraft(kept, draft)
    ? kept
    : createCommand(draft, makeId)
}
