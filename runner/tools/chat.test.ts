import {
  REFUSAL,
  type ChatShowEvent,
  type Command,
  type ShownImageRef,
} from "@jrnxf/tiller/chat/protocol"
// chat.show on a real runner core and a real tool server, with the fake
// driver (runner spec 5.10, issue 11). Each test speaks HTTP to the `chat`
// path as Claude Code does, with the id of the call in `_meta`.
import { afterEach, expect, mock, spyOn, test } from "bun:test"
import * as childProcess from "node:child_process"
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import * as fsPromises from "node:fs/promises"
import * as os from "node:os"
import { dirname, join, sep } from "node:path"

import { FILES_FOLDER, THREADS_FOLDER } from "../attachments/copies"
import * as limits from "../attachments/limits"
import { MIB } from "../attachments/limits"
import { animationOf, pngOf } from "../attachments/png.fixtures"
import { ATTACHMENTS_FOLDER } from "../attachments/store"
import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeDriver } from "../drivers/fake"
import { makeTokenRegistry } from "../mcp/registry"
import { startToolServer, type ToolServer } from "../mcp/server"
import { FolderPrivate, FolderTooWide } from "../repositories/list"
import { markableHomeDir, markableTempdir } from "../repositories/markable-temp"
import { openStore } from "../store/store"
import { isGuarded, NO_GUARD, NO_TEMP, NOT_A_FILE, OUTSIDE } from "./chat"
import { threadTools, toolInstructions } from "./index"

import type { ProcessTable } from "../thread/process"

const KIB = 1024

const processes: ProcessTable = {
  startedAt: async () => null,
  bootedAt: async () => 0,
  end: async () => {},
}

const HOUR = 60 * 60 * 1000

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A folder that a mark can cover (runner spec 5.11), removed after the test. */
function tempFolder(prefix: string): string {
  const folder = mkdtempSync(join(markableTempdir(), prefix))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

type Setup = {
  /** The data folder of the runner. */
  data: string
  runner: Runner
  server: ToolServer
  clock: { t: number }
  tokens: Map<string, string>
  drivers: Map<string, FakeDriver>
}

function setup(data = tempFolder("chat-show-data-")): Setup {
  const clock = { t: 1_767_225_600_000 }
  const registry = makeTokenRegistry()
  const server = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
    log() {},
  })
  const tokens = new Map<string, string>()
  const drivers = new Map<string, FakeDriver>()
  const runner = startRunner({
    folder: data,
    processes,
    now: () => clock.t,
    sweepMs: 0,
    keepAwake: { setTurns() {}, stop() {} },
    onDeleted: (thread) => registry.revoke(thread),
    makeDriver({ thread, sink }) {
      tokens.set(thread, server.access(thread).token)
      const fake = makeFakeDriver({
        sink,
        script: () => ({
          steps: [{ kind: "hold" }],
          result: { ...stoppedResult, status: "success", subtype: "success" },
        }),
      })
      drivers.set(thread, fake)
      return fake
    },
  })
  server.bind(runner)
  cleanups.push(async () => {
    await server.stop()
    await runner.stop()
  })
  return { data, runner, server, clock, tokens, drivers }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/**
 * Marks `folder` (runner spec 5.11). False when no mark may cover it: then
 * no thread starts in it. A folder with keys takes no new mark, but an old one
 * holds.
 */
async function trust(s: Setup, folder: string): Promise<boolean> {
  try {
    await s.runner.repositories.add(folder, true)
    return true
  } catch (error) {
    if (error instanceof FolderTooWide) return false
    if (error instanceof FolderPrivate) {
      return s.runner.repositories.trusted(folder).kind === "trusted"
    }
    throw error
  }
}

function create(s: Setup, folder: string, thread: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "thread.create",
    runner: s.runner.id,
    place: { folder },
    provider: "fake",
    model: "",
    permissionMode: "plan",
    message: { id: crypto.randomUUID(), text: "Show me the page." },
  }
}

