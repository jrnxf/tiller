// "Branch from here" on the runner (edit and branch spec 5): the real core and
// store with a fake driver, and a real git for the shared worktree.
import {
  REFUSAL,
  type Command,
  type Entry,
  type ResultEvent,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, spyOn, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import {
  makeFakeDriver,
  stoppedResult,
  type FakeDriver,
  type FakeTurn,
} from "../drivers/fake"
import {
  ForkRefused,
  type ApprovalAsk,
  type DriverData,
  type ForkPoint,
} from "../queue/types"
import { markableTempdir } from "../repositories/markable-temp"
import { planBranch } from "../thread/branch"
import { startRunner, type Runner } from "./core"

import type { GithubClient, GithubSignInCheck } from "../github/client"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function tempFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(markableTempdir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const done: ResultEvent = {
  ...stoppedResult,
  status: "success",
  subtype: "success",
}

/** The card of a sub-agent that outlived its turn. */
const cardAsk: ApprovalAsk = {
  step: null,
  toolName: "Bash",
  toolUseId: "toolu_card",
  input: { command: "ls" },
  reason: null,
  question: "Codex sub-agent `tests` wants to run `ls`.",
  effect: "It lists the folder.",
  fields: [],
  body: null,
  calls: 1,
}

type Fork = { thread: string; point: ForkPoint | null; title: string }

/** A runner whose agent answers each message at once, in the session `s-<n>`. */
function setUp() {
  const folder = tempFolder("branch-store-")
  const root = tempFolder("branch-root-")
  const forks: Fork[] = []
  const it = {
    core: undefined as unknown as Runner,
    now: 1_000,
    forks,
    /** The data that the last driver of each thread started with. */
    data: new Map<string, DriverData | null>(),
    fork: async (): Promise<DriverData> => ({ sessionId: "s-fork" }),
    can: true,
    /** A push asks for the sign-in first. */
    signIn: async (): Promise<GithubSignInCheck> => "missing",
    /** The sessions that the runner asked the agent to remove. */
    dropped: [] as DriverData[],
    /** The driver of each thread. The text "hold" runs until its release. */
    drivers: new Map<string, FakeDriver>(),
    async start() {
      await it.core?.stop()
      it.core = startRunner({
        folder,
        worktreeRoot: root,
        now: () => it.now,
        github: { signIn: () => it.signIn() } as unknown as GithubClient,
        keepAwake: { setTurns() {}, stop() {} },
        makeDriver({ thread, sink, data }) {
          it.data.set(thread, data)
          const driver = makeFakeDriver({
            sink,
            script: ({ kind, text }): FakeTurn => ({
              steps: [
                ...(kind === "task"
                  ? [{ kind: "approval", request: cardAsk } as const]
                  : []),
                {
                  kind: "event",
                  event: {
                    type: "run.start",
                    model: "m",
                    tools: [],
                    sessionId: "s-1",
                    resumed: false,
                  },
                },
                {
                  kind: "event",
                  event: {
                    type: "cost",
                    queryCostUsd: 1,
                    totalCostUsd: 1,
                    estimate: true,
                    steps: [],
                  },
                },
                ...(text === "hold" ? [{ kind: "hold" } as const] : []),
              ],
              result: done,
            }),
            ...(it.can
              ? {
                  fork: (point, title) => {
                    forks.push({ thread, point, title })
                    return it.fork()
                  },
                  dropFork: async (made) => {
                    it.dropped.push(made)
                  },
                }
              : {}),
          })
          it.drivers.set(thread, driver)
          return driver
        },
      })
    },
    log: (thread: string) => it.core.log(thread) ?? [],
    summary: (thread: string) =>
      it.core.threads().find((one) => one.id === thread),
    /** The entry of the message `text`. */
    message(thread: string, text: string): Entry {
      const found = it
        .log(thread)
        .find(
          ({ event }) => event.type === "user.message" && event.text === text,
        )
      if (found === undefined) throw new Error(`No message ${text}.`)
      return found
    },
    async state(thread: string, state: string) {
      const deadline = Date.now() + 10_000
      while (it.summary(thread)?.state !== state) {
        if (Date.now() > deadline) throw new Error(`It is not ${state}.`)
        await Bun.sleep(2)
      }
    },
    async ended(thread: string, turns: number) {
      const deadline = Date.now() + 10_000
      const count = () =>
        it.log(thread).filter(({ event }) => event.type === "result").length
      while (count() < turns || it.summary(thread)?.state !== "idle") {
        if (Date.now() > deadline) throw new Error("The turn did not end.")
        await Bun.sleep(2)
      }
    },
    /** A thread with one turn for each text. */
    async thread(texts: string[], more: object = {}): Promise<string> {
      const thread = crypto.randomUUID()
      const [text, ...rest] = texts
      const receipt = await it.core.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.create",
        runner: it.core.id,
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: crypto.randomUUID(), text },
        ...more,
      } as Command)
      expect(receipt.state).toBe("accepted")
      await it.ended(thread, 1)
      for (const [n, one] of rest.entries()) {
        it.now += 1_000
        await it.send(thread, one)
        await it.ended(thread, n + 2)
      }
      return thread
    },
    send: (thread: string, text: string) =>
      it.core.command({
        id: crypto.randomUUID(),
        thread,
        type: "message.send",
        draft: { id: crypto.randomUUID(), text },
        how: "auto",
      }),
    update: (thread: string, change: object) =>
      it.core.command({
        id: crypto.randomUUID(),
        thread,
        type: "thread.update",
        ...change,
      } as Command),
    branch: (source: string, text: string): Command & { thread: string } => ({
      id: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      type: "thread.branch",
      source,
      entry: it.message(source, text).seq,
    }),
  }
  cleanups.push(() => it.core.stop())
  return it
}

