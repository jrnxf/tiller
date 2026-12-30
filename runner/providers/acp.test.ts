import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeFakeAcp } from "../drivers/acp/fake-agent"
import { RECEIPT_KEY_FILE } from "../store/receipt-key"
import { openStore, type Store } from "../store/store"
import {
  checkAcpAgent,
  makeAcpAgents,
  type AcpCheck,
  type CheckAcpAgent,
} from "./acp"

import type { RunnerCommand } from "@jrnxf/tiller/chat/protocol"

const folders: string[] = []
const open: Store[] = []

afterEach(() => {
  for (const made of open.splice(0)) made.close()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

function folder() {
  const path = mkdtempSync(join(tmpdir(), "acp-agents-"))
  folders.push(path)
  return path
}

function store(at: string) {
  const made = openStore({ folder: at })
  open.push(made)
  return made
}

const quiet = () => undefined

/** A log that counts the ends of checks: the registry logs one line each. */
function checkLog() {
  let ended = 0
  const waiting: { count: number; resolve: () => void }[] = []
  return {
    log() {
      ended += 1
      for (const one of waiting) if (ended >= one.count) one.resolve()
    },
    ended(count: number) {
      return ended >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiting.push({ count, resolve }))
    },
  }
}

// A command is a name, or a program with its args before `--acp`.
function add(
  name: string,
  command: string | string[],
  env: Record<string, string> = {},
): RunnerCommand {
  const [program = "", ...args] =
    typeof command === "string" ? [command] : command
  return {
    id: crypto.randomUUID(),
    type: "acp_agent.add",
    name,
    command: program,
    args: [...args, "--acp"],
    env,
  }
}

test("an added agent with a wrong command shows as ready", async () => {
  const key = "sk-test-0123456789abcdef"
  // A fake in the temp folder runs through a trusted /bin/sh.
  const good = [
    "/bin/sh",
    makeFakeAcp(folder(), [
      {
        method: "initialize",
        result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
      },
    ]),
  ]
  const crashes = [
    "/bin/sh",
    makeFakeAcp(folder(), [
      { method: "initialize", stderr: `bad key ${key}`, exit: true },
    ]),
  ]
  const checks = checkLog()
  const agents = makeAcpAgents({
    rows: store(folder()).acpAgents,
    log: checks.log,
  })

  for (const command of [
    add("Good", good),
    add("Missing", "no-such-agent-for-the-runner", { API_KEY: key }),
    add("Crashes", crashes, { API_KEY: key }),
  ]) {
    expect(agents.command(command)).toMatchObject({ state: "accepted" })
  }
  await checks.ended(3)

  const listed = agents.providers()
  expect(listed.map(({ label, ready }) => ({ label, ready }))).toEqual([
    { label: "Good", ready: true },
    { label: "Missing", ready: false },
    { label: "Crashes", ready: false },
  ])
  expect(listed[1]?.reason).toContain("`no-such-agent-for-the-runner`")
  expect(listed[2]?.reason).toContain("bad key")
  // The key of an agent never leaves the runner: only its name does.
  expect(JSON.stringify(listed)).not.toContain(key)
  expect(listed[2]?.agent?.env).toEqual(["API_KEY"])
})

// The bug: an added agent that prints with no end stops the event loop of the
// runner, and no thread moves while its Settings row is open.
test("the check of an agent ends at 1 MB of output, and a long answer is under it", async () => {
  const check = (line: string) =>
    checkAcpAgent({ name: "Loud", command: "/bin/sh", args: ["-c", line] })
  const flood = "head -c 2000000 /dev/zero | tr '\\0' x | fold -w 60; sleep 30"
  for (const line of [flood, `{ ${flood}; } >&2`]) {
    const { ready, ...rest } = await check(line)
    expect(ready).toBe(false)
    expect(rest).toMatchObject({ reason: expect.stringContaining("1 MB") })
  }

  const long = makeFakeAcp(folder(), [
    {
      method: "initialize",
      result: { protocolVersion: 1, _meta: { icon: "x".repeat(500_000) } },
    },
  ])
  expect(await check(`exec '${long}'`)).toEqual({ ready: true })
})

test("an agent added twice by a retry shows two times", async () => {
  const at = folder()
  let release = () => undefined as void
  const checking = new Promise<void>((resolve) => {
    release = resolve
  })
  const check = async (): Promise<AcpCheck> => {
    await checking
    return { ready: true }
  }
  const secret = "sk-retry-secret-0123456789"
  const command = add("Gemini", "gemini", { API_KEY: secret })

  // The retry comes while the check of the first send runs.
  const first = makeAcpAgents({ rows: store(at).acpAgents, check, log: quiet })
  const sent = first.command(command)
  const retried = first.command(command)
  release()
  expect(retried).toEqual(sent)
  expect(first.providers()).toHaveLength(1)

  // A retry after a restart gets the same receipt, and adds nothing.
  for (const made of open.splice(0)) made.close()
  const rows = store(at).acpAgents
  const second = makeAcpAgents({ rows, check, log: quiet })
  expect(second.command(command)).toEqual(sent)
  expect(second.providers()).toHaveLength(1)

  // A retry after a remove does not bring the agent back.
  const remove: RunnerCommand = {
    id: crypto.randomUUID(),
    type: "acp_agent.remove",
    agent: command.id,
  }
  expect(second.command(remove)).toMatchObject({ state: "accepted" })
  expect(second.command(command)).toEqual(sent)
  expect(second.providers()).toEqual([])
  // The remove left no copy of the environment in the store.
  expect(JSON.stringify(rows.receipt(command.id))).not.toContain(secret)
})

// Runner issue 57: a lost key file gives a new key at the next start, so a
// retry with the same body got a new digest, and the text said that the
// body changed.
test("a retry after a new receipt key names the new key, not a changed body", () => {
  const at = folder()
  const check: CheckAcpAgent = () => Promise.resolve({ ready: true })
  const command = add("Gemini", "gemini")
  const first = makeAcpAgents({ rows: store(at).acpAgents, check, log: quiet })
  first.command(command)
  // Under the same key, a changed body is a changed body.
  expect(first.command({ ...command, name: "Other" })).toMatchObject({
    state: "refused",
    reason: { message: "This command id was sent before with another body." },
  })

  for (const made of open.splice(0)) made.close()
  rmSync(join(at, RECEIPT_KEY_FILE))
  const second = makeAcpAgents({ rows: store(at).acpAgents, check, log: quiet })

  expect(second.command(command)).toMatchObject({
    state: "refused",
    reason: {
      code: "id_reused",
      message: expect.stringContaining("a new receipt key"),
    },
  })
  expect(second.providers()).toHaveLength(1)
})

test("the provider list answers at once while the check of an agent hangs", () => {
  // `npx` on its first run can take longer than the 10s of the bridge.
  const hangs = () => new Promise<AcpCheck>(() => undefined)
  const at = folder()
  const first = makeAcpAgents({
    rows: store(at).acpAgents,
    check: hangs,
    log: quiet,
  })
  expect(first.command(add("Slow", "npx"))).toMatchObject({
    state: "accepted",
  })
  expect(first.providers()).toMatchObject([
    { label: "Slow", ready: false, checking: true },
  ])

  // The same at the start of the runner.
  for (const made of open.splice(0)) made.close()
  const second = makeAcpAgents({
    rows: store(at).acpAgents,
    check: hangs,
    log: quiet,
  })
  second.checkAll()
  expect(second.providers()).toMatchObject([
    { label: "Slow", ready: false, checking: true },
  ])
})

test("a removed agent leaves no copy of its environment in the store folder", () => {
  const at = folder()
  // About 13KB, so the value goes to overflow pages. A delete in the default
  // `secure_delete` mode of Bun (FAST) clears a value in the page of its row,
  // and leaves overflow pages that go to the free list as they were.
  const prefix = "sk-removed-secret-"
  const secret = (prefix + "x".repeat(200)).repeat(60)
  const agents = makeAcpAgents({
    rows: store(at).acpAgents,
    check: () => Promise.resolve({ ready: true }),
    log: quiet,
  })
  // Rows on both sides keep the page, so the delete must clear the row in
  // a page that stays.
  const added = add("Gemini", "gemini", { API_KEY: secret })
  for (const command of [add("Before", "a"), added, add("After", "b")]) {
    agents.command(command)
  }
  const inFolder = () =>
    readdirSync(at).filter((name) =>
      readFileSync(join(at, name)).includes(prefix),
    )
  expect(inFolder()).not.toEqual([])

  agents.command({
    id: crypto.randomUUID(),
    type: "acp_agent.remove",
    agent: added.id,
  })
  // The store is still open, as it is while the runner runs.
  expect(inFolder()).toEqual([])
})

// The bug: the owner fixes a broken agent in a terminal, and its row in
// Settings keeps the old problem until the runner restarts.
test("an agent that the owner fixed is ready with no restart", async () => {
  let time = 1_000_000
  let result: AcpCheck = { ready: false, reason: "It exited." }
  let runs = 0
  const agents = makeAcpAgents({
    rows: store(folder()).acpAgents,
    log: quiet,
    now: () => time,
    check: () => {
      runs += 1
      return Promise.resolve(result)
    },
  })
  const settled = () => Bun.sleep(0)
  agents.command(add("Gemini CLI", "gemini"))
  await settled()
  expect(agents.forSettings()[0]?.status?.problem).toBe("It exited.")

  result = { ready: true, version: "1.4.0" }
  // Each read of an open page starts no check of its own.
  agents.forSettings()
  await settled()
  expect(runs).toBe(1)

  time += 5_000
  agents.forSettings()
  await settled()
  expect(agents.forSettings()[0]).toMatchObject({
    ready: true,
    status: { checked: true, version: "1.4.0" },
  })
  expect(agents.forSettings()[0]?.status?.problem).toBeUndefined()
  expect(runs).toBe(2)
})