/** A thread of the owner in the marked `folder`, whose first turn stands still. */
async function threadIn(s: Setup, folder: string): Promise<string> {
  const thread = crypto.randomUUID()
  expect(await trust(s, folder)).toBe(true)
  expect((await s.runner.command(create(s, folder, thread))).state).toBe(
    "accepted",
  )
  await waitFor(() => s.runner.caller(thread) !== null, "the turn runs")
  return thread
}

/**
 * True when no show of `path` reaches the owner from a thread in `folder`:
 * the guard of the show refuses it with `error`, or no mark may cover the
 * folder, so the trust check refuses the thread before it starts.
 */
async function noShowIn(
  s: Setup,
  folder: string,
  path: string,
  error = OUTSIDE,
) {
  if (!(await trust(s, folder))) {
    const receipt = await s.runner.command(
      create(s, folder, crypto.randomUUID()),
    )
    expect(receipt).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.folderUntrusted },
    })
    return
  }
  const thread = await threadIn(s, folder)
  expect((await show(s, thread, { path })).error).toContain(error)
}

function post(s: Setup, thread: string, body: unknown) {
  return fetch(`${s.server.url}/mcp/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${s.tokens.get(thread) ?? ""}`,
    },
    body: JSON.stringify(body),
  })
}

/** The names of the files in the attachment store. */
function stored(s: Setup): string[] {
  const store = join(s.data, ATTACHMENTS_FOLDER)
  return existsSync(store) ? readdirSync(store) : []
}

/** Calls `show` as `thread`. Gives the text of the answer and its kind. */
async function show(
  s: Setup,
  thread: string,
  args: Record<string, unknown>,
  toolUseId = `toolu_${crypto.randomUUID()}`,
): Promise<{ error: string | null; value: unknown }> {
  const response = await post(s, thread, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "show",
      arguments: args,
      _meta: { "claudecode/toolUseId": toolUseId },
    },
  })
  expect(response.status).toBe(200)
  const { result } = (await response.json()) as {
    result: { isError?: boolean; content?: { text: string }[] }
  }
  const text = result.content?.[0]?.text ?? ""
  return result.isError === true
    ? { error: text, value: null }
    : { error: null, value: JSON.parse(text) as unknown }
}

function shown(s: Setup, thread: string): ChatShowEvent[] {
  return (s.runner.log(thread) ?? []).flatMap((entry) =>
    entry.event.type === "chat.show" ? [entry.event as ChatShowEvent] : [],
  )
}

function hashOf(text: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex")
}

test("the agent shows a file from outside its folder through a link", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const image = pngOf(40, 30)
  writeFileSync(join(place, "plan.png"), image)
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  symlinkSync(join(away, "id_ed25519"), join(place, "key"))
  symlinkSync(away, join(place, "keys"))
  symlinkSync("/dev/zero", join(place, "zero"))
  const thread = await threadIn(s, place)

  const toolUseId = "toolu_show_1"
  expect(
    await show(s, thread, { path: "plan.png", caption: "The plan" }, toolUseId),
  ).toEqual({ error: null, value: "Shown to the owner: plan.png" })
  const [event, ...more] = shown(s, thread)
  expect(more).toEqual([])
  const file: ShownImageRef = {
    id: hashOf(image),
    name: "plan.png",
    kind: "image",
    bytes: image.length,
    width: 40,
    height: 30,
  }
  expect(event).toEqual({
    type: "chat.show",
    toolUseId,
    file,
    caption: "The plan",
  })
  // `GET /v1/attachments/:id` reads this.
  const opened = await s.runner.attachments.open(hashOf(image))
  expect(await opened?.file.bytes()).toEqual(new Uint8Array(image))
  // A show makes no folder of copies.
  expect(existsSync(join(s.data, THREADS_FOLDER, thread))).toBe(false)

  // A link to a file, a link to a folder, a link to a device that never
  // ends, `../` and an absolute path.
  for (const path of [
    "key",
    "keys/id_ed25519",
    "zero",
    `../${away.split("/").at(-1) ?? ""}/id_ed25519`,
    join(away, "id_ed25519"),
  ]) {
    expect(await show(s, thread, { path })).toEqual({
      error: OUTSIDE,
      value: null,
    })
  }
  expect(shown(s, thread)).toHaveLength(1)
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
  expect(existsSync(join(s.data, ATTACHMENTS_FOLDER, hashOf(secret)))).toBe(
    false,
  )

  // The gate of a live turn: after the turn, the call gets no tool.
  s.drivers.get(thread)?.release()
  await waitFor(() => s.runner.caller(thread) === null, "the turn ends")
  const after = await post(s, thread, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "show", arguments: { path: "plan.png" } },
  })
  expect(after.status).toBe(401)
  expect(shown(s, thread)).toHaveLength(1)
})

