// The acceptance check of runner issue 07 with the real `launchctl`. It runs
// only on macOS with TILLER_LAUNCHD_TEST=1, so `bun preflight` on a Mac never
// loads a launch agent, and CI (Linux) skips it:
//
//   TILLER_LAUNCHD_TEST=1 bun test runner/launchd/launchd.real.test.ts
//
// It loads only a test label, `co.jrnxf.tiller.runner.test-<random>`,
// from a plist in a temporary folder (`bootstrap` takes any path), with the
// data, the log and the binary in that folder too, and the fake driver. It
// boots the label out at the end, and checks that `print` then gives 113.
// The rename case loads two more test labels of the same form, `-old` and
// `-new`, and boots both out at its end.
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildRunner } from "../../scripts/build-runner"
import { makeLaunchAgent, systemLaunchctl } from "./agent"
import { socketLink } from "./link"
import { LOG_FILE } from "./log"
import { BINARY_FILE, SOCKET_FILE } from "./paths"
import { THROTTLE_S } from "./plist"

const enabled =
  process.platform === "darwin" && process.env.TILLER_LAUNCHD_TEST === "1"

const label = `co.jrnxf.tiller.runner.test-${randomUUID().slice(0, 8)}`
const uid = process.getuid?.() ?? 0
const service = `gui/${uid}/${label}`
// A short folder: the path of a Unix socket has a limit of 104 bytes.
const root = enabled ? mkdtempSync(join(tmpdir(), "rl-")) : ""
const data = join(root, "data")
const logs = join(root, "logs")
const binary = join(data, "bin", BINARY_FILE)

const text = "the turn resumed after the restart"
const usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}
const result = (status: "success", reply: string | null) => ({
  type: "result",
  status,
  subtype: "success",
  stopReason: null,
  terminalReason: null,
  totalCostUsd: null,
  costIsEstimate: true,
  usage,
  text: reply,
  structuredOutput: null,
  errors: [],
})
const script = {
  // A turn that saves its session and stands still.
  start: {
    steps: [
      {
        kind: "event",
        event: {
          type: "run.start",
          model: "m",
          tools: [],
          sessionId: "sess-1",
          resumed: false,
        },
      },
      { kind: "saved", data: { sessionId: "sess-1" } },
      { kind: "hold" },
    ],
    result: result("success", null),
  },
  resume: { steps: [], result: result("success", text) },
}

function note(line: string) {
  console.log(`[launchd] ${line}`)
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex")
}

