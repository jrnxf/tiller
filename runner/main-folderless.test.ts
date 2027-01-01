// The Codex wiring of `runner/main.ts`, through the real runner. No other
// test imports `main.ts`: an import starts the runner. The driver takes
// `holdsData` as an optional flag, so a lost line there type checks and
// gives a thread with no folder the workspace-write sandbox again.
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  makeFakeCodex,
  receivedBy,
  type FakeCodexStep,
} from "./drivers/codex/fake-app-server"
import { stoppedResult } from "./drivers/fake"
import { SOCKET_FILE } from "./server/server"

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

function boot(): FakeCodexStep[] {
  return [
    {
      method: "initialize",
      result: { userAgent: "codex_cli_rs/0.167.1 (Mac OS 26.1.0; arm64)" },
    },
    { method: "initialized" },
    {
      method: "account/read",
      result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true },
    },
  ]
}

const model = {
  model: "gpt-test",
  displayName: "GPT test",
  hidden: false,
  isDefault: true,
  supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
  defaultReasoningEffort: "medium",
}

// The runner runs Codex only from a folder that an agent cannot write, and
// a test folder is in the temp folder. So the runner starts with a preload
// that points its Codex lookup at the fake. It writes the marker when it
// rewrites that file, so a moved file fails the test before any Codex starts.
function preloadFor(folder: string, codex: string, marker: string) {
  const path = join(folder, "preload.ts")
  const line = 'return findOwnerTool("codex")'
  writeFileSync(
    path,
    `import { plugin } from "bun"
plugin({
  name: "fake-codex",
  setup(build) {
    build.onLoad({ filter: /runner[\\\\/]providers[\\\\/]codex\\.ts$/ }, async ({ path }) => {
      const text = await Bun.file(path).text()
      if (!text.includes(${JSON.stringify(line)})) throw new Error("codexPath() changed: update this test.")
      await Bun.write(${JSON.stringify(marker)}, path)
      return { contents: text.replace(${JSON.stringify(line)}, ${JSON.stringify(`return ${JSON.stringify(codex)}`)}), loader: "ts" }
    })
  },
})
`,
  )
  return path
}

// Bug: a Codex thread with no folder runs in the home folder, and the auto
// mode let its agent write each file there, so it could plant a hook in a
// repository that the owner's git then runs outside the sandbox (runner
// issue 29, case 2).
test("a Codex thread with no folder starts Codex in the read-only sandbox", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-main-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const fake = join(folder, "fake")
  const home = join(folder, "home")
  mkdirSync(fake)
  mkdirSync(home)
  const codex = makeFakeCodex(fake, [
    // The probe of the provider, for the models of the create.
    ...boot(),
    { method: "model/list", result: { data: [model], nextCursor: null } },
    { method: "account/rateLimits/read", error: { code: 1, message: "no" } },
    // The driver of the thread.
    ...boot(),
    { method: "config/read", result: { config: {}, origins: {} } },
    { method: "config/read", result: { config: {}, origins: {}, layers: [] } },
    {
      method: "thread/start",
      result: { thread: { id: "codex-1" }, model: "gpt-test" },
    },
    {
      method: "turn/start",
      result: {
        turn: { id: "t1", status: "inProgress", items: [], error: null },
      },
    },
  ])
  const script = join(folder, "script.json")
  const turn = {
    steps: [],
    result: { ...stoppedResult, status: "success", subtype: "success" },
  }
  writeFileSync(script, JSON.stringify({ start: turn, resume: turn }))
  const data = join(folder, "data")
  const marker = join(folder, "preload-loaded")
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      preloadFor(folder, codex, marker),
      join(import.meta.dir, "main.ts"),
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        // A Codex that is not the fake gets no login of the owner.
        CODEX_HOME: join(folder, "codex-home"),
        // gh is signed out, as on CI, and makes no call to GitHub.
        GH_CONFIG_DIR: join(folder, "gh"),
        GH_TOKEN: undefined,
        GITHUB_TOKEN: undefined,
        SHELL: "",
        TILLER_RUNNER_DATA: data,
        TILLER_RUNNER_LOGS: join(folder, "logs"),
        TILLER_RUNNER_FAKE_SCRIPT: script,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  cleanups.push(async () => {
    child.kill("SIGKILL")
    await child.exited
  })
  // The reader stays open to the end: a runner whose stdout closes logs
  // EPIPE, as when the watch of pull requests logs a line on CI.
  let out = ""
  const reading = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) out += decoder.decode(chunk)
  })()
  const deadline = Date.now() + 15_000
  while (!out.includes("The runner serves")) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill("SIGKILL")
      await reading
      throw new Error(
        `The runner did not serve: ${out}${await new Response(child.stderr).text()}`,
      )
    }
    await Bun.sleep(20)
  }
  if (!existsSync(marker)) {
    throw new Error(
      "The preload did not load runner/providers/codex.ts: update its filter in this test.",
    )
  }
  const socket = join(data, SOCKET_FILE)
  const info = await fetch("http://runner/v1/info", {
    unix: socket,
  } as RequestInit)
  const { id: runner } = (await info.json()) as { id: string }
  const thread = crypto.randomUUID()
  const response = await fetch(`http://runner/v1/threads/${thread}/commands`, {
    unix: socket,
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Protocol-Version": String(PROTOCOL_VERSION),
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      thread,
      type: "thread.create",
      runner,
      place: {},
      provider: "codex",
      model: "gpt-test",
      permissionMode: "auto",
      message: { id: crypto.randomUUID(), text: "Say hi." },
    }),
  } as RequestInit)
  expect(await response.json()).toMatchObject({ state: "accepted" })
  const started = () =>
    receivedBy(fake).find((one) => one.method === "thread/start")
  // A thread that fails before Codex starts says why in the list.
  const summary = async () => {
    const list = await fetch("http://runner/v1/threads", {
      unix: socket,
      headers: { "Protocol-Version": String(PROTOCOL_VERSION) },
    } as RequestInit)
    const { threads } = (await list.json()) as { threads: { state: string }[] }
    return threads[0]
  }
  while (started() === undefined && Date.now() < deadline) {
    if ((await summary())?.state === "failed") break
    await Bun.sleep(20)
  }
  const params = started()?.params as { sandbox?: unknown } | undefined
  if (params === undefined) {
    throw new Error(
      `Codex got no thread/start: ${JSON.stringify(await summary())}`,
    )
  }
  expect(params?.sandbox).toBe("read-only")
}, 30_000)
