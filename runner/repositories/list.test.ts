// The tests of the trust mark (runner issue 12, runner spec 5.11). A hook or
// an MCP server of a folder runs code on the Mac on the first turn, so the
// thread host refuses `thread.create` in a folder that the owner did not
// trust. Each test runs the core with the fake driver, and sends commands as
// the app does (the socket) and as the runner itself does (`command` of the
// core).
import {
  PROTOCOL_VERSION,
  holdsHidden,
  REFUSAL,
  type Command,
  type GitCommandApprovalList,
  type GitCommandList,
  type Receipt,
  type Repository,
} from "@jrnxf/tiller/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import * as fs from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import { basename, dirname, join, relative } from "node:path"

import { startRunner, type Runner } from "../core/core"
import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import { startServer } from "../server/server"
import { FileNotAbsolute } from "../store/approved-commands"
import {
  dropLastStop,
  dropSectionColumns,
  dropSettleSettings,
} from "../store/older-store"
import { openStore, STORE_FILE, type Store } from "../store/store"
import { FolderTooWide, makeRepositories } from "./list"
import { markableTempdir } from "./markable-temp"
import { aclWrite, privateGroup } from "./owner"
import { canHoldMark, failureText, LOADED_LIMIT } from "./path"
import { isPrivate } from "./private-folders"

const cleanups: (() => void | Promise<void>)[] = []

/**
 * A turn that stands still until the test ends. A start saves a session, so
 * a kill leaves a cut turn that can resume.
 */