test("a file that the agent shows shows every character of its name", async () => {
  // Bug: the runner kept a zero-width space, a tag character and a stack of
  // marks in the name of a shown file, so the owner saw a name that hid
  // part of itself. A bidi control or a `\` in the name made the show fail.
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const name = "no\u200Btes\u{E0041}\u202Etxt\\x.x\u0334\u0334\u0334\u0334xe"
  writeFileSync(join(place, name), pngOf(4, 4))
  const thread = await threadIn(s, place)

  const plain = "no_tes__txt_x.x\u0334\u0334\u0334_xe"
  expect(await show(s, thread, { path: name })).toEqual({
    error: null,
    value: `Shown to the owner: ${plain}`,
  })
  expect(shown(s, thread).map((event) => event.file.name)).toEqual([plain])
})

// A hard link names a file of another folder with no link to follow, and the
// open of a FIFO would wait for a writer forever.
test("the agent shows a hard link or a FIFO of its folder", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  linkSync(join(away, "id_ed25519"), join(place, "key"))
  expect(Bun.spawnSync(["mkfifo", join(place, "pipe")]).exitCode).toBe(0)
  mkdirSync(join(place, "folder"))
  writeFileSync(join(place, "empty.txt"), "")
  symlinkSync(join(place, "loop"), join(place, "loop"))
  const thread = await threadIn(s, place)

  expect((await show(s, thread, { path: "key" })).error).toContain("hard link")
  for (const path of ["pipe", "folder", "."]) {
    expect((await show(s, thread, { path })).error).toBe(NOT_A_FILE)
  }
  expect((await show(s, thread, { path: "empty.txt" })).error).toBe(
    "empty.txt is empty, so it has nothing to show.",
  )
  expect((await show(s, thread, { path: "loop" })).error).toContain(
    "loop of links",
  )
  expect(shown(s, thread)).toEqual([])
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
})

// Bug: `O_NOFOLLOW` checks only the last part of a path. A folder of the
// path swapped for a link after the check made the open read a file
// outside. Here each `realpath` of the path sees the real folder, and each
// other call sees the link, as a race that the agent wins each time.
test("the agent swaps a folder for a link during show, and the owner's private key is stored", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  const secret = "the private key"
  writeFileSync(join(away, "id_ed25519"), secret)
  const dir = join(place, "out")
  mkdirSync(dir)
  writeFileSync(join(dir, "id_ed25519"), "a file of the thread")
  const thread = await threadIn(s, place)

  // The real function, before the spy takes its place.
  const realpath = fsPromises.realpath
  const swap = (link: boolean) => {
    if (link) {
      renameSync(dir, `${dir}.real`)
      symlinkSync(away, dir)
    } else {
      unlinkSync(dir)
      renameSync(`${dir}.real`, dir)
    }
  }
  swap(true)
  const spy = spyOn(fsPromises, "realpath").mockImplementation((async (
    path: string,
  ) => {
    if (!path.includes(`${sep}out${sep}`)) return realpath(path)
    swap(false)
    try {
      return await realpath(path)
    } finally {
      swap(true)
    }
  }) as typeof fsPromises.realpath)
  try {
    expect(await show(s, thread, { path: "out/id_ed25519" })).toEqual({
      error: OUTSIDE,
      value: null,
    })
  } finally {
    spy.mockRestore()
  }
  expect(shown(s, thread)).toEqual([])
  expect(await s.runner.attachments.open(hashOf(secret))).toBeNull()
})

