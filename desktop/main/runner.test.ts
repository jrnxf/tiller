// The runner install of issue 15: the main process drives the launch agent
// only through the functions of `runner/launchd/`, and the bridge gives the
// window the reason of each state. runnerControl() uses no Electron and takes
// the launch agent, so a test gives a fake of it, or the real one with a
// fake `launchctl`. The fake runner of issue 02 plays the socket.

import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import {
  FilesLeftError,
  makeLaunchAgent,
  type LaunchAgent,
  type RemovedFlag,
} from "@jrnxf/tiller/runner/launchd"
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"
import { startFakeRunner, type FakeRunner } from "../test/fake-runner"
import { runnerBridge } from "./bridge"
import { runnerWatch } from "./runner-watch"

// runner.ts imports `electron` for its feature: the fake comes first.
installElectron()
const { removedFlag, runnerControl } = await import("./runner")

let runner: FakeRunner
const folders: string[] = []

beforeAll(async () => {
  runner = await startFakeRunner()
})

afterEach(async () => {
  await runner.up().catch(() => undefined)
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true })
  }
})

afterAll(async () => {
  await runner.stop()
})

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "desktop-runner-"))
  folders.push(made)
  return made
}

/** `GET /v1/info` through the bridge, as the window asks it. */
async function info(bridge: (request: Request) => Promise<Response>) {
  const request = Object.assign(
    new Request("app://app/runner/v1/info", {
      headers: { "Protocol-Version": String(PROTOCOL_VERSION) },
    }),
    { initiatorOrigin: "app://app" },
  )
  const answer = await bridge(request)
  const body = (await answer.json()) as { reason?: string }
  return { status: answer.status, reason: body.reason ?? null }
}

/**
 * A fake of the functions of `runner/launchd/`: it logs each call, and
 * moves the fake runner up and down as launchd would.
 */
function fakeAgent(removed: RemovedFlag) {
  const calls: string[] = []
  let holdStop = Promise.resolve()
  const agent: LaunchAgent = {
    async install() {
      calls.push("install")
      await runner.up()
      return "up"
    },
    async ensure() {
      calls.push("ensure")
      return "up"
    },
    async start() {
      calls.push("start")
      removed.set(false)
      await runner.up()
      return "up"
    },
    async stop() {
      calls.push("stop")
      await holdStop
      await runner.down()
    },
    async uninstall() {
      calls.push("uninstall")
      removed.set(true)
      await runner.down()
    },
    watch() {
      calls.push("watch")
      return () => undefined
    },
    async update() {
      calls.push("update")
      return "current"
    },
  }
  return {
    agent,
    calls,
    hold(until: Promise<void>) {
      holdStop = until
    },
  }
}

function control(agent: LaunchAgent, removed: RemovedFlag) {
  const watch = runnerWatch()
  const updates: string[] = []
  const shell = runnerControl({
    agent,
    removed,
    watch,
    onUpdate: (state) => updates.push(state.state),
  })
  return { shell, bridge: runnerBridge(runner.path, { watch }), updates }
}

// Before issue 15, "Start the runner" only wrote a log line. After a stop,
// launchd keeps the agent disabled, and a bare `kickstart` exits 113, so the
// shell must call `start()` of runner issue 07 (`enable`, then `ensure()`).
test("Start the runner fails after a stop", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  const { shell, bridge } = control(fake.agent, removed)
  await shell.boot()
  expect(await info(bridge)).toMatchObject({ status: 200 })

  const stopping = Promise.withResolvers<void>()
  fake.hold(stopping.promise)
  const stopped = shell.stop()
  await runner.down()
  expect(await info(bridge)).toEqual({ status: 503, reason: "stopping" })
  stopping.resolve()
  await stopped
  expect(await info(bridge)).toEqual({ status: 503, reason: "not-running" })

  await shell.start()
  expect(await info(bridge)).toMatchObject({ status: 200 })
  expect(fake.calls).toEqual(["ensure", "watch", "update", "stop", "start"])
})

