// The approvals of the git shell settings on the fake runner (runner spec
// 5.11): `GET` and `POST /v1/repository-commands` and `DELETE
// /v1/repository-commands/:id`, as `runner/server/server.ts` serves them,
// and the check of `thread.create` (`runner/thread/host.ts`). One fixture
// repository holds a new command and a changed one, so a dev build shows
// both states of the approval screen.
import {
  gitCommandApproveSchema,
  REFUSAL,
  type Command,
  type GitCommand,
  type GitCommandApproval,
  type Receipt,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

/** The folder of the fixture repository. The repository list trusts it. */
export const GIT_COMMANDS_FOLDER = "/home/user/notes-app"

const DAY = 86_400_000

type Commands = {
  /** The commands of each folder, by the real path of the folder. */
  folders: Map<string, GitCommand[]>
  approvals: GitCommandApproval[]
}

const states = new WeakMap<FakeStore, Commands>()

function fixture(): Commands {
  const config = `${GIT_COMMANDS_FOLDER}/.git/config`
  const before = "bun scripts/pager.ts --color"
  return {
    folders: new Map([
      [
        GIT_COMMANDS_FOLDER,
        [
          {
            key: "alias.sync",
            file: config,
            value: "!bun scripts/sync.ts --pull && git status --short",
            state: "new",
            approvedAt: null,
            files: [
              {
                word: "scripts/sync.ts",
                path: `${GIT_COMMANDS_FOLDER}/scripts/sync.ts`,
                kind: "file",
                hash: "ab".repeat(32),
                watched: true,
                changed: false,
              },
            ],
            placeholders: [],
            unread: false,
            before: [],
          },
          {
            key: "core.pager",
            file: config,
            value: `${before} --wrap 100`,
            state: "new",
            approvedAt: null,
            files: [
              {
                word: "scripts/pager.ts",
                path: `${GIT_COMMANDS_FOLDER}/scripts/pager.ts`,
                kind: "file",
                hash: "cd".repeat(32),
                watched: true,
                changed: false,
              },
            ],
            placeholders: [],
            unread: false,
            before: [before],
          },
        ],
      ],
    ]),
    approvals: [
      {
        id: crypto.randomUUID(),
        file: config,
        key: "core.pager",
        value: before,
        approvedAt: Date.now() - 2 * DAY,
      },
    ],
  }
}

function stateOf(store: FakeStore): Commands {
  let state = states.get(store)
  if (state === undefined) {
    state = fixture()
    states.set(store, state)
  }
  return state
}

/** The commands of the folder, or of the folder above it that has some. */
function commandsOf(
  state: Commands,
  folder: string,
): { folder: string; commands: GitCommand[] } | null {
  for (const [top, commands] of state.folders) {
    if (folder === top || folder.startsWith(`${top}/`)) {
      return { folder: top, commands }
    }
  }
  return null
}

const waits = (command: GitCommand) =>
  command.state === "new" ||
  command.state === "changed" ||
  command.state === "blocked"

/**
 * The refusal of `thread.create` in a folder with a command that has no
 * approval, as the runner gives it: the text names the keys and the file,
 * never the command. Null when no command waits.
 */
export function unapprovedCreate(
  store: FakeStore,
  command: Extract<Command, { type: "thread.create" }>,
): Receipt | null {
  const folder = command.place.folder?.trim()
  if (!folder) return null
  const found = commandsOf(stateOf(store), folder)
  const waiting = found?.commands.filter(waits) ?? []
  const first = waiting[0]
  if (found === null || first === undefined) return null
  const keys = waiting.map((one) => one.key).join(", ")
  const file = first.file.slice(found.folder.length + 1)
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: REFUSAL.gitCommandUnapproved,
      message: `The git setting ${keys} of this repository runs a shell command that needs your approval. Approve it on the machine that runs the agents, or remove it from ${file}.`,
    },
  }
}

async function approve(request: Request, store: FakeStore): Promise<Response> {
  const state = stateOf(store)
  const parsed = gitCommandApproveSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success) {
    return problem(
      400,
      "body_invalid",
      "The body needs `folder` and `commands`.",
    )
  }
  const found = commandsOf(state, parsed.data.folder)
  if (found === null) return problem(404, "folder_missing", "No such folder.")
  const picked = parsed.data.commands.map((one) =>
    found.commands.find(
      (held) =>
        held.key === one.key &&
        held.file === one.file &&
        held.value === one.value,
    ),
  )
  if (picked.some((one) => one === undefined)) {
    return problem(
      409,
      "command_changed",
      "The config no longer holds this command. Read it again before you approve it.",
    )
  }
  if (picked.some((one) => one?.state === "blocked")) {
    return problem(400, "command_blocked", "No approval can take this command.")
  }
  const now = Date.now()
  for (const one of picked) {
    if (one === undefined) continue
    state.approvals = state.approvals.filter(
      (held) => held.file !== one.file || held.key !== one.key,
    )
    state.approvals.push({
      id: crypto.randomUUID(),
      file: one.file,
      key: one.key,
      value: one.value,
      approvedAt: now,
    })
    Object.assign(one, {
      state: "approved",
      approvedAt: now,
      before: [],
      files: one.files.map((file) => ({ ...file, changed: false })),
    })
  }
  return Response.json({ folder: found.folder, commands: found.commands })
}

function remove(store: FakeStore, id: string): Response {
  const state = stateOf(store)
  const gone = state.approvals.find((one) => one.id === id)
  if (gone === undefined) {
    return problem(404, "approval_missing", "No such approval.")
  }
  state.approvals = state.approvals.filter((one) => one !== gone)
  for (const commands of state.folders.values()) {
    for (const one of commands) {
      if (
        one.file === gone.file &&
        one.key === gone.key &&
        one.value === gone.value
      ) {
        Object.assign(one, { state: "new", approvedAt: null })
      }
    }
  }
  return new Response(null, { status: 204 })
}

export const gitCommandsModule: FakeModule = {
  name: "git-commands",
  handle(request, url, store) {
    const one = /^\/v1\/repository-commands\/([^/]+)$/.exec(url.pathname)?.[1]
    if (one !== undefined) {
      return request.method === "DELETE"
        ? remove(store, decodeURIComponent(one))
        : null
    }
    if (url.pathname !== "/v1/repository-commands") return null
    if (request.method === "POST") return approve(request, store)
    if (request.method !== "GET") return null
    const folder = url.searchParams.get("folder")
    const state = stateOf(store)
    if (folder === null) return Response.json({ approvals: state.approvals })
    const found = commandsOf(state, folder)
    return Response.json(found === null ? { folder, commands: [] } : found)
  },
}