// Runner spec 5.9: the agent can write in `threads/<thread>/files`. A link
// there must not make its target a folder of the thread.
test("a link in place of the files folder does not widen the roots", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  writeFileSync(join(away, "id_ed25519"), "the private key")
  const thread = await threadIn(s, place)
  const files = join(s.data, THREADS_FOLDER, thread, FILES_FOLDER)
  mkdirSync(files, { recursive: true })
  writeFileSync(join(files, "copy.png"), pngOf(4, 4))

  expect(await show(s, thread, { path: join(files, "copy.png") })).toEqual({
    error: null,
    value: "Shown to the owner: copy.png",
  })

  rmSync(files, { recursive: true })
  symlinkSync(away, files)
  expect(await show(s, thread, { path: join(files, "id_ed25519") })).toEqual({
    error: OUTSIDE,
    value: null,
  })
  expect(shown(s, thread)).toHaveLength(1)
})

// Bug: the total was read before each put, so shows at the same time each
// passed it. Here each record waits, so the shows overlap for sure: a show
// keeps its bytes of the total until its record ends, then the log counts
// them. The total is 1 MiB here, so the files stay small: three files of
// 350 KiB pass it, so one must be refused.
test("parallel shows store more than the total of a thread", async () => {
  const realLimits = { ...limits }
  mock.module("../attachments/limits", () => ({
    ...realLimits,
    attachmentLimits: { ...realLimits.attachmentLimits, chatFileBytes: MIB },
  }))
  try {
    const s = setup()
    const place = tempFolder("chat-show-place-")
    const size = 350 * KIB
    expect(3 * size).toBeGreaterThan(MIB)
    for (const n of [1, 2, 3]) {
      writeFileSync(join(place, `part-${n}.png`), pngOf(n, 1, size))
    }
    // After the two, 300 KiB more fits in the total.
    writeFileSync(join(place, "part-4.png"), pngOf(4, 1, 300 * KIB))
    const thread = await threadIn(s, place)
    const record = s.runner.shows.record
    let reached = 0
    let open = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    s.runner.shows.record = async (...args) => {
      reached += 1
      await gate
      return record(...args)
    }

    const first = show(s, thread, { path: "part-1.png" })
    await waitFor(() => reached === 1, "the first show records")
    const second = show(s, thread, { path: "part-2.png" })
    await waitFor(() => reached === 2, "the second show records")
    expect((await show(s, thread, { path: "part-3.png" })).error).toContain(
      "1 MiB in all",
    )
    open()
    expect((await first).error).toBeNull()
    expect((await second).error).toBeNull()
    // Each show gave its bytes back when it ended.
    expect((await show(s, thread, { path: "part-4.png" })).error).toBeNull()
    const total = shown(s, thread).reduce((sum, e) => sum + e.file.bytes, 0)
    expect(total).toBe(2 * size + 300 * KIB)
  } finally {
    mock.module("../attachments/limits", () => realLimits)
  }
})

// Bug: a show that the runner refused after its put left the bytes in the
// store for 24h, so a file that grows filled the disk with refused shows.
test("a refused show keeps no file in the store", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  writeFileSync(join(place, "log.png"), pngOf(4, 4))
  writeFileSync(join(place, "chart.png"), pngOf(5, 5))
  const thread = await threadIn(s, place)
  const { log } = s.runner
  const { record } = s.runner.shows

  // The file grows between the check of its size and its read.
  s.runner.log = (id) => {
    appendFileSync(join(place, "log.png"), "more")
    return log(id)
  }
  expect((await show(s, thread, { path: "log.png" })).error).toBe(
    "log.png was not shown: it grew while the runner read it.",
  )
  s.runner.log = log
  expect(stored(s)).toEqual([])

  s.runner.shows.record = async () => false
  expect((await show(s, thread, { path: "chart.png" })).error).toBe(
    "The calling turn ended.",
  )
  expect(stored(s)).toEqual([])
  s.runner.shows.record = record
  expect(shown(s, thread)).toEqual([])
})