// A shell that installs at each start, or that reads a new package as a new
// runner, restarts the runner at each start of the app and cuts the turns.
test("an update of the app with the same runner restarts the runner", async () => {
  const root = await folder()
  const bin = join(root, "data", "bin")
  await mkdir(bin, { recursive: true })
  const bundled = join(root, "tiller-runner")
  await writeFile(bundled, "the same runner")
  await writeFile(join(bin, "tiller-runner"), "the same runner")
  const removed = removedFlag(root)
  const options = {
    bundled,
    removed,
    uid: 501,
    agentsFolder: join(root, "LaunchAgents"),
    logFolder: join(root, "logs"),
    dataFolder: join(root, "data"),
    bundleId: "com.example.app",
  }
  const launchctl: string[] = []
  let loaded = false
  const agent = makeLaunchAgent({
    ...options,
    // `print` gives 113 until a `bootstrap` loads the service.
    launchctl: async (args) => {
      launchctl.push(args.join(" "))
      if (args[0] === "bootstrap") loaded = true
      if (args[0] === "bootout") loaded = false
      return args[0] === "print" && !loaded ? 113 : 0
    },
    link: {
      info: async () => true,
      threads: async () => [],
      follow: async () => ({ ended: new Promise(() => {}), close() {} }),
    },
  })
  // The first package installed it: the binary and the plist are in place.
  await agent.install()
  launchctl.length = 0

  const { shell, updates } = control(agent, removed)
  await shell.boot()
  expect(launchctl).toEqual([])
  expect(updates).toEqual(["none"])
  expect(shell.update()).toEqual({ state: "none" })
})

// The owner's remove must hold across a restart of the app: an `ensure()` at
// the next start would copy the binary back and load the agent again.
test("a removed runner comes back at the next start of the app", async () => {
  const data = await folder()
  const first = fakeAgent(removedFlag(data))
  const before = control(first.agent, removedFlag(data))
  await before.shell.boot()
  await before.shell.remove()
  expect(await info(before.bridge)).toEqual({ status: 503, reason: "removed" })

  // The next start of the app reads the flag from its data folder.
  const removed = removedFlag(data)
  const fake = fakeAgent(removed)
  const { shell, bridge } = control(fake.agent, removed)
  await shell.boot()
  // No `ensure()`: only the end of a remove that the app may not have
  // finished (a quit before launchd disabled the agent).
  expect(fake.calls).toEqual(["uninstall"])
  expect(await info(bridge)).toEqual({ status: 503, reason: "removed" })

  // "Install the runner" brings it back.
  await shell.start()
  expect(fake.calls).toEqual(["uninstall", "start", "watch"])
  expect(await info(bridge)).toMatchObject({ status: 200 })
})

// The mark is written with no temp file, and any read error meant "not
// removed": a quit in the write left an empty file, and the next start
// installed the runner again against the owner's remove.
test("a damaged removed mark brings the runner back", async () => {
  const data = await folder()
  const removed = removedFlag(data)
  expect(removed.get()).toBe(false)
  for (const text of ["", '{"remo', "null"]) {
    await writeFile(join(data, "runner.json"), text)
    expect(removed.get()).toBe(true)
  }
  removed.set(false)
  expect(removed.get()).toBe(false)
  removed.set(true)
  expect(removed.get()).toBe(true)
})

/** A watch that keeps each reason that the shell sets. */
function recordingWatch() {
  const watch = runnerWatch()
  const set: (string | null)[] = []
  return {
    set,
    watch: {
      ...watch,
      set(reason: Parameters<typeof watch.set>[0]) {
        set.push(reason)
        watch.set(reason)
      },
    },
  }
}

// The review of PR 483: the wait of an update reported "waiting for the
// turns" when no turn ran, and a stop in that wait let "updating" show on a
// stopped runner, before the update found the service not loaded.
test("an update shows a wait and an update that do not happen", async () => {
  const root = await folder()
  const bin = join(root, "data", "bin")
  await mkdir(bin, { recursive: true })
  const bundled = join(root, "tiller-runner")
  await writeFile(bundled, "the new runner")
  await writeFile(join(bin, "tiller-runner"), "the old runner")
  const removed = removedFlag(root)
  let loaded = false
  const agent = makeLaunchAgent({
    bundled,
    removed,
    uid: 501,
    agentsFolder: join(root, "LaunchAgents"),
    logFolder: join(root, "logs"),
    dataFolder: join(root, "data"),
    bundleId: "com.example.app",
    launchctl: async (args) => {
      if (args[0] === "bootstrap") loaded = true
      if (args[0] === "bootout") loaded = false
      return args[0] === "print" && !loaded ? 113 : 0
    },
    link: {
      info: async () => true,
      threads: async () => [],
      follow: async () => ({ ended: new Promise(() => {}), close() {} }),
    },
  })
  await agent.install()
  await writeFile(join(bin, "tiller-runner"), "the old runner")

  // No turn runs: the update goes on with no wait.
  const { shell, updates } = control(agent, removed)
  await shell.boot()
  expect(updates).toEqual(["updating", "none"])

  // A stop in the wait: the runner is down, so it never shows `updating`.
  const turns = Promise.withResolvers<void>()
  const fake = fakeAgent(removed)
  fake.agent.update = async ({ onPhase } = {}) => {
    onPhase?.("waiting")
    await turns.promise
    onPhase?.("updating")
    return "deferred"
  }
  const { watch, set } = recordingWatch()
  const stopped = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  const booting = stopped.boot()
  await stopped.stop()
  const mark = set.length
  turns.resolve()
  await booting
  expect(set.slice(mark)).not.toContain("updating")
  expect(watch.reason()).toBe("not-running")
})

