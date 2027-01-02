// The own folder of a thread with no folder (no-folder threads spec 4.3), and
// the file list of the fake runner (thread protocol 5.25): `GET
// /v1/threads/:thread/files`, with the query rule and the answer of the
// protocol. A fixed list of paths stands in for the folder, and a plain
// match of the letters in order, with no case, stands in for fuzzysort, so
// the web bundle does not need it.
import {
  FILE_ROWS_MAX,
  fileQuerySchema,
  type FileRow,
  type FolderBranch,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"
import { fakeCommands, type FakeStore } from "./store"

const FILES_PATH = /^\/v1\/threads\/([^/]+)\/files$/

/** The same list for a folder that has no thread yet (protocol 5.27). */
const FOLDER_FILES_PATH = "/v1/folder-files"

/** The folder of each fake thread, in path order. */
const ROWS: readonly FileRow[] = [
  { path: ".gitignore", kind: "file" },
  { path: "README.md", kind: "file" },
  { path: "docs", kind: "folder" },
  { path: "docs/setup guide.md", kind: "file" },
  { path: "package.json", kind: "file" },
  { path: "src", kind: "folder" },
  { path: "src/app.tsx", kind: "file" },
  { path: "src/components", kind: "folder" },
  { path: "src/components/button.tsx", kind: "file" },
  { path: "src/components/thread-list.tsx", kind: "file" },
  { path: "src/queue", kind: "folder" },
  { path: "src/queue/types.ts", kind: "file" },
  { path: "src/queue/worker.ts", kind: "file" },
]

/** True when the letters of `q` are in `path` in that order, with no case. */
function matches(path: string, q: string): boolean {
  const text = path.toLowerCase()
  let at = 0
  for (const letter of q.toLowerCase()) {
    at = text.indexOf(letter, at)
    if (at === -1) return false
    at += 1
  }
  return true
}

const HOME_PATH = /^\/v1\/threads\/([^/]+)\/home$/

/** Three files, for a thread whose place has no folder. */
export const threadHomeModule: FakeModule = {
  name: "thread-home",
  handle(request, url, store) {
    const thread = HOME_PATH.exec(url.pathname)?.[1]
    if (thread === undefined || request.method !== "GET") return null
    const summary = store.summaries().find((one) => one.id === thread)
    if (summary === undefined) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    return Response.json({
      home:
        summary.place.folder === undefined
          ? { path: `/home/user/tiller/homes/${thread}`, files: 3 }
          : null,
    })
  },
}

const SERVERS_PATH = /^\/v1\/threads\/([^/]+)\/servers$/

/** The web servers of a thread (protocol 5.33): one for a worktree thread. */
export const threadServersModule: FakeModule = {
  name: "thread-servers",
  handle(request, url, store) {
    const thread = SERVERS_PATH.exec(url.pathname)?.[1]
    if (thread === undefined || request.method !== "GET") return null
    const summary = store.summaries().find((one) => one.id === thread)
    if (summary === undefined) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    return Response.json({
      servers:
        summary.place.worktree === undefined
          ? []
          : [{ port: 5173, command: "bun run dev" }],
    })
  },
}

/** The branch of a folder with no thread yet (protocol 5.27). */
function branchOf(store: FakeStore, folder: string): FolderBranch {
  const here = store.summaries().filter(({ place }) => place.folder === folder)
  const current =
    here.find(({ place }) => place.branch !== undefined)?.place.branch ?? "main"
  return {
    current,
    base: "main",
    branches: [...new Set([current, "main", "fix/login-redirect"])].map(
      (name) => ({ name, ref: `refs/heads/${name}` }),
    ),
    working: here.filter(
      ({ archived, state, tasks = [] }) =>
        !archived &&
        (state === "running" || state === "waiting" || tasks.length > 0),
    ).length,
  }
}

/** The answer of a file list for the `q` of the URL. */
function list(url: URL): Response {
  const q = fileQuerySchema.safeParse(url.searchParams.get("q") ?? "")
  if (!q.success) {
    return problem(
      400,
      "query_invalid",
      q.error.issues[0]?.message ?? "q is not valid.",
    )
  }
  const files = ROWS.filter((row) => matches(row.path, q.data))
  return Response.json({
    files: files.slice(0, FILE_ROWS_MAX),
    truncated: false,
  })
}

export const filesModule: FakeModule = {
  name: "files",
  handle(request, url, store) {
    if (request.method !== "GET") return null
    if (url.pathname === FOLDER_FILES_PATH) return list(url)
    if (url.pathname === "/v1/folder-commands") {
      return Response.json({ commands: fakeCommands })
    }
    if (url.pathname === "/v1/folder-branch") {
      const folder = url.searchParams.get("folder") ?? ""
      return Response.json({ branch: branchOf(store, folder) })
    }
    const match = FILES_PATH.exec(url.pathname)
    if (match === null) return null
    let thread: string
    try {
      thread = decodeURIComponent(match[1] ?? "")
    } catch {
      // A bad escape such as `%E0`.
      return problem(404, "path_unknown", "No such path.")
    }
    if (store.thread(thread) === undefined) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    return list(url)
  },
}