// Bug: only `/` and the home folder itself were refused, so a place at a
// folder that holds the home folder, the temp folder or the data folder of
// the runner (`/Users`, `/private` on macOS) showed any file in it. Here
// the temp folder of the user on macOS (`getconf DARWIN_USER_TEMP_DIR`) is
// `<vars>/user/T`.
test("a place that holds the home, temp or data folder shows a file of the owner", async () => {
  // Outside `/var/folders`, which macOS guards as a whole, and in a folder
  // that a mark can cover.
  const base = mkdtempSync(join(markableHomeDir(), "chat-show-"))
  cleanups.push(() => rmSync(base, { recursive: true, force: true }))
  const folder = (prefix: string) => mkdtempSync(join(base, prefix))
  // The folder that holds the data folder of the runner, and no other.
  const above = folder("above-")
  // Its mark is from before the rule for folders with keys.
  const store = openStore({ folder: join(above, "data") })
  store.putRepository({ folder: above, repository: null, trust: true })
  store.close()
  const s = setup(join(above, "data"))
  const parent = folder("parent-")
  const owner = { home: join(parent, "owner"), getconf: true }
  mkdirSync(owner.home)
  writeFileSync(join(parent, "hosts"), "a file of the Mac")
  // The folder of the user with its temp folder `T`, as macOS makes it.
  const vars = folder("vars-")
  const user = join(vars, "user")
  mkdirSync(join(user, "T", "app"), { recursive: true })
  writeFileSync(join(vars, "secret"), "a file of another user")
  writeFileSync(join(user, "T", "draft"), "a temp file of another app")
  writeFileSync(join(above, "beside"), "a file beside the data folder")
  const place = folder("place-")
  writeFileSync(join(place, "notes.png"), pngOf(4, 4))

  const realOs = { ...os }
  const realChild = { ...childProcess }
  mock.module("node:os", () => ({
    ...realOs,
    homedir: () => owner.home,
    tmpdir: () => join(user, "T"),
  }))
  mock.module("node:child_process", () => ({
    ...realChild,
    execFile(
      file: string,
      args: string[],
      options: unknown,
      done: (error: Error | null, out?: unknown) => void,
    ) {
      if (!file.endsWith("getconf")) {
        return realChild.execFile(file, args, options as object, done)
      }
      if (!owner.getconf) return done(new Error("getconf failed"))
      done(null, { stdout: `${join(user, "T")}/\n`, stderr: "" })
    },
  }))
  try {
    const refused = (folder: string, path: string, error = OUTSIDE) =>
      noShowIn(s, folder, path, error)
    await refused(parent, "hosts")
    await refused(vars, "secret")
    // The temp folder shows an image, whatever the folder of the thread is.
    const noImage = "its content is not a PNG"
    await refused(join(user, "T"), "draft", noImage)
    await refused(above, "beside")
    // No mark covers a folder in the temp folder (runner spec 5.11).
    expect(await trust(s, join(user, "T", "app"))).toBe(false)
    await refused(user, "T/draft", noImage)
    if (process.platform === "darwin") {
      const thread = await threadIn(s, place)
      expect(await show(s, thread, { path: "notes.png" })).toEqual({
        error: null,
        value: "Shown to the owner: notes.png",
      })
      // With no temp folder of the user, no file is shown.
      owner.getconf = false
      await refused(place, "notes.png", NO_TEMP)
      owner.getconf = true
    }
    // A home folder with no real path: no file is shown.
    owner.home = join(parent, "gone")
    await refused(place, "notes.png", NO_GUARD)
  } finally {
    mock.module("node:child_process", () => realChild)
    mock.module("node:os", () => realOs)
  }
})