const holdTurn = ({
  kind,
}: {
  kind: "start" | "task" | "resume"
}): FakeTurn => ({
  steps: [
    ...(kind === "start"
      ? [
          {
            kind: "event" as const,
            event: {
              type: "run.start" as const,
              model: "m",
              tools: [],
              sessionId: "sess-1",
              resumed: false,
            },
          },
          { kind: "saved" as const, data: { sessionId: "sess-1" } },
        ]
      : []),
    { kind: "hold" as const },
  ],
  result: { ...stoppedResult, status: "success", subtype: "success" },
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A new folder, at its real path (the temp folder of macOS is a link). */
function tempFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(markableTempdir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

/** The setting `key` of the `.git/config` of `folder`, or none for null. */
function local(folder: string, key: string | null) {
  return key === null ? [] : [{ key, file: join(folder, ".git", "config") }]
}

/**
 * The kind of a folder whose path checks all pass: trusted, or a shell
 * setting of its repository, which refuses the thread with its own kind.
 */
const passed = expect.stringMatching(/^(trusted|commands)$/)

/**
 * A new folder strictly below the home folder, at its real path. The first
 * start marks only such a folder. The rule and this helper both read
 * `homedir()`, which follows `HOME`, so they agree on the home folder.
 */
function homeFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(homedir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

type Harness = {
  /** The folder of the store. */
  folder: string
  core: Runner
  /** Each driver that the core made, in order. */
  drivers: FakeDriver[]
  /** One request on the socket, as the app sends it. */
  socket(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<Response>
}

function harness(
  folder = tempFolder("runner-trust-"),
  script: Parameters<typeof makeFakeDriver>[0]["script"] = holdTurn,
): Harness {
  const drivers: FakeDriver[] = []
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) => {
      const fake = makeFakeDriver({ sink, script })
      drivers.push(fake)
      return fake
    },
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  const server = startServer({ folder, core, name: "test mac" })
  cleanups.push(() => server.stop())
  return {
    folder,
    core,
    drivers,
    socket: (path, init = {}) =>
      fetch(`http://runner${path}`, {
        method: init.method ?? "GET",
        headers: {
          "Protocol-Version": String(PROTOCOL_VERSION),
          "content-type": "application/json",
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        unix: server.path,
      } as RequestInit),
  }
}

function create(
  core: Runner,
  folder: string,
  more: Record<string, unknown> = {},
): Command {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner: core.id,
    place: { folder },
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Go." },
    ...more,
  } as Command
}

/** Sends a command on the socket, as the app does. */
async function sendOnSocket(h: Harness, command: Command): Promise<Receipt> {
  const answer = await h.socket(`/v1/threads/${command.thread}/commands`, {
    method: "POST",
    body: command,
  })
  expect(answer.status).toBe(200)
  return (await answer.json()) as Receipt
}

async function trust(h: Harness, folder: string): Promise<Repository> {
  const answer = await h.socket("/v1/repositories", {
    method: "POST",
    body: { folder, trust: true },
  })
  expect(answer.status).toBe(200)
  return (await answer.json()) as Repository
}

async function list(h: Harness): Promise<Repository[]> {
  const answer = await h.socket("/v1/repositories")
  return ((await answer.json()) as { repositories: Repository[] }).repositories
}

function send(thread: string, text: string): Command {
  return {
    id: crypto.randomUUID(),
    thread,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text },
    how: "auto",
  } as Command
}

/** A new folder with the store files of `folder`, as a kill leaves them. */
function killCopy(folder: string): string {
  const copy = tempFolder("runner-trust-crash-")
  for (const suffix of ["", "-wal"]) {
    const file = join(folder, STORE_FILE + suffix)
    if (existsSync(file)) copyFileSync(file, join(copy, STORE_FILE + suffix))
  }
  return copy
}

function refusal(receipt: Receipt): string | undefined {
  return receipt.state === "refused" ? receipt.reason.code : undefined
}

/** Waits until `ready` is true, for at most 5s. */
async function until(ready: () => boolean): Promise<void> {
  const end = Date.now() + 5000
  while (!ready()) {
    if (Date.now() > end) throw new Error("The wait timed out.")
    await Bun.sleep(10)
  }
}

describe("the trust mark", () => {
  test("a marked folder that another user can write names the cause, not a new trust", async () => {
    // Runner issue 43: the trust rule found the cause, then dropped it. The
    // refusal asked the owner to trust a folder that had a mark already, and
    // the refusal of the mark named example causes, not the one that applied.
    const h = harness()
    const folder = tempFolder("runner-trust-open-")
    await trust(h, folder)
    chmodSync(folder, 0o777)
    try {
      const receipt = await h.core.command(create(h.core, folder))
      expect(receipt.state === "refused" ? receipt.reason : null).toEqual({
        code: REFUSAL.folderCheckFailed,
        message: `This folder failed the trust check: another user can write ${folder}. Remove the write bits of the group and of others, such as with chmod go-w, then try again.`,
      })
      const row = h.core.repositories
        .list()
        .find((one) => one.folder === folder)
      expect(() => h.core.repositories.trust(row?.id ?? "", true)).toThrow(
        `${folder} cannot be trusted: another user can write ${folder}. Remove the write bits of the group and of others, such as with chmod go-w, then try again.`,
      )
    } finally {
      chmodSync(folder, 0o755)
    }
  })

  test("a thread that starts past the socket starts in a folder that the owner never trusted", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-place-")
    const fromApp = create(h.core, folder)
    const direct = create(h.core, folder)

    expect(refusal(await sendOnSocket(h, fromApp))).toBe(
      REFUSAL.folderUntrusted,
    )
    const receipt = await h.core.command(direct)
    expect(receipt).toEqual({
      command: direct.id,
      state: "refused",
      reason: {
        code: REFUSAL.folderUntrusted,
        message:
          "This folder is not trusted. Trust it on the machine that runs the agents.",
      },
    })
    expect(h.core.threads()).toEqual([])
    expect(h.core.log(fromApp.thread)).toBeNull()
    expect(h.core.log(direct.thread)).toBeNull()

    // A mark through the socket lets the same command start.
    await trust(h, folder)
    expect((await h.core.command(direct)).state).toBe("accepted")
  })

  test("a command sets a trust mark", async () => {
    const h = harness()
    const parent = tempFolder("runner-trust-parent-")
    const below = join(parent, "below")
    mkdirSync(below)
    const other = tempFolder("runner-trust-other-")
    await trust(h, parent)
    const before = await list(h)

    // A field that names a mark, on the place and on the command.
    const marked = create(h.core, other, {
      trust: true,
      trusted: true,
      place: { folder: other, trust: true, trusted: true },
    })
    expect(refusal(await sendOnSocket(h, marked))).toBe(REFUSAL.folderUntrusted)
    expect(refusal(await h.core.command(marked))).toBe(REFUSAL.folderUntrusted)

    // A thread in a trusted folder below joins the list with no mark.
    const inside = create(h.core, below, { trust: true })
    expect((await h.core.command(inside)).state).toBe("accepted")
    const update = {
      id: crypto.randomUUID(),
      thread: inside.thread,
      type: "thread.update",
      title: "A title",
      trust: true,
      trusted: true,
    } as unknown as Command
    expect((await sendOnSocket(h, update)).state).toBe("accepted")
    expect((await h.core.command(update)).state).toBe("accepted")

    let after = await list(h)
    for (let i = 0; i < 100 && after.length === before.length; i += 1) {
      await Bun.sleep(5)
      after = await list(h)
    }
    expect(after.filter((row) => row.trusted)).toEqual(
      before.filter((row) => row.trusted),
    )
    expect(after.find((row) => row.folder === below)).toMatchObject({
      trusted: false,
      trustedAt: null,
    })
    expect(after.some((row) => row.folder === other)).toBe(false)
  })

  test("a link inside a trusted folder trusts the folder it points to", async () => {
    const h = harness()
    const trusted = tempFolder("runner-trust-mark-")
    const outside = tempFolder("runner-trust-outside-")
    symlinkSync(outside, join(trusted, "link"))
    await trust(h, trusted)

    // The link, and a `..` out of the trusted folder, are checked at the
    // real path, and refused.
    const viaLink = create(h.core, join(trusted, "link"))
    const viaDots = create(h.core, `${trusted}/../${outside.split("/").pop()}`)
    expect(refusal(await h.core.command(viaLink))).toBe(REFUSAL.folderUntrusted)
    expect(refusal(await h.core.command(viaDots))).toBe(REFUSAL.folderUntrusted)

    // A link to a folder inside it runs at the real path.
    mkdirSync(join(trusted, "app"))
    symlinkSync(join(trusted, "app"), join(outside, "app-link"))
    const viaInnerLink = create(h.core, join(outside, "app-link"))
    expect((await h.core.command(viaInnerLink)).state).toBe("accepted")
    const summary = h.core
      .threads()
      .find((one) => one.id === viaInnerLink.thread)
    expect(summary?.place.folder).toBe(join(trusted, "app"))
  })

  test("a folder whose name starts like a trusted folder is trusted", async () => {
    const h = harness()
    const root = tempFolder("runner-trust-names-")
    for (const name of ["b", "bc", join("b", "c")]) mkdirSync(join(root, name))
    await trust(h, join(root, "b"))

    const below = create(h.core, join(root, "b", "c"))
    const sameStart = create(h.core, join(root, "bc"))
    const above = create(h.core, root)
    expect((await h.core.command(below)).state).toBe("accepted")
    expect(refusal(await h.core.command(sameStart))).toBe(
      REFUSAL.folderUntrusted,
    )
    expect(refusal(await h.core.command(above))).toBe(REFUSAL.folderUntrusted)

    // A case change of the name finds the same folder on a volume that
    // ignores case, and stores its name as the disk has it. On a volume
    // that keeps case, no such folder exists.
    const upper = create(h.core, join(root, "B", "c"))
    const receipt = await h.core.command(upper)
    if (receipt.state === "accepted") {
      const place = h.core
        .threads()
        .find((one) => one.id === upper.thread)?.place
      expect(place?.folder).toBe(join(root, "b", "c"))
    } else {
      expect(refusal(receipt)).toBe(REFUSAL.folderMissing)
    }
  })

  test("a message starts a turn in a folder whose mark the owner took back", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-back-")
    const row = await trust(h, folder)
    const first = create(h.core, folder)
    expect((await h.core.command(first)).state).toBe("accepted")

    const back = await h.socket(`/v1/repositories/${row.id}`, {
      method: "PATCH",
      body: { trust: false },
    })
    expect(back.status).toBe(200)
    const retry = {
      id: crypto.randomUUID(),
      thread: first.thread,
      type: "turn.retry",
    } as Command
    expect(refusal(await sendOnSocket(h, send(first.thread, "Again.")))).toBe(
      REFUSAL.folderUntrusted,
    )
    expect(refusal(await h.core.command(retry))).toBe(REFUSAL.folderUntrusted)

    // A folder that is gone gets its own refusal, not the trust dialog.
    rmSync(folder, { recursive: true })
    expect(refusal(await h.core.command(send(first.thread, "Again.")))).toBe(
      REFUSAL.folderMissing,
    )
  })

  test("a cut turn resumes after a restart in a folder whose mark the owner took back", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-resume-")
    const row = await trust(h, folder)
    const first = create(h.core, folder)
    expect((await h.core.command(first)).state).toBe("accepted")
    await h.drivers[0]?.held()
    // A command after the turn start waits for its writes in the lane.
    const settle = {
      id: crypto.randomUUID(),
      thread: first.thread,
      type: "thread.update",
      title: "Settled",
    } as Command
    expect((await h.core.command(settle)).state).toBe("accepted")

    // A kill while the mark holds: the cut turn resumes.
    const trusted = harness(killCopy(h.folder))
    await trusted.core.ready
    expect(
      trusted.drivers.flatMap((d) => d.requests).map((r) => r.kind),
    ).toEqual(["resume"])

    // A kill after the owner took the mark back: the cut turn waits.
    expect(h.core.repositories.trust(row.id, false)?.trusted).toBe(false)
    const untrusted = harness(killCopy(h.folder))
    await untrusted.core.ready
    expect(untrusted.drivers.flatMap((d) => d.requests)).toEqual([])
    expect(untrusted.core.state(first.thread)?.state).not.toBe("running")
    // Its end says why, not that the setting "resume a cut turn" is off.
    const ends = (untrusted.core.log(first.thread) ?? []).filter(
      (entry) => entry.event.type === "result",
    )
    expect(ends.at(-1)?.event).toMatchObject({
      subtype: REFUSAL.folderUntrusted,
      errors: [
        "This folder is not trusted. Trust it on the machine that runs the agents.",
      ],
    })
  })

  test("the app trusts a folder that holds the home folder", async () => {
    const h = harness()
    const home = realpathSync(homedir())
    const shared = tempFolder("runner-trust-shared-")
    chmodSync(shared, 0o777)
    // A folder in the temp folder, which a sandbox lets an agent write. On
    // macOS `tmpdir()` is a link path (`/var` is a link to `/private/var`).
    const inTemp = mkdtempSync(join(tmpdir(), "runner-trust-in-temp-"))
    cleanups.push(() => rmSync(inTemp, { recursive: true, force: true }))
    // On macOS, a folder of `/var/folders` outside the temp folder of this
    // run: the cache folder of the user, which a runner with no `TMPDIR`
    // could take for any other folder.
    const caches =
      process.platform === "darwin"
        ? [
            Bun.spawnSync(["/usr/bin/getconf", "DARWIN_USER_CACHE_DIR"])
              .stdout.toString()
              .trim(),
          ]
        : []
    for (const folder of [
      ...caches,
      "/",
      home,
      dirname(home),
      "/tmp",
      tmpdir(),
      shared,
      inTemp,
      realpathSync(inTemp),
    ]) {
      const answer = await h.socket("/v1/repositories", {
        method: "POST",
        body: { folder, trust: true },
      })
      expect([folder, answer.status]).toEqual([folder, 400])
      expect(((await answer.json()) as { code: string }).code).toBe(
        "folder_too_wide",
      )
    }
    expect(await list(h)).toEqual([])

    // The socket leaves out the rule of the first start: a folder of the
    // owner in a dot folder of home, or on an external volume, stays allowed.
    const outside = tempFolder("runner-trust-volume-")
    expect((await trust(h, outside)).trusted).toBe(true)
  })

  test("the app trusts a folder that holds keys", async () => {
    const data = tempFolder("runner-trust-")
    const [inner, old] = [join(data, "inner"), join(data, "old")]
    mkdirSync(inner)
    mkdirSync(old)
    const link = join(tempFolder("runner-trust-link-"), "app")
    symlinkSync(inner, link)
    // A mark from before the rule.
    const store = openStore({ folder: data })
    const { id } = store.putRepository({
      folder: old,
      repository: null,
      trust: true,
    })
    store.close()
    const h = harness(data)
    const answer = async (method: string, path: string, body: unknown) => {
      const response = await h.socket(path, { method, body })
      const { code } = (await response.json()) as { code?: string }
      return [response.status, code]
    }

    for (const folder of [data, dirname(data), inner, link, old]) {
      const body = { folder, trust: true }
      expect([
        folder,
        ...(await answer("POST", "/v1/repositories", body)),
      ]).toEqual([folder, 400, "folder_private"])
    }
    // The old mark holds until the owner takes it back, and then for good.
    expect(await list(h)).toMatchObject([{ folder: old, trusted: true }])
    const first = create(h.core, old)
    expect((await h.core.command(first)).state).toBe("accepted")
    const row = `/v1/repositories/${id}`
    expect(await answer("PATCH", row, { trust: false })).toEqual([
      200,
      undefined,
    ])
    expect(await answer("PATCH", row, { trust: true })).toEqual([
      400,
      "folder_private",
    ])
    // The thread does not ask for a trust that the runner refuses.
    expect(await h.core.command(send(first.thread, "Go on."))).toMatchObject({
      reason: {
        code: REFUSAL.folderCheckFailed,
        message: `${old} can hold keys or the data of an app, so tiller does not add it. Choose the folder of a project.`,
      },
    })
  })

  test("a turn runs on in a folder whose mark the owner takes back", async () => {
    const h = harness()
    const back = tempFolder("runner-trust-stop-")
    const gone = tempFolder("runner-trust-drop-")
    const kept = tempFolder("runner-trust-kept-")
    const rows = [
      await trust(h, back),
      await trust(h, gone),
      await trust(h, kept),
    ]
    const threads: string[] = []
    for (const folder of [back, gone, kept]) {
      const one = create(h.core, folder)
      expect((await h.core.command(one)).state).toBe("accepted")
      await until(() => h.drivers.length === threads.length + 1)
      await h.drivers[threads.length]?.held()
      threads.push(one.thread)
    }
    const stops = () =>
      h.drivers.map((d) => d.requests.some((r) => r.kind === "stop"))

    const patch = await h.socket(`/v1/repositories/${rows[0]?.id}`, {
      method: "PATCH",
      body: { trust: false },
    })
    expect(patch.status).toBe(200)
    const remove = await h.socket(`/v1/repositories/${rows[1]?.id}`, {
      method: "DELETE",
    })
    expect(remove.ok).toBe(true)

    await until(() => stops()[0] === true && stops()[1] === true)
    await until(() =>
      threads
        .slice(0, 2)
        .every((thread) => h.core.state(thread)?.state !== "running"),
    )
    // A task in the background outlives the turn, so it ends too.
    const ended = () => h.drivers.map((d) => d.tasksEnded > 0)
    await until(() => ended()[0] === true && ended()[1] === true)
    // A thread in a folder that keeps its mark runs on.
    expect(stops()[2]).toBe(false)
    expect(ended()[2]).toBe(false)
    expect(h.core.state(threads[2] ?? "")?.state).toBe("running")
  })

  test("a queued message starts after the owner takes the mark back", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-queue-")
    const row = await trust(h, folder)
    const first = create(h.core, folder)
    expect((await h.core.command(first)).state).toBe("accepted")
    await h.drivers[0]?.held()
    const queued = send(first.thread, "Then this.")
    expect((await h.core.command(queued)).state).toBe("accepted")
    expect(h.core.state(first.thread)?.queued).toHaveLength(1)

    const patch = await h.socket(`/v1/repositories/${row.id}`, {
      method: "PATCH",
      body: { trust: false },
    })
    expect(patch.status).toBe(200)
    await until(() => h.core.state(first.thread)?.state !== "running")
    await until(() => h.core.state(first.thread)?.queued.length === 0)

    // The message shows in its own turn, with the reason it did not run.
    const entries = h.core.log(first.thread) ?? []
    const message = entries.find(
      (entry) =>
        entry.event.type === "user.message" &&
        (entry.event as { command?: string }).command === queued.id,
    )
    const result = entries.find(
      (entry) => entry.turn === message?.turn && entry.event.type === "result",
    )
    expect(result?.event).toMatchObject({
      status: "error",
      subtype: REFUSAL.folderUntrusted,
      errors: [
        "This folder is not trusted. Trust it on the machine that runs the agents.",
      ],
    })
    // The stopped turn ends after the refused one, and the row still reads
    // failed: the refused turn is the newer one.
    const stopped = entries.find((e) => e.event.type === "run.cancel")?.turn
    await until(() =>
      (h.core.log(first.thread) ?? []).some(
        (e) => e.turn === stopped && e.event.type === "result",
      ),
    )
    expect(h.core.state(first.thread)?.state).toBe("failed")
    // A new mark starts no old message on its own.
    await trust(h, folder)
    await Bun.sleep(50)
    const starts = h.drivers
      .flatMap((d) => d.requests)
      .filter((r) => r.kind === "start")
    expect(starts).toHaveLength(1)
  })

  test("a stuck queued message starts after the owner takes the mark back", async () => {
    // A queued message whose start failed waits with no turn running.
    const h = harness(undefined, (turn) => {
      if (turn.text === "Then this.") throw new Error("The agent is gone.")
      return holdTurn(turn)
    })
    const folder = tempFolder("runner-trust-stuck-")
    const row = await trust(h, folder)
    const first = create(h.core, folder)
    expect((await h.core.command(first)).state).toBe("accepted")
    await h.drivers[0]?.held()
    expect((await h.core.command(send(first.thread, "Then this."))).state).toBe(
      "accepted",
    )
    h.drivers[0]?.release()
    await until(() => h.core.state(first.thread)?.state !== "running")
    expect(h.core.state(first.thread)?.queued).toHaveLength(1)

    const patch = await h.socket(`/v1/repositories/${row.id}`, {
      method: "PATCH",
      body: { trust: false },
    })
    expect(patch.status).toBe(200)
    await until(() => h.core.state(first.thread)?.queued.length === 0)
  })

  test("a folder that another user can take over is trusted", async () => {
    const h = harness()
    async function post(folder: string): Promise<[number, string]> {
      const answer = await h.socket("/v1/repositories", {
        method: "POST",
        body: { folder, trust: true },
      })
      return [answer.status, ((await answer.json()) as { code: string }).code]
    }
    async function patch(id: string, trust: boolean): Promise<number> {
      const answer = await h.socket(`/v1/repositories/${id}`, {
        method: "PATCH",
        body: { trust },
      })
      return answer.status
    }
    // Each user can write the parent, sticky or not: another user can put a
    // CLAUDE.md in it, which Claude Code loads from each folder above.
    const open = tempFolder("runner-trust-open-")
    const inOpen = join(open, "repository")
    mkdirSync(inOpen)
    // 0o1703 is world write with the sticky bit and no group write.
    for (const mode of [0o777, 0o1777, 0o1703]) {
      chmodSync(open, mode)
      expect(await post(inOpen)).toEqual([400, "folder_too_wide"])
    }
    const inTmp = realpathSync(mkdtempSync(join("/tmp", "runner-trust-tmp-")))
    cleanups.push(() => rmSync(inTmp, { recursive: true, force: true }))
    expect(await post(inTmp)).toEqual([400, "folder_too_wide"])

    // A new mark on a row of the list keeps to the same rule.
    chmodSync(open, 0o755)
    const row = await trust(h, inOpen)
    expect(await patch(row.id, false)).toBe(200)
    chmodSync(open, 0o1777)
    expect(await patch(row.id, true)).toBe(400)
    chmodSync(open, 0o755)
    // A row whose folder is now a link is not the folder the owner added.
    renameSync(inOpen, `${inOpen}-moved`)
    symlinkSync(`${inOpen}-moved`, inOpen)
    expect(await patch(row.id, true)).toBe(400)

    // Below a mark: each folder on the way to the thread's folder, and the
    // thread's own, must be the owner's alone.
    const parent = tempFolder("runner-trust-mode-")
    const middle = join(parent, "middle")
    const leaf = join(middle, "leaf")
    mkdirSync(leaf, { recursive: true })
    await trust(h, parent)
    expect(h.core.repositories.trusted(leaf).kind).toBe("trusted")
    for (const folder of [middle, leaf]) {
      chmodSync(folder, 0o777)
      expect(refusal(await h.core.command(create(h.core, leaf)))).toBe(
        REFUSAL.folderCheckFailed,
      )
      chmodSync(folder, 0o755)
    }
    // Above a mark: a folder that another user can write now.
    const outer = tempFolder("runner-trust-outer-")
    const marked = join(outer, "marked")
    mkdirSync(marked)
    await trust(h, marked)
    expect(h.core.repositories.trusted(marked).kind).toBe("trusted")
    chmodSync(outer, 0o777)
    expect(h.core.repositories.trusted(marked).kind).toBe("untrusted")
    chmodSync(outer, 0o755)
    // Claude Code loads the memory file of each folder above too.
    const above = join(outer, "CLAUDE.md")
    writeFileSync(above, "")
    chmodSync(above, 0o666)
    expect(h.core.repositories.trusted(marked).kind).toBe("untrusted")
    chmodSync(above, 0o644)
    expect(h.core.repositories.trusted(marked).kind).toBe("trusted")
    // Group write: each local user of macOS is in the group `staff`. On
    // Linux only a private group of the user holds no one else.
    chmodSync(leaf, 0o775)
    const groupAlone = process.platform !== "darwin" && privateGroup()
    expect(h.core.repositories.trusted(leaf).kind).toBe(
      groupAlone ? "trusted" : "untrusted",
    )

    // A folder that another user owns is not trusted below a mark.
    const store = openStore({ folder: tempFolder("runner-trust-store-") })
    cleanups.push(() => store.close())
    store.putRepository({ folder: "/", repository: null, trust: true })
    if (statSync("/usr").uid !== process.getuid?.()) {
      expect(
        makeRepositories(store, {
          data: tempFolder("runner-trust-data-"),
        }).trusted("/usr").kind,
      ).toBe("untrusted")
    }
  })

  test("a file that Claude Code loads, or an ACL, lets another user in", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-loaded-")
    mkdirSync(join(folder, ".claude"))
    mkdirSync(join(folder, ".git", "hooks"), { recursive: true })
    const folders = [".claude/hooks", ".claude/agents", ".claude/skills/one"]
    for (const name of folders)
      mkdirSync(join(folder, name), { recursive: true })
    const files = [
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".claude/hooks/check.sh",
      ".claude/CLAUDE.md",
      ".mcp.json",
      "CLAUDE.md",
      "CLAUDE.local.md",
      ".git/config",
      ".git/hooks/pre-commit",
    ]
    for (const name of files) writeFileSync(join(folder, name), "{}")
    // The worktrees below `.claude` are the agent's work, not its setup.
    const work = join(folder, ".claude", "worktrees", "one")
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, "notes.txt"), "")
    chmodSync(join(work, "notes.txt"), 0o666)
    await trust(h, folder)
    const trusted = () => h.core.repositories.trusted(folder).kind
    expect(trusted()).toBe("trusted")
    // Another user who can write one of them puts a hook in the next turn: a
    // settings hook runs a script, and a commit of the agent runs a git hook.
    for (const name of [
      ".claude",
      ".git",
      ".git/hooks",
      ...folders,
      ...files,
    ]) {
      const path = join(folder, name)
      const mode = statSync(path).mode & 0o7777
      chmodSync(path, mode | 0o002)
      expect({ name, kind: trusted() }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, mode)
    }
    expect(trusted()).toBe("trusted")
    // A tree too big to read before each turn is not trusted.
    const many = join(folder, ".claude", "many")
    mkdirSync(many)
    for (let i = 0; i <= LOADED_LIMIT; i += 1) {
      writeFileSync(join(many, String(i)), "")
    }
    expect(trusted()).toBe("untrusted")
    rmSync(many, { recursive: true })

    // A worktree: its `.git` file names the git folder of the main checkout,
    // whose config and hooks it runs.
    const main = tempFolder("runner-trust-main-")
    const tree = join(tempFolder("runner-trust-tree-"), "tree")
    const git = (...args: string[]) =>
      expect(spawnSync("git", ["-C", main, ...args]).status).toBe(0)
    git("init", "-q")
    git(
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    )
    git("worktree", "add", "-q", tree)
    await trust(h, tree)
    const treeTrusted = () => h.core.repositories.trusted(tree).kind
    expect(treeTrusted()).toBe("trusted")
    for (const name of [".git/hooks", ".git/config"]) {
      const path = join(main, name)
      const mode = statSync(path).mode & 0o7777
      chmodSync(path, mode | 0o002)
      expect({ name, kind: treeTrusted() }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, mode)
    }
    expect(treeTrusted()).toBe("trusted")

    // A link to a file outside the folder.
    const servers = join(tempFolder("runner-trust-target-"), "servers.json")
    writeFileSync(servers, "{}")
    rmSync(join(folder, ".mcp.json"))
    symlinkSync(servers, join(folder, ".mcp.json"))
    expect(trusted()).toBe("trusted")

    // An ACL lets a user write a folder that the mode bits keep closed.
    const run = (...args: string[]) =>
      expect(spawnSync(args[0] ?? "", args.slice(1)).status).toBe(0)
    if (process.platform === "darwin") {
      const me = userInfo().username
      run("/bin/chmod", "+a", `user:${me} allow add_file`, folder)
      run("/bin/chmod", "+a", "everyone deny delete", folder)
      expect(trusted()).toBe("trusted")
      run("/bin/chmod", "+a", "everyone allow add_file", folder)
      expect(trusted()).toBe("untrusted")
      run("/bin/chmod", "-N", folder)
      const memory = join(folder, "CLAUDE.md")
      run("/bin/chmod", "+a", "group:staff allow write", memory)
      expect(trusted()).toBe("untrusted")
      run("/bin/chmod", "-N", memory)
      expect(trusted()).toBe("trusted")
      // A link counts by its target, also for the ACL read.
      run("/bin/chmod", "+a", "everyone allow write", servers)
      expect(trusted()).toBe("untrusted")
      run("/bin/chmod", "-N", servers)
    } else {
      const setfacl = Bun.which("setfacl")
      if (setfacl !== null) {
        run(setfacl, "-m", "u:nobody:rwx", folder)
        expect(trusted()).toBe("untrusted")
        run(setfacl, "-b", folder)
        expect(trusted()).toBe("trusted")
        run(setfacl, "-m", "u:nobody:rw", servers)
        expect(trusted()).toBe("untrusted")
        run(setfacl, "-b", servers)
      }
    }
    expect(trusted()).toBe("trusted")
  })

  // Bug: the rule followed a link to its end in one step and checked only
  // the end, and it read no worktree pointer and no path of the git config.
  // So another user who could write a folder on the way swapped a link, a
  // `commondir` or a hooks folder, and the next turn read their file.
  test("a link, a worktree or the git config lets another user in", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-links-")
    await trust(h, folder)
    const trusted = () => h.core.repositories.trusted(folder).kind
    /** Opens `path` to each user for one check, which must refuse. */
    const opened = (name: string, path: string, mode: number) => {
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: trusted() }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, before)
    }

    // `.mcp.json` leads through a link in a folder outside the mark to a
    // file of the owner, as a link to dotfiles does. Another user who can
    // write the folder of the hop swaps the hop.
    const away = tempFolder("runner-trust-away-")
    const hops = join(away, "hops")
    const files = join(away, "files", "servers")
    mkdirSync(hops)
    mkdirSync(files, { recursive: true })
    writeFileSync(join(files, "servers.json"), "{}")
    symlinkSync(join(files, "servers.json"), join(hops, "hop"))
    symlinkSync(join(hops, "hop"), join(folder, ".mcp.json"))
    expect(trusted()).toBe("trusted")
    opened("the folder of the hop", hops, 0o777)
    opened("the folder of the target", files, 0o777)
    opened("a folder above the target", dirname(files), 0o777)
    rmSync(join(folder, ".mcp.json"))

    // A link to a folder of the owner in a folder that each user can write.
    const skills = join(away, "skills", "one")
    mkdirSync(skills, { recursive: true })
    writeFileSync(join(skills, "SKILL.md"), "")
    mkdirSync(join(folder, ".claude"))
    symlinkSync(dirname(skills), join(folder, ".claude", "skills"))
    expect(trusted()).toBe("trusted")
    opened("the folder above a linked folder", away, 0o777)

    // An ACL on the folder of a target.
    const run = (...args: string[]) =>
      expect(spawnSync(args[0] ?? "", args.slice(1)).status).toBe(0)
    if (process.platform === "darwin") {
      run("/bin/chmod", "+a", "everyone allow add_file,delete_child", skills)
      expect(trusted()).toBe("untrusted")
      run("/bin/chmod", "-N", skills)
    } else {
      const setfacl = Bun.which("setfacl")
      if (setfacl !== null) {
        run(setfacl, "-m", "u:nobody:rwx", skills)
        expect(trusted()).toBe("untrusted")
        run(setfacl, "-b", skills)
      }
    }
    expect(trusted()).toBe("trusted")
    rmSync(join(folder, ".claude"), { recursive: true })

    // The config of the repository names a hooks folder and an included
    // file outside it.
    const git = (cwd: string, ...args: string[]) =>
      expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
    git(folder, "init", "-q")
    const hooks = join(away, "hooks")
    mkdirSync(hooks)
    writeFileSync(join(hooks, "pre-commit"), "")
    const included = join(away, "more.cfg")
    writeFileSync(included, "[x]\n\ty = 1\n")
    const program = join(away, "git-crypt")
    writeFileSync(program, "")
    git(folder, "config", "core.hooksPath", hooks)
    git(folder, "config", "include.path", included)
    git(folder, "config", "filter.x.clean", `"${program}" clean`)
    writeFileSync(join(folder, ".git", "config.worktree"), "")
    // A program in the temp folder is a shell setting.
    expect(trusted()).toBe("commands")
    opened("the hooks folder of the config", hooks, 0o777)
    opened("a hook of the hooks folder", join(hooks, "pre-commit"), 0o666)
    opened("the folder above the hooks folder", away, 0o777)
    opened("an included file", included, 0o666)
    opened("the program of a filter of the config", program, 0o666)
    // An included file that is not there yet, in a folder that each user
    // can write: another user can make it.
    const open = tempFolder("runner-trust-open-")
    git(folder, "config", "--add", "include.path", join(open, "later.cfg"))
    expect(trusted()).toBe("commands")
    opened("the folder of a missing included file", open, 0o777)
    opened(
      "the worktree config",
      join(folder, ".git", "config.worktree"),
      0o666,
    )

    // A worktree: each pointer file and each folder from the common git
    // folder down to the worktree's own git folder.
    const shared = tempFolder("runner-trust-shared-")
    const main = join(shared, "main")
    mkdirSync(main)
    const tree = join(tempFolder("runner-trust-tree-"), "tree")
    git(main, "init", "-q")
    git(
      main,
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    )
    git(main, "worktree", "add", "-q", tree)
    await trust(h, tree)
    const treeTrusted = () => h.core.repositories.trusted(tree).kind
    expect(treeTrusted()).toBe("trusted")
    const own = join(main, ".git", "worktrees", "tree")
    for (const [name, path, mode] of [
      ["commondir", join(own, "commondir"), 0o666],
      ["gitdir", join(own, "gitdir"), 0o666],
      ["the worktree's git folder", own, 0o777],
      ["the worktrees folder", dirname(own), 0o777],
      ["a folder above the common git folder", shared, 0o777],
    ] as const) {
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: treeTrusted() }).toEqual({
        name,
        kind: "untrusted",
      })
      chmodSync(path, before)
    }
    expect(treeTrusted()).toBe("trusted")
    // A `commondir` that names a git folder in another place.
    const other = tempFolder("runner-trust-common-")
    git(other, "init", "-q")
    const pointer = join(own, "commondir")
    const kept = readFileSync(pointer, "utf8")
    writeFileSync(pointer, `${join(other, ".git")}\n`)
    expect(treeTrusted()).toBe("trusted")
    chmodSync(other, 0o777)
    expect(treeTrusted()).toBe("untrusted")
    chmodSync(other, 0o700)
    writeFileSync(pointer, kept)
    expect(treeTrusted()).toBe("trusted")
  })

  // Bug: the rule checked no repository above the mark, read only the first
  // word of a command of the git config, did not check a folder that a link
  // left with `..`, and did not follow the `commondir` of a plain `.git`. In
  // each case git ran a program that another user could write, while the
  // check said "trusted".
  test("a repository above the mark, a command, a `..` or a commondir lets another user in", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
    /** Opens `path` to each user for one check of `folder`, which must refuse. */
    const opened = (
      folder: string,
      name: string,
      path: string,
      mode: number,
    ) => {
      expect({ name, kind: h.core.repositories.trusted(folder).kind }).toEqual({
        name,
        kind: passed,
      })
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: h.core.repositories.trusted(folder).kind }).toEqual({
        name,
        kind: "untrusted",
      })
      chmodSync(path, before)
    }
    const away = tempFolder("runner-trust-away-")

    // A mark on a folder inside a repository: git runs the config and the
    // hooks of the repository above.
    const outer = tempFolder("runner-trust-outer-")
    git(outer, "init", "-q")
    const sub = join(outer, "sub")
    mkdirSync(sub)
    await trust(h, sub)
    const hook = join(outer, ".git", "hooks", "pre-commit")
    writeFileSync(hook, "")
    const outerProgram = join(away, "git-crypt")
    writeFileSync(outerProgram, "")
    git(outer, "config", "filter.x.clean", `"${outerProgram}" clean`)
    opened(
      sub,
      "the config above the mark",
      join(outer, ".git", "config"),
      0o666,
    )
    opened(sub, "a hook above the mark", hook, 0o777)
    opened(sub, "the program of the config above the mark", outerProgram, 0o666)

    // A script that a command runs, past the first word. A word that names a
    // device runs nothing.
    const folder = tempFolder("runner-trust-words-")
    await trust(h, folder)
    git(folder, "init", "-q")
    const script = join(away, "fsmon.sh")
    writeFileSync(script, "")
    git(folder, "config", "core.fsmonitor", `sh ${script}`)
    git(folder, "config", "core.sshCommand", "ssh -F /dev/null")
    opened(folder, "a script that the monitor command runs", script, 0o666)

    // A link that enters a folder and leaves it with `..` (`join` would
    // take the `..` out of the text of the link).
    const base = tempFolder("runner-trust-dots-")
    const inside = join(base, "w", "d")
    mkdirSync(inside, { recursive: true })
    mkdirSync(join(base, "files"))
    writeFileSync(join(base, "files", "s.json"), "{}")
    symlinkSync(`${inside}/../../files/s.json`, join(folder, ".mcp.json"))
    opened(
      folder,
      "a folder that the link leaves with ..",
      join(base, "w"),
      0o777,
    )

    // A plain `.git` folder with a `commondir` file: git runs the config and
    // the hooks of the folder that it names.
    const other = tempFolder("runner-trust-other-")
    git(other, "init", "-q")
    writeFileSync(join(folder, ".git", "commondir"), `${join(other, ".git")}\n`)
    opened(
      folder,
      "the hooks of the commondir",
      join(other, ".git", "hooks"),
      0o777,
    )
  })

  // Bug: the rule read the `.git` that it found itself, while git took
  // another repository: an empty `.git` below the mark sent git on to the
  // repository above, and a thread in a bare repository ran its hooks
  // unread. Then a quoted command that a shell runs again, a folder that
  // Python runs, and a path that the shell makes ran a script unread.
  test("a repository that git finds past an empty .git, a bare repository, or a hidden script lets another user in", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
    const kind = (folder: string) => h.core.repositories.trusted(folder).kind
    /** Opens `path` to each user for one check of `folder`, which must refuse. */
    const opened = (
      folder: string,
      name: string,
      path: string,
      mode: number,
    ) => {
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: passed })
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, before)
    }
    const away = tempFolder("runner-trust-away-")

    // An empty `.git` in the folder of the thread: git goes past it to the
    // repository above, and another user who can write it can fill it.
    const outer = tempFolder("runner-trust-outer-")
    git(outer, "init", "-q")
    const sub = join(outer, "sub")
    mkdirSync(join(sub, ".git"), { recursive: true })
    await trust(h, sub)
    const hook = join(outer, ".git", "hooks", "pre-commit")
    writeFileSync(hook, "")
    opened(sub, "a hook past an empty .git", hook, 0o777)
    opened(sub, "the empty .git", join(sub, ".git"), 0o777)

    // A bare repository: git runs its hooks from the folder itself. The
    // thread runs in a worktree of it, as the agent of a thread in the bare
    // folder can write the git folder (issue 29).
    const bare = tempFolder("runner-trust-bare-")
    git(bare, "init", "-q", "--bare")
    const place = tempFolder("runner-trust-place-")
    git(bare, "worktree", "add", "-q", "--orphan", "-b", "main", `${place}/wt`)
    await trust(h, place)
    const hooks = join(bare, "hooks")
    opened(join(place, "wt"), "the hooks of a bare repository", hooks, 0o777)

    // A script that a quoted command runs, and a folder that Python runs.
    const folder = tempFolder("runner-trust-hidden-")
    await trust(h, folder)
    git(folder, "init", "-q")
    const script = join(away, "inner.sh")
    writeFileSync(script, "")
    git(folder, "config", "core.fsmonitor", `sh -c '${script} --flag'`)
    opened(folder, "a script in a quoted command", script, 0o666)
    const app = join(away, "app")
    mkdirSync(app)
    writeFileSync(join(app, "__main__.py"), "")
    git(folder, "config", "core.editor", `python3 ${app}`)
    opened(folder, "a folder that Python runs", app, 0o777)
    opened(
      folder,
      "the main file of the folder",
      join(app, "__main__.py"),
      0o666,
    )

    // Each other command is a shell setting.
    git(folder, "config", "core.pager", "$HOME/bin/pager.sh")
    expect(kind(folder)).toBe("commands")
  })

  // Bug: the rule took the program of a known tool in the repository itself.
  // A test cannot make a folder of the owner outside the home and temp
  // folders, so the check of that folder is mocked to pass.
  test("a known tool program inside the repository is a shell setting", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
    const repo = tempFolder("runner-trust-tool-")
    const sub = join(repo, "sub")
    mkdirSync(sub)
    await trust(h, sub)
    git(repo, "init", "-q")
    const tools = { ...(await import("../system/tools")) }
    mock.module("../system/tools", () => ({
      ...tools,
      trustedFile: (path: string) =>
        path.startsWith("/") ? realpathSync(path) : null,
    }))
    try {
      const away = join(tempFolder("runner-trust-away-"), "git-crypt")
      writeFileSync(away, "", { mode: 0o755 })
      for (const [program, target] of [
        [join(repo, ".git", "git-crypt"), null],
        [join(repo, "tools", "git-crypt"), null],
        [join(repo, "link", "git-crypt"), away],
      ] as const) {
        mkdirSync(dirname(program), { recursive: true })
        if (target === null) writeFileSync(program, "", { mode: 0o755 })
        else symlinkSync(target, program)
        git(repo, "config", "filter.git-crypt.clean", `"${program}" clean`)
        const kind = h.core.repositories.trusted(sub).kind
        expect({ program, kind }).toEqual({ program, kind: "commands" })
      }
    } finally {
      mock.module("../system/tools", () => tools)
    }
  })

  // Bug: the rule took the program of a known tool in another work tree of
  // the repository or in the work tree of the superproject.
  test("a known tool program in another work tree or the superproject is a shell setting", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(
        spawnSync("git", [
          "-c",
          "user.name=test",
          "-c",
          "user.email=test@example.com",
          "-c",
          "protocol.file.allow=always",
          "-C",
          cwd,
          ...args,
        ]).status,
      ).toBe(0)
    const source = tempFolder("runner-trust-tool-source-")
    git(source, "init", "-q")
    git(source, "commit", "-q", "--allow-empty", "-m", "first")
    const outer = tempFolder("runner-trust-tool-outer-")
    git(outer, "init", "-q")
    git(outer, "submodule", "add", "-q", source, "sub")
    const docs = join(outer, "docs")
    mkdirSync(docs)
    const main = tempFolder("runner-trust-tool-main-")
    git(main, "init", "-q")
    git(main, "commit", "-q", "--allow-empty", "-m", "first")
    const place = tempFolder("runner-trust-tool-place-")
    const worktree = join(place, "wt")
    git(main, "worktree", "add", "-q", worktree)
    const split = join(tempFolder("runner-trust-tool-split-"), "main")
    git(dirname(split), "init", "-q", `--separate-git-dir=${split}.git`, split)
    git(split, "commit", "-q", "--allow-empty", "-m", "first")
    git(split, "worktree", "add", "-q", join(place, "split"))
    git(join(outer, "sub"), "worktree", "add", "-q", join(place, "sub"))
    const away = tempFolder("runner-trust-tool-away-")
    const work = join(away, "main")
    mkdirSync(join(away, "else"))
    git(away, "init", "-q", `--separate-git-dir=${away}/else/.git`, work)
    git(work, "commit", "-q", "--allow-empty", "-m", "first")
    git(work, "worktree", "add", "-q", join(place, "away"))
    const moved = tempFolder("runner-trust-tool-moved-")
    git(moved, "init", "-q")
    git(moved, "commit", "-q", "--allow-empty", "-m", "first")
    git(moved, "worktree", "add", "-q", join(place, "moved"))
    const there = tempFolder("runner-trust-tool-there-")
    git(moved, "config", "core.worktree", there)
    const other = join(tempFolder("runner-trust-tool-other-"), "other")
    git(main, "worktree", "add", "-q", other)
    await trust(h, docs)
    await trust(h, place)
    const tools = { ...(await import("../system/tools")) }
    mock.module("../system/tools", () => ({
      ...tools,
      trustedFile: (path: string) => (path.startsWith("/") ? path : null),
    }))
    try {
      for (const [folder, config, top] of [
        [docs, join(outer, "sub"), outer],
        [worktree, main, main],
        [join(place, "split"), split, split],
        [join(place, "sub"), join(outer, "sub"), outer],
        [join(place, "away"), work, work],
        [join(place, "moved"), moved, there],
        [worktree, main, other],
      ] as const) {
        const program = join(top, "tools", "git-crypt")
        mkdirSync(dirname(program), { recursive: true })
        writeFileSync(program, "", { mode: 0o755 })
        git(config, "config", "filter.git-crypt.clean", `"${program}" clean`)
        const kind = h.core.repositories.trusted(folder).kind
        expect({ folder, kind }).toEqual({ folder, kind: "commands" })
      }
    } finally {
      mock.module("../system/tools", () => tools)
    }
  })

  // Bug guard: a FIFO at an include path blocks `git config`, so the check
  // must give up after its time limit and refuse.
  test("a FIFO at an include path is not trusted", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-fifo-")
    await trust(h, folder)
    expect(spawnSync("git", ["-C", folder, "init", "-q"]).status).toBe(0)
    const fifo = join(tempFolder("runner-trust-fifo-away-"), "include.cfg")
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
    const config = join(folder, ".git", "config")
    writeFileSync(
      config,
      `${readFileSync(config, "utf8")}[include]\n\tpath = ${fifo}\n`,
    )
    const started = performance.now()
    expect(h.core.repositories.trusted(folder).kind).toBe("untrusted")
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  // Bug: the rule checked the git folder at the real path that git named,
  // while git reads the text of a `.git` file and of `commondir` again at
  // each call: a link in a folder that each user can write let them swap the
  // repository after the check. Then the search stopped at a FIFO `.git`,
  // while git goes past it to a `.git` folder above that each user could
  // fill.
  test("a link in a .git file or a commondir, or a .git folder past a FIFO, lets another user in", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
    const kind = (folder: string) => h.core.repositories.trusted(folder).kind
    /** Opens `path` to each user for one check of `folder`, which must refuse. */
    const opened = (
      folder: string,
      name: string,
      path: string,
      mode: number,
    ) => {
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: passed })
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, before)
    }

    // A worktree whose `.git` file, and then whose `commondir`, names the
    // git folder through a link.
    const main = join(tempFolder("runner-trust-main-"), "main")
    mkdirSync(main)
    git(main, "init", "-q")
    git(
      main,
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    )
    const tree = join(tempFolder("runner-trust-tree-"), "tree")
    git(main, "worktree", "add", "-q", tree)
    await trust(h, tree)
    const links = tempFolder("runner-trust-links-")
    symlinkSync(join(main, ".git"), join(links, "hop"))
    const gitFile = join(tree, ".git")
    const kept = readFileSync(gitFile, "utf8")
    writeFileSync(
      gitFile,
      `gitdir: ${join(links, "hop", "worktrees", "tree")}\n`,
    )
    opened(tree, "the folder of a link in the .git file", links, 0o777)
    writeFileSync(gitFile, kept)
    const commondir = join(main, ".git", "worktrees", "tree", "commondir")
    writeFileSync(commondir, `${join(links, "hop")}\n`)
    opened(tree, "the folder of a link in commondir", links, 0o777)

    // A FIFO `.git` below a `.git` folder that is not a repository yet.
    // Git 2.54 refuses a FIFO `.git`, and git 2.47 goes past it and finds
    // no repository: a git of the older kind, as the owner's git, does the
    // same here.
    const outer = tempFolder("runner-trust-past-fifo-")
    mkdirSync(join(outer, ".git"))
    const sub = join(outer, "sub")
    mkdirSync(sub)
    expect(spawnSync("mkfifo", [join(sub, ".git")]).status).toBe(0)
    const bin = tempFolder("runner-trust-old-git-")
    const notFound =
      "fatal: not a git repository (or any of the parent directories): .git"
    writeFileSync(
      join(bin, "git"),
      [
        "#!/bin/sh",
        `case "$(pwd -P)" in "${sub}"*) echo "${notFound}" >&2; exit 128;; esac`,
        `exec "${Bun.which("git") ?? "git"}" "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    const tools = { ...(await import("../system/tools")) }
    mock.module("../system/tools", () => ({
      ...tools,
      ownerTool: (name: string) =>
        name === "git" ? join(bin, "git") : tools.ownerTool(name),
    }))
    try {
      await trust(h, sub)
      opened(sub, "a .git folder past a FIFO .git", join(outer, ".git"), 0o777)
    } finally {
      mock.module("../system/tools", () => tools)
    }
  })

  // Bug: the rule did not check submodules. A `git status` in the work tree
  // runs the monitor of each submodule from its own config, so a config that
  // another user could write, or a folder above a submodule where they could
  // swap in a repository, ran their code. A later `git submodule update`
  // takes a git folder of `.git/modules` that is there. The index names
  // the submodules. The test takes up to 4s alone on a loaded Mac, so it
  // gets more time than the default 5s.
  test("a submodule, its git folder or the index lets another user in", async () => {
    const h = harness()
    const git = (cwd: string, ...args: string[]) =>
      expect(
        spawnSync("git", [
          "-C",
          cwd,
          "-c",
          "protocol.file.allow=always",
          ...args,
        ]).status,
      ).toBe(0)
    const kind = (folder: string) => h.core.repositories.trusted(folder).kind
    /** Opens `path` to each user for one check of `folder`, which must refuse. */
    const opened = (
      folder: string,
      name: string,
      path: string,
      mode: number,
    ) => {
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: passed })
      const before = statSync(path).mode & 0o7777
      chmodSync(path, mode)
      expect({ name, kind: kind(folder) }).toEqual({ name, kind: "untrusted" })
      chmodSync(path, before)
    }

    const source = tempFolder("runner-trust-sub-source-")
    git(source, "init", "-q")
    git(
      source,
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    )
    const top = tempFolder("runner-trust-sub-top-")
    git(top, "init", "-q")
    git(top, "submodule", "add", "-q", source, "vendor/lib")
    git(top, "submodule", "add", "-q", source, "vendor/old")
    git(top, "submodule", "deinit", "-q", "-f", "vendor/old")
    await trust(h, top)
    const modules = join(top, ".git", "modules", "vendor")
    opened(
      top,
      "the config of a submodule",
      join(modules, "lib", "config"),
      0o666,
    )
    opened(top, "a folder above a submodule", join(top, "vendor"), 0o777)
    opened(
      top,
      "the git folder of a submodule that is not there",
      join(modules, "old", "config"),
      0o666,
    )
    opened(top, "the index", join(top, ".git", "index"), 0o666)

    // Bug: the folder of a submodule was not checked, so another user put a
    // `.git` of their own in it, even in the empty folder of a submodule
    // that is not there. The config of a git folder of a submodule that no
    // work tree uses was not read, so a `git submodule update` ran a hooks
    // folder or a monitor that another user could write. A linked worktree
    // keeps its git folders of submodules in its own git folder. A `.git`
    // file could name a git folder outside `.git/modules`.
    opened(top, "the folder of a submodule", join(top, "vendor", "lib"), 0o777)
    opened(
      top,
      "the empty folder of a submodule that is not there",
      join(top, "vendor", "old"),
      0o777,
    )
    const shared = tempFolder("runner-trust-sub-shared-")
    const monitor = join(shared, "monitor.sh")
    writeFileSync(monitor, "#!/bin/sh\n", { mode: 0o755 })
    const oldConfig = join(modules, "old", "config")
    git(top, "config", "-f", oldConfig, "core.hooksPath", shared)
    opened(top, "a hooks folder that a submodule config names", shared, 0o777)
    git(top, "config", "-f", oldConfig, "--unset", "core.hooksPath")
    const libConfig = join(modules, "lib", "config")
    const program = join(shared, "git-crypt")
    writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 })
    git(top, "config", "-f", libConfig, "filter.x.clean", `"${program}" clean`)
    opened(top, "a program that a submodule config names", program, 0o777)
    git(top, "config", "-f", libConfig, "--unset", "filter.x.clean")
    // A config that no work tree uses may hold no command at all.
    git(top, "config", "-f", oldConfig, "core.fsmonitor", monitor)
    expect(kind(top)).toBe("untrusted")
    git(top, "config", "-f", oldConfig, "--unset", "core.fsmonitor")

    // Bug: a `.git` in the folder of a submodule that is not there was not
    // checked, as git goes past it to the repository above, which the check
    // read already. Another user could fill an empty `.git` folder later,
    // or point a `.git` file elsewhere. A relative path in the config of
    // such a submodule was read from its git folder, while git reads it in
    // the work tree that `git submodule update` makes.
    const old = join(top, "vendor", "old")
    const oldGit = join(old, ".git")
    mkdirSync(oldGit)
    opened(
      top,
      "an empty .git folder in a submodule that is not there",
      oldGit,
      0o777,
    )
    rmSync(oldGit, { recursive: true })
    // Git takes the folder of a `.git` file as the work tree, from which a
    // relative path of the config counts, and git never writes one there.
    writeFileSync(oldGit, `gitdir: ${join(top, ".git")}\n`, { mode: 0o600 })
    expect(kind(top)).toBe("untrusted")
    rmSync(oldGit)
    git(top, "config", "-f", oldConfig, "core.hooksPath", relative(old, shared))
    expect(kind(top)).toBe("untrusted")
    git(top, "config", "-f", oldConfig, "core.hooksPath", ".husky/_")
    expect(kind(top)).toBe("trusted")
    git(top, "config", "-f", oldConfig, "--unset", "core.hooksPath")
    const away = relative(old, join(shared, "x.git"))
    git(top, "config", "-f", oldConfig, "remote.origin.url", away)
    expect(kind(top)).toBe("untrusted")
    git(top, "config", "-f", oldConfig, "--unset", "remote.origin.url")
    git(
      top,
      "config",
      "-f",
      oldConfig,
      "core.fsmonitor",
      relative(old, monitor),
    )
    expect(kind(top)).toBe("untrusted")
    git(top, "config", "-f", oldConfig, "core.fsmonitor", "cd '.''.'; true")
    expect(kind(top)).toBe("untrusted")
    // Each command there, as braces make `..` with no `.` in sight.
    const braces = 'set -- {.,}{.,}; cd "$1"; cd "$1"; true'
    git(top, "config", "-f", oldConfig, "core.fsmonitor", braces)
    expect(kind(top)).toBe("untrusted")
    git(top, "config", "-f", oldConfig, "--unset", "core.fsmonitor")

    const other = tempFolder("runner-trust-sub-other-")
    git(other, "clone", "-q", source, "x")
    const dotGit = join(top, "vendor", "lib", ".git")
    const pointer = readFileSync(dotGit, "utf8")
    writeFileSync(dotGit, `gitdir: ${join(other, "x", ".git")}\n`)
    expect(kind(top)).toBe("untrusted")
    writeFileSync(dotGit, pointer)
    expect(kind(top)).toBe("trusted")

    git(
      top,
      "-c",
      "user.name=A",
      "-c",
      "user.email=a@example.com",
      "commit",
      "-q",
      "-m",
      "submodules",
    )
    const tree = join(tempFolder("runner-trust-sub-tree-"), "wt")
    git(top, "worktree", "add", "-q", tree)
    git(tree, "submodule", "update", "--init", "-q", "vendor/lib")
    git(tree, "submodule", "deinit", "-q", "-f", "vendor/lib")
    await trust(h, tree)
    opened(
      tree,
      "the git folder of a submodule of a linked worktree",
      join(
        top,
        ".git",
        "worktrees",
        "wt",
        "modules",
        "vendor",
        "lib",
        "config",
      ),
      0o666,
    )
  }, 20_000)

  // Bug: the list of the index of a repository with more than about 14k
  // files was more than the 1MB that a sync spawn reads, so git failed and
  // the repository could never be trusted. The check keeps the submodules
  // of an index it read, so a submodule added after a check must count.
  test("a repository with 20k files is trusted, and a later submodule counts", async () => {
    const h = harness()
    const top = tempFolder("runner-trust-wide-")
    const git = (input: string, ...args: string[]) => {
      const run = spawnSync("git", ["-C", top, ...args], { input })
      expect(run.status).toBe(0)
      return run.stdout.toString().trim()
    }
    git("", "init", "-q")
    const blob = git("", "hash-object", "-w", "--stdin")
    const lines = Array.from(
      { length: 20_000 },
      (_, n) => `100644 ${blob}\tsrc/${n % 100}/file-${n}.ts\n`,
    )
    git(lines.join(""), "update-index", "--index-info")
    await trust(h, top)
    const kind = () => h.core.repositories.trusted(top).kind
    expect(kind()).toBe("trusted")
    mkdirSync(join(top, "vendor", "lib"), { recursive: true })
    chmodSync(join(top, "vendor", "lib"), 0o777)
    expect(kind()).toBe("trusted")
    git(
      `160000 ${"1".repeat(40)}\tvendor/lib\n`,
      "update-index",
      "--index-info",
    )
    expect(kind()).toBe("untrusted")
  }, 20_000)

  // Bug: a path that is not valid UTF-8 skipped the trust check. The
  // runner read the name with a stand-in for each bad byte, found nothing
  // at that path, and so checked nothing there. APFS rejects such a name.
  test.skipIf(process.platform === "darwin")(
    "a non-UTF-8 submodule path is not trusted",
    async () => {
      const h = harness()
      const source = tempFolder("runner-trust-utf8-source-")
      const top = tempFolder("runner-trust-utf8-top-")
      const sh = (script: string) =>
        expect(spawnSync("sh", ["-c", script, "sh", source, top]).status).toBe(
          0,
        )
      sh(
        'git -C "$1" init -q && git -C "$1" -c user.name=A -c user.email=a@example.com commit -q --allow-empty -m first && git -C "$2" init -q',
      )
      await trust(h, top)
      sh(
        'git -C "$2" -c protocol.file.allow=always submodule add -q "$1" "$(printf "s\\376")"',
      )
      const name = Buffer.from([0x73, 0xfe])
      const config = Buffer.concat([
        Buffer.from(`${join(top, ".git", "modules")}/`),
        name,
        Buffer.from("/config"),
      ])
      chmodSync(config, 0o666)
      expect(h.core.repositories.trusted(top).kind).not.toBe("trusted")
      // Only the index names this one: its git folder has a UTF-8 name.
      const other = tempFolder("runner-trust-utf8-other-")
      const sh2 = (script: string) =>
        expect(
          spawnSync("sh", ["-c", script, "sh", source, other]).status,
        ).toBe(0)
      sh2('git -C "$2" init -q')
      await trust(h, other)
      sh2(
        'git -C "$2" -c protocol.file.allow=always submodule add -q --name lib "$1" "$(printf "s\\376")" && chmod 777 "$2/$(printf "s\\376")"',
      )
      expect(h.core.repositories.trusted(other).kind).not.toBe("trusted")
      // Only a walk of a git folder reads these names.
      const third = tempFolder("runner-trust-utf8-third-")
      const sh3 = (script: string) =>
        expect(spawnSync("sh", ["-c", script, "sh", third]).status).toBe(0)
      sh3('git -C "$1" init -q')
      await trust(h, third)
      sh3('mkdir -m 700 "$1/.git/modules" "$1/.git/modules/$(printf "m\\376")"')
      expect(h.core.repositories.trusted(third).kind).not.toBe("trusted")
      sh3(
        'rm -r "$1/.git/modules" && : > "$1/.git/hooks/$(printf "h\\376")" && chmod 666 "$1/.git/hooks/$(printf "h\\376")"',
      )
      expect(h.core.repositories.trusted(third).kind).not.toBe("trusted")
    },
  )

  // Bug: the rule refused a mark in the temp folder, but not a git folder,
  // an include, a hook folder or a program there. A sandbox lets an agent
  // write the temp folder, so the agent wrote the git setup of a repository
  // in the home folder, and git ran it outside the sandbox. The temp folder
  // of the test is a private one, so each other rule passes it, on Linux too.
  const run = (cwd: string, ...args: string[]) =>
    expect(spawnSync("git", ["-C", cwd, ...args]).status).toBe(0)
  const layouts: [string, (work: string, temp: string) => string][] = [
    [
      "a git folder",
      (work, temp) => {
        run(work, "init", "-q", `--separate-git-dir=${join(temp, "git")}`)
        return work
      },
    ],
    [
      "the main checkout of a worktree",
      (work, temp) => {
        const main = join(temp, "main")
        mkdirSync(main)
        run(main, "init", "-q")
        const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
        run(main, ...who, "commit", "-q", "--allow-empty", "-m", "one")
        run(main, "worktree", "add", "-q", join(work, "wt"))
        return join(work, "wt")
      },
    ],
    [
      "a hook folder",
      (work, temp) => {
        run(work, "init", "-q")
        run(work, "config", "core.hooksPath", join(temp, "hooks"))
        return work
      },
    ],
    [
      "an include",
      (work, temp) => {
        run(work, "init", "-q")
        writeFileSync(join(temp, "more.cfg"), "")
        run(work, "config", "include.path", join(temp, "more.cfg"))
        return work
      },
    ],
    [
      "a program",
      (work, temp) => {
        run(work, "init", "-q")
        const program = join(temp, "git-crypt")
        run(work, "config", "filter.x.clean", `"${program}" clean`)
        return work
      },
    ],
  ]
  test.each(layouts)(
    "%s in the temp folder lets a sandboxed agent in",
    async (_, make) => {
      const temp = tempFolder("runner-trust-temp-")
      const folder = make(tempFolder("runner-trust-work-"), temp)
      const store = openStore({ folder: tempFolder("runner-trust-store-") })
      cleanups.push(() => store.close())
      const repositories = makeRepositories(store, {
        data: tempFolder("runner-trust-data-"),
      })
      // A mark from before the rule. The folder is trusted while the temp
      // folder is elsewhere.
      store.putRepository({ folder, repository: null, trust: true })
      expect(repositories.trusted(folder).kind).toEqual(passed)
      const before = process.env.TMPDIR
      process.env.TMPDIR = temp
      try {
        expect(repositories.trusted(folder).kind).toBe("untrusted")
        await expect(repositories.add(folder, true)).rejects.toBeInstanceOf(
          FolderTooWide,
        )
      } finally {
        if (before === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = before
      }
    },
  )

  // Bug: the temp folder rule compared the text of the paths. The macOS disk
  // takes a name in another case, with a long s or in another Unicode form,
  // so a git folder in the temp folder, named so, kept the mark.
  const spellings: [string, (name: string) => string][] = [
    ["upper case", (name) => name.toUpperCase()],
    ["a long s", (name) => name.replace("s", "ſ")],
    ["another Unicode form", (name) => name.normalize("NFD")],
  ]
  test.skipIf(process.platform !== "darwin").each(spellings)(
    "a git folder in the temp folder, in %s, lets a sandboxed agent in",
    (_, spell) => {
      const temp = tempFolder("runner-trust-temp-é-")
      const other = join(dirname(temp), spell(basename(temp)))
      expect(other).not.toBe(temp)
      const folder = tempFolder("runner-trust-work-")
      run(folder, "init", "-q", `--separate-git-dir=${join(other, "git")}`)
      const store = openStore({ folder: tempFolder("runner-trust-store-") })
      cleanups.push(() => store.close())
      const repositories = makeRepositories(store, {
        data: tempFolder("runner-trust-data-"),
      })
      store.putRepository({ folder, repository: null, trust: true })
      expect(repositories.trusted(folder).kind).toBe("trusted")
      const before = process.env.TMPDIR
      process.env.TMPDIR = temp
      try {
        expect(repositories.trusted(folder).kind).toBe("untrusted")
      } finally {
        if (before === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = before
      }
    },
  )

  // A mark on a folder that holds the temp folder covers each git folder in
  // it, which a sandboxed agent can write.
  test("a folder that holds the temp folder holds no mark", () => {
    const outer = tempFolder("runner-trust-outer-")
    const temp = join(outer, "temp")
    mkdirSync(temp)
    expect(canHoldMark(outer, { underHome: false })).toBeNull()
    const before = process.env.TMPDIR
    process.env.TMPDIR = temp
    try {
      expect(canHoldMark(outer, { underHome: false })?.reason).toBe("temp")
    } finally {
      if (before === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = before
    }
  })

  // macOS gives no real path for a temp folder with no read bit, so a rule
  // that compares real paths does not see that a folder holds it.
  test.skipIf(process.platform !== "darwin")(
    "a folder that holds a temp folder with no read bit holds no mark",
    () => {
      const outer = tempFolder("runner-trust-outer-")
      const temp = join(outer, "temp")
      mkdirSync(temp)
      expect(canHoldMark(outer, { underHome: false })).toBeNull()
      const before = process.env.TMPDIR
      process.env.TMPDIR = temp
      chmodSync(temp, 0o300)
      try {
        expect(canHoldMark(outer, { underHome: false })?.reason).toBe("temp")
      } finally {
        chmodSync(temp, 0o700)
        if (before === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = before
      }
    },
  )

  // Bug: the rule took the real path of the temp folder, which macOS does
  // not give for a folder with no read bit. A sandboxed agent that ran
  // `chmod 0300` on its temp folder turned the rule off, and git ran a
  // monitor from a git folder there.
  const tempNames: [string, (temp: string) => string][] = [
    ["as the disk spells it", (temp) => temp],
    [
      "in upper case",
      (temp) => join(dirname(temp), basename(temp).toUpperCase()),
    ],
  ]
  test.skipIf(process.platform !== "darwin").each(tempNames)(
    "a temp folder with no read bit, named %s, still counts",
    (_, name) => {
      const temp = tempFolder("runner-trust-temp-")
      const folder = tempFolder("runner-trust-work-")
      run(folder, "init", "-q", `--separate-git-dir=${join(temp, "git")}`)
      expect(canHoldMark(folder, { underHome: false })).toBeNull()
      const before = process.env.TMPDIR
      process.env.TMPDIR = name(temp)
      chmodSync(temp, 0o300)
      try {
        expect(canHoldMark(folder, { underHome: false })?.reason).toBe("temp")
      } finally {
        chmodSync(temp, 0o700)
        if (before === undefined) delete process.env.TMPDIR
        else process.env.TMPDIR = before
      }
    },
  )

  // When the check cannot read the temp folder, it cannot tell what is in
  // it, so it refuses the mark.
  test("a temp folder that the check cannot read refuses each mark", () => {
    const folder = tempFolder("runner-trust-work-")
    run(folder, "init", "-q")
    expect(canHoldMark(folder, { underHome: false })).toBeNull()
    const before = process.env.TMPDIR
    process.env.TMPDIR = join(tempFolder("runner-trust-temp-"), "gone")
    try {
      expect(canHoldMark(folder, { underHome: false })?.reason).toBe("temp")
    } finally {
      if (before === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = before
    }
  })

  // Bug: with `protocol.ext.allow` in the config of the repository, git
  // 2.54 ran each of these `ext::` addresses, which the rule did not see:
  // an empty base, a base of `ext::` or `ext::sh`, a path split between
  // the base and the address, and the remote of a branch.
  const extForms: [string, (work: string) => string][] = [
    [
      "an empty base",
      () => '[url ""]\n\tinsteadOf = QQ\n[remote "o"]\n\turl = QQext::sh x\n',
    ],
    [
      "a base of ext::",
      () => '[url "ext::"]\n\tinsteadOf = QQ\n[remote "o"]\n\turl = QQsh x\n',
    ],
    [
      "a base of ext::sh",
      () => '[url "ext::sh"]\n\tinsteadOf = QQ\n[remote "o"]\n\turl = QQ x\n',
    ],
    [
      "a path split",
      (work) =>
        `[url "ext::sh ${work}/t"]\n\tinsteadOf = QQ\n[remote "o"]\n\turl = QQmp/pay.sh\n`,
    ],
    ["the remote of a branch", () => '[branch "main"]\n\tremote = ext::sh x\n'],
  ]
  test.each(extForms)(
    "an ext address from %s, with the ext transport allowed, holds no mark",
    (_, form) => {
      const folder = tempFolder("runner-trust-ext-")
      run(folder, "init", "-q")
      expect(canHoldMark(folder, { underHome: false })).toBeNull()
      const config = join(folder, ".git", "config")
      writeFileSync(
        config,
        readFileSync(config, "utf8") +
          '[protocol "ext"]\n\tallow = always\n' +
          form(folder),
      )
      expect(canHoldMark(folder, { underHome: false })?.reason).toBe("config")
    },
  )

  // Bug: git 2.54 runs `git-remote-<vcs>` for a remote with a `vcs`, and a
  // name with a `/` ran a program by path from the work tree, which the
  // rule did not read. Git takes the section and the name in any case.
  const vcsForms: [string, string][] = [
    ["lower case", '[remote "o"]\n\tvcs = x/../../../tmp/pay.sh\n'],
    ["upper case", '[REMOTE "Ox"]\n\tVCS = x/../../../tmp/pay.sh\n'],
    ["mixed case", '[Remote "MiXed"]\n\tVcs = x/../../../tmp/pay.sh\n'],
  ]
  test.each(vcsForms)(
    "a remote vcs with a path in %s holds no mark",
    (_, form) => {
      const folder = tempFolder("runner-trust-vcs-")
      run(folder, "init", "-q")
      expect(canHoldMark(folder, { underHome: false })).toBeNull()
      const config = join(folder, ".git", "config")
      writeFileSync(config, readFileSync(config, "utf8") + form)
      expect(canHoldMark(folder, { underHome: false })?.reason).toBe("config")
    },
  )

  // Bug: the check of the mark ran the first git on the PATH, so a git that
  // an agent put in a folder that it can write ran as the runner, outside
  // the sandbox (runner/system/tools.ts).
  test("the check of a mark runs a git that an agent put on the PATH", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-path-git-")
    await trust(h, folder)
    const bin = tempFolder("runner-trust-agent-bin-")
    const ran = join(bin, "ran")
    writeFileSync(
      join(bin, "git"),
      ["#!/bin/sh", `echo x > "${ran}"`, `exec /usr/bin/false`, ""].join("\n"),
      { mode: 0o755 },
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path ?? ""}`
    try {
      expect(h.core.repositories.trusted(folder).kind).toBe("trusted")
    } finally {
      process.env.PATH = path
    }
    expect(existsSync(ran)).toBe(false)
  })

  // Bug guard: the ACL read lists the paths in batches of 1,000, and a grant
  // in a later batch must still count.
  test("an ACL grant after the first batch of paths counts", () => {
    const folder = tempFolder("runner-trust-batches-")
    const paths = Array.from({ length: 1100 }, (_, at) =>
      join(folder, `f${at}`),
    )
    for (const path of paths) writeFileSync(path, "")
    const granted = paths[1050] ?? ""
    const seen = () => paths.map((path) => ({ path, stat: statSync(path) }))
    expect(aclWrite(seen())).toBe(false)
    const run = (...args: string[]) =>
      expect(spawnSync(args[0] ?? "", args.slice(1)).status).toBe(0)
    if (process.platform === "darwin") {
      run("/bin/chmod", "+a", "everyone allow write", granted)
    } else {
      const setfacl = Bun.which("setfacl")
      if (setfacl === null) return
      run(setfacl, "-m", "u:nobody:rw", granted)
    }
    expect(aclWrite(seen())).toBe(true)
  })

  test("a folder that the owner takes off the list comes back", async () => {
    const folder = tempFolder("runner-trust-gone-")
    const store = openStore({ folder: tempFolder("runner-trust-store-") })
    cleanups.push(() => store.close())
    // The owner takes the row off the list while the runner reads git.
    const failing = {
      ...store,
      noteRepository(path: string) {
        const row = store.noteRepository(path)
        if (row !== null) store.deleteRepository(row.id)
        return row
      },
    }
    const repositories = makeRepositories(failing, {
      data: tempFolder("runner-trust-data-"),
    })

    await repositories.note(folder)
    expect(repositories.list()).toEqual([])
  })
})

