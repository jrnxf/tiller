// The start of the runner (runner issue 08, item 5). It opens the core on
// the data folder, then serves it on the Unix socket. `bun runner/main.ts`
// runs a runner by hand. launchd runs the compiled binary of
// `scripts/build-runner.ts` (issue 07), and stops it with `SIGTERM`.
//
// - TILLER_RUNNER_DATA: another data folder, for tests.
// - TILLER_RUNNER_LOGS: another log folder, for tests.
// - TILLER_RUNNER_FAKE_SCRIPT: a JSON file `{ "start": FakeTurn, "resume":
//   FakeTurn }`. The core then plays it with the fake driver instead of
//   Claude Code, so a test needs no agent and no account. `"messages": [{
//   "has": string, "turn": FakeTurn }]` gives another turn to a message that
//   holds a text: the first one that fits plays. A thread can branch from its
//   first message, and from each message whose turn has a `run.start`.
// - TILLER_RUNNER_NAME: a name in place of the computer name, for tests.
// - TILLER_RUNNER_APPLE_HOST: a server in the place of Apple for the alerts of
//   the phone app, for `bun run dev:phone`. It gets no real push key, so only
//   a runner with TILLER_RUNNER_FAKE_SCRIPT reads it.
// - TILLER_RUNNER_RELAY: the address of a relay for the alerts of the phone app
//   (docs/relay.md), for tests. This build has no address of its own yet. Only
//   a runner with TILLER_RUNNER_FAKE_SCRIPT reads it.
//
// `runner mcp-bridge` runs the stdio bridge of the tools for threads
// instead (`mcp-bridge/bridge.ts`), for an ACP agent that takes only stdio.
// `runner service install|remove|status` installs the runner as a user
// service (`service/cli.ts`, runner spec 5.18). `runner start --json` and
// `runner stop --json` start and stop it as a plain process, for a machine
// that the Mac app adds over SSH (`remote/start.ts`, runner spec 5.19).
// `runner pair` prints a code that pairs a device, and `runner phone
// on|off|status` turns the door for the devices on or off (`access/cli.ts`).
// `runner device list|remove` lists the paired devices, and removes one.
// `runner home` and `runner machine` name the other machines of the owner.
// `runner apple-key` gives it the push key of Apple for the phone app.
import {
  approvalEventSchema,
  questionEventSchema,
  deltaEventSchema,
  resultEventSchema,
  storedEventBodySchema,
} from "@jrnxf/tiller/chat/protocol"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import {
  startRunner,
  UnknownProvider,
  type Runner,
  type RunnerOptions,
} from "./core/core"
import { makeAcpAgentDriver } from "./drivers/acp/agents"
import { makeClaudeAsk } from "./drivers/claude/ask"
import {
  claudeThreadOptions,
  denyWrite,
  isClaudeData,
  makeClaudeDriver,
} from "./drivers/claude/driver"
import { extractCli } from "./drivers/claude/extract"
import {
  makeSandboxCheck,
  type SandboxCheck,
} from "./drivers/claude/sandbox-check"
import { checkClaudeStatus, sdkCli } from "./drivers/claude/status-check"
import {
  claudePlace,
  makeThreadHome,
  threadHomeOf,
} from "./drivers/claude/thread-home"
import { makeCodexAsk } from "./drivers/codex/ask"
import {
  codexThreadOptions,
  holdsDataFolder,
  isCodexData,
  makeCodexDriver,
} from "./drivers/codex/driver"
import { makeFakeDriver, type FakeTurn } from "./drivers/fake"
import { startEventLoop } from "./events/loop"
import { makeGithubClient } from "./github/client"
import { makeOwnerGhFolder } from "./github/login"
import { runnerName } from "./identity"
import { openRunnerLog, type RunnerLog } from "./launchd/log"
import {
  defaultDataFolder,
  defaultLogFolder,
  SOCKET_FILE,
} from "./launchd/paths"
import { readShellEnv, readShellPath } from "./launchd/shell-path"
import { admitStart } from "./launchd/starts"
import { makeTokenRegistry } from "./mcp/registry"
import { startToolServer, type ToolServer } from "./mcp/server"
import { claudeProvider, type ClaudeChecks } from "./providers"
import {
  codexModels,
  smallCodexModel,
  codexPath,
  codexProvider,
  installCodex,
  waitForCodexModels,
} from "./providers/codex"
import { makeRecheck } from "./providers/recheck"
import {
  PLAIN_ENV,
  processStart,
  removeRunFile,
  writeRunFile,
  writeServed,
} from "./remote/start"
import { guardFolder, startServer, type RunnerServer } from "./server/server"
import { handOverTo, startAddedService, type AtReboot } from "./service/added"
import { addShellEnv, lostNames, ownerEnv } from "./service/env"
import { ADDED_ENV, makeAddedUnit } from "./systemd/added"
import { openTerminals } from "./terminal/terminals"
import { threadTools, toolInstructions } from "./tools"
import { runnerVersion } from "./version"