// Bug: the guard took the temp folder from `tmpdir()`, which reads TMPDIR.
// A runner started over ssh or from a bare shell has none, so `tmpdir()`
// is `/tmp`, and a place at `/private/var` held the temp folders and caches
// of each user of the Mac. Then the guard covered only the folder of this
// user, so the folders of other users in `/var/folders` and the data volume
// passed.
test.if(process.platform === "darwin")(
  "a runner with no TMPDIR shows a file of the folders of the users",
  async () => {
    const bare = mkdtempSync("/tmp/chat-show-")
    cleanups.push(() => rmSync(bare, { recursive: true, force: true }))
    mkdirSync(join(bare, "home"))
    const s = setup(join(bare, "data"))
    const realOs = { ...os }
    mock.module("node:os", () => ({
      ...realOs,
      homedir: () => join(bare, "home"),
      tmpdir: () => "/tmp",
    }))
    try {
      const temp = await fsPromises.realpath(
        Bun.spawnSync(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"])
          .stdout.toString()
          .trim(),
      )
      const user = dirname(temp)
      const others = readdirSync("/private/var/folders")
        .map((name) => join("/private/var/folders", name))
        .filter((folder) => folder !== dirname(user))
      expect(others.length).toBeGreaterThan(0)
      const folders = [
        "/private/var",
        join(user, "C"),
        ...others,
        "/System/Volumes",
        "/System/Volumes/Data",
      ]
      for (const folder of folders) {
        // A folder of the thread would answer NOT_A_FILE.
        await noShowIn(s, folder, ".")
      }
      // No mark covers a folder in the temp folders of the users (runner spec 5.11).
      const app = mkdtempSync(join(temp, "chat-show-app-"))
      cleanups.push(() => rmSync(app, { recursive: true, force: true }))
      expect(await trust(s, app)).toBe(false)
    } finally {
      mock.module("node:os", () => realOs)
    }
  },
)

// Bug: the agent names a wrong file, such as its key or the source of a
// page, and the runner keeps a copy that each paired device can read. Or an
// image of few bytes takes all the memory of the page.
test("a file that is no whole image of a fair size reaches the reply", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  const png = pngOf(40, 30)
  // One wrong byte in the pixels: a browser shows a blank or a wrong image.
  const damaged = png.with(41, 0)
  const files: [name: string, bytes: string | Uint8Array, why: string][] = [
    ["key.png", "the private key", "its content is not a PNG"],
    ["chart.svg", "<svg><script>alert(1)</script></svg>", "save a PNG of it"],
    ["page.html", "<!doctype html><p>The page.</p>", "save a PNG of it"],
    [
      "header.png",
      Buffer.concat([png.subarray(0, 33), Buffer.from("the private key")]),
      "not a whole one",
    ],
    ["cut.png", png.subarray(0, -4), "not a whole one"],
    ["damaged.png", damaged, "not a whole one"],
    ["bomb.png", pngOf(30_000, 30_000), "at most 50 million"],
    ["film.gif", animationOf("gif", 3_001), "more than 3000 frames"],
    ["large.png", pngOf(40, 30, 10 * MIB + 1), "at most 10 MiB"],
  ]
  for (const [name, bytes] of files) writeFileSync(join(place, name), bytes)
  const thread = await threadIn(s, place)

  for (const [name, , why] of files) {
    expect((await show(s, thread, { path: name })).error).toContain(why)
  }
  expect(shown(s, thread)).toEqual([])
  expect(stored(s)).toEqual([])
})

// Bug: an agent that loops puts hundreds of images in one reply.
test("a turn shows more images than its limit", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  writeFileSync(join(place, "chart.png"), pngOf(4, 4))
  const thread = await threadIn(s, place)
  const limit = limits.attachmentLimits.turnShows
  // At the same time, so the calls that run count too.
  const answers = await Promise.all(
    Array.from({ length: limit + 3 }, () =>
      show(s, thread, { path: "chart.png" }),
    ),
  )
  const refused = answers.filter(({ error }) => error !== null)
  expect(refused).toHaveLength(3)
  expect(refused[0]?.error).toContain("one turn shows at most")
  expect(shown(s, thread)).toHaveLength(limit)
})