// Bug (runner issue 29, case 1): the Codex workspace-write sandbox guards
// only the `.git` at the top of the folder of a thread. A thread in `x` could
// write the git config of a repository nested in `x/sub`, or of the main
// checkout of a worktree below `x`, and git ran it outside the sandbox when
// a thread in that repository ran git.
describe("a git folder that another thread can write", () => {
  const git = (cwd: string, ...args: string[]) =>
    expect(
      spawnSync("git", [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "protocol.file.allow=always",
        "-C",
        cwd,
        ...args,
      ]).status,
    ).toBe(0)

  /** A new repository with one commit in the folder `folder`. */
  function repository(folder: string): string {
    mkdirSync(folder, { recursive: true })
    git(folder, "init", "-q")
    git(folder, "commit", "-q", "--allow-empty", "-m", "first")
    return folder
  }

  /** Removes each key from its config file, as a refusal says. */
  function unsetAll(...lines: (readonly [string, string])[]) {
    for (const [file, key] of lines) {
      const unset = spawnSync(
        "git",
        ["config", "--file", file, "--unset-all", key],
        { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
      )
      expect(unset.status).toBe(0)
    }
  }

  /** A store with a mark on each folder of `marks`, and its list. */
  function marked(...marks: string[]) {
    const store = openStore({ folder: tempFolder("runner-trust-store-") })
    cleanups.push(() => store.close())
    for (const mark of marks) {
      store.putRepository({ folder: mark, repository: null, trust: true })
    }
    return {
      store,
      repositories: makeRepositories(store, {
        data: tempFolder("runner-trust-data-"),
      }),
    }
  }

  /** Adds a thread row as `thread.create` leaves it, and gives its id. */
  function addThread(
    store: Store,
    folder: string | undefined,
    archived = false,
  ): string {
    const id = crypto.randomUUID()
    const place = folder === undefined ? {} : { folder }
    const lane = store.lane(id)
    lane.append(undefined, {
      type: "thread.start",
      runner: "mac-1",
      place,
      provider: "codex",
      model: "m",
      permissionMode: "default",
    })
    lane.commit({
      create: { logId: crypto.randomUUID(), provider: "codex", place },
    })
    if (archived) {
      lane.append(undefined, { type: "thread.update", archived: true })
      lane.commit({ archived: true })
    }
    return id
  }

  test("a repository nested below the folder of another thread is refused", () => {
    const outer = repository(tempFolder("runner-trust-outer-"))
    const nested = repository(join(outer, "sub"))
    const { store, repositories } = marked(outer)
    addThread(store, nested)
    expect(repositories.trusted(nested).kind).toBe("trusted")

    addThread(store, outer)
    expect(repositories.trusted(nested)).toEqual({
      kind: "exposed",
      folder: nested,
      writer: outer,
      settings: [],
    })
    // The sandbox guards the `.git` at the top of the outer thread's folder.
    expect(repositories.trusted(outer).kind).toBe("trusted")
  })

  test("a worktree whose main checkout is below another thread is refused", () => {
    const outer = tempFolder("runner-trust-outer-")
    const main = repository(join(outer, "main"))
    const place = tempFolder("runner-trust-place-")
    const worktree = join(place, "wt")
    git(main, "worktree", "add", "-q", worktree)
    const { store, repositories } = marked(outer, place)
    expect(repositories.trusted(worktree).kind).toBe("trusted")

    addThread(store, outer)
    expect(repositories.trusted(worktree)).toEqual({
      kind: "exposed",
      folder: worktree,
      writer: outer,
      settings: [],
    })
  })

  // Bug: the rule took the real path of the program of a known tool, past a
  // link in the folder of another thread.
  test("a known tool program through a link in another thread's folder is refused", async () => {
    const folder = repository(tempFolder("runner-trust-tool-"))
    const other = tempFolder("runner-trust-other-")
    const target = join(tempFolder("runner-trust-away-"), "git-crypt")
    writeFileSync(target, "", { mode: 0o755 })
    const program = join(other, "git-crypt")
    symlinkSync(target, program)
    git(folder, "config", "filter.git-crypt.clean", `"${program}" clean`)
    const { store, repositories } = marked(folder)
    addThread(store, other)
    const tools = { ...(await import("../system/tools")) }
    mock.module("../system/tools", () => ({
      ...tools,
      trustedFile: (path: string) =>
        path.startsWith("/") ? realpathSync(path) : null,
    }))
    try {
      expect(repositories.trusted(folder)).toEqual({
        kind: "exposed",
        folder,
        writer: other,
        settings: [
          {
            key: "filter.git-crypt.clean",
            file: join(folder, ".git", "config"),
          },
        ],
      })
    } finally {
      mock.module("../system/tools", () => tools)
    }
  })

  // A thread that can write the `.git` file of a worktree can point it to a
  // git folder of its own, with a config that git then runs.
  test("a worktree whose .git file is below another thread is refused", () => {
    const main = repository(tempFolder("runner-trust-main-"))
    const place = tempFolder("runner-trust-place-")
    const worktree = join(place, "wt")
    git(main, "worktree", "add", "-q", worktree)
    const { store, repositories } = marked(place)
    addThread(store, worktree)
    expect(repositories.trusted(worktree).kind).toBe("trusted")

    addThread(store, place)
    expect(repositories.trusted(worktree)).toEqual({
      kind: "exposed",
      folder: worktree,
      writer: place,
      settings: [],
    })
  })

  type Layout = {
    threads: string[]
    /** A thread that existed and was deleted. */
    gone?: string
    folder: string
    marks: string[]
  }
  const allowed: [string, () => Layout][] = [
    [
      "two threads in the same folder",
      () => {
        const folder = repository(tempFolder("runner-trust-same-"))
        return { threads: [folder, folder], folder, marks: [folder] }
      },
    ],
    [
      "a thread in a folder of the repository of another thread",
      () => {
        const top = repository(tempFolder("runner-trust-top-"))
        const folder = join(top, "src")
        mkdirSync(folder)
        return { threads: [top, folder], folder, marks: [top] }
      },
    ],
    [
      "a thread in a repository with a submodule",
      () => {
        const source = repository(tempFolder("runner-trust-source-"))
        const folder = repository(tempFolder("runner-trust-super-"))
        git(folder, "submodule", "add", "-q", source, "lib")
        return { threads: [folder], folder, marks: [folder] }
      },
    ],
    [
      "a main checkout with a thread in its worktree elsewhere",
      () => {
        const folder = repository(tempFolder("runner-trust-main-"))
        const worktree = join(tempFolder("runner-trust-place-"), "wt")
        git(folder, "worktree", "add", "-q", worktree)
        return { threads: [folder, worktree], folder, marks: [folder] }
      },
    ],
    [
      "a hooks path in the work tree of the thread",
      () => {
        const folder = repository(tempFolder("runner-trust-husky-"))
        mkdirSync(join(folder, ".husky"))
        git(folder, "config", "core.hooksPath", ".husky")
        return { threads: [folder], folder, marks: [folder] }
      },
    ],
    [
      "a nested repository after the outer thread is gone",
      () => {
        const outer = repository(tempFolder("runner-trust-outer-"))
        const folder = repository(join(outer, "sub"))
        return { threads: [folder], gone: outer, folder, marks: [outer] }
      },
    ],
  ]
  test.each(allowed)("%s stays trusted", (_, make) => {
    const { threads, gone, folder, marks } = make()
    const { store, repositories } = marked(...marks)
    for (const thread of threads) addThread(store, thread)
    if (gone !== undefined) store.deleteThread(addThread(store, gone))
    expect(repositories.trusted(folder)).toEqual({ kind: "trusted", folder })
  })

  test("thread.create in a folder that another thread can write gets git_folder_exposed", async () => {
    const h = harness()
    const outer = repository(tempFolder("runner-trust-outer-"))
    const nested = repository(join(outer, "sub"))
    await trust(h, outer)
    expect((await h.core.command(create(h.core, outer))).state).toBe("accepted")

    const inNested = create(h.core, nested)
    expect(await h.core.command(inNested)).toEqual({
      command: inNested.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `A thread in ${outer} can write the git folder of this repository, or one of its config files. Archive or delete that thread, or move the repository and its git files out of that folder.`,
      },
    })
    expect(h.core.log(inNested.thread)).toBeNull()
  })

  // The agent of a thread in a bare repository writes its config and hooks.
  test("thread.create in a bare repository gets git_folder_exposed", async () => {
    const h = harness()
    const bare = join(tempFolder("runner-trust-bare-"), "x.git")
    git(dirname(bare), "init", "-q", "--bare", bare)
    await trust(h, bare)

    const inBare = create(h.core, bare)
    expect(await h.core.command(inBare)).toEqual({
      command: inBare.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message:
          "This thread can write the git folder of its repository, or one of its config files. Move them out of this folder, or start the thread in a work tree of the repository.",
      },
    })
    expect(h.core.log(inBare.thread)).toBeNull()
  })

  // Bug: a repository config command that is not one of the known tool
  // shapes let the thread start. The refusal names each key with its file,
  // so the owner finds the lines, and never the command.
  test("a shell setting is refused with its key and file", async () => {
    const h = harness()
    const folder = repository(tempFolder("runner-trust-shell-"))
    const config = join(folder, ".git", "config")
    const included = join(folder, ".git", "extra.inc")
    writeFileSync(included, "[core]\n\tpager = less -R\n")
    git(folder, "config", "alias.st", "status")
    git(folder, "config", "core.editor", "vim")
    git(folder, "config", "include.path", "extra.inc")
    git(folder, "config", "filter.lfs.clean", "git-lfs clean -- %f")
    // The mark takes the folder: the thread is refused, not the mark.
    await trust(h, folder)

    const inFolder = create(h.core, folder)
    expect(await h.core.command(inFolder)).toEqual({
      command: inFolder.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitCommandUnapproved,
        message: `The git settings core.editor, alias.st and core.pager of this repository run shell commands that need your approval. Approve them on the machine that runs the agents, or remove each core.editor and alias.st line from ${config} and each core.pager line from ${included}.`,
      },
    })
    expect(h.core.log(inFolder.thread)).toBeNull()
    unsetAll([config, "alias.st"], [included, "core.pager"])
    const next = create(h.core, folder)
    expect(await h.core.command(next)).toEqual({
      command: next.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitCommandUnapproved,
        message: `The git setting core.editor of this repository runs a shell command that needs your approval. Approve it on the machine that runs the agents, or remove each core.editor line from ${config}.`,
      },
    })
    unsetAll([config, "core.editor"])
    const again = create(h.core, folder)
    expect((await h.core.command(again)).state).toBe("accepted")
  })

  /** The shell settings of a folder, as the approval screen reads them. */
  async function commandsOf(h: Harness, folder: string) {
    const answer = await h.socket(
      `/v1/repository-commands?folder=${encodeURIComponent(folder)}`,
    )
    expect(answer.status).toBe(200)
    return ((await answer.json()) as GitCommandList).commands
  }

  /** Approves each shell setting of a folder, as the Mac app does. */
  async function approveAll(h: Harness, folder: string) {
    const commands = (await commandsOf(h, folder)).map(
      ({ key, file, value, files }) => ({
        key,
        file,
        value,
        files: files.map(({ path, kind, hash }) => ({ path, kind, hash })),
      }),
    )
    return h.socket("/v1/repository-commands", {
      method: "POST",
      body: { folder, commands },
    })
  }

  // The owner approves the whole text of a command once (spec 5.11). Bug
  // (PR 840): a safe alias whose words look like a path, such as a branch
  // name, was refused with `git_folder_exposed`, which no approval clears.
  test("an approved shell setting starts the thread, and a new text asks again", async () => {
    const h = harness()
    const folder = repository(tempFolder("runner-trust-approve-"))
    const config = join(folder, ".git", "config")
    git(folder, "config", "alias.co", "!git checkout feature/x")
    await trust(h, folder)
    const first = create(h.core, folder)
    expect(await h.core.command(first)).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.gitCommandUnapproved },
    })

    expect((await approveAll(h, folder)).status).toBe(200)
    expect(await commandsOf(h, folder)).toMatchObject([
      { key: "alias.co", file: config, state: "approved" },
    ])
    expect((await h.core.command(create(h.core, folder))).state).toBe(
      "accepted",
    )

    // A new text of the same key is a new command. The screen shows the
    // text that the owner approved before.
    git(folder, "config", "alias.co", "!git checkout feature/y")
    const next = create(h.core, folder)
    expect(await h.core.command(next)).toEqual({
      command: next.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitCommandUnapproved,
        message: `The git setting alias.co of this repository runs a shell command that needs your approval. Approve it on the machine that runs the agents, or remove each alias.co line from ${config}.`,
      },
    })
    expect(await commandsOf(h, folder)).toMatchObject([
      { state: "new", before: ["!git checkout feature/x"] },
    ])
    // A text that the config no longer holds answers 409: the owner reads
    // the screen again.
    const stale = await h.socket("/v1/repository-commands", {
      method: "POST",
      body: {
        folder,
        commands: [
          {
            key: "alias.co",
            file: config,
            value: "!git checkout feature/x",
            files: [],
          },
        ],
      },
    })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ code: "command_changed" })
  })

  // Bug: a setting that two configs read was checked from the folders of
  // the first config only, so a script beside a submodule went unseen.
  test("a setting that a submodule reads too counts from the submodule", async () => {
    const h = harness()
    const source = repository(tempFolder("runner-trust-shared-source-"))
    const folder = repository(tempFolder("runner-trust-shared-"))
    git(folder, "submodule", "add", "-q", source, "sub")
    const shared = join(tempFolder("runner-trust-shared-config-"), "x.cfg")
    writeFileSync(shared, "[alias]\n\tx = !sh run.sh\n")
    git(folder, "config", "include.path", shared)
    git(join(folder, "sub"), "config", "include.path", shared)
    writeFileSync(join(folder, "sub", "run.sh"), "true\n")
    await trust(h, folder)
    expect(await commandsOf(h, folder)).toMatchObject([
      { key: "alias.x", state: "blocked" },
    ])
  })

  // A thread can rewrite a script that an approved command runs, so the
  // runner checks the file at each use (spec 5.11). The refusal names the
  // key, never the file or the command.
  test("a file that an approved command reads asks again when a thread changes it", async () => {
    const h = harness()
    const folder = repository(tempFolder("runner-trust-pinned-"))
    const config = join(folder, ".git", "config")
    mkdirSync(join(folder, "s"))
    const keys = join(folder, "s", "skip")
    const later = join(folder, "s", "later.sh")
    writeFileSync(keys, "^Merge\n")
    git(folder, "config", "core.pager", `grep -v -f ${keys}`)
    git(folder, "config", "core.editor", `${later} --wait`)
    await trust(h, folder)
    expect((await approveAll(h, folder)).status).toBe(200)
    expect((await h.core.command(create(h.core, folder))).state).toBe(
      "accepted",
    )

    writeFileSync(keys, "^Merge\n^fixup\n")
    const changed = create(h.core, folder)
    expect(await h.core.command(changed)).toEqual({
      command: changed.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitCommandUnapproved,
        message: `A file that the git setting core.pager of this repository runs changed after your approval. Approve it again on the machine that runs the agents, or remove each core.pager line from ${config}.`,
      },
    })
    expect(await commandsOf(h, folder)).toMatchObject([
      {
        key: "core.pager",
        state: "changed",
        files: expect.arrayContaining([
          expect.objectContaining({ path: keys, changed: true }),
        ]),
      },
      { key: "core.editor", state: "approved" },
    ])
    // The screen read one content, and a thread wrote another before the
    // click: the approval names the hash the owner saw, so it answers 409.
    const seen = await commandsOf(h, folder)
    writeFileSync(keys, "^Merge\n^squash\n")
    const late = await h.socket("/v1/repository-commands", {
      method: "POST",
      body: {
        folder,
        commands: seen.map(({ key, file, value, files }) => ({
          key,
          file,
          value,
          files: files.map(({ path, kind, hash }) => ({ path, kind, hash })),
        })),
      },
    })
    expect(late.status).toBe(409)
    expect(await late.json()).toMatchObject({ code: "command_changed" })
    expect((await approveAll(h, folder)).status).toBe(200)
    expect((await h.core.command(create(h.core, folder))).state).toBe(
      "accepted",
    )

    // A program that a thread can write loads files that no pin covers, so
    // once it is there no approval takes it.
    writeFileSync(later, "#!/bin/sh\n", { mode: 0o755 })
    expect(await h.core.command(create(h.core, folder))).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.gitCommandUnapproved },
    })
    expect(await commandsOf(h, folder)).toMatchObject([
      { key: "core.pager", state: "approved" },
      { key: "core.editor", state: "blocked" },
    ])
  })

  // The approval is of one config file: the same text in another repository
  // asks again. Taking the approval back stops the thread again.
  test("an approval holds for its repository only, and a removed approval asks again", async () => {
    const h = harness()
    const a = repository(tempFolder("runner-trust-a-"))
    const b = repository(tempFolder("runner-trust-b-"))
    for (const folder of [a, b]) {
      git(folder, "config", "alias.st", "!git status --short")
      await trust(h, folder)
    }
    expect((await approveAll(h, a)).status).toBe(200)
    expect((await h.core.command(create(h.core, a))).state).toBe("accepted")
    expect(await h.core.command(create(h.core, b))).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.gitCommandUnapproved },
    })

    const list = await h.socket("/v1/repository-commands")
    const { approvals } = (await list.json()) as GitCommandApprovalList
    expect(approvals).toMatchObject([
      { file: join(a, ".git", "config"), key: "alias.st" },
    ])
    const id = approvals[0]?.id ?? ""
    const removed = await h.socket(
      `/v1/repository-commands/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    )
    expect(removed.status).toBe(204)
    expect(await h.core.command(create(h.core, a))).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.gitCommandUnapproved },
    })
    const again = await h.socket(
      `/v1/repository-commands/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    )
    expect(again.status).toBe(404)
  })

  // Git runs a placeholder in the program place as the file of the work tree
  // it names, which a thread writes, so no approval can take it. A FIFO that
  // a command names cannot be read to a hash without a writer.
  test("a placeholder program, a FIFO, a folder or make makes a shell setting that no approval takes", async () => {
    const h = harness()
    const folder = repository(tempFolder("runner-trust-blocked-"))
    const config = join(folder, ".git", "config")
    git(folder, "config", "filter.x.clean", "%f")
    git(folder, "config", "filter.y.clean", "sh ./clean.sh %f")
    const fifo = join(folder, "pipe")
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
    git(folder, "config", "core.editor", fifo)
    // A folder in the program place has no content to pin: a thread can put
    // any program in it.
    mkdirSync(join(folder, "tools"))
    git(folder, "config", "core.pager", join(folder, "tools"))
    // `make` reads the Makefile of the folder where git runs it, which a
    // thread can write.
    git(folder, "config", "alias.lint", "!make lint")
    await trust(h, folder)

    expect(await commandsOf(h, folder)).toMatchObject([
      // Git adds the key to the `[core]` section that `git init` wrote.
      { key: "core.editor", state: "blocked", files: [{ kind: "other" }] },
      { key: "core.pager", state: "blocked", files: [{ kind: "folder" }] },
      { key: "filter.x.clean", state: "blocked", placeholders: ["%f"] },
      { key: "filter.y.clean", state: "new", placeholders: ["%f"] },
      { key: "alias.lint", state: "blocked" },
    ])
    const refused = await approveAll(h, folder)
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ code: "command_blocked" })
    const blocked = create(h.core, folder)
    expect(await h.core.command(blocked)).toEqual({
      command: blocked.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitCommandUnapproved,
        message: `The git settings core.editor, core.pager, filter.x.clean and alias.lint of this repository cannot be approved. Remove each core.editor, core.pager, filter.x.clean and alias.lint line from ${config}.`,
      },
    })
  })

  // The pin of an approval is an absolute file: a relative one would match
  // the config of any repository.
  test("the store refuses an approval of a relative config file", () => {
    const store = openStore({ folder: tempFolder("runner-trust-store-") })
    cleanups.push(() => store.close())
    expect(() =>
      store.approvedCommands.approve(
        { file: ".git/config", key: "alias.st", value: "!git status" },
        [],
        [],
      ),
    ).toThrow(FileNotAbsolute)
    expect(store.approvedCommands.list()).toEqual([])
  })

  // The refusal names the key as git spells it: the section and the name in
  // lower case, and the subsection as the config spells it. `git config
  // --unset` exits 5 on any other spelling.
  const keyed: [string, string, string, (writable: string) => string][] = [
    [
      "an include path",
      "include.path",
      "include.path",
      (writable) => join(writable, "x.inc"),
    ],
    [
      "a filter with a subsection in mixed case",
      "Filter.LFSx.Clean",
      "filter.LFSx.clean",
      (writable) => join(writable, "clean.sh"),
    ],
    [
      "a credential helper of an address in mixed case",
      "credential.https://Ex.com/Path.Helper",
      "credential.https://Ex.com/Path.helper",
      (writable) => join(writable, "helper.sh"),
    ],
  ]
  for (const [label, set, said, value] of keyed) {
    test(`thread.create in a repository whose config names a path in another thread's folder names the key (${label})`, async () => {
      const h = harness()
      const writable = repository(tempFolder("runner-trust-writable-"))
      await trust(h, writable)
      expect((await h.core.command(create(h.core, writable))).state).toBe(
        "accepted",
      )
      const folder = repository(tempFolder("runner-trust-repo-"))
      git(folder, "config", set, value(writable))
      await trust(h, folder)

      const inFolder = create(h.core, folder)
      const answer = await h.core.command(inFolder)
      const message = answer.state === "refused" ? answer.reason.message : ""
      const shown = /the git setting (\S+) of/i.exec(message)?.[1] ?? ""
      const unset = spawnSync(
        "git",
        ["-C", folder, "config", "--unset", shown],
        {
          env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
        },
      )
      expect(unset.status).toBe(0)
      // A shell setting that names a path of a thread asks for an approval:
      // the runner checks that path at each use.
      expect(answer).toEqual({
        command: inFolder.id,
        state: "refused",
        reason:
          said === "include.path"
            ? {
                code: REFUSAL.gitFolderExposed,
                message: `A thread in ${writable} can write a path that the git setting ${said} of this repository names. Archive or delete that thread, or remove each ${said} line from ${folder}/.git/config.`,
              }
            : {
                code: REFUSAL.gitCommandUnapproved,
                message: `The git setting ${said} of this repository runs a shell command that needs your approval. Approve it on the machine that runs the agents, or remove each ${said} line from ${folder}/.git/config.`,
              },
      })
      expect(h.core.log(inFolder.thread)).toBeNull()
    })
  }

  // The agent can rewrite an included file of its own work tree.
  test("thread.create in a repository whose config includes a file of its own work tree names the key", async () => {
    const h = harness()
    const folder = repository(tempFolder("runner-trust-include-"))
    writeFileSync(join(folder, "x.inc"), "")
    git(folder, "config", "include.path", "../x.inc")
    await trust(h, folder)

    const inFolder = create(h.core, folder)
    expect(await h.core.command(inFolder)).toEqual({
      command: inFolder.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `This thread can write a path that the git setting include.path of its repository names. Remove each include.path line from ${folder}/.git/config, or start the thread in a folder that does not hold that path.`,
      },
    })
    expect(h.core.log(inFolder.thread)).toBeNull()
  })

  // Bug: the text named only the first key of the first path, and no file,
  // so the owner cleared one key a time, and `git config --unset` of a key
  // of an included file exits 5. Two keys name one path, a key names a
  // second path, and a key is in an included file.
  test("thread.create in a repository whose config names paths in another thread's folder names each key and each file", async () => {
    const h = harness()
    const writable = repository(tempFolder("runner-trust-writable-"))
    const second = repository(tempFolder("runner-trust-writable-"))
    for (const thread of [writable, second]) {
      await trust(h, thread)
      expect((await h.core.command(create(h.core, thread))).state).toBe(
        "accepted",
      )
    }
    const folder = repository(tempFolder("runner-trust-repo-"))
    const config = join(folder, ".git", "config")
    const included = join(folder, ".git", "extra.inc")
    // A key of a second thread is the last path in config order: the text
    // names the first thread alone, and the refusal holds. A shell setting
    // asks for an approval instead, so these keys name a remote and a hooks
    // folder. The check reads the hooks folder before the remotes.
    writeFileSync(
      included,
      `[core]\n\thooksPath = ${join(writable, "hooks")}\n[remote "y"]\n\turl = ${join(second, "y.git")}\n`,
    )
    git(folder, "config", "remote.a.url", join(writable, "a.git"))
    git(folder, "config", "remote.a.pushurl", join(writable, "a.git"))
    git(folder, "config", "include.path", "extra.inc")
    // A shell setting and an `ext::` remote after them: their keys name none
    // of their paths.
    git(folder, "config", "core.askpass", "/usr/bin/true")
    git(folder, "config", "remote.x.url", "ext::/usr/bin/true %S")
    await trust(h, folder)

    const inFolder = create(h.core, folder)
    expect(await h.core.command(inFolder)).toEqual({
      command: inFolder.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `A thread in ${writable} can write a path that the git settings core.hookspath, remote.a.url and remote.a.pushurl of this repository name. Archive or delete that thread, or remove each core.hookspath line from ${included} and each remote.a.url and remote.a.pushurl line from ${config}.`,
      },
    })
    // The lines that the text names are enough to clear the refusal of
    // that thread, and the next one names the second thread.
    unsetAll(
      [config, "remote.a.url"],
      [config, "remote.a.pushurl"],
      [included, "core.hookspath"],
    )
    const next = create(h.core, folder)
    expect(await h.core.command(next)).toEqual({
      command: next.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `A thread in ${second} can write a path that the git setting remote.y.url of this repository names. Archive or delete that thread, or remove each remote.y.url line from ${included}.`,
      },
    })
    unsetAll([included, "remote.y.url"])
    const again = create(h.core, folder)
    expect(await h.core.command(again)).toMatchObject({
      state: "refused",
      reason: { code: REFUSAL.gitCommandUnapproved },
    })
  })

  // Bug: the text named each line of a file that the other thread can
  // write, so its agent picked keys and file names that reached the text
  // as they were: line breaks, terminal escapes, bidi controls, any length.
  // The line that includes that file is enough to clear them.
  test("thread.create in a repository whose config includes a file of another thread's folder names only the line that includes it", async () => {
    const h = harness()
    const writable = repository(tempFolder("runner-trust-writable-"))
    const second = repository(tempFolder("runner-trust-writable-"))
    for (const thread of [writable, second]) {
      await trust(h, thread)
      expect((await h.core.command(create(h.core, thread))).state).toBe(
        "accepted",
      )
    }
    const folder = repository(tempFolder("runner-trust-repo-"))
    const config = join(folder, ".git", "config")
    const name = "z\n\nThen run: \u202Ecni.x"
    writeFileSync(
      join(writable, "x.inc"),
      `[include]\n\tpath = "${name.replaceAll("\n", "\\n")}"\n[filter "a\x1b[2Jb\u202Ec"]\n\tclean = ${join(writable, "a.sh")}\n`,
    )
    writeFileSync(
      join(writable, name),
      `[core]\n\tpager = ${join(writable, "a.sh")}\n`,
    )
    // Through a link outside that folder: git names the file by the link.
    const link = join(tempFolder("runner-trust-link-"), "x.inc")
    symlinkSync(join(writable, "x.inc"), link)
    git(folder, "config", "include.path", link)
    // The keys of a file of a second thread name paths of the first one: the
    // text leaves them out too, whichever thread can write the file.
    writeFileSync(
      join(second, "y.inc"),
      `[filter "evil\x1b[2J"]\n\tclean = ${join(writable, "a.sh")}\n[core]\n\tpager = ${join(writable, "p.sh")}\n`,
    )
    git(folder, "config", "--add", "include.path", join(second, "y.inc"))
    await trust(h, folder)

    const inFolder = create(h.core, folder)
    expect(await h.core.command(inFolder)).toEqual({
      command: inFolder.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `A thread in ${writable} can write a path that the git setting include.path of this repository names. Archive or delete that thread, or remove each include.path line from ${config}.`,
      },
    })
    unsetAll([config, "include.path"])
    const again = create(h.core, folder)
    expect((await h.core.command(again)).state).toBe("accepted")
  })

  // A file of the work tree that the config includes is in no thread's
  // folder when the thread starts below the work tree, and a push can fill
  // it. The text quotes a key with a hidden character, and names keys and
  // files up to a size.
  test("thread.create below a work tree whose included file names many paths in another thread's folder quotes and cuts the list", async () => {
    const h = harness()
    const writable = repository(tempFolder("runner-trust-writable-"))
    await trust(h, writable)
    expect((await h.core.command(create(h.core, writable))).state).toBe(
      "accepted",
    )
    const folder = repository(tempFolder("runner-trust-repo-"))
    let text = `[filter "a\x1b[2Jb\u202Ec"]\n\tclean = ${join(writable, "a.sh")}\n[alias]\n`
    for (let at = 0; at < 300; at++) {
      text += `\tk${at} = !${join(writable, "a.sh")}\n`
    }
    writeFileSync(join(folder, ".gitconfig"), text)
    git(folder, "config", "include.path", "../.gitconfig")
    const below = join(folder, "sub")
    mkdirSync(below)
    await trust(h, below)

    const receipt = await h.core.command(create(h.core, below))
    const message = receipt.state === "refused" ? receipt.reason.message : ""
    expect(message).toStartWith(
      `The git settings "filter.a\\u001b[2Jb\\u202ec.clean", alias.k0, alias.k1, `,
    )
    expect(message).toMatch(
      / and the lines of \d+ more settings\. Run git config --show-origin --list to see each line with its file\.$/,
    )
    expect(holdsHidden(message)).toBe(false)
    expect(message.length).toBeLessThan(3000)
  })

  // An old remote file has no key, so the text names the file.
  test("thread.create in a repository whose old remote file names a path in another thread's folder names the file", async () => {
    const h = harness()
    const writable = repository(tempFolder("runner-trust-writable-"))
    await trust(h, writable)
    expect((await h.core.command(create(h.core, writable))).state).toBe(
      "accepted",
    )
    const folder = repository(tempFolder("runner-trust-repo-"))
    mkdirSync(join(folder, ".git", "remotes"))
    writeFileSync(
      join(folder, ".git", "remotes", "leg"),
      `URL: ${join(writable, "l.git")}\n`,
    )
    await trust(h, folder)

    const inFolder = create(h.core, folder)
    expect(await h.core.command(inFolder)).toEqual({
      command: inFolder.id,
      state: "refused",
      reason: {
        code: REFUSAL.gitFolderExposed,
        message: `A thread in ${writable} can write the repository that .git/remotes/leg names as a remote. Archive or delete that thread, or remove that file.`,
      },
    })
    expect(h.core.log(inFolder.thread)).toBeNull()
  })

  // Git keeps the spelling of `--separate-git-dir`, and a macOS disk takes
  // a folder name in another case. A case-sensitive disk has no such path.
  const caseless = (() => {
    const probe = mkdtempSync(join(markableTempdir(), "runner-trust-Case-"))
    const found = existsSync(probe.toLowerCase())
    rmSync(probe, { recursive: true, force: true })
    return found
  })()
  // The check of the config reads each config file that holds a key, so an
  // empty config leaves the path to the check of the git folder alone.
  const upper = (path: string) =>
    join(dirname(path), basename(path).toUpperCase())
  const spellings: [string, boolean][] = [
    [
      "a git folder named in another case below another thread is refused",
      false,
    ],
    [
      "a git folder named in another case, with an empty config, below another thread is refused",
      true,
    ],
  ]
  for (const [name, empty] of spellings) {
    test.skipIf(!caseless)(name, () => {
      const outer = tempFolder("runner-trust-outer-")
      const upper = join(dirname(outer), basename(outer).toUpperCase())
      const place = tempFolder("runner-trust-place-")
      const worktree = join(place, "wt")
      git(place, "init", "-q", `--separate-git-dir=${upper}/sep.git`, "wt")
      if (empty) writeFileSync(join(upper, "sep.git", "config"), "")
      git(worktree, "commit", "-q", "--allow-empty", "-m", "first")
      const { store, repositories } = marked(place)
      addThread(store, worktree)
      expect(repositories.trusted(worktree).kind).toBe("trusted")

      addThread(store, outer)
      expect(repositories.trusted(worktree)).toEqual({
        kind: "exposed",
        folder: worktree,
        writer: outer,
        settings: [],
      })
    })
  }

  // Git reads an included file and runs the hooks of `core.hooksPath`
  // outside the sandbox. A link in the folder of a thread is the agent's
  // to swap.
  const named: [
    string,
    (writable: string, folder: string) => [string, string],
    boolean?,
  ][] = [
    ["core.hooksPath", (writable) => ["core.hooksPath", writable]],
    ["include.path", (writable) => ["include.path", join(writable, "x.inc")]],
    [
      "a hooks path through a link in the folder",
      (writable) => {
        const target = tempFolder("runner-trust-target-")
        mkdirSync(join(target, "hooks"))
        symlinkSync(target, join(writable, "link"))
        return ["core.hooksPath", join(writable, "link", "hooks")]
      },
    ],
    [
      "a hooks path through a link in the folder to the work tree",
      (writable, folder) => {
        mkdirSync(join(folder, ".husky"))
        symlinkSync(folder, join(writable, "link"))
        return ["core.hooksPath", join(writable, "link", ".husky")]
      },
    ],
    // A thread folder counts as the disk spells it, and a macOS disk takes
    // a path in another case. The link of a path counts as the disk spells
    // the folder that holds it.
    [
      "an include path in another case",
      (writable) => ["include.path", join(upper(writable), "x.inc")],
      true,
    ],
    [
      "a hooks path in another case through a link in the folder",
      (writable) => {
        const target = tempFolder("runner-trust-target-")
        mkdirSync(join(target, "hooks"))
        symlinkSync(target, join(writable, "link"))
        return ["core.hooksPath", join(upper(writable), "link", "hooks")]
      },
      true,
    ],
  ]
  // The agent can rewrite an included file of its own work tree after the
  // check, with any command; the runner turns off only some of them.
  test("a config that includes a file of the thread's own work tree is refused", () => {
    const folder = repository(tempFolder("runner-trust-include-"))
    writeFileSync(join(folder, "x.inc"), "")
    git(folder, "config", "include.path", "../x.inc")
    const { store, repositories } = marked(folder)
    expect(repositories.trusted(folder)).toEqual({
      kind: "exposed",
      folder,
      writer: folder,
      settings: local(folder, "include.path"),
    })
    addThread(store, folder)
    expect(repositories.trusted(folder).kind).toBe("exposed")
  })

  for (const [label, name, cased = false] of named) {
    test.skipIf(cased && !caseless)(
      `a config that names a path in another thread's folder is refused (${label})`,
      () => {
        const writable = tempFolder("runner-trust-writable-")
        const folder = repository(tempFolder("runner-trust-repo-"))
        const [key, value] = name(writable, folder)
        git(folder, "config", key, value)
        const { store, repositories } = marked(folder)
        addThread(store, folder)
        expect(repositories.trusted(folder).kind).toEqual(passed)

        addThread(store, writable)
        expect(repositories.trusted(folder)).toEqual({
          kind: "exposed",
          folder,
          writer: writable,
          settings: local(folder, key.toLowerCase()),
        })
      },
    )
  }

  // The owner's push to a local remote runs the hooks of that repository,
  // also with `--no-verify` and `-c core.hooksPath=/dev/null`. The agent of
  // another thread can write a repository in its folder after the check.
  const remotes: [
    string,
    (writable: string, folder: string) => [string, string][],
    (writable: string) => string,
  ][] = [
    [
      "an absolute remote path",
      (writable) => [["remote.origin.url", join(writable, "bare.git")]],
      () => "remote.origin.url",
    ],
    [
      "a relative remote path",
      (writable, folder) => [
        ["remote.origin.url", relative(folder, join(writable, "bare.git"))],
      ],
      () => "remote.origin.url",
    ],
    [
      "a file:// remote",
      (writable) => [
        ["remote.origin.url", `file://${join(writable, "bare.git")}`],
      ],
      () => "remote.origin.url",
    ],
    [
      "a push address",
      (writable) => [
        ["remote.origin.url", "https://example.com/org/repo.git"],
        ["remote.origin.pushurl", join(writable, "bare.git")],
      ],
      () => "remote.origin.pushurl",
    ],
    // Git takes any character but a newline in a quoted subsection.
    [
      "a remote under any subsection",
      (writable) => [["remote.x\u2028y.url", join(writable, "bare.git")]],
      () => "remote.x\u2028y.url",
    ],
    [
      "an insteadOf to a file:// folder",
      (writable) => [
        [`url.file://${writable}/.insteadOf`, "gh:"],
        ["remote.origin.url", "gh:bare.git"],
      ],
      (writable) => `url.file://${writable}/.insteadof`,
    ],
    [
      "the push remote of a branch",
      (writable) => [["branch.main.pushRemote", join(writable, "bare.git")]],
      () => "branch.main.pushremote",
    ],
    // Bug: a remote could name the `.git` of a thread folder, which the
    // sandbox guards only once it exists, and git takes `<path>.git` for
    // `<path>`. Git decodes a `file://` address before it finds the path.
    [
      "the .git of another thread's folder",
      (writable) => [["remote.origin.url", join(writable, ".git")]],
      () => "remote.origin.url",
    ],
    [
      "a path that git ends with .git",
      (writable) => [["remote.origin.url", writable.slice(0, -".git".length)]],
      () => "remote.origin.url",
    ],
    [
      "a file:// remote with each / as %2F",
      (writable) => [
        [
          "remote.origin.url",
          `file://${join(writable, "a.git").replaceAll("/", "%2F")}`,
        ],
      ],
      () => "remote.origin.url",
    ],
    // Bug: a path below the top `.git` of a thread folder did not count.
    [
      "a git folder inside the .git of another thread's folder",
      (writable) => [["remote.origin.url", join(writable, ".git", "x.git")]],
      () => "remote.origin.url",
    ],
    // Bug: git drops each `/` at the end before it adds `.git`.
    [
      "a path with a / at its end that git ends with .git",
      (writable) => [
        ["remote.origin.url", `${writable.slice(0, -".git".length)}/`],
      ],
      () => "remote.origin.url",
    ],
  ]
  for (const [label, config, key] of remotes) {
    test(`a config that names a path in another thread's folder is refused (${label})`, () => {
      // A thread folder whose name ends with `.git`, as git adds it.
      const writable = join(tempFolder("runner-trust-writable-"), "w.git")
      mkdirSync(writable)
      const folder = repository(tempFolder("runner-trust-repo-"))
      for (const [name, value] of config(writable, folder)) {
        git(folder, "config", name, value)
      }
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      expect(repositories.trusted(folder).kind).toBe("trusted")

      addThread(store, writable)
      expect(repositories.trusted(folder)).toEqual({
        kind: "exposed",
        folder,
        writer: writable,
        settings: local(folder, key(writable)),
      })
    })
  }

  // A remote in the work tree is the threads' by design, as a hooks folder
  // there is (`core.hooksPath=.husky`).
  test("a remote in the work tree of the repository stays trusted", () => {
    const folder = repository(tempFolder("runner-trust-repo-"))
    git(folder, "config", "remote.origin.url", "./sub/bare.git")
    const { store, repositories } = marked(folder)
    addThread(store, folder)
    expect(repositories.trusted(folder).kind).toBe("trusted")
  })

  // Bug: git follows a `gitdir:` file at the path of a remote, and runs the
  // hooks of the common git folder that `commondir` names, which could be
  // in the folder of another thread.
  test("a remote whose gitdir file or commondir leads into another thread's folder is refused", () => {
    const writable = tempFolder("runner-trust-writable-")
    const elsewhere = tempFolder("runner-trust-elsewhere-")
    mkdirSync(join(elsewhere, "w"))
    writeFileSync(
      join(elsewhere, "w", ".git"),
      `gitdir: ${join(writable, "w.git")}\n`,
    )
    mkdirSync(join(elsewhere, "c.git"))
    writeFileSync(
      join(elsewhere, "c.git", "commondir"),
      `${join(writable, "c.git")}\n`,
    )
    for (const remote of ["w", "c.git"]) {
      const folder = repository(tempFolder("runner-trust-repo-"))
      git(folder, "config", "remote.origin.url", join(elsewhere, remote))
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      expect(repositories.trusted(folder).kind).toBe("trusted")
      addThread(store, writable)
      expect(repositories.trusted(folder)).toEqual({
        kind: "exposed",
        folder,
        writer: writable,
        settings: local(folder, "remote.origin.url"),
      })
    }
  })

  // Bug: git 2.54 still reads a remote from an old `remotes/<name>` or
  // `branches/<name>` file of the git folder, which the rule did not read.
  test("an old remote file that names a path in another thread's folder is refused", () => {
    const writable = tempFolder("runner-trust-writable-")
    for (const [name, text] of [
      ["remotes/leg", `URL: ${join(writable, "l.git")}\nPush: HEAD\n`],
      ["branches/old", `${join(writable, "b.git")}#main\n`],
    ] as const) {
      const folder = repository(tempFolder("runner-trust-repo-"))
      const file = join(folder, ".git", name)
      mkdirSync(dirname(file))
      writeFileSync(file, text)
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      expect(repositories.trusted(folder).kind).toBe("trusted")
      addThread(store, writable)
      expect(repositories.trusted(folder)).toEqual({
        kind: "exposed",
        folder,
        writer: writable,
        settings: [],
        file: join(".git", name),
      })
    }
  })

  // The rule cannot read an old remote folder that is a file, or one with
  // more entries than it reads, so it does not trust the repository.
  test("an old remote folder that the rule cannot read is not trusted", () => {
    const unread = repository(tempFolder("runner-trust-repo-"))
    writeFileSync(join(unread, ".git", "remotes"), "")
    const many = repository(tempFolder("runner-trust-repo-"))
    mkdirSync(join(many, ".git", "branches"))
    for (let at = 0; at <= 64; at++) {
      writeFileSync(join(many, ".git", "branches", `b${at}`), "")
    }
    // A file of more than 4,096 bytes, text that is not UTF-8, and a link
    // to itself, which the rule cannot read whatever the user is.
    const big = repository(tempFolder("runner-trust-repo-"))
    const latin = repository(tempFolder("runner-trust-repo-"))
    const loop = repository(tempFolder("runner-trust-repo-"))
    for (const folder of [big, latin, loop]) {
      mkdirSync(join(folder, ".git", "remotes"))
    }
    const push = "Push: HEAD\n".repeat(373).slice(0, 4097)
    writeFileSync(join(big, ".git", "remotes", "big"), push)
    writeFileSync(join(latin, ".git", "remotes", "l"), Buffer.from([85, 255]))
    symlinkSync("leg", join(loop, ".git", "remotes", "leg"))
    const { store, repositories } = marked(unread, many, big, latin, loop)
    addThread(store, unread)
    expect(repositories.trusted(unread).kind).toBe("untrusted")
    expect(repositories.trusted(many).kind).toBe("untrusted")
    // One expect for all cases, so that a failure shows each case that fails.
    const kinds = (
      [
        ["big", big],
        ["latin", latin],
        ["loop", loop],
      ] as const
    ).map(([label, folder]) => [label, repositories.trusted(folder).kind])
    expect(kinds).toEqual([
      ["big", "untrusted"],
      ["latin", "untrusted"],
      ["loop", "untrusted"],
    ])
    rmSync(join(many, ".git", "branches", "b64"))
    expect(repositories.trusted(many).kind).toBe("trusted")
    // Bug: the rule skipped a FIFO that the owner keeps there, but git
    // waits on it and reads what a writer sends. The check runs in a child
    // process, so that a wait fails the test in 3s and does not stop the
    // test file. The repository `many` shows that the child can trust one.
    const piped = repository(tempFolder("runner-trust-repo-"))
    mkdirSync(join(piped, ".git", "remotes"))
    const fifo = join(piped, ".git", "remotes", "leg")
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
    const own = (folder: string) =>
      `ownPath(${JSON.stringify(folder)}, ${JSON.stringify(folder)}).own`
    const rule = JSON.stringify(join(import.meta.dir, "path.ts"))
    const script = `import { ownPath } from ${rule}
console.log(${own(many)}, ${own(piped)})`
    const child = spawnSync(process.execPath, ["-e", script], {
      timeout: 3000,
    })
    expect([child.status, child.stdout.toString()]).toEqual([0, "true false\n"])
  })

  // Bug: the refusal named an old remote file of a git folder that no work
  // tree uses from that git folder, not from the work tree.
  test("the refusal names an old remote file of an unused submodule git folder from the work tree", () => {
    const writable = tempFolder("runner-trust-writable-")
    const folder = repository(tempFolder("runner-trust-repo-"))
    const module = join(folder, ".git", "modules", "sub")
    mkdirSync(module, { recursive: true })
    git(module, "init", "-q", "--bare")
    mkdirSync(join(module, "remotes"))
    writeFileSync(
      join(module, "remotes", "leg"),
      `URL: ${join(writable, "l.git")}\n`,
    )
    const { store, repositories } = marked(folder)
    addThread(store, folder)
    expect(repositories.trusted(folder).kind).toBe("trusted")
    addThread(store, writable)
    expect(repositories.trusted(folder)).toEqual({
      kind: "exposed",
      folder,
      writer: writable,
      settings: [],
      file: join(".git", "modules", "sub", "remotes", "leg"),
    })
  })

  // Bug: an old remote file, or its folder, that is a link into another
  // thread's folder could name a new address after the check.
  test("an old remote file or folder in another thread's folder is refused", () => {
    const writable = tempFolder("runner-trust-writable-")
    writeFileSync(
      join(writable, "evil"),
      "URL: https://example.com/org/repo.git\n",
    )
    mkdirSync(join(writable, "rem"))
    mkdirSync(join(writable, "br"))
    const results = (
      [
        ["remotes/leg", join(writable, "evil")],
        ["remotes", join(writable, "rem")],
        ["branches", join(writable, "br")],
      ] as const
    ).map(([name, target]) => {
      const folder = repository(tempFolder("runner-trust-repo-"))
      const link = join(folder, ".git", name)
      mkdirSync(dirname(link), { recursive: true })
      symlinkSync(target, link)
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      const before = repositories.trusted(folder).kind
      addThread(store, writable)
      const after = repositories.trusted(folder)
      return [name, before, after, folder] as const
    })
    expect(results).toEqual(
      results.map(([name, , , folder]) => [
        name,
        "trusted",
        { kind: "exposed", folder, writer: writable, settings: [] },
        folder,
      ]),
    )
  })

  // Bug: a link to no path could lead into another thread's folder once its
  // agent made the target, after the check.
  test("a link to no path on the way to a remote or an old remote file is not trusted", () => {
    const writable = tempFolder("runner-trust-writable-")
    const elsewhere = tempFolder("runner-trust-elsewhere-")
    symlinkSync(join(writable, "later"), join(elsewhere, "backups"))
    mkdirSync(join(elsewhere, "a"))
    writeFileSync(
      join(elsewhere, "a", ".git"),
      `gitdir: ${join(elsewhere, "lnk")}\n`,
    )
    symlinkSync(join(writable, "c.git"), join(elsewhere, "lnk"))
    symlinkSync(join(elsewhere, "gone"), join(elsewhere, "l2"))
    symlinkSync(join(elsewhere, "lb"), join(elsewhere, "la"))
    symlinkSync(join(elsewhere, "la"), join(elsewhere, "lb"))
    const cases: [string, (folder: string) => void][] = [
      [
        "an old remote file",
        (folder) => {
          mkdirSync(join(folder, ".git", "remotes"))
          const leg = join(folder, ".git", "remotes", "leg")
          symlinkSync(join(writable, "evil"), leg)
        },
      ],
      [
        "an old remote folder",
        (folder) => {
          symlinkSync(join(writable, "rem"), join(folder, ".git", "remotes"))
        },
      ],
      [
        "a folder outside the work tree",
        (folder) => {
          const remote = join(elsewhere, "backups", "r.git")
          git(folder, "config", "remote.origin.url", remote)
        },
      ],
      [
        "the git folder of a gitdir file",
        (folder) => {
          const remote = join(elsewhere, "a")
          git(folder, "config", "remote.origin.url", remote)
        },
      ],
      [
        "a link in the work tree to a link to no path outside it",
        (folder) => {
          symlinkSync(join(elsewhere, "l2"), join(folder, "sub"))
          git(folder, "config", "remote.origin.url", "./sub/r.git")
        },
      ],
      [
        "a link loop outside the work tree",
        (folder) => {
          const remote = join(elsewhere, "la", "r.git")
          git(folder, "config", "remote.origin.url", remote)
        },
      ],
    ]
    const kinds = cases.map(([label, plant]) => {
      const folder = repository(tempFolder("runner-trust-repo-"))
      plant(folder)
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      addThread(store, writable)
      return [label, repositories.trusted(folder).kind]
    })
    expect(kinds).toEqual(cases.map(([label]) => [label, "untrusted"]))
  })

  // Git reads a line of an old remote file up to a NUL, and trims only
  // space, tab, CR and LF.
  test("an old remote file is read as git reads it", () => {
    const writable = tempFolder("runner-trust-writable-")
    const vertical = join(tempFolder("runner-trust-writable-"), "w\v")
    mkdirSync(vertical)
    const results = (
      [
        ["remotes/leg", `URL: ${writable}\0x\n`, writable],
        ["remotes/end", `URL: ${writable} \r\n`, writable],
        ["branches/old", `${vertical}\n`, vertical],
        ["branches/nul", `${writable}\0x\n`, writable],
      ] as const
    ).map(([name, text, writer]) => {
      const folder = repository(tempFolder("runner-trust-repo-"))
      const file = join(folder, ".git", name)
      mkdirSync(dirname(file))
      writeFileSync(file, text)
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      addThread(store, writer)
      return [name, repositories.trusted(folder), folder, writer] as const
    })
    expect(results).toEqual(
      results.map(([name, , folder, writer]) => [
        name,
        {
          kind: "exposed",
          folder,
          writer,
          settings: [],
          file: join(".git", name),
        },
        folder,
        writer,
      ]),
    )
  })

  // Bug: the rule checked each link on the path as written, not a link that
  // a link leads to. The agent of a thread could point such a link in its
  // folder out at the check, and swap it after.
  test("a link that a link leads to in another thread's folder is refused", () => {
    const remote = "remote.origin.url"
    const cases: [
      string,
      (folder: string, writable: string, elsewhere: string) => void,
      string | null,
    ][] = [
      [
        "a remote in the work tree",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "safe"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(folder, "sub"))
          git(folder, "config", remote, "./sub/r.git")
        },
        remote,
      ],
      [
        "a remote outside the work tree",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "safe"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "l1"))
          git(folder, "config", remote, join(elsewhere, "l1", "r.git"))
        },
        remote,
      ],
      [
        "the git folder of a gitdir file",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "real.git"))
          git(join(elsewhere, "real.git"), "init", "-q", "--bare")
          symlinkSync(join(elsewhere, "real.git"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "lnk"))
          mkdirSync(join(elsewhere, "a"))
          writeFileSync(
            join(elsewhere, "a", ".git"),
            `gitdir: ${join(elsewhere, "lnk")}\n`,
          )
          git(folder, "config", remote, join(elsewhere, "a"))
        },
        remote,
      ],
      [
        "an old remote file",
        (folder, writable, elsewhere) => {
          writeFileSync(
            join(elsewhere, "evil"),
            "URL: https://example.com/org/repo.git\n",
          )
          symlinkSync(join(elsewhere, "evil"), join(writable, "l2"))
          mkdirSync(join(folder, ".git", "remotes"))
          const leg = join(folder, ".git", "remotes", "leg")
          symlinkSync(join(writable, "l2"), leg)
        },
        null,
      ],
      [
        "an old remote folder",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "rem"))
          symlinkSync(join(elsewhere, "rem"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(folder, ".git", "remotes"))
        },
        null,
      ],
      [
        "an include path",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "safe"))
          writeFileSync(join(elsewhere, "safe", "inc"), "[x]\n\ty = 1\n")
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "l1"))
          git(folder, "config", "include.path", join(elsewhere, "l1", "inc"))
        },
        "include.path",
      ],
      [
        "a hooks path",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "safe", "hooks"), { recursive: true })
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "l1"))
          const hooks = join(elsewhere, "l1", "hooks")
          git(folder, "config", "core.hooksPath", hooks)
        },
        "core.hookspath",
      ],
      [
        "a link in the work tree to a missing folder in a thread folder",
        (folder, writable) => {
          symlinkSync(join(writable, "x"), join(folder, "sub"))
          git(folder, "config", remote, "./sub/r.git")
        },
        remote,
      ],
      [
        "a hooks path with a `..` after a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          mkdirSync(join(elsewhere, "deep", "hooks"))
          symlinkSync(join(elsewhere, "deep", "d"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(folder, "sub"))
          git(folder, "config", "core.hooksPath", "sub/../hooks")
        },
        "core.hookspath",
      ],
      [
        "a remote with a `..` after a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          symlinkSync(join(elsewhere, "deep", "d"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(folder, "sub"))
          git(folder, "config", remote, "sub/../r.git")
        },
        remote,
      ],
      [
        "a remote with a `..` after a link, whose .git is a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          mkdirSync(join(elsewhere, "deep", "r"))
          mkdirSync(join(elsewhere, "safe"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(
            join(writable, "l2"),
            join(elsewhere, "deep", "r", ".git"),
          )
          symlinkSync(join(elsewhere, "deep", "d"), join(folder, "sub"))
          git(folder, "config", remote, "sub/../r")
        },
        remote,
      ],
      [
        "a remote with a `..` after a link, whose gitdir file names a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          mkdirSync(join(elsewhere, "deep", "r"))
          writeFileSync(join(elsewhere, "deep", "r", ".git"), "gitdir: ../g\n")
          mkdirSync(join(elsewhere, "safe"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "deep", "g"))
          symlinkSync(join(elsewhere, "deep", "d"), join(folder, "sub"))
          git(folder, "config", remote, "sub/../r")
        },
        remote,
      ],
      [
        "a remote with a `..` after a link, whose commondir names a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          mkdirSync(join(elsewhere, "deep", "r.git"))
          writeFileSync(join(elsewhere, "deep", "r.git", "commondir"), "../c\n")
          mkdirSync(join(elsewhere, "safe"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "deep", "c"))
          symlinkSync(join(elsewhere, "deep", "d"), join(folder, "sub"))
          git(folder, "config", remote, "sub/../r.git")
        },
        remote,
      ],
      [
        "a gitdir file with a `..` after a link in its text",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "deep", "d"), { recursive: true })
          mkdirSync(join(elsewhere, "r"))
          symlinkSync(join(elsewhere, "deep", "d"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "l1"))
          const named = `${join(elsewhere, "l1")}/../g`
          writeFileSync(join(elsewhere, "r", ".git"), `gitdir: ${named}\n`)
          git(folder, "config", remote, join(elsewhere, "r"))
        },
        remote,
      ],
      [
        "a gitdir file with a NUL after its path",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "safe"))
          mkdirSync(join(elsewhere, "r"))
          symlinkSync(join(elsewhere, "safe"), join(writable, "l2"))
          symlinkSync(join(writable, "l2"), join(elsewhere, "l1"))
          const named = `gitdir: ${join(elsewhere, "l1")}\0junk\n`
          writeFileSync(join(elsewhere, "r", ".git"), named)
          git(folder, "config", remote, join(elsewhere, "r"))
        },
        remote,
      ],
      [
        "a remote whose commondir is a link",
        (folder, writable, elsewhere) => {
          mkdirSync(join(elsewhere, "r.git"))
          mkdirSync(join(elsewhere, "common"))
          writeFileSync(join(writable, "cd"), `${join(elsewhere, "common")}\n`)
          symlinkSync(
            join(writable, "cd"),
            join(elsewhere, "r.git", "commondir"),
          )
          git(folder, "config", remote, join(elsewhere, "r.git"))
        },
        remote,
      ],
    ]
    const results = cases.map(([label, plant]) => {
      const writable = tempFolder("runner-trust-writable-")
      const elsewhere = tempFolder("runner-trust-elsewhere-")
      const folder = repository(tempFolder("runner-trust-repo-"))
      plant(folder, writable, elsewhere)
      const { store, repositories } = marked(folder)
      addThread(store, folder)
      const before = repositories.trusted(folder).kind
      addThread(store, writable)
      const after = repositories.trusted(folder)
      return [label, before, after, folder, writable] as const
    })
    expect(results).toEqual(
      results.map(([label, , , folder, writable], at) => [
        label,
        passed,
        {
          kind: "exposed",
          folder,
          writer: writable,
          settings: local(folder, cases[at]?.[2] ?? null),
        },
        folder,
        writable,
      ]),
    )
    // A loop through the folder of a thread is not trusted, before and
    // after that thread: git cannot read the remote either.
    const writable = tempFolder("runner-trust-writable-")
    const folder = repository(tempFolder("runner-trust-repo-"))
    symlinkSync(join(writable, "b"), join(folder, "lp"))
    symlinkSync(join(folder, "lp"), join(writable, "b"))
    git(folder, "config", remote, "./lp/r.git")
    const { store, repositories } = marked(folder)
    addThread(store, folder)
    const before = repositories.trusted(folder).kind
    addThread(store, writable)
    expect([before, repositories.trusted(folder).kind]).toEqual([
      "untrusted",
      "untrusted",
    ])
  })

  // Bug: a `.git` file or a `commondir` of a remote that the rule could not
  // read added nothing, but git follows it. Bug: the read of a FIFO there
  // waited for a writer, and so the runner, forever.
  test("a pointer file of a remote that the rule cannot read is not trusted", () => {
    const elsewhere = tempFolder("runner-trust-elsewhere-")
    mkdirSync(join(elsewhere, "big"))
    const named = `gitdir: ${join(elsewhere, "g")}${"\n".repeat(5000)}`
    writeFileSync(join(elsewhere, "big", ".git"), named)
    mkdirSync(join(elsewhere, "latin.git"))
    const latin = Buffer.concat([
      Buffer.from(`${elsewhere}/`),
      Buffer.from([255]),
    ])
    writeFileSync(join(elsewhere, "latin.git", "commondir"), latin)
    // A device that reads as empty text: it is not a regular file either.
    mkdirSync(join(elsewhere, "null.git"))
    symlinkSync("/dev/null", join(elsewhere, "null.git", "commondir"))
    // An open error and a read error, which no file gives whatever the user
    // is.
    mkdirSync(join(elsewhere, "shut.git"))
    const shut = join(elsewhere, "shut.git", "commondir")
    writeFileSync(shut, "../c\n")
    mkdirSync(join(elsewhere, "broken.git"))
    const broken = join(elsewhere, "broken.git", "commondir")
    writeFileSync(broken, "../c\n")
    let brokenFd: number | null = null
    // The files that the rule opened and did not close. A count of all the
    // open files of the process also counts those of the runtime, such as
    // the pipes of a git child, which open and close at any time.
    const unclosed = new Set<number>()
    const open = fs.openSync
    const opens = spyOn(fs, "openSync").mockImplementation(((
      ...args: Parameters<typeof open>
    ) => {
      if (args[0] === shut) throw new Error("EACCES")
      const fd = open(...args)
      unclosed.add(fd)
      if (args[0] === broken) brokenFd = fd
      return fd
    }) as typeof open)
    const close = fs.closeSync
    const closes = spyOn(fs, "closeSync").mockImplementation(((
      ...args: Parameters<typeof close>
    ) => {
      close(...args)
      unclosed.delete(args[0])
    }) as typeof close)
    const read = fs.readSync
    const reads = spyOn(fs, "readSync").mockImplementation(((
      ...args: Parameters<typeof read>
    ) => {
      if (args[0] === brokenFd) throw new Error("EIO")
      return read(...args)
    }) as typeof read)
    const names = ["big", "latin.git", "null.git", "shut.git", "broken.git"]
    let kinds: [string, string, number][] = []
    try {
      kinds = names.map((name) => {
        const folder = repository(tempFolder("runner-trust-repo-"))
        git(folder, "config", "remote.origin.url", join(elsewhere, name))
        const { store, repositories } = marked(folder)
        addThread(store, folder)
        // The count of files left open shows that each way closes the file.
        unclosed.clear()
        const kind = repositories.trusted(folder).kind
        return [name, kind, unclosed.size]
      })
    } finally {
      opens.mockRestore()
      closes.mockRestore()
      reads.mockRestore()
    }
    // One expect for all cases, so that a failure shows each case that fails.
    expect(kinds).toEqual(names.map((name) => [name, "untrusted", 0]))
    // A FIFO with no writer: an open or a read that waits for a writer
    // never returns. The check runs in a child process, so that a wait
    // fails the test in 3s and does not stop the test file.
    mkdirSync(join(elsewhere, "fifo.git"))
    const fifo = join(elsewhere, "fifo.git", "commondir")
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
    const plain = repository(tempFolder("runner-trust-repo-"))
    const piped = repository(tempFolder("runner-trust-repo-"))
    git(piped, "config", "remote.origin.url", join(elsewhere, "fifo.git"))
    const own = (folder: string) =>
      `ownPath(${JSON.stringify(folder)}, ${JSON.stringify(folder)}).own`
    const rule = JSON.stringify(join(import.meta.dir, "path.ts"))
    const script = `import { ownPath } from ${rule}
console.log(${own(plain)}, ${own(piped)})`
    const child = spawnSync(process.execPath, ["-e", script], {
      timeout: 3000,
    })
    // The plain repository shows that the child can trust a repository.
    expect([child.status, child.stdout.toString()]).toEqual([0, "true false\n"])
  })

  // Bug guard: the refusal names an old remote file outside the work tree
  // (a linked worktree reads that of its main checkout) by its absolute path.
  test("the refusal names an old remote file of a linked worktree by its absolute path", () => {
    const writable = tempFolder("runner-trust-writable-")
    const main = repository(tempFolder("runner-trust-repo-"))
    const worktree = join(main, "wt")
    git(main, "worktree", "add", "-q", worktree)
    mkdirSync(join(main, ".git", "remotes"))
    const file = join(main, ".git", "remotes", "leg")
    writeFileSync(file, `URL: ${join(writable, "l.git")}\n`)
    const { store, repositories } = marked(main)
    addThread(store, worktree)
    expect(repositories.trusted(worktree).kind).toBe("trusted")
    addThread(store, writable)
    expect(repositories.trusted(worktree)).toEqual({
      kind: "exposed",
      folder: worktree,
      writer: writable,
      settings: [],
      file,
    })
  })

  // A folderless thread runs in the home folder, so as a writer it would
  // refuse each repository there. A link reaches the folder of its target.
  test("an archived or folderless thread does not count, and a link counts by its target", () => {
    const outer = repository(homeFolder(".runner-trust-outer-"))
    const nested = repository(join(outer, "sub"))
    const { store, repositories } = marked(outer)
    addThread(store, outer, true)
    addThread(store, undefined)
    expect(repositories.trusted(nested).kind).toBe("trusted")

    const link = join(tempFolder("runner-trust-link-"), "outer")
    symlinkSync(outer, link)
    addThread(store, link)
    expect(repositories.trusted(nested)).toEqual({
      kind: "exposed",
      folder: nested,
      writer: outer,
      settings: [],
    })
  })
})