/** The build of the binary, set by `scripts/build-runner.ts`. */
declare const RUNNER_BUILD: string | undefined
/** The SHA-256 (hex) and the size of the embedded CLI, set by the build. */
declare const RUNNER_CLI_SHA256: string | undefined
declare const RUNNER_CLI_SIZE: number | undefined

function dataFolder(): string {
  return process.env.TILLER_RUNNER_DATA ?? defaultDataFolder()
}

function logFolder(): string {
  return process.env.TILLER_RUNNER_LOGS ?? defaultLogFolder()
}

/**
 * Sends `console` to the log file, and to stdout. launchd sends stdout
 * nowhere (the plist has no `StandardOutPath`), and a runner that runs by
 * hand prints there. stderr keeps only what a crash prints before the log
 * opens, so the `StandardErrorPath` file stays small.
 *
 * stdout is only a copy. When its reader goes away, the copy stops and the
 * runner goes on: the log file has each line. A closed pipe gives EPIPE. A
 * closed terminal sends SIGHUP first, and the runner stops as on SIGTERM. A
 * write gives EIO only when SIGHUP is ignored, as after `trap '' HUP` in the
 * shell that starts it (measured with Bun 1.4.5 on macOS and Linux, runner
 * issue 41). With no listener, the
 * error event ends the runner (exit 1) soon after the failed write. stderr
 * gets a listener too: a stopped journald closes both, and Bun writes a
 * warning to stderr directly.
 */
function useLog(log: RunnerLog) {
  let copy = true
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (!copy) return
    copy = false
    log.line(
      `stdout failed (${error.code ?? error.message}), so lines go to the log file only.`,
    )
  })
  process.stderr.on("error", () => {})
  const write = (...parts: unknown[]) => {
    const text = parts.map((part) => describe(part)).join(" ")
    log.line(text)
    if (copy) process.stdout.write(`${text}\n`)
  }
  console.log = write
  console.error = write
  console.warn = write
}

function describe(part: unknown): string {
  if (typeof part === "string") return part
  if (part instanceof Error) return part.stack ?? part.message
  try {
    return JSON.stringify(part)
  } catch {
    return String(part)
  }
}

const fakeStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), event: storedEventBodySchema }),
  z.object({ kind: z.literal("live"), delta: deltaEventSchema }),
  z.object({
    kind: z.literal("saved"),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({ kind: z.literal("process"), pid: z.number().int().positive() }),
  z.object({
    kind: z.literal("approval"),
    request: approvalEventSchema.omit({ type: true, id: true, state: true }),
  }),
  z.object({
    kind: z.literal("question"),
    request: questionEventSchema.omit({ type: true, id: true, state: true }),
  }),
  z.object({ kind: z.literal("hold"), until: z.string().optional() }),
  z.object({ kind: z.literal("pause"), ms: z.number() }),
])

const fakeTurnSchema = z.object({
  steps: z.array(fakeStepSchema),
  result: resultEventSchema,
})

/**
 * The file of TILLER_RUNNER_FAKE_SCRIPT: the turn for each kind of request,
 * and the turns of the messages that hold a text.
 */
const fakeScriptSchema = z.object({
  start: fakeTurnSchema,
  resume: fakeTurnSchema,
  messages: z
    .array(z.object({ has: z.string().min(1), turn: fakeTurnSchema }))
    .optional(),
})

type FakeScript = {
  start: FakeTurn
  resume: FakeTurn
  messages?: { has: string; turn: FakeTurn }[]
}

