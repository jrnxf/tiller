// The diff of a changed file in the fake source (thread protocol 5.32):
// `GET /v1/threads/:thread/diff`. The text comes from the row of the list, so
// each fixture with changes has diffs, and each diff has the counts of its
// row. A mark of the row gives the state, as on the runner. A turn that the
// source plays can edit a file (`editFile`): its diff then has more lines.
import {
  PLACE_FILES_CAP,
  changesViewSchema,
  type ChangesView,
  type FileDiff,
  type PlaceChanges,
  type PlaceFile,
} from "@jrnxf/tiller/chat/protocol"

import { REFUSED, RENAMED } from "./fixtures/review"
import { problem, type FakeModule } from "./http"

import type { FakeStore, FakeThread } from "./store"

const DIFF_PATH = /^\/v1\/threads\/([^/]+)\/diff$/

/** The rows of a cut diff, as the runner cuts it. */
const ROWS_MAX = 20_000

/** `HEAD` of a fixture that names none, and the merge-base of each. */
const HEAD = "4f1c9a2e7b3d5068c1e2f4a6b8d0c2e4f6a8b0d2"
const MERGE_BASE = "b7e0d3c6a9f2154870b3e6d9c2f5a8107d4e3b61"

const OLD = [
  "  const start = new Date(split.startedAt)",
  "  const label = start.toLocaleTimeString()",
  "  if (split.rider === undefined) return label",
  "  return `${label} (${split.rider.name})`",
  "",
]

const NEW = [
  "  const zone = split.rider?.timeZone ?? race.timeZone",
  '  const format = new Intl.DateTimeFormat("en-GB", {',
  "    timeZone: zone,",
  '    hour: "2-digit",',
  '    minute: "2-digit",',
  '    second: "2-digit",',
  "  })",
  "  const label = format.format(split.startedAt)",
  "  // A rider abroad sees the time of the race too, after a long name of the zone that makes this line wrap on a phone.",
  "  return zone === race.timeZone ? label : `${label} (${zone})`",
  "",
]

const SAME = [
  "}",
  "",
  "export function splitLabel(split: Split, race: Race): string {",
  "  const { distance } = split",
  "  const place = race.riders.indexOf(split.rider)",
  "",
]

const line = (from: readonly string[], at: number) => from[at % from.length]

/** An edit shows at most this many changed lines in one hunk. */
const HUNK_LINES = 40

function rowsOf(file: PlaceFile): string[] {
  const { added, removed } = file
  if (added + removed === 0) return []
  if (file.new) {
    return [
      `@@ -0,0 +1,${added} @@`,
      ...Array.from({ length: added }, (_, at) => `+${line(NEW, at)}`),
    ]
  }
  if (file.deleted) {
    return [
      `@@ -1,${removed} +0,0 @@`,
      ...Array.from({ length: removed }, (_, at) => `-${line(OLD, at)}`),
    ]
  }
  const rows: string[] = []
  const hunks = Math.ceil((added + removed) / HUNK_LINES)
  let old = 12
  let next = 12
  let a = 0
  let b = 0
  for (let hunk = 1; hunk <= hunks; hunk++) {
    const gone = Math.floor((removed * hunk) / hunks) - a
    const fresh = Math.floor((added * hunk) / hunks) - b
    rows.push(
      `@@ -${old},${gone + 6} +${next},${fresh + 6} @@`,
      ...SAME.slice(0, 3).map((text) => ` ${text}`),
    )
    for (let n = 0; n < gone; n++) rows.push(`-${line(OLD, a++)}`)
    for (let n = 0; n < fresh; n++) rows.push(`+${line(NEW, b++)}`)
    rows.push(...SAME.slice(3).map((text) => ` ${text}`))
    old += gone + 40
    next += fresh + 40
  }
  return rows
}

/** The lines that one edit of a played turn adds, near the top of a file. */
const EDIT = [
  "  // The race can start in another zone than the rider.",
  "  const started = race.startedAt",
  "  const away = split.rider?.timeZone !== race.timeZone",
  "",
]

/** The edits of each file since the start of the page. */
const edits = new WeakMap<FakeThread, Map<string, number>>()

const editsOf = (thread: FakeThread, path: string) =>
  edits.get(thread)?.get(path) ?? 0

/**
 * Edits a file, as a tool of the agent does. A file that the list does not
 * have comes in as a new file. In a full list the last file gives its place.
 */