test("a branch changes its first thread, or shows the old work as its own news and spend", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "two", "three"])
  const before = it.log(first)
  it.now = 9_000
  const command = it.branch(first, "three")
  const at = it.message(first, "three")
  expect((await it.core.command(command)).state).toBe("accepted")

  expect(it.log(first)).toEqual(before)
  const [start, ...rest] = it.log(command.thread)
  expect(start?.at).toBe(9_000)
  expect(start?.event).toMatchObject({
    type: "thread.start",
    branchOf: { thread: first, entry: at.seq, copied: at.seq - 1 },
  })
  expect(rest).toEqual(before.slice(1, at.seq - 1))
  expect(it.forks).toEqual([
    {
      thread: first,
      point: { session: "s-1", turn: at.turn ?? "" },
      title: "one (branch)",
    },
  ])
  const row = it.summary(command.thread)
  expect(row).toMatchObject({
    title: "one (branch)",
    state: "idle",
    lastAt: 9_000,
    newsSeq: 0,
    seenSeq: at.seq - 1,
    // A page that holds only a tail of the log knows the first thread too.
    branchOf: { thread: first, entry: at.seq, copied: at.seq - 1 },
  })
  expect(it.summary(first)?.spent).toEqual({ usd: 3, steps: 0 })
  expect(row?.spent).toEqual({ usd: null, steps: 0 })

  // The runner restarts before the first message of the branch.
  await it.start()
  expect(it.summary(command.thread)).toEqual(row)
  expect(it.data.get(command.thread)).toEqual({ sessionId: "s-fork" })
  await it.send(command.thread, "four")
  await it.ended(command.thread, 3)
  expect(it.summary(command.thread)?.spent).toEqual({ usd: 1, steps: 0 })
  expect(it.core.log(first)).toEqual(before)
})

test("a second press, or a retry after a restart, makes a second branch", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "two"])
  const gate = Promise.withResolvers<DriverData>()
  it.fork = () => gate.promise
  const command = it.branch(first, "two")
  const presses = [it.core.command(command), it.core.command(command)]
  gate.resolve({ sessionId: "s-fork" })
  const [one, two] = await Promise.all(presses)
  if (one?.state !== "accepted") throw new Error("The branch is refused.")
  expect(two).toEqual(one)
  await it.start()
  expect(await it.core.command(command)).toEqual(one)
  expect(it.forks).toHaveLength(1)
  expect(it.core.threads()).toHaveLength(2)
})

test("a restart during a branch leaves a copied session with no thread", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "two"])
  const gate = Promise.withResolvers<DriverData>()
  it.fork = () => gate.promise
  const press = it.core.command(it.branch(first, "two")).catch(() => null)
  while (it.forks.length === 0) await Bun.sleep(1)
  const stop = it.core.stop()
  setTimeout(() => gate.resolve({ sessionId: "s-late" }), 50)
  await stop
  expect(it.dropped).toEqual([{ sessionId: "s-late" }])
  await press
  await it.start()
  expect(it.core.threads()).toHaveLength(1)
})