/** The turn that the script plays for a request. */
function fakeTurnOf(
  script: FakeScript,
  { kind, text }: { kind: "start" | "resume" | "task"; text: string },
): FakeTurn {
  if (kind === "resume") return script.resume
  const own = script.messages?.find(({ has }) => text.includes(has))
  return own?.turn ?? script.start
}

function readFakeScript(file: string): FakeScript {
  const parsed = fakeScriptSchema.safeParse(
    JSON.parse(readFileSync(file, "utf8")),
  )
  if (!parsed.success) {
    throw new Error(
      `The fake script ${file} has a wrong shape: ${z.prettifyError(parsed.error)}`,
    )
  }
  return parsed.data as FakeScript
}

/**
 * The Claude Code CLI that `scripts/build-runner.ts` embeds, extracted to a
 * real file, or null when the runner runs from source. The SDK cannot find
 * its CLI inside a compiled binary (issue 07, item 2).
 */
async function embeddedCli(): Promise<{
  path: string
  restore: () => Promise<void>
} | null> {
  const blob = Bun.embeddedFiles.find(
    (file) => (file as Blob & { name?: string }).name === "claude.zst",
  )
  if (
    blob === undefined ||
    typeof RUNNER_CLI_SHA256 !== "string" ||
    typeof RUNNER_CLI_SIZE !== "number"
  ) {
    return null
  }
  const cli = { blob, sha256: RUNNER_CLI_SHA256, size: RUNNER_CLI_SIZE }
  const started = Date.now()
  const { path, wrote, removed } = await extractCli(cli)
  const how = wrote ? "wrote" : "checked"
  console.log(
    `The runner ${how} Claude Code at ${path} in ${Date.now() - started}ms.`,
  )
  for (const name of removed) console.log(`It removed the old CLI ${name}.`)
  // A second runner of this user with another CLI removes this copy as an
  // old one, so a query first puts a missing copy back (about 1s).
  let restoring: Promise<void> | null = null
  const restore = async () => {
    if (existsSync(path)) return
    restoring ??= extractCli(cli, { clean: false }).then(
      () => {
        console.log(`The runner wrote Claude Code at ${path} again.`)
        restoring = null
      },
      (error: unknown) => {
        restoring = null
        throw error
      },
    )
    await restoring
  }
  return { path, restore }
}

type EmbeddedCli = Awaited<ReturnType<typeof embeddedCli>>