// Bug: agents save a screenshot in the temp folder, and the runner refused
// it there. But the temp folder is no way around the other checks: the data
// folder of the runner in it, a link out of it, and a file of another user.
test("a screenshot in the temp folder does not show, or opens more than itself", async () => {
  const temp = mkdtempSync(join(os.tmpdir(), "chat-show-"))
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }))
  const s = setup(join(temp, "data"))
  const place = tempFolder("chat-show-place-")
  const away = tempFolder("chat-show-away-")
  for (const folder of [temp, away, join(temp, "data")]) {
    writeFileSync(join(folder, "shot.png"), pngOf(4, 4))
  }
  symlinkSync(join(away, "shot.png"), join(temp, "link.png"))
  const thread = await threadIn(s, place)

  const path = join(temp, "shot.png")
  expect((await show(s, thread, { path })).error).toBeNull()
  for (const closed of [
    join(temp, "link.png"),
    join(temp, "data", "shot.png"),
  ]) {
    expect((await show(s, thread, { path: closed })).error).toBe(OUTSIDE)
  }
  const uid = process.getuid?.() ?? 0
  const spy = spyOn(process as { getuid(): number }, "getuid")
  spy.mockReturnValue(uid + 1)
  try {
    expect((await show(s, thread, { path })).error).toContain("another user")
  } finally {
    spy.mockRestore()
  }
  expect(shown(s, thread)).toHaveLength(1)
})

test("a shown file is removed by the sweep while the thread still names it", async () => {
  const s = setup()
  const place = tempFolder("chat-show-place-")
  writeFileSync(join(place, "chart.png"), pngOf(4, 4))
  const thread = await threadIn(s, place)
  expect((await show(s, thread, { path: "chart.png" })).error).toBeNull()
  const id = hashOf(pngOf(4, 4))

  s.clock.t += 25 * HOUR
  await s.runner.attachments.sweep(s.clock.t)
  expect(stored(s)).toContain(id)

  // A delete of the thread lets the file go.
  expect(
    await s.runner.command({
      id: crypto.randomUUID(),
      thread,
      type: "thread.delete",
    }),
  ).toMatchObject({ state: "accepted" })
  await s.runner.attachments.sweep(s.clock.t)
  expect(stored(s)).not.toContain(id)
})

// Bug: a place at a folder that holds the home, temp or data folder showed
// any file in it. The trust check now refuses a thread in most of these
// folders first, so this case reads the guard alone.
test("the guard refuses each folder that is or holds a guarded folder", () => {
  const user = "/private/var/folders/ab/cd"
  const data = "/System/Volumes/Data"
  const real = ["/home/user", `${user}/T`, "/srv/runner/data", user]
  const guards = {
    held: [...real, ...real.map((path) => data + path)],
    userTemp: `${user}/T`,
  }
  const cases: [path: string, guarded: boolean][] = [
    ["/", true],
    ["/home", true],
    ["/home/user", true],
    ["/home/user/work", false],
    ["/srv/runner", true],
    ["/srv/runner/data", true],
    ["/private/var", true],
    [user, true],
    [`${user}/T`, true],
    [`${user}/T/app`, false],
    [`${user}/C`, true],
    [`${user}/X/clone`, true],
    ["/srv/work", false],
    ["/private/var/folders/zz/yy", true],
    ["/System/Volumes", true],
    [data, true],
    [`${data}/home/user/work`, false],
    [`${data}${user}/C`, true],
    [`${data}/private/var/folders/zz/yy`, true],
  ]
  for (const [path, guarded] of cases) {
    expect({ path, guarded: isGuarded(path, guards) }).toEqual({
      path,
      guarded,
    })
  }
  const linux = { held: ["/home/user", "/tmp"], userTemp: null }
  expect(isGuarded("/tmp", linux)).toBe(true)
  expect(isGuarded("/tmp/work", linux)).toBe(false)
  expect(isGuarded("/srv/work", linux)).toBe(false)
})
