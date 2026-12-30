// The repository list of the fake runner (thread screens issue 12):
// `GET` and `POST /v1/repositories` and `PATCH /v1/repositories/:id`, as
// `runner/server/server.ts` serves them, and the trust check of `thread.create` (`runner/thread/host.ts`).
// The folder of each fixture thread starts with a mark, as the first start
// of the runner marks the folder of each old thread.
import {
  REFUSAL,
  repositoryAddSchema,
  repositoryPatchSchema,
  type Command,
  type Receipt,
  type Repository,
  type SetupStep,
} from "@jrnxf/tiller/chat/protocol"

import { GIT_COMMANDS_FOLDER } from "./git-commands"
import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

const lists = new WeakMap<FakeStore, Repository[]>()

function listOf(store: FakeStore): Repository[] {
  let list = lists.get(store)
  if (list === undefined) {
    const folders = new Set<string>()
    for (const summary of store.summaries()) {
      const folder = summary.place.folder?.trim()
      if (folder) folders.add(folder)
    }
    // The fixture repository of the git command approvals.
    folders.add(GIT_COMMANDS_FOLDER)
    list = [...folders].map((folder) => row(folder, null, true))
    lists.set(store, list)
  }
  return list
}

function row(
  folder: string,
  repository: string | null,
  trust: boolean,
): Repository {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    folder,
    repository,
    trusted: trust,
    addedAt: now,
    trustedAt: trust ? now : null,
    exists: true,
    // The settings of the owner name this model, and no folder has its own.
    defaults: { claude: { model: "claude-opus-5-5" } },
  }
}

/** True when a mark covers the folder: its own, or one of a folder above. */
function covered(list: readonly Repository[], folder: string): boolean {
  return list.some(
    (one) =>
      one.trusted &&
      (folder === one.folder || folder.startsWith(`${one.folder}/`)),
  )
}

/**
 * The refusal of `thread.create` in a folder with no mark, as the runner
 * gives it. Null when a mark covers the folder, or the place has none.
 */
export function untrustedCreate(
  store: FakeStore,
  command: Extract<Command, { type: "thread.create" }>,
): Receipt | null {
  const folder = command.place.folder?.trim()
  if (!folder || covered(listOf(store), folder)) return null
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: REFUSAL.folderUntrusted,
      message:
        "This folder is not trusted. Trust it on the machine that runs the agents.",
    },
  }
}

/** Marks each folder, so a check starts a thread with no trust step. */
export function trustAll(store: FakeStore): void {
  const list = listOf(store)
  if (!covered(list, "/")) list.push(row("/", null, true))
}

/**
 * Gives a folder a mark and a setup script, for a dev check of the trust
 * and setup dialogs (runner issue 30). The hash is a made-up one: a new
 * set of steps gets a new hash, as on the runner.
 */
export function setRepository(
  store: FakeStore,
  folder: string,
  options: { trusted: boolean; steps?: SetupStep[]; approved?: boolean },
): void {
  const list = listOf(store)
  const steps = options.steps ?? []
  const next: Repository = {
    ...row(folder, null, options.trusted),
    setup:
      steps.length === 0
        ? null
        : {
            hash: `fake-${JSON.stringify(steps).length}-${steps.length}`,
            steps,
            approved: options.approved ?? false,
          },
  }
  const at = list.findIndex((one) => one.folder === folder)
  if (at === -1) list.push(next)
  else list[at] = next
}

async function patch(
  request: Request,
  store: FakeStore,
  id: string,
): Promise<Response> {
  const list = listOf(store)
  const parsed = repositoryPatchSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success) {
    return problem(
      400,
      "body_invalid",
      "The body needs `trust`, `setup` or both.",
    )
  }
  const at = list.findIndex((one) => one.id === id)
  const found = list[at]
  if (found === undefined) {
    return problem(404, "repository_missing", "No such repository.")
  }
  let next = found
  const { setup, trust } = parsed.data
  if (setup !== undefined) {
    if (next.setup?.hash !== setup) {
      return problem(
        409,
        "setup_changed",
        "The setup script changed, or it is gone. Read its steps again before you approve them.",
      )
    }
    next = { ...next, setup: { ...next.setup, approved: true } }
  }
  if (trust !== undefined) {
    next = { ...next, trusted: trust, trustedAt: trust ? Date.now() : null }
  }
  list[at] = next
  return Response.json(next)
}

async function add(request: Request, store: FakeStore): Promise<Response> {
  const list = listOf(store)
  const parsed = repositoryAddSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success) {
    return problem(400, "body_invalid", "The body needs `folder` and `trust`.")
  }
  const { folder, trust } = parsed.data
  if (!folder.startsWith("/")) {
    return problem(
      400,
      "folder_missing",
      `${folder} is not a folder on the machine that runs the agents.`,
    )
  }
  const at = list.findIndex((one) => one.folder === folder)
  const next = row(folder, null, trust)
  const old = list[at]
  if (old === undefined) list.push(next)
  else list[at] = { ...next, id: old.id, setup: old.setup ?? null }
  return Response.json(list.find((one) => one.folder === folder))
}

export const repositoriesModule: FakeModule = {
  name: "repositories",
  handle(request, url, store) {
    const one = /^\/v1\/repositories\/([^/]+)$/.exec(url.pathname)?.[1]
    if (one !== undefined) {
      return request.method === "PATCH"
        ? patch(request, store, decodeURIComponent(one))
        : null
    }
    if (url.pathname !== "/v1/repositories") return null
    if (request.method === "GET") {
      return Response.json({ repositories: listOf(store) })
    }
    return request.method === "POST" ? add(request, store) : null
  },
}