export function editFile(store: FakeStore, thread: FakeThread, path: string) {
  const { changes } = thread.state
  if (typeof changes !== "object") return
  const counts = edits.get(thread) ?? new Map<string, number>()
  const fresh: PlaceFile = { path, added: EDIT.length, removed: 0, new: true }
  const edited = <List extends { files: PlaceFile[]; more: number }>(
    list: List,
  ): List => {
    if (list.files.some((file) => file.path === path))
      return { ...list, files: list.files.map(grown) }
    const files = [fresh, ...list.files]
    const over = Math.max(0, files.length - PLACE_FILES_CAP)
    return {
      ...list,
      files: files.slice(0, PLACE_FILES_CAP),
      more: list.more + over,
    }
  }
  edits.set(thread, counts.set(path, (counts.get(path) ?? 0) + 1))
  const grown = (file: PlaceFile) =>
    file.path === path
      ? {
          ...file,
          added: file.added + EDIT.length,
          ...(file.moved && {
            moved: { ...file.moved, added: file.moved.added + EDIT.length },
          }),
        }
      : file
  const { uncommitted, branch } = changes
  store.setState(thread.id, {
    changes: {
      ...changes,
      uncommitted: edited(uncommitted),
      ...(branch === undefined ? {} : { branch: edited(branch) }),
    },
  })
}

/** The rows of a file with the lines of its edits in the first hunk. */
function editedRows(file: PlaceFile, count: number): string[] {
  const more = count * EDIT.length
  const rows = rowsOf({ ...file, added: file.added - more })
  const head = /^@@ -(\S+) \+(\d+),(\d+) @@/.exec(rows[0] ?? "")
  if (more === 0 || head === null) return rows
  const [, old = "", from = "", lines = ""] = head
  rows[0] = `@@ -${old} +${from},${Number(lines) + more} @@`
  const at = file.new || file.deleted ? 1 : 4
  for (let edit = 1; edit <= count; edit++)
    rows.splice(
      at,
      0,
      ...EDIT.map((text) => (text === "" ? "+" : `+${text} // edit ${edit}`)),
    )
  return rows
}

/** The row of a renamed file has the counts of its diff. */
function pairOf(
  file: PlaceFile,
  from: { added: number; removed: number } | undefined,
  count: number,
): PlaceFile {
  if (from === undefined) return file
  const { path } = file
  return {
    path,
    added: from.added + count * EDIT.length,
    removed: from.removed,
  }
}

function stateOf(file: PlaceFile): FileDiff["state"] {
  if (file.binary) return "binary"
  if (file.unsearchable) return "unreadable"
  return file.uncounted ? "too_large" : "text"
}

function diffOf(
  changes: PlaceChanges,
  view: ChangesView,
  file: PlaceFile,
  count: number,
): FileDiff {
  const state = stateOf(file)
  // The runner pairs a new file with a deleted file of the same view.
  const old = file.new ? RENAMED[file.path] : undefined
  const from = changes[view]?.files.some(
    (each) => each.deleted && each.path === old?.from,
  )
    ? old
    : undefined
  const head = changes.head ?? HEAD
  const rows =
    state === "text" ? editedRows(pairOf(file, from, count), count) : []
  const shown = rows.slice(0, ROWS_MAX)
  // The last `@@` line of a cut diff counts the rows that show. Only a new
  // file is that long in a fixture.
  if (rows.length > ROWS_MAX) shown[0] = `@@ -0,0 +1,${ROWS_MAX - 1} @@`
  return {
    path: file.path,
    ...(from === undefined ? {} : { from: from.from }),
    state,
    ...(state === "text"
      ? { diff: shown.map((row) => `${row}\n`).join("") }
      : {}),
    key: `${state}-${file.added}-${file.removed}`,
    commit: view === "branch" ? MERGE_BASE : head,
    head,
    cut: rows.length > ROWS_MAX,
  }
}

export const diffModule: FakeModule = {
  name: "diff",
  handle(request, url, store) {
    const match = DIFF_PATH.exec(url.pathname)
    if (match === null || request.method !== "GET") return null
    // The id of a fake thread is a UUID, so no escape is in it.
    const thread = store.thread(match[1] ?? "")
    if (thread === undefined) {
      return problem(404, "thread_unknown", "This runner holds no such thread.")
    }
    const view = changesViewSchema.safeParse(url.searchParams.get("view"))
    if (!view.success) {
      return problem(400, "query_invalid", "view is uncommitted or branch.")
    }
    const path = url.searchParams.get("path")
    if (path === null || path === "") {
      return problem(400, "query_invalid", "path must not be empty.")
    }
    const { changes } = thread.state
    const refused = REFUSED[path]
    if (refused === "failed")
      return problem(503, "diff_failed", "Git took too long to read this file.")
    if (refused === "none")
      return problem(404, "not_found", "This runner serves no diffs.")
    const file =
      typeof changes === "object"
        ? changes[view.data]?.files.find((each) => each.path === path)
        : undefined
    if (
      typeof changes !== "object" ||
      file === undefined ||
      refused === "gone"
    ) {
      return problem(
        404,
        "file_unknown",
        "This file has no change in this view.",
      )
    }
    return Response.json(
      diffOf(changes, view.data, file, editsOf(thread, path)),
    )
  },
}