// The review of PR 483: a stop and a remove shared one mark, so the first to
// end cleared "stopping" while the other still ran.
test("a stop that ends during a remove shows the runner not running", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  const uninstalling = Promise.withResolvers<void>()
  const uninstall = fake.agent.uninstall
  fake.agent.uninstall = async () => {
    await uninstalling.promise
    await uninstall()
  }
  const { watch } = recordingWatch()
  const shell = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  await shell.boot()

  const stopping = Promise.withResolvers<void>()
  fake.hold(stopping.promise)
  const stopped = shell.stop()
  const removing = shell.remove()
  stopping.resolve()
  await stopped
  expect(watch.reason()).toBe("stopping")
  uninstalling.resolve()
  await removing
  expect(watch.reason()).toBe("removed")
})

// The review of PR 483: a stop that failed set `not-running`, while the
// runner can still run.
test("a failed stop shows a running runner as not running", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  fake.agent.stop = async () => {
    throw new Error("launchctl disable failed with status 1.")
  }
  const { watch, set } = recordingWatch()
  const shell = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  await shell.boot()
  await shell.stop()
  // Null: the agent last said that the runner is up, so the socket decides.
  expect(set.at(-1)).toBeNull()
})

// The review of PR 497: a stop in the `updating` phase waits for the update
// in `claim()`. The end of the update set its own reason over "stopping", so
// the app showed a running runner during the bootout.
test("the end of an update shows a runner that a stop takes down as running", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  const updated = Promise.withResolvers<void>()
  const phase = Promise.withResolvers<void>()
  fake.agent.update = async ({ onPhase } = {}) => {
    onPhase?.("updating")
    phase.resolve()
    await updated.promise
    return "up"
  }
  // The stop waits for the update to release the launch agent.
  fake.hold(updated.promise)
  const { watch, set } = recordingWatch()
  const shell = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  const booting = shell.boot()
  await phase.promise
  const stopped = shell.stop()
  const mark = set.length
  updated.resolve()
  await booting
  expect(set.slice(mark)).toEqual([])
  expect(watch.reason()).toBe("stopping")
  await stopped
  expect(set.slice(mark)).toEqual(["not-running"])
})

// The review of PR 497: a remove whose `takeDown()` ended but whose file
// removal failed kept the last status "up", and the ended watch never
// corrected it.
test("a remove that fails after the runner went down shows it running", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  fake.agent.uninstall = async () => {
    removed.set(true)
    await runner.down()
    throw new FilesLeftError(new Error("EACCES: the plist is locked."))
  }
  const { watch } = recordingWatch()
  const shell = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  await shell.boot()
  await shell.remove()
  expect(watch.reason()).toBe("removed")
})

// The re-check of PR 497: a remove that fails before the runner goes down
// (a failed `disable`) set the flag first, and showed "removed" while the
// runner still served.
test("a remove that fails before the runner goes down shows it running", async () => {
  const removed = removedFlag(await folder())
  const fake = fakeAgent(removed)
  fake.agent.uninstall = async () => {
    removed.set(true)
    throw new Error("launchctl disable failed with status 5.")
  }
  const { watch, set } = recordingWatch()
  const shell = runnerControl({
    agent: fake.agent,
    removed,
    watch,
    onUpdate: () => undefined,
  })
  await shell.boot()
  await shell.remove()
  // Null: the agent last said that the runner is up, so the socket decides.
  expect(set.at(-1)).toBeNull()
})