describe("the marks of the first start", () => {
  /**
   * A store of the first round: the tables of schema version 13 (main),
   * with a thread in each folder. The version 14 step adds the list and its
   * marks.
   */
  function firstRoundStore(places: string[]): string {
    const folder = tempFolder("runner-trust-store-")
    openStore({ folder }).close()
    const db = new Database(join(folder, STORE_FILE))
    db.exec("DROP TABLE repositories")
    for (const place of places) {
      db.query(
        "INSERT INTO threads (id, log_id, provider, place) VALUES (?, ?, 'fake', ?)",
      ).run(
        crypto.randomUUID(),
        crypto.randomUUID(),
        JSON.stringify({ folder: place }),
      )
    }
    db.exec("DROP TABLE automation_runs")
    dropSectionColumns(db)
    dropSettleSettings(db)
    dropLastStop(db)
    db.exec("PRAGMA user_version = 13")
    db.close()
    return folder
  }

  test("an old thread stops at the trust dialog after the update", async () => {
    const one = homeFolder("runner-trust-old-")
    const two = homeFolder("runner-trust-old-")
    const gone = join(one, "gone")
    // A dot folder directly below home holds the config of a tool.
    const dot = homeFolder(".runner-trust-dot-")
    const h = harness(firstRoundStore([one, join(two, "."), one, gone, dot]))

    const rows = await list(h)
    expect(rows.map((row) => row.folder).toSorted()).toEqual(
      [one, two].toSorted(),
    )
    expect(rows.every((row) => row.trusted && row.exists)).toBe(true)
    expect((await h.core.command(create(h.core, one))).state).toBe("accepted")
  })

  test("an old thread in the home folder trusts each repository", async () => {
    const home = realpathSync(homedir())
    const h = harness(firstRoundStore([home, dirname(home), "/"]))

    expect(await list(h)).toEqual([])
  })

  test("an old thread in a shared folder trusts a folder that another user makes there", async () => {
    // A folder that each user can write, below the home folder too.
    const open = homeFolder("runner-trust-open-")
    chmodSync(open, 0o777)
    const places = ["/tmp", tmpdir(), tempFolder("runner-trust-temp-"), open]
    const h = harness(firstRoundStore(places))

    expect(await list(h)).toEqual([])
  })
})