async function makeDriver(
  tools: ToolServer,
  given: string,
  folder: string,
  script: ReturnType<typeof readFakeScript> | null,
  cli: EmbeddedCli,
  sandbox: SandboxCheck | null,
): Promise<RunnerOptions["makeDriver"]> {
  // The host checks the effort of a new Codex thread against the models of
  // the probe, so the probe starts with the runner.
  if (script === null && codexPath()) void codexProvider()
  if (script === null) makeOwnerGhFolder()
  return ({
    provider,
    thread,
    sink,
    place,
    data,
    settings,
    records,
    files,
    trusted,
    agents,
    insideOtherThread,
    automation,
  }) => {
    if (script !== null && (provider === "fake" || provider === "claude")) {
      // The fake of a script starts no task turn: a task plays the start.
      return makeFakeDriver({
        sink,
        script: (request) => fakeTurnOf(script, request),
        // It keeps no session, so a name is a whole copy.
        fork: async () => ({ sessionId: crypto.randomUUID() }),
        dropFork: async () => {},
      })
    }
    if (provider === "codex") {
      const path = codexPath()
      if (!path) throw new UnknownProvider(provider, installCodex)
      // A probe that is ten minutes old starts again, for the next thread.
      void codexProvider()
      return makeCodexDriver({
        sink,
        path,
        cwd: place.folder ?? homedir(),
        // The workspace-write sandbox of Codex has no deny path, so a thread
        // whose working folder holds the data folder gets the read-only
        // sandbox in the auto mode (runner spec 5.9, issue 24).
        holdsData: () => holdsDataFolder(place.folder, folder),
        records,
        models: codexModels,
        // A new driver of the thread gets a new token (tools for threads
        // spec, section 5.3).
        threadTools: tools.access(thread, automation),
        // A thread with no folder, or in the folder of another thread, gets
        // no Codex trust for its folder (runner issue 33).
        inside: () => place.folder === undefined || insideOtherThread(),
        options: () => codexThreadOptions(settings(), codexModels()),
        ...(data !== null && isCodexData(data) ? { data } : {}),
      })
    }
    // An ACP agent that the owner added in Settings (`drivers/acp/agents.ts`).
    const acp = makeAcpAgentDriver({
      provider,
      thread,
      sink,
      place,
      data,
      settings,
      records,
      trusted,
      automation,
      agents,
      threadTools: () => tools.access(thread, automation),
      bridge: bridgeCommand(),
      // A thread with no folder runs in a folder of its own, as a Claude
      // thread does, not in the home folder above the data folder (issue 24).
      ...(place.folder === undefined
        ? {
            home: {
              path: threadHomeOf(folder, thread),
              make: () => makeThreadHome(folder, thread),
            },
          }
        : {}),
    })
    if (acp !== null) return acp
    if (provider !== "claude") throw new UnknownProvider(provider)
    const claude = claudeProvider()
    if (!claude.ready) throw new UnknownProvider(provider, claude.reason)
    // A thread with no folder runs in an empty folder of its own, inside
    // the sandbox of Claude Code, with no write outside that folder, and
    // loads no project or local settings (runner spec 5.11, issue 29). The
    // folder is made now, and made or checked again before each query, so a
    // failure ends the turn with its cause.
    const where = claudePlace(place, folder, thread)
    const { folderless } = where
    const makeHome = () => {
      if (folderless) makeThreadHome(folder, thread)
    }
    try {
      makeHome()
    } catch {
      // The first query names the cause.
    }
    return makeClaudeDriver({
      sink,
      // A folder loads its project and local settings only while a mark
      // covers it.
      // A worktree takes its settings from its main checkout (spec 5.12).
      ...where,
      projectSettings: trusted,
      records,
      files,
      dataFolder: given,
      realDataFolder: folder,
      // A new driver of the thread gets a new token, and the old one stops
      // (tools for threads spec, section 5.3).
      threadTools: tools.access(thread, automation),
      ...(cli === null ? {} : { pathToClaudeCodeExecutable: cli.path }),
      beforeQuery: async () => {
        makeHome()
        await cli?.restore()
      },
      options: () => claudeThreadOptions(settings()),
      onNoSandbox: () => void sandbox?.check(),
      ownerMode: () => settings().ownerMode ?? "",
      ownerAsks: () => settings().ownerAsks ?? true,
      ...(data !== null && isClaudeData(data) ? { data } : {}),
    })
  }
}

/**
 * The stdio bridge of the tools for threads: this runner with the argument
 * `mcp-bridge`. In the compiled binary, `Bun.main` is a path inside the
 * binary, so the binary takes the argument itself.
 */
function bridgeCommand(): { command: string; args: string[] } {
  const compiled = Bun.main.startsWith("/$bunfs/")
  return {
    command: process.execPath,
    args: compiled ? ["mcp-bridge"] : [Bun.main, "mcp-bridge"],
  }
}

/**
 * The clean stop of issue 07, item 1. `server.stop` ends the open streams at
 * once: a plain stop would wait for the stream that the shell holds, until
 * the `SIGKILL` of launchd. The core then stops each thread and writes no
 * result, so the restart rule resumes a cut turn at the next start (spec
 * 5.5). A second signal does nothing more: launchd sends `SIGKILL` after
 * `ExitTimeOut`.
 *
 * Gives the same stop for the handover to the service. `last` runs when the
 * store is closed, just before the process ends. It can ask whether a signal
 * came during the stop.
 */
function stopOn(
  server: RunnerServer,
  tools: ToolServer,
  core: Runner,
  log: RunnerLog,
  folder: string,
): (cause: string, last?: Last) => void {
  let stopping = false
  let signalled = false
  const stop = (cause: string, last?: Last) => {
    if (stopping) return
    stopping = true
    const started = Date.now()
    console.log(`The runner stops on ${cause}.`)
    void (async () => {
      let status = 0
      try {
        await server.stop()
        // Each token stops, so no call acts as a thread while it stops.
        await tools.stop()
        await core.stop()
      } catch (error) {
        console.error(error)
        status = 1
      }
      // After the store closes: `start` must not see a runner that still holds it.
      removeRunFile(folder)
      await last?.(() => signalled)
      console.log(`The runner stopped in ${Date.now() - started}ms.`)
      log.close()
      process.exit(status)
    })()
  }
  // SIGHUP is a closed terminal: a clean stop, not the default end.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      signalled = true
      stop(signal)
    })
  }
  return stop
}