test("a branch that the agent cannot make leaves a half thread", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "two"])
  const command = it.branch(first, "two")
  const errors = spyOn(console, "error").mockImplementation(() => {})
  cleanups.push(() => errors.mockRestore())
  it.fork = () => Promise.reject(new ForkRefused("The session is gone."))
  expect(await it.core.command(command)).toMatchObject({
    state: "refused",
    reason: {
      code: REFUSAL.branchUnavailable,
      message: "The session is gone.",
    },
  })
  it.fork = () => Promise.reject(new Error("ENOSPC /home/user/x"))
  const failed = await it.core.command({ ...command, id: crypto.randomUUID() })
  expect(failed).toMatchObject({ reason: { code: REFUSAL.branchFailed } })
  expect(JSON.stringify(failed)).not.toContain("/home/user")
  expect(it.core.threads()).toHaveLength(1)
  // The same new id works when the agent can.
  it.fork = async () => ({ sessionId: "s-fork" })
  expect(await it.core.command(command)).toMatchObject({ state: "accepted" })
})

test("a message from before the branches starts a branch at a guessed point", async () => {
  const it = setUp()
  it.can = false
  await it.start()
  const first = await it.thread(["one", "two"])
  it.can = true
  await it.start()
  expect(await it.core.command(it.branch(first, "two"))).toMatchObject({
    reason: { code: REFUSAL.branchUnavailable },
  })
  expect(it.forks).toEqual([])
})

test("a branch of a copied message asks the copy, which has other message ids", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "two", "three"])
  const second = it.branch(first, "three")
  await it.core.command(second)
  await it.send(second.thread, "four")
  await it.ended(second.thread, 3)
  it.forks.length = 0
  const third = it.branch(second.thread, "two")
  await it.core.command(third)
  // From the third thread, the copied message is still one of the first.
  await it.core.command(it.branch(third.thread, "one"))
  await it.core.command(it.branch(second.thread, "four"))
  expect(it.forks.map(({ thread, point }) => [thread, point?.turn])).toEqual([
    [first, it.message(first, "two").turn],
    [first, undefined],
    [second.thread, it.message(second.thread, "four").turn],
  ])
  expect(it.log(third.thread)[0]?.event.branchOf).toMatchObject({
    thread: second.thread,
  })
})

test("a branch goes back to the wider mode or the old name of the copied part", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one"], {
    permissionMode: "bypassPermissions",
  })
  await it.update(first, { title: "Old name" })
  await it.send(first, "two")
  await it.ended(first, 2)
  await it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "option.set",
    option: "permissionMode",
    value: "default",
  })
  await it.update(first, { title: "New name" })
  const command = it.branch(first, "two")
  await it.core.command(command)
  for (const restart of [false, true]) {
    if (restart) await it.start()
    const options = it.core.state(command.thread)?.options ?? []
    expect(options.find(({ id }) => id === "permissionMode")?.value).toBe(
      "default",
    )
    expect(it.summary(command.thread)?.title).toBe("New name (branch)")
  }
})

// "Send now" stops the turn that runs. Its last entries stand after the message.
test("a branch before a message sent now cuts the end of the turn before it", () => {
  const entry = (seq: number, turn: string, event: object) =>
    ({ seq, at: seq, turn, event }) as Entry
  const log = [
    entry(1, "", { type: "thread.start" }),
    entry(2, "a", { type: "user.message", text: "one", branchable: true }),
    entry(3, "a", { type: "run.start", sessionId: "s-1" }),
    entry(4, "b", { type: "user.message", text: "two", branchable: true }),
    entry(5, "a", { type: "text", text: "Half" }),
    entry(6, "b", { type: "run.start", sessionId: "s-1" }),
    entry(7, "a", { type: "result", status: "canceled" }),
    entry(8, "b", { type: "text", text: "Later" }),
  ]
  const plan = planBranch(log, 4)
  if ("refusal" in plan) throw new Error(plan.refusal.message)
  expect(plan.copy.map(({ seq, at }) => [seq, at])).toEqual([
    [2, 2],
    [3, 3],
    [4, 5],
    [5, 7],
  ])
  expect(plan.point).toEqual({ session: "s-1", turn: "b" })
  expect(planBranch(log.slice(0, 6), 4)).toMatchObject({
    refusal: { code: REFUSAL.turnRunning },
  })
})