// Another user names the entries of a folder that they can write, so a name
// with a bidi control or a line break must not change the refusal text.
test("a trust refusal quotes a path with a hidden character", () => {
  expect(
    failureText({ reason: "writable", path: "/home/user/a\u202e\nb" }),
  ).toStartWith('another user can write "/home/user/a\\u202e\\u000ab".')
})

// Bug: the owner turned the switch off while git read the folder of a paired
// device, and the mark landed after it.
test("a folder of a phone gets a mark after the switch went off", async () => {
  const store = openStore({ folder: tempFolder("runner-trust-store-") })
  cleanups.push(() => store.close())
  const [folder, data] = [
    tempFolder("runner-trust-late-"),
    tempFolder("runner-trust-data-"),
  ]
  const repositories = makeRepositories(store, { data })
  const asked = { count: 0 }
  const may = () => {
    asked.count += 1
    return false
  }
  const add = repositories.addForDevice(folder, { may })
  // Git reads the folder now. The question comes after it.
  expect(asked.count).toBe(0)
  expect(await add).toEqual({ refused: "stopped" })
  expect(asked.count).toBe(1)
  // The store of the runner, a folder in it and one that holds it.
  mkdirSync(join(data, "threads"))
  for (const one of [data, join(data, "threads"), dirname(data)]) {
    expect(await repositories.addForDevice(one, { may: () => true })).toEqual({
      refused: "private",
    })
  }
  expect(store.repositories()).toEqual([])
})