/** The pids of the installed binary. */
function pids(): number[] {
  try {
    return execFileSync("pgrep", ["-f", binary], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map(Number)
  } catch {
    return []
  }
}

async function until<T>(
  check: () => Promise<T | null> | T | null,
  what: string,
  limitMs: number,
): Promise<T> {
  const deadline = Date.now() + limitMs
  for (;;) {
    const value = await check()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await Bun.sleep(100)
  }
}

function runnerLog(): string {
  try {
    return readFileSync(join(logs, LOG_FILE), "utf8")
  } catch {
    return ""
  }
}

async function bootoutAndCheck() {
  await systemLaunchctl(["bootout", service])
  const status = await until(
    async () => {
      const printed = await systemLaunchctl(["print", service])
      return printed === 113 ? printed : null
    },
    `${label} is gone`,
    40_000,
  )
  note(`print ${service} after bootout: ${status}`)
  return status
}

describe.skipIf(!enabled)("the launch agent on this Mac", () => {
  afterAll(async () => {
    try {
      expect(await bootoutAndCheck()).toBe(113)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("install, crash, restart with a live turn, and update", async () => {
    expect(label.startsWith("co.jrnxf.tiller.runner.test-")).toBe(true)
    // A killed `bun test` runs no `afterAll`, and the agent stays loaded.
    note(`If this test is killed, run: launchctl bootout ${service}`)
    const cpu = process.arch === "arm64" ? "arm64" : "x64"
    const app = join(root, "app")
    mkdirSync(app)
    const bundled = join(app, BINARY_FILE)
    let at = Date.now()
    const first = await buildRunner({
      out: join(root, "build-1"),
      cpu,
      build: "test-1",
    })
    const second = await buildRunner({
      out: join(root, "build-2"),
      cpu,
      build: "test-2",
    })
    note(`two builds took ${Date.now() - at}ms`)
    copyFileSync(first, bundled)
    const scriptFile = join(root, "script.json")
    writeFileSync(scriptFile, JSON.stringify(script))

    let removed = false
    const link = socketLink(join(data, SOCKET_FILE))
    const agent = makeLaunchAgent({
      bundled,
      removed: {
        get: () => removed,
        set: (value) => {
          removed = value
        },
      },
      label,
      oldLabels: [],
      agentsFolder: join(root, "agents"),
      logFolder: logs,
      dataFolder: data,
      env: {
        TILLER_RUNNER_DATA: data,
        TILLER_RUNNER_LOGS: logs,
        TILLER_RUNNER_FAKE_SCRIPT: scriptFile,
      },
    })

    // The install loads the agent, and the runner answers.
    at = Date.now()
    expect(await agent.install()).toBe("up")
    note(`install answered in ${Date.now() - at}ms`)

    // A kill -9 brings a new runner within the throttle time.
    const [killed] = pids()
    if (killed === undefined) throw new Error("No runner process.")
    at = Date.now()
    process.kill(killed, "SIGKILL")
    await until(
      async () => {
        const now = pids()
        return now.length > 0 && !now.includes(killed) && (await link.info())
          ? true
          : null
      },
      "a new runner answers",
      (THROTTLE_S + 20) * 1_000,
    )
    const back = Date.now() - at
    note(`after kill -9, a new runner answered in ${back}ms`)
    expect(back).toBeLessThan((THROTTLE_S + 5) * 1_000)

    // A live turn of the fake driver.
    const unix = join(data, SOCKET_FILE)
    const thread = randomUUID()
    const headers = { "Protocol-Version": String(PROTOCOL_VERSION) }
    const created = await fetch(`http://runner/v1/threads/${thread}/commands`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        id: randomUUID(),
        thread,
        type: "thread.create",
        runner: "mac-1",
        place: {},
        provider: "fake",
        model: "m",
        permissionMode: "default",
        message: { id: randomUUID(), text: "a" },
      }),
      unix,
    } as RequestInit)
    expect(created.status).toBe(200)
    await until(
      async () => {
        const threads = await link.threads()
        return threads?.some((one) => one.state === "running") === true
          ? true
          : null
      },
      "the turn runs",
      10_000,
    )

    // kickstart -k stops the runner with SIGTERM, and the next one resumes.
    at = Date.now()
    expect(await systemLaunchctl(["kickstart", "-k", service])).toBe(0)
    const stopped = await until(
      () => runnerLog().match(/The runner stopped in (\d+)ms\./)?.[1] ?? null,
      "the runner logs its stop",
      40_000,
    )
    note(`the clean stop of a live turn took ${stopped}ms`)
    const events = await until(
      async () => {
        if (!(await link.info())) return null
        const response = await fetch(
          `http://runner/v1/threads/${thread}/events`,
          { unix, headers } as RequestInit,
        )
        const reader = response.body
          ?.pipeThrough(new TextDecoderStream())
          .getReader()
        if (reader === undefined) return null
        let read = ""
        const deadline = Date.now() + 10_000
        while (!read.includes(text) && Date.now() < deadline) {
          const chunk = await reader.read()
          if (chunk.done) break
          read += chunk.value
        }
        await reader.cancel().catch(() => undefined)
        return read.includes(text) ? read : null
      },
      "the resumed turn ends with its result",
      30_000,
    )
    note(
      `the next runner resumed the turn in ${Date.now() - at}ms: ${events.includes("runner_restart_resume") ? "runner_restart_resume" : "no restart result"}`,
    )

    // An update while no turn runs.
    copyFileSync(second, bundled)
    at = Date.now()
    expect(await agent.update()).toBe("up")
    note(`the update answered in ${Date.now() - at}ms`)
    expect(sha256(binary)).toBe(sha256(second))
    await until(
      () => (runnerLog().includes("The runner test-2 starts") ? true : null),
      "the new runner logs its build",
      5_000,
    )
    note("the new runner logs build test-2")
  }, 600_000)

  test("an install with the old label in the list boots the old agent out", async () => {
    const base = `${label}-`
    const oldLabel = `${base}old`
    const newLabel = `${base}new`
    expect(oldLabel.startsWith("co.jrnxf.tiller.runner.test-")).toBe(true)
    expect(newLabel.startsWith("co.jrnxf.tiller.runner.test-")).toBe(true)
    note(
      `If this test is killed, run: launchctl bootout gui/${uid}/${oldLabel}; launchctl bootout gui/${uid}/${newLabel}`,
    )
    const cpu = process.arch === "arm64" ? "arm64" : "x64"
    const app = join(root, "rename-app")
    mkdirSync(app)
    const bundled = join(app, BINARY_FILE)
    copyFileSync(
      await buildRunner({ out: join(root, "build-r"), cpu, build: "test-r" }),
      bundled,
    )
    const agents = join(root, "agents")
    const agentFor = (own: string, oldLabels: string[], folder: string) => {
      const ownData = join(root, folder, "data")
      const ownLogs = join(root, folder, "logs")
      return makeLaunchAgent({
        bundled,
        removed: { get: () => false, set: () => {} },
        label: own,
        oldLabels,
        agentsFolder: agents,
        logFolder: ownLogs,
        dataFolder: ownData,
        env: { TILLER_RUNNER_DATA: ownData, TILLER_RUNNER_LOGS: ownLogs },
      })
    }
    const print = (one: string) =>
      systemLaunchctl(["print", `gui/${uid}/${one}`])
    try {
      expect(await agentFor(oldLabel, [], "o").install()).toBe("up")
      expect(await print(oldLabel)).toBe(0)

      expect(await agentFor(newLabel, [oldLabel], "n").install()).toBe("up")
      const oldStatus = await print(oldLabel)
      note(`print ${oldLabel} after the install of ${newLabel}: ${oldStatus}`)
      expect(oldStatus).toBe(113)
      expect(await print(newLabel)).toBe(0)
      expect(existsSync(join(agents, `${oldLabel}.plist`))).toBe(false)
    } finally {
      for (const one of [oldLabel, newLabel]) {
        await systemLaunchctl(["bootout", `gui/${uid}/${one}`])
        note(`print ${one} after bootout: ${await print(one)}`)
      }
    }
  }, 600_000)
})