// A card of a sub-agent opens a turn with no message. In the copy it is work of
// the first thread: no card waits there, and no fact of the branch names it.
test("a branch after the card of a sub-agent waits for that card, or takes its facts", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one"])
  const openCard = async () => {
    const turn = await it.drivers.get(first)?.task("approval")
    await it.state(first, "waiting")
    const card = it
      .log(first)
      .findLast(({ event }) => event.type === "approval")
    return { turn, id: String(card?.event.id) }
  }
  const answered = await openCard()
  await it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "approval.answer",
    approval: answered.id,
    answer: "deny",
  })
  await it.ended(first, 2)
  // The next message cuts the turn of a card that is open.
  const open = await openCard()
  await it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "two" },
    how: "interrupt",
  })
  await it.ended(first, 4)

  const command = it.branch(first, "two")
  expect((await it.core.command(command)).state).toBe("accepted")
  const branch = command.thread
  expect(it.forks.at(-1)?.point).toEqual({
    session: "s-1",
    turn: it.message(first, "two").turn ?? "",
  })
  const turns = new Set(it.log(branch).map(({ turn }) => turn))
  expect([turns.has(answered.turn ?? ""), turns.has(open.turn ?? "")]).toEqual([
    true,
    true,
  ])
  const row = it.summary(branch)
  expect(row).toMatchObject({ state: "idle", needsYou: false, newsSeq: 0 })
  expect(row?.lastResult ?? null).toBeNull()
  expect(row?.lastCardAnswer ?? null).toBeNull()
  expect(row?.latestEvent ?? null).toBeNull()
  expect(row?.subagents ?? []).toEqual([])
  expect(row?.tasks ?? []).toEqual([])

  await it.start()
  expect(it.summary(branch)).toEqual(row)
  await it.send(branch, "three")
  await it.ended(branch, 4)
  const last = it.log(branch).at(-1)
  expect(it.summary(branch)).toMatchObject({
    state: "idle",
    lastResult: { turn: last?.turn, status: "success" },
    lastCardAnswer: null,
    newsSeq: last?.seq,
  })
})