/** What a stop does last. Its argument: whether a signal came meanwhile. */
type Last = (signalled: () => boolean) => Promise<void>

/** How long the run file waits for what a reboot does. */
const REBOOT_CHECK_MS = 5_000

/**
 * A runner that the app started: it writes the run file, and becomes a
 * service at its first active automation (`service/added.ts`).
 */
async function serveAdded(options: {
  core: Runner
  terminals: ReturnType<typeof openTerminals>
  folder: string
  inService: boolean
  /** The names of the variables that this process started with. */
  names: readonly string[]
  run: { build: string; version: string | null; socket: string }
  stop: ReturnType<typeof stopOn>
}) {
  const { core, terminals, folder, inService, stop } = options
  // The start time is the one of `ps`, which `stop` checks the pid with.
  const startedAt = await processStart(process.pid)
  let atReboot: AtReboot = null
  let lostEnv: readonly string[] = []
  let written = false
  const write = () => {
    if (startedAt === null) return
    writeRunFile(folder, {
      pid: process.pid,
      startedAt,
      binary: process.execPath,
      atReboot,
      lostEnv: [...lostEnv],
      ...options.run,
    })
    written = true
  }
  // Only a compiled runner in the default data folder: a runner of a test or
  // of a developer never makes itself a service.
  const mayInstall =
    typeof RUNNER_BUILD === "string" &&
    process.platform === "linux" &&
    (inService || process.env.TILLER_RUNNER_DATA === undefined)
  const unit = mayInstall
    ? makeAddedUnit({ folder, logs: logFolder(), binary: process.execPath })
    : null
  const active = async () => {
    const list = await core.clock.api.list()
    return list.ok && list.value.some((one) => one.state === "active")
  }
  const service = startAddedService({
    unit,
    inService,
    active,
    lost: async (added) => {
      const manager = await added.managerEnv()
      // No service at all here, which the install then says.
      if (manager === null) return []
      // The shell starts as it does in the service: with no variable of this
      // process, which an rc file could pass on.
      const user = userInfo()
      const base = {
        HOME: user.homedir,
        USER: user.username,
        LOGNAME: user.username,
        SHELL: process.env.SHELL ?? "",
        ...manager,
      }
      const shell = await readShellEnv(base.SHELL, { env: base })
      return lostNames(
        options.names,
        new Set([
          ...Object.keys(base),
          ...Object.keys(shell ?? {}),
          // The unit pins them.
          "TILLER_RUNNER_DATA",
          "TILLER_RUNNER_LOGS",
        ]),
      )
    },
    onChange: (listener) => core.clock.onChange(listener),
    busy: () =>
      core
        .threads()
        .some(
          (thread) =>
            thread.state === "running" ||
            thread.state === "waiting" ||
            (thread.tasks ?? []).length > 0 ||
            (terminals.list(thread.id) ?? []).some((row) => row.exit === null),
        ),
    tell: (state, lost) => {
      atReboot = state
      lostEnv = lost
      if (written) write()
    },
    handOver: () =>
      stop("the start of its service", async (cancelled) => {
        if (unit === null) return
        await handOverTo(unit, cancelled, () => {
          // No service after all: a plain process again, not a dead runner.
          console.log("systemd did not take the start, so the runner goes on.")
          Bun.spawn([process.execPath], {
            detached: true,
            stdio: ["ignore", "ignore", "ignore"],
            env: { ...ownerEnv(), [PLAIN_ENV]: "1" },
          }).unref()
        })
      }),
  })
  // `start` waits for this file, then prints what it says about a reboot.
  const checked = await Promise.race([
    service.ready.then(() => true),
    Bun.sleep(REBOOT_CHECK_MS).then(() => false),
  ])
  // No answer yet: until the check ends, nothing starts this runner at boot.
  if (!checked && atReboot === null && (await active())) atReboot = "stops"
  write()
}

