import {
  memoryStorage,
  type ChangedFile,
  type StreamStep,
} from "@jrnxf/tiller/chat/client"
import { expect, test } from "bun:test"

import {
  fileContent,
  isViewed,
  keepBoxes,
  keepRead,
  loadMarks,
  markViewed,
  nearestFile,
  pairRenames,
  pathNow,
  pruneMarks,
  readsOfBoxes,
  reviewOrder,
  reviewTree,
  saveMarks,
  shownFiles,
  staleFiles,
  hasRows,
  startsFolded,
  stepFile,
  type FileDiff,
  type FileBoxes,
  type FileRead,
  type ReviewNode,
} from "./review"

function changed(path: string, over: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    added: 1,
    removed: 1,
    isNew: false,
    isDeleted: false,
    binary: false,
    uncounted: false,
    uncommitted: false,
    unreadable: false,
    unsearchable: false,
    stagedRemoval: false,
    ...over,
  }
}

function answer(path: string, over: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    state: "text",
    diff: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`,
    key: "k1",
    commit: "c1",
    head: "c1",
    ...over,
  }
}

function call(toolName: string, input: StreamStep["input"]): StreamStep {
  return {
    step: 1,
    kind: "tool",
    status: "done",
    toolName,
    toolUseId: "t1",
    parentToolUseId: null,
    text: "",
    input,
    partialCommand: null,
    commandShownAt: null,
    output: "",
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: 1,
    openedAt: 0,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    ranMs: 0,
    usageAt: null,
    durationMs: null,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    reused: false,
  }
}

const paths = (files: readonly ChangedFile[]) => files.map((file) => file.path)

/** The tree as lines: a folder ends with `/`, a child has two more spaces. */
function drawn(nodes: readonly ReviewNode[], room = ""): string[] {
  return nodes.flatMap((node) =>
    node.kind === "file"
      ? [`${room}${node.name}`]
      : [`${room}${node.name}/`, ...drawn(node.children, `${room}  `)],
  )
}

test("a file that changed after I marked it viewed still shows as viewed", () => {
  const store = memoryStorage()
  const read = answer("a.ts")
  saveMarks(store, "th1", "branch", markViewed(new Map(), "a.ts", read, true))
  const marks = loadMarks(store, "th1", "branch")
  expect(isViewed(marks, "a.ts", read)).toBe(true)
  expect(isViewed(marks, "a.ts", answer("a.ts", { key: "k2" }))).toBe(false)
  // The other view of the thread has marks of its own.
  expect(loadMarks(store, "th1", "uncommitted").size).toBe(0)
})

test("a diff read that fails once opens a file that I marked as viewed", () => {
  const file = changed("a.ts")
  const good = answer("a.ts")
  const marks = markViewed(new Map(), "a.ts", good, true)
  const failure: FileRead = { failed: "The read took too long." }
  // Two failures in a row keep the answer too.
  const failed = keepRead(keepRead(good, failure), failure)
  expect(isViewed(marks, "a.ts", failed)).toBe(true)
  expect(fileContent(file, failed)).toMatchObject({
    kind: "failed",
    reason: "The read took too long.",
    last: { kind: "text", hunks: { added: 1, removed: 1 } },
  })
  // The same answer after the failure takes the reason away.
  expect(keepRead(failed, answer("a.ts"))).toBe(good)
})

test("a list over its limit takes away my viewed marks", () => {
  const marks = new Map([
    ["a.ts", "k1"],
    ["b.ts", "k2"],
  ])
  const files = [changed("a.ts")]
  expect(pruneMarks(marks, { files, more: 3 })).toBe(marks)
  expect([...pruneMarks(marks, { files, more: 0 }).keys()]).toEqual(["a.ts"])
})

test("the old path of a renamed file stays away after the rename ends", () => {
  const files = [
    changed("a/zone.ts", { isDeleted: true, added: 0, removed: 9 }),
    changed("b/copy.ts", { isNew: true, added: 9, removed: 0 }),
    changed("b/zone.ts", { isNew: true, added: 9, removed: 0 }),
  ]
  const list = { files, more: 0 }
  const from = "a/zone.ts"
  const reads = new Map<string, FileRead>([
    ["b/copy.ts", answer("b/copy.ts")],
    ["b/zone.ts", answer("b/zone.ts", { from })],
  ])
  const pairs = pairRenames(list, reads)
  expect(pairs.files).toEqual([
    changed("b/copy.ts", { isNew: true, added: 9, removed: 0 }),
    { ...changed("b/zone.ts"), from },
  ])
  expect(pairs.moved).toEqual(new Map([[from, "b/zone.ts"]]))

  // The list names the pair, so the rows do not move when the diffs come.
  const moved = { from, added: 1, removed: 1 }
  const said = files.map((file) =>
    file.path === "b/zone.ts" ? { ...file, moved } : file,
  )
  const early = pairRenames({ files: said, more: 0 }, new Map())
  expect(early.files).toEqual(pairs.files)

  // The agent wrote the file anew.
  reads.set("b/zone.ts", answer("b/zone.ts"))
  expect(pairRenames(list, reads).files).toEqual(files)

  // The old answer still shows, and the old path is a file again.
  reads.set("b/zone.ts", answer("b/zone.ts", { from }))
  const back = [changed(from), ...files.slice(1)]
  expect(pairRenames({ files: back, more: 0 }, reads).files).toEqual(back)

  // The old path is past the end of a list over its limit.
  const cut = pairRenames({ files: files.slice(1), more: 3 }, reads)
  expect(cut.files.length + cut.more).toBe(4)
})

test("the file that I read goes blank while the agent renames it", () => {
  let boxes: FileBoxes = new Map()
  /** The page after the list and the diffs of now: each box with its diff. */
  const show = (files: ChangedFile[], reads: Map<string, FileRead>) => {
    const pairs = pairRenames({ files, more: 0 }, reads)
    const at = (path: string) => pathNow(path, pairs, new Map())
    const now = { files: pairs.files, at, mine: null, reads: pairs.reads }
    boxes = keepBoxes(boxes, now)
    const drawn = readsOfBoxes(pairs.reads, boxes)
    return pairs.files.map(({ path }) => ({
      path,
      box: boxes.get(path)?.id,
      read: drawn.get(path),
    }))
  }
  const old = answer("a.ts")
  const [first] = show([changed("a.ts")], new Map([["a.ts", old]]))
  const box = first?.box

  // The list names the new path before its diff is here.
  const gone = changed("a.ts", { isDeleted: true })
  const moved = { from: "a.ts", added: 1, removed: 1 }
  const renamed = changed("b.ts", { isNew: true, moved })
  expect(show([gone, renamed], new Map())).toEqual([
    { path: "b.ts", box, read: old },
  ])
  const failed = { failed: "no answer" }
  const [late] = show([gone, renamed], new Map([["b.ts", failed]]))
  expect(late).toEqual({ path: "b.ts", box, read: { ...failed, last: old } })
  // The agent moved the file on before the runner read the diff.
  for (const none of ["gone", answer("b.ts", { diff: "" })] as const) {
    const [moves] = show([gone, renamed], new Map([["b.ts", none]]))
    expect(moves).toEqual({ path: "b.ts", box, read: old })
  }
  const now = answer("b.ts", { from: "a.ts" })
  expect(show([gone, renamed], new Map([["b.ts", now]]))).toEqual([
    { path: "b.ts", box, read: now },
  ])

  // A new file at the old path is another file.
  const [fresh, same] = show(
    [changed("a.ts"), changed("b.ts", { isNew: true })],
    new Map([["b.ts", now]]),
  )
  expect(fresh?.box).not.toBe(box)
  expect(fresh?.read).toBeUndefined()
  expect(same).toEqual({ path: "b.ts", box, read: now })
})

test("the words of my note go to the page when the agent copies a file and then deletes it", () => {
  const old = answer("a.ts")
  const copy = answer("b.ts", { from: "a.ts" })
  const reads = new Map([
    ["a.ts", old],
    ["b.ts", answer("b.ts")],
  ])
  const at = (path: string) => (path === "a.ts" ? "b.ts" : path)
  const both = keepBoxes(new Map(), {
    files: [changed("a.ts"), changed("b.ts", { isNew: true })],
    at: (path) => path,
    mine: null,
    reads,
  })
  const pair = {
    files: [{ ...changed("b.ts"), from: "a.ts" }],
    at,
    reads: new Map([["b.ts", copy]]),
  }
  const boxFor = (mine: string | null) =>
    keepBoxes(both, { ...pair, mine }).get("b.ts")?.id
  const [first, second] = ["a.ts", "b.ts"].map((path) => both.get(path)?.id)
  expect(first).not.toBe(second)
  expect(boxFor("a.ts")).toBe(first)
  expect(boxFor("b.ts")).toBe(second)
  expect(boxFor(null)).toBe(first)

  // A file that comes in the same step is not the one whose box went.
  const files = [...pair.files, changed("c.ts", { isNew: true })]
  const next = keepBoxes(both, { ...pair, files, mine: null })
  expect(next.get("c.ts")?.id).not.toBe(second)
})

test("a new file shows the diff of a rename that another file has", () => {
  const from = "old/zone.ts"
  const news = ["a/one.ts", "b/two.ts"].map((path) =>
    changed(path, { isNew: true, added: 9, removed: 0 }),
  )
  const files = [...news, changed(from, { isDeleted: true, added: 0 })]
  const list = { files, more: 0 }
  // The first answer came before the better match of the old file.
  const reads = new Map<string, FileRead>([
    ["a/one.ts", answer("a/one.ts", { from })],
    ["b/two.ts", answer("b/two.ts", { from })],
  ])
  const both = pairRenames(list, reads)
  expect(both.moved).toEqual(new Map([[from, "a/one.ts"]]))
  expect(both.reads.has("b/two.ts")).toBe(false)
  expect([...both.claims.keys()]).toEqual(["a/one.ts", "b/two.ts"])
  // The same answers ask for no more reads.
  expect(pairRenames(list, new Map(reads)).claims).toEqual(both.claims)

  // The first file reads again.
  reads.set("a/one.ts", answer("a/one.ts"))
  const settled = pairRenames(list, reads)
  expect(settled.moved).toEqual(new Map([[from, "b/two.ts"]]))
  expect(settled.reads).toBe(reads)
  expect(settled.claims.size).toBe(0)

  // Its read fails: the old answer gives way to the good one.
  reads.set("a/one.ts", {
    failed: "The read took too long.",
    last: answer("a/one.ts", { from }),
  })
  const failed = pairRenames(list, reads)
  expect(failed.moved).toEqual(new Map([[from, "b/two.ts"]]))
  expect(failed.reads.get("a/one.ts")).toEqual({
    failed: "The read took too long.",
  })
})

test("the next file key stops at a folded file", () => {
  const order = ["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => changed(path))
  // b.ts is folded, and the filter or "Hide viewed" took c.ts away.
  const shown = order.filter((file) => file.path !== "c.ts")
  const step = { order, shown, folded: new Set(["b.ts"]) }
  expect(stepFile({ ...step, from: "a.ts", by: 1 })).toBe("d.ts")
  expect(stepFile({ ...step, from: "d.ts", by: -1 })).toBe("a.ts")
  expect(stepFile({ ...step, from: "d.ts", by: 1 })).toBeNull()
})

test("a file list that changes moves me to another file", () => {
  const list = (...names: string[]) => names.map((path) => changed(path))
  const before = list("a.ts", "b.ts", "c.ts", "d.ts")
  // A new file above the open one does not take its place.
  expect(nearestFile(before, list("0.ts", "b.ts", "c.ts"), "c.ts")).toBe("c.ts")
  // The open file left: the nearest one that stays, the next one first.
  expect(nearestFile(before, list("0.ts", "b.ts", "d.ts"), "c.ts")).toBe("d.ts")
  expect(nearestFile(before, list("0.ts", "a.ts", "b.ts"), "c.ts")).toBe("b.ts")
})

test("a folder with one child folder takes two rows", () => {
  const files = [
    changed("readme.md"),
    changed("web/src/api/b.ts"),
    changed("web/src/api/a.ts"),
    changed("chat/client/x.ts"),
    changed("chat/y.ts"),
    changed('"od\\376d/n.ts"', { unreadable: true }),
  ]
  expect(drawn(reviewTree(files))).toEqual([
    "chat/",
    "  client/",
    "    x.ts",
    "  y.ts",
    "web/src/api/",
    "  a.ts",
    "  b.ts",
    '"od\\376d/n.ts"',
    "readme.md",
  ])
})

test("the files change their order when I type in the filter", () => {
  // `a/z` and `a-b` sort the other way round once `a` joins `z`.
  const files = [changed("a-b/one.ts"), changed("a/z/one.ts"), changed("a/two")]
  const order = paths(reviewOrder(reviewTree(files)))
  const shown = shownFiles(files, { filter: " ONE " })
  expect(paths(reviewOrder(reviewTree(shown)))).toEqual(
    order.filter((path) => path !== "a/two"),
  )
})

test("the open file keeps its old diff after the agent edits it", () => {
  const held = new Set(["src/a.ts", "src/b.ts"])
  const stale = (toolName: string, input: StreamStep["input"]) => [
    ...staleFiles({ kind: "step", step: call(toolName, input) }, held),
  ]
  const both = { changes: [{ path: "/w/src/a.ts" }, { path: "/w/src/b.ts" }] }
  expect(stale("Edit", { file_path: "/w/src/a.ts" })).toEqual(["src/a.ts"])
  expect(stale("Bash", { command: "sed -i s/x/y/ a.ts" })).toEqual(["src/a.ts"])
  expect(stale("MultiEdit", both)).toEqual(["src/a.ts", "src/b.ts"])
  expect(stale("Read", { file_path: "/w/src/a.ts" })).toEqual([])
  // A command that starts with a read, or looks like one, can still write.
  for (const command of [
    "cat src/a.ts\noxfmt src/a.ts",
    "find src/a.ts -delete",
    "grep -c x src/a.ts; echo y > src/a.ts",
    "echo # don't\noxfmt src/a.ts\n# won't",
  ])
    expect(stale("Bash", { command })).toEqual(["src/a.ts"])
  const reads = "cd /w && sed -n '1,9p' src/a.ts 2>/dev/null | head -5"
  expect(stale("Bash", { command: reads })).toEqual([])

  // An edit that keeps the counts of a.ts comes with a list that changed
  // for another file only. A frame with the same list reads nothing.
  const before = [changed("src/a.ts")]
  const after = [changed("src/a.ts"), changed("src/c.ts")]
  expect([...staleFiles({ kind: "list", before, after }, held)]).toEqual([
    "src/a.ts",
  ])
  const same = [changed("src/a.ts")]
  expect(staleFiles({ kind: "list", before, after: same }, held).size).toBe(0)
})

test("a file with a quoted name says it has no diff, and then shows one", () => {
  const file = changed('"caf\\351.md"', { unreadable: true, added: 3 })
  expect(fileContent(file, undefined).kind).toBe("waiting")
  expect(fileContent(file, answer(file.path)).kind).toBe("text")
})

test("a file that the list did not count shows no diff, or opens a huge one", () => {
  const file = changed("big.ts", { added: 0, removed: 0, uncounted: true })
  expect(fileContent(file, undefined).kind).toBe("waiting")
  const small = answer("big.ts")
  expect(fileContent(file, small)).toMatchObject({
    kind: "text",
    hunks: { added: 1, removed: 1 },
    cut: false,
  })
  expect(startsFolded(file, small, false)).toBe(false)
  const huge = answer("big.ts", {
    diff: `@@ -0,0 +1,2001 @@\n${"+x\n".repeat(2001)}`,
  })
  expect(startsFolded(file, huge, false)).toBe(true)
})

test("a deleted file whose first read failed is open, so Try again reads it", () => {
  // Bug: it counted as folded behind "Show diff", and a folded file reads
  // nothing. So the reason stayed, and each control of the box was dead.
  const file = changed("old.ts", { isDeleted: true, removed: 1 })
  expect(startsFolded(file, { failed: "no" }, false)).toBe(true)
  expect(hasRows(fileContent(file, { failed: "no" }))).toBe(false)
  const last = answer(file.path)
  expect(hasRows(fileContent(file, last))).toBe(true)
  expect(hasRows(fileContent(file, { failed: "no", last }))).toBe(true)
})