/** Runs git in `folder`, with no config of the owner. */
function sh(folder: string, ...args: string[]): string {
  const run = spawnSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  })
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`)
  return run.stdout.trim()
}

/** A thread in a worktree with an uncommitted file, and a branch of it. */
async function shared(setup?: string) {
  const it = setUp()
  await it.start()
  const main = join(tempFolder("branch-repo-"), "app")
  mkdirSync(main)
  sh(main, "init", "--quiet", "--initial-branch=main")
  writeFileSync(join(main, "README.md"), "app\n")
  sh(main, "add", "README.md")
  sh(main, "commit", "--quiet", "-m", "Add README.md")
  if (setup !== undefined) {
    mkdirSync(join(main, ".tiller"))
    writeFileSync(
      join(main, ".tiller", "worktree.jsonc"),
      JSON.stringify({
        version: 1,
        setup: [{ name: "install", run: ["sh", "-c", setup] }],
      }),
    )
  }
  const row = await it.core.repositories.add(main, true)
  if (row.setup) it.core.repositories.approveSetup(row.id, row.setup.hash)
  const first = await it.thread(["one", "two"], {
    place: { folder: main },
    worktree: { base: "main" },
  })
  const folder = it.summary(first)?.place.folder ?? ""
  writeFileSync(join(folder, "draft.txt"), "draft\n")
  const command = it.branch(first, "two")
  expect((await it.core.command(command)).state).toBe("accepted")
  const refs = () => sh(main, "for-each-ref", "refs/tiller/snapshots")
  return { it, main, first, second: command.thread, folder, refs }
}

for (const order of ["first", "branch"] as const) {
  test(`an archive of the ${order} thread takes the worktree of the other one`, async () => {
    const { it, first, second, folder, refs } = await shared()
    const [a, b] = order === "first" ? [first, second] : [second, first]
    await it.update(a, { archived: true })
    expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("draft\n")
    // The other thread still works there.
    await it.send(b, "more")
    await it.ended(b, b === first ? 3 : 2)
    await it.update(b, { archived: true })
    expect(existsSync(folder)).toBe(false)

    // Each of them brings the folder back for both, after a restart too.
    await it.start()
    expect((await it.update(a, { archived: false })).state).toBe("accepted")
    expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("draft\n")
    expect(refs()).toBe("")
    expect((await it.update(b, { archived: false })).state).toBe("accepted")
    await it.send(b, "again")
    await it.ended(b, b === first ? 4 : 3)
    expect(it.log(b).at(-1)?.event).toMatchObject({ status: "success" })
  })
}

test("a delete of the first thread takes the worktree of its branch", async () => {
  const { it, main, first, second, folder } = await shared()
  const remove = (thread: string) =>
    it.core.command({ id: crypto.randomUUID(), thread, type: "thread.delete" })
  await remove(first)
  expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("draft\n")
  expect(sh(main, "worktree", "list", "--porcelain")).toContain(
    `locked tiller thread ${second}`,
  )
  await remove(second)
  expect(existsSync(folder)).toBe(false)
})

test("a delete of the first thread during its setup leaves the branch a half-made folder", async () => {
  // The first run stands still, and the next one ends.
  const { it, first, second, folder } = await shared(
    "if [ ! -e began ]; then touch began; exec sleep 60; fi; touch ready",
  )
  const until = async (ok: () => boolean) => {
    const deadline = Date.now() + 10_000
    while (!ok()) {
      if (Date.now() > deadline) throw new Error("It did not come.")
      await Bun.sleep(5)
    }
  }
  await until(() => existsSync(join(folder, "began")))
  await it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "thread.delete",
  })
  await until(() => it.summary(second)?.worktree?.setup === "done")
  expect(existsSync(join(folder, "ready"))).toBe(true)
})

test("an archive takes the worktree under a turn of an archived branch", async () => {
  const { it, first, second, folder } = await shared()
  await it.update(second, { archived: true })
  // The owner asks for a retry, and an agent sends a message.
  const agent = {
    id: crypto.randomUUID(),
    thread: second,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "hold" },
    how: "auto",
    from: { thread: first },
  } as Command
  for (const command of [
    agent,
    { id: crypto.randomUUID(), thread: second, type: "turn.retry" } as Command,
  ]) {
    expect(await it.core.command(command)).toMatchObject({
      state: "refused",
      reason: {
        code: REFUSAL.worktreeGone,
        message: expect.stringContaining("Unarchive the thread"),
      },
    })
  }
  expect(it.summary(second)?.state).toBe("idle")
  // A message that waited since before the archive starts its turn there.
  await it.update(second, { archived: false })
  it.core.changeSettings({ paused: true })
  await it.send(second, "hold")
  await it.update(second, { archived: true })
  it.core.changeSettings({ paused: false })
  await it.drivers.get(second)?.held()
  expect(await it.update(first, { archived: true })).toMatchObject({
    reason: { code: REFUSAL.turnRunning },
  })
  expect(readFileSync(join(folder, "draft.txt"), "utf8")).toBe("draft\n")
  it.drivers.get(second)?.release()
  await it.ended(second, 2)
  await it.update(first, { archived: true })
  expect(existsSync(folder)).toBe(false)
})

test("an archive takes the worktree under a turn of a child in the same folder", async () => {
  const { it, first, second, folder } = await shared()
  const child = crypto.randomUUID()
  await it.core.command({
    id: crypto.randomUUID(),
    thread: child,
    type: "thread.create",
    runner: it.core.id,
    place: it.summary(first)?.place ?? {},
    provider: "fake",
    model: "m",
    permissionMode: "default",
    parent: first,
    message: { id: crypto.randomUUID(), text: "hold" },
  } as Command)
  await it.drivers.get(child)?.held()
  await it.update(second, { archived: true })
  expect(await it.update(first, { archived: true })).toMatchObject({
    state: "refused",
    reason: { code: REFUSAL.turnRunning },
  })
  expect(existsSync(folder)).toBe(true)
  it.drivers.get(child)?.release()
  await it.ended(child, 1)
  // A wait for the owner has no end, so the refusal must not say "wait".
  await it.drivers.get(child)?.task("approval")
  await it.state(child, "waiting")
  expect(await it.update(first, { archived: true })).toMatchObject({
    reason: { message: expect.stringContaining("Answer it or stop it") },
  })
  await it.core.command({
    id: crypto.randomUUID(),
    thread: child,
    type: "approval.answer",
    approval: String(
      it.log(child).findLast(({ event }) => event.type === "approval")?.event
        .id,
    ),
    answer: "deny",
  })
  await it.ended(child, 2)
  // The archive ends the tasks of the agent right after it found no turn in
  // the folder, and before git removes the folder.
  const checked = Promise.withResolvers<void>()
  const driver = it.drivers.get(first)
  if (driver === undefined) throw new Error("The thread has no agent.")
  spyOn(driver, "endTasks").mockImplementation(async () => checked.resolve())
  const archive = it.update(first, { archived: true })
  await checked.promise
  // A turn that starts from here on waits, then does not run.
  await it.send(child, "hold")
  expect((await archive).state).toBe("accepted")
  expect(existsSync(folder)).toBe(false)
  while (it.log(child).at(-1)?.event.type !== "result") await Bun.sleep(2)
  expect(it.log(child).at(-1)?.event).toMatchObject({
    status: "error",
    errors: [expect.stringContaining(folder)],
  })
  // Git says only that the folder is in no work tree.
  expect(
    await it.core.command({
      id: crypto.randomUUID(),
      thread: child,
      type: "git.commit",
      paths: ["draft.txt"],
      message: "Add the draft",
      head: "0".repeat(40),
    }),
  ).toMatchObject({ reason: { code: REFUSAL.worktreeGone } })
})

test("an archive takes the worktree under a push of the same thread", async () => {
  const { it, first, second, folder } = await shared()
  await it.update(second, { archived: true })
  let answer = (_: GithubSignInCheck) => {}
  it.signIn = () => new Promise((resolve) => (answer = resolve))
  const push = it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "git.push",
    head: "0".repeat(40),
  })
  expect(await it.update(first, { archived: true })).toMatchObject({
    reason: { code: REFUSAL.turnRunning },
  })
  expect(existsSync(folder)).toBe(true)
  answer("missing")
  expect((await push).state).toBe("refused")
  await it.update(first, { archived: true })
  expect(existsSync(folder)).toBe(false)
})

test("a refused branch leaves a session of the agent with no thread", async () => {
  const { it, first, folder } = await shared()
  it.forks.length = 0
  // The copy exists, then the first thread goes, or the store fails.
  for (const late of ["delete", "store"] as const) {
    const source = late === "delete" ? await it.thread(["a", "b"]) : first
    const command = it.branch(source, late === "delete" ? "b" : "two")
    const errors = spyOn(console, "error").mockImplementation(() => {})
    it.fork = async () => {
      if (late === "delete") {
        await it.core.command({
          id: crypto.randomUUID(),
          thread: source,
          type: "thread.delete",
        })
      }
      // The store cannot write a bigint.
      if (late === "store") return { sessionId: "s-store", bad: 1n }
      return { sessionId: `s-${late}` }
    }
    expect((await it.core.command(command)).state).toBe("refused")
    errors.mockRestore()
  }
  expect(it.dropped).toEqual([
    { sessionId: "s-delete" },
    { sessionId: "s-store", bad: 1n },
  ])
  // With no folder, no copy is made.
  it.forks.length = 0
  rmSync(folder, { recursive: true })
  expect(await it.core.command(it.branch(first, "two"))).toMatchObject({
    reason: { code: REFUSAL.worktreeGone },
  })
  expect(it.forks).toEqual([])
})

test("a retry in a new branch takes the wider mode of one copied message", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one"])
  await it.core.command({
    id: crypto.randomUUID(),
    thread: first,
    type: "message.send",
    draft: { id: crypto.randomUUID(), text: "two" },
    how: "auto",
    options: { permissionMode: "bypassPermissions" },
  } as Command)
  await it.ended(first, 2)
  await it.send(first, "three")
  await it.ended(first, 3)
  const command = it.branch(first, "three")
  await it.core.command(command)
  await it.core.command({
    id: crypto.randomUUID(),
    thread: command.thread,
    type: "turn.retry",
  })
  await it.ended(command.thread, 3)
  const again = it
    .log(command.thread)
    .findLast(({ event }) => event.type === "user.message")
  expect(again?.event).toMatchObject({ text: "two" })
  expect(again?.event).not.toHaveProperty("options")
})

test("a branch before /compact holds the summary and not the messages of its log", async () => {
  const it = setUp()
  await it.start()
  const first = await it.thread(["one", "/compact keep the names", "two"])
  expect(
    await it.core.command(it.branch(first, "/compact keep the names")),
  ).toMatchObject({ reason: { code: REFUSAL.branchUnavailable } })
  expect((await it.core.command(it.branch(first, "two"))).state).toBe(
    "accepted",
  )
})