async function main() {
  // Before the log opens: its rotation would move the lines of the last
  // failed start to the old file (runner issue 27).
  const started = admitStart(logFolder())
  if (started === null) process.exit(0)
  const log = openRunnerLog(logFolder())
  useLog(log)
  const build = typeof RUNNER_BUILD === "string" ? RUNNER_BUILD : "source"
  const version = runnerVersion
  console.log(`The runner ${build} starts, pid ${process.pid}.`)
  // Out of the env before any driver starts an agent, which would pass it on.
  const plain = process.env[PLAIN_ENV] === "1"
  delete process.env[PLAIN_ENV]
  const inService = process.env[ADDED_ENV] === "1"
  delete process.env[ADDED_ENV]
  const names = Object.keys(ownerEnv())
  // Before any driver starts an agent: each driver passes `process.env` on.
  // The plain runner has the exports of the owner's rc files from its SSH
  // shell. The one of the service has none, so it reads them (`service/env.ts`).
  const shell = inService ? await readShellEnv() : null
  if (shell !== null) addShellEnv(process.env, shell)
  if (inService && shell === null)
    console.log("The environment of the login shell could not be read.")
  const path = inService ? (shell?.PATH ?? null) : await readShellPath()
  if (path === null) {
    console.log("The PATH of the login shell could not be read. It stays.")
  } else {
    process.env.PATH = path
  }
  // Private before the store opens in it: `mode` does not change a folder
  // that exists, so the guard sets 0700 on one that is wider. From here on
  // the runner uses only the real path that the guard gives.
  try {
    mkdirSync(dataFolder(), { recursive: true, mode: 0o700 })
  } catch (error) {
    // A file, a link to nothing, a link loop or too long a chain of links, at
    // the path or on the way to it: the guard names the cause.
    const code = (error as NodeJS.ErrnoException).code
    const named = ["EEXIST", "ENOENT", "ENOTDIR", "ELOOP"]
    if (code === undefined || !named.includes(code)) throw error
  }
  const folder = guardFolder(dataFolder())
  // A data folder that the deny rule of a Claude thread cannot pin stops
  // the start with a clear line, before any thread runs (runner spec 5.9).
  // The rule names the path as given and the real path: the Write tool may
  // match a rule only by the path that it gets.
  denyWrite(dataFolder(), folder)
  // The tool server listens before the core starts: the restart rule can
  // resume a cut turn at once, and its driver needs the URL. Until `bind`,
  // each token gets 401.
  const registry = makeTokenRegistry()
  const tools = startToolServer({
    registry,
    tools: threadTools,
    instructions: toolInstructions,
  })
  const scriptFile = process.env.TILLER_RUNNER_FAKE_SCRIPT
  const script = scriptFile ? readFakeScript(scriptFile) : null
  const cli = script === null ? await embeddedCli() : null
  const claude =
    cli === null ? {} : { executable: cli.path, before: cli.restore }
  // A fake runner of a test starts no Claude Code.
  const sandbox =
    script === null
      ? makeSandboxCheck({ ...claude, cwd: join(folder, "sandbox-check") })
      : null
  // Settings asks for it. From source the runner starts the CLI of the SDK.
  const statusCli = script === null ? (cli?.path ?? sdkCli()) : null
  const claudeChecks: ClaudeChecks | null =
    statusCli === null
      ? null
      : makeRecheck({
          run: () =>
            checkClaudeStatus({
              ...claude,
              executable: statusCli,
              cwd: join(folder, "claude-check"),
            }),
          good: (facts) => facts.problem === undefined,
        })
  const driver = await makeDriver(
    tools,
    dataFolder(),
    folder,
    script,
    cli,
    sandbox,
  )
  const name = process.env.TILLER_RUNNER_NAME ?? (await runnerName())
  const github = makeGithubClient({ dataFolder: folder })
  const core: Runner = startRunner({
    folder,
    makeDriver: driver,
    // The host checks the effort of a new Codex thread against the models
    // of the probe, which may still run at the start of the runner.
    beforeCreate: async ({ provider }) => {
      if (provider === "codex") await waitForCodexModels()
    },
    onDeleted: (thread) => registry.revoke(thread),
    // The watch runs `gh` with the PATH of the login shell, read above.
    github,
    // The owner's drafts run Claude Code with the owner's sign-in, as a
    // thread does. A fake runner of a test drafts nothing.
    ...(script === null
      ? {
          draft: makeClaudeAsk({ ...claude, cwd: join(folder, "git-draft") }),
          asks: {
            claude: makeClaudeAsk({
              ...claude,
              cwd: join(folder, "automation-draft"),
            }),
            codex: makeCodexAsk({ path: codexPath }),
          },
          titles: {
            claude: makeClaudeAsk({ ...claude, cwd: join(folder, "titles") }),
            codex: makeCodexAsk({ path: codexPath, model: smallCodexModel }),
          },
        }
      : {}),
  })
  tools.bind(core)
  const terminals = openTerminals({ core })
  let server: RunnerServer
  try {
    const appleHost =
      script === null ? undefined : process.env.TILLER_RUNNER_APPLE_HOST
    const relayUrl =
      script === null ? undefined : process.env.TILLER_RUNNER_RELAY
    server = startServer({
      folder,
      core,
      name,
      sandbox,
      claude: claudeChecks,
      terminals,
      push: {
        ...(appleHost === undefined
          ? {}
          : { appleHosts: { sandbox: appleHost, production: appleHost } }),
        ...(relayUrl === undefined ? {} : { relay: { url: relayUrl } }),
      },
    })
  } catch (error) {
    await tools.stop()
    await core.stop()
    throw error
  }
  const events = startEventLoop({
    clock: core.clock,
    github,
    machine: name,
    signIn: () => core.github(),
    checkSignIn: () => core.checkGithub(),
    store: core.events,
  })
  const served = server
  const stop = async () => {
    // First, as the loop writes to the store of the core.
    events.stop()
    await served.stop()
  }
  const end = stopOn({ path: server.path, stop }, tools, core, log, folder)
  console.log(`The runner serves ${server.path}.`)
  if (claudeProvider().ready) void sandbox?.check()
  // Each runner with a version, a service runner too: each one migrates the
  // store. `start` of an older version reads it and starts nothing.
  if (version !== null) {
    try {
      writeServed(folder, version)
    } catch (error) {
      console.log(
        `The served version could not be written: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (plain || inService) {
    // Once it serves: `start` waits for the run file, then reads the socket.
    await serveAdded({
      core,
      terminals,
      folder,
      names,
      inService,
      run: { build, version, socket: server.path },
      stop: end,
    })
  }
  started.stable()
}

if (process.argv[2] === "mcp-bridge") {
  // stdout carries JSON-RPC only, so no log line goes there.
  const { runBridge } = await import("./mcp-bridge/bridge")
  process.exit(await runBridge())
} else if (process.argv[2] === "service") {
  const { runService } = await import("./service/cli")
  // Only a compiled runner installs itself: from source, execPath is Bun.
  const bundled = typeof RUNNER_BUILD === "string" ? process.execPath : null
  process.exit(
    await runService(process.argv.slice(3), {
      bundled,
      added: () =>
        makeAddedUnit({
          folder: dataFolder(),
          logs: logFolder(),
          binary: process.execPath,
        }),
    }),
  )
} else if (
  process.argv[2] === "pair" ||
  process.argv[2] === "phone" ||
  process.argv[2] === "device" ||
  process.argv[2] === "home" ||
  process.argv[2] === "machine" ||
  process.argv[2] === "apple-key"
) {
  const { runAppleKey, runDevice, runHome, runMachine, runPair, runPhone } =
    await import("./access/cli")
  const command = {
    pair: runPair,
    phone: runPhone,
    device: runDevice,
    home: runHome,
    machine: runMachine,
    "apple-key": runAppleKey,
  }[process.argv[2]]
  process.exit(
    await command(process.argv.slice(3), {
      socket: join(dataFolder(), SOCKET_FILE),
    }),
  )
} else if (process.argv[2] === "start" || process.argv[2] === "stop") {
  const { runRemote } = await import("./remote/start")
  // The command of this runner with no argument, as `bridgeCommand` builds it.
  const compiled = Bun.main.startsWith("/$bunfs/")
  const command = compiled ? [process.execPath] : [process.execPath, Bun.main]
  process.exit(
    await runRemote(process.argv[2], process.argv.slice(3), {
      command,
      folder: dataFolder(),
      logs: logFolder(),
      version: runnerVersion,
      compiled,
    }),
  )
} else {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