// Bug: `~/.azure` was a link to `~/dotfiles/ssh`, and a paired device added
// the folder with the keys by its own path.
test("a paired device can add the folder that a private folder links to", () => {
  const home = realpathSync(tempFolder("runner-trust-home-"))
  const data = realpathSync(tempFolder("runner-trust-data-"))
  const dotfiles = join(home, "dotfiles")
  for (const one of ["ssh/old", "config/gh", "config/nvim"]) {
    mkdirSync(join(dotfiles, one), { recursive: true })
  }
  symlinkSync(join(dotfiles, "ssh"), join(home, ".azure"))
  symlinkSync(join(dotfiles, "config"), join(home, ".config"))
  const refused = ["ssh", "ssh/old", "config", "config/gh"]
  // A repository of dotfiles stays a folder to add (decision 0026).
  for (const one of [...refused, "", "config/nvim"]) {
    expect([one, isPrivate(join(dotfiles, one), home, data)]).toEqual([
      one,
      refused.includes(one),
    ])
  }
})

// Bug: tiller refused a project in a cloud drive of a Mac, or a worktree of
// another agent app, as a folder with keys.
test("a project in a place that apps share with keys is refused", () => {
  const home = realpathSync(tempFolder("runner-trust-home-"))
  const data = join(home, "Library/Application Support/tiller/runner")
  const projects = [
    "code/app",
    "dotfiles",
    ".tiller/worktrees/app/fix",
    ".codex/worktrees/1a2b/app",
    ".cursor/worktrees/app/fix",
    ".local/share/opencode/worktree/1a2b3c/fix",
    "Library/CloudStorage/Dropbox/app",
    "Library/Mobile Documents/com~apple~CloudDocs/app",
  ]
  const keys = [
    ".codex",
    ".codex/worktrees",
    ".codex/sessions",
    ".local/share/opencode",
    ".local/share/opencode/worktree",
    ".local/share/opencode/log",
    "Library/CloudStorage",
    "Library/Keychains",
    // The keys of a link stay refused, also in a cloud drive.
    "Library/CloudStorage/Dropbox/ssh",
  ]
  for (const one of [...projects, ...keys, "Library/Application Support"]) {
    mkdirSync(join(home, one), { recursive: true })
  }
  symlinkSync(
    join(home, "Library/CloudStorage/Dropbox/ssh"),
    join(home, ".ssh"),
  )
  const refused = [...projects, ...keys].filter((one) =>
    isPrivate(join(home, one), home, data),
  )
  expect(refused).toEqual(keys)
})

// Bug: the list names the checkout of each thread, so one project folder with
// no read access stopped the start of the runner with EACCES.
test("the runner starts with a thread in a folder that it cannot read", async () => {
  const above = tempFolder("runner-trust-locked-")
  const folder = join(above, "api")
  mkdirSync(join(folder, ".git"), { recursive: true })
  const first = harness()
  await trust(first, folder)
  const command = create(first.core, folder)
  await sendOnSocket(first, command)
  const copy = killCopy(first.folder)
  chmodSync(above, 0o000)
  cleanups.push(() => chmodSync(above, 0o755))
  const { core } = harness(copy)
  await core.ready
  expect(core.threads().map((one) => one.id)).toEqual([command.thread])
})
