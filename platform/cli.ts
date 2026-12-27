#!/usr/bin/env bun
// The `tiller` command. The app installs on its own, and the agents live in a
// folder of the owner: TILLER_AGENTS, or ~/.config/tiller/agents
// (platform/config.ts, agentsFolder). That folder needs no node_modules: the
// app gives it `@jrnxf/tiller/*` and `zod` (platform/agent-imports.ts).
//
// Every file of the app itself (the migrations, the built UI, the sandbox
// image files, the recordings of `dev`) resolves from the place of its
// module, never from the working folder.
//
// Each command imports its module when it runs, so `tiller --help` loads
// nothing, and `start` does not load the fake service.

import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

import type { Agent } from "./define"
import type { Registry } from "./registry"

const usage = `Usage: tiller <command>

Commands:
  start                  Run the service with your agents
  check                  Load your agents and print their ids
  test [flags]           Run the tests of your agents. Flags go to bun test
  types                  Write a tsconfig.json for the editor in the agents folder
  migrate                Apply the database migrations
  store list|get|set     Read or write the store of an agent
  pair [--runner]        Make a one-time pairing for a new device, or a runner with --runner
  devices list|remove    List the paired devices and runners, or remove one by its id
  runs <command>         Start, read and control the runs of the service that runs now
  reminders <command>    Set, list, move and cancel the reminders of the service that runs now
  tickets propose|list   Propose a ticket list, or show the ticket lists of the service that runs now
  model-picks [--days N] Show the router's picks per model, of the last 30 days by default
  blocked [--days N]     Show what the sandbox or the policy blocked most, of the last 30 days by default
  reset [--all] [--yes]  Delete the run history, or every table with --all
  sandbox ensure [--profiles]
                         Build the sandbox image and pull the proxy image when they are stale.
                         --profiles also builds the image of each approved run profile
  sandbox build [flags]  Build the sandbox image agents-sandbox:2. Flags go to podman build
  dev                    Play recorded runs with the fake service. No key is needed

Your agents are in the folder TILLER_AGENTS. The default is ~/.config/tiller/agents,
or $XDG_CONFIG_HOME/tiller/agents when XDG_CONFIG_HOME is set.

runs, reminders and tickets call the service over HTTP, so they work on any machine.
The other commands work only in the service's own install, with its npm packages.`

/** The agents folder of this process. */
async function agentsDir(): Promise<string> {
  const { agentsFolder } = await import("./config")
  return agentsFolder(process.env)
}

/** The agents folder of a command that does not load it with `loadRegistry`. */
async function presentAgentsDir(): Promise<string> {
  const dir = await agentsDir()
  if (!existsSync(dir)) throw new Error(`Agent folder "${dir}" does not exist.`)
  return dir
}

/** Loads the agents of a folder, with the packages of this install. */
async function loadAgents(dir: string): Promise<Registry> {
  const { loadRegistry } = await import("./registry")
  await import("./agent-imports")
  return loadRegistry(dir)
}

/**
 * Starts Bun again in this process with `args`: the process id, the streams
 * and the environment stay, so systemd and a signal see one process.
 */
function becomeBun(args: readonly string[]): never {
  if (process.execve === undefined) {
    throw new Error(
      "This Bun has no process.execve. Install Bun 1.4.5 or later.",
    )
  }
  return process.execve(
    process.execPath,
    [process.execPath, ...args],
    process.env,
  )
}

/**
 * Turns the auto-install of Bun off. With it on, Bun fetches each unknown
 * import of a file with no node_modules above it from npm, so a typo in an
 * agent runs a package that nobody chose. Only a flag at the start of Bun
 * turns it off. The command sets the flag itself, so no unit file, script or
 * shell can leave it out.
 */
function withoutAutoInstall(): void {
  if (process.execArgv.includes("--no-install")) return
  becomeBun(["--no-install", ...process.execArgv, ...process.argv.slice(1)])
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function start(): Promise<void> {
  const { startService, stopOnSignals } = await import("./main")
  await import("./agent-imports")
  const service = await startService({
    env: process.env,
    agentsDir: await agentsDir(),
  })
  console.log(`Service at ${service.url}`)
  stopOnSignals(service)
}

// Loads the agents as `start` does, with no database and no key, so a
// project can check its agent files in CI.
async function check(): Promise<number> {
  const dir = await agentsDir()
  const entries = (await loadAgents(dir)).list()
  if (entries.length === 0) {
    console.log(`No agents in ${dir}`)
    return 0
  }
  for (const entry of entries) {
    console.log(
      entry.kind === "placeholder" ? `${entry.id} (placeholder)` : entry.id,
    )
  }
  return 0
}

// Runs `bun test` in the agents folder, with the packages of this install.
async function test(args: readonly string[]): Promise<never> {
  process.chdir(await presentAgentsDir())
  return becomeBun([
    "--no-install",
    "test",
    "--preload",
    join(import.meta.dir, "agent-imports.ts"),
    ...args,
  ])
}

const typesMark =
  "// Written by `tiller types`, for this machine. Run it again after an update of tiller."

// Writes the tsconfig.json of the agents folder. Its `paths` name the types
// of this install, so an editor and `tsc` check an agent with no node_modules.
// The paths fit one machine, so the file does not belong in git.
async function types(): Promise<number> {
  const { agentImports } = await import("./agent-imports")
  const file = join(await presentAgentsDir(), "tsconfig.json")
  if (
    existsSync(file) &&
    !(await Bun.file(file).text()).startsWith(typesMark)
  ) {
    console.error(
      `${file} exists, and tiller did not write it. Move it away, then run tiller types again.`,
    )
    return 1
  }
  const paths = Object.fromEntries(
    [...agentImports].map(([name, { types: declarations }]) => [
      name,
      [declarations],
    ]),
  )
  if (
    !Object.values(paths)
      .flat()
      .every((path) => existsSync(path))
  ) {
    console.error(
      "This install has no type declarations. In a clone of the app, run bun run types:build first.",
    )
    return 1
  }
  const config = {
    compilerOptions: {
      target: "ES2023",
      lib: ["ES2023"],
      module: "Preserve",
      moduleResolution: "bundler",
      types: [
        dirname(Bun.resolveSync("@types/bun/package.json", import.meta.dir)),
      ],
      jsx: "react-jsx",
      strict: true,
      verbatimModuleSyntax: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: true,
      noEmit: true,
      paths,
    },
  }
  await Bun.write(file, `${typesMark}\n${JSON.stringify(config, null, 2)}\n`)
  console.log(`Wrote ${file}`)
  return 0
}

async function migrateCommand(): Promise<number> {
  const { loadConfig } = await import("./config")
  const { migrate } = await import("./db/migrate")
  const { databaseUrl } = loadConfig(process.env)
  const applied = await migrate(databaseUrl)
  console.log(
    applied.length > 0
      ? `Applied: ${applied.join(", ")}`
      : "No migrations to apply",
  )
  return 0
}

async function store(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runStoreCommand } = await import("./db/store-cli")
  const { databaseUrl } = loadConfig(process.env)
  const registry = await loadAgents(await agentsDir())
  const db = createDb(databaseUrl)
  try {
    const result = await runStoreCommand(args, { db, registry })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

// The pair and devices commands read and write the access tables directly
// (sign-in spec 5.4). The pairing code goes to this terminal only.
async function access(
  command: "pair" | "devices",
  args: readonly string[],
): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runDevicesCommand, runPairCommand } = await import("./access/cli")
  const { databaseUrl, publicOrigin } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const deps = { db, origin: publicOrigin }
    const result =
      command === "pair"
        ? await runPairCommand(args, deps)
        : await runDevicesCommand(args, deps)
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

// The run and reminder commands call the service over HTTP, so they need no
// database and no agents folder. They also import no npm package: a machine
// that is not the service host runs them from a copy of the source with no
// node_modules. TILLER_URL names the service on such a machine
// (platform/service-address.ts).
async function serviceOf(): Promise<
  { url: string; token: string | undefined } | undefined
> {
  const { serviceUrl } = await import("./service-address")
  const env = process.env
  const address = serviceUrl(env)
  if ("error" in address) {
    console.error(address.error)
    return undefined
  }
  // A machine that the service does not trust sends the runs token. It comes
  // from a file, so the value is never on a command line or in a shell
  // history.
  const tokenFile = env.TILLER_RUNS_TOKEN_FILE ?? ""
  if (tokenFile === "") return { url: address.url, token: undefined }
  let token: string
  try {
    token = (await Bun.file(tokenFile).text()).trim()
  } catch {
    console.error(
      `TILLER_RUNS_TOKEN_FILE names a file that cannot be read: ${tokenFile}`,
    )
    return undefined
  }
  if (token === "") {
    console.error(`TILLER_RUNS_TOKEN_FILE names an empty file: ${tokenFile}`)
    return undefined
  }
  return { url: address.url, token }
}

async function runs(args: readonly string[]): Promise<number> {
  const { runRunsCommand } = await import("./runs/cli")
  const service = await serviceOf()
  if (service === undefined) return 1
  return runRunsCommand(args, {
    ...service,
    out: console.log,
    err: console.error,
  })
}

async function reminders(args: readonly string[]): Promise<number> {
  const { runRemindersCommand } = await import("./reminders/cli")
  const service = await serviceOf()
  if (service === undefined) return 1
  return runRemindersCommand(args, {
    ...service,
    out: console.log,
    err: console.error,
  })
}

// The ticket commands call the service over HTTP, as the run commands do, and
// import no npm package either.
async function tickets(args: readonly string[]): Promise<number> {
  const { runTicketsCommand } = await import("./tickets/cli")
  const { serviceUrl } = await import("./service-address")
  const address = serviceUrl(process.env)
  if ("error" in address) {
    console.error(address.error)
    return 1
  }
  const result = await runTicketsCommand(args, { url: address.url })
  const write = result.code === 0 ? console.log : console.error
  write(result.output)
  return result.code
}

async function modelPicks(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runModelPicksCommand } = await import("./model-pick/report")
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runModelPicksCommand(args, { db })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function blocked(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runBlockedCommand } = await import("./blocked/report")
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runBlockedCommand(args, { db })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function reset(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runReset } = await import("./db/reset")
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runReset(args, { db, databaseUrl })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function sandboxBuild(flags: readonly string[]): Promise<number> {
  const { buildSandboxImage } = await import("./sandbox/podman-image")
  return buildSandboxImage(flags)
}

async function sandboxEnsure(withProfiles: boolean): Promise<number> {
  const { ensureSandbox, podmanEnsureDeps } =
    await import("./sandbox/podman-ensure")
  const { defaultImage } = await import("./define/agent")
  // The custom images of the agents go stale with the sandbox image. A
  // machine with no agents folder has none. A folder that TILLER_AGENTS names
  // must load: a typo there would skip the check of those images.
  const dir = await agentsDir()
  let agents: readonly Agent[] = []
  if (process.env.TILLER_AGENTS || existsSync(dir)) {
    try {
      agents = (await loadAgents(dir)).agents()
    } catch (error) {
      console.error(
        `The load of the agents failed: ${message(error).replace(/\.$/, "")}. Run it by hand: tiller check`,
      )
      return 1
    }
  }
  const customImages = agents.flatMap((agent) =>
    agent.workspace === undefined || agent.workspace.image === defaultImage
      ? []
      : [agent.workspace.image],
  )
  const code = await ensureSandbox(podmanEnsureDeps(), { customImages })
  if (code !== 0 || !withProfiles) return code
  return ensureProfileImages()
}

// The Postgres error code of a table that does not exist.
const UNDEFINED_TABLE = "42P01"

// Builds the image of each approved run profile that has none on the new
// base, so the next run of each repository starts with no build (run profile
// 3.6).
async function ensureProfileImages(): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { listCurrentProfiles } = await import("./db/profile-images")
  const { createProfileImages } = await import("./profile/image")
  const { podmanProfileImageDeps } =
    await import("./sandbox/podman-profile-image")
  const config = loadConfig(process.env)
  const db = createDb(config.databaseUrl)
  let current
  try {
    current = await listCurrentProfiles(db)
  } catch (error) {
    // The first deploy of run profiles runs this before the restart that
    // migrates the database, so the table is not there yet.
    if ((error as { code?: unknown }).code !== UNDEFINED_TABLE) throw error
    console.log(
      "No approved run profiles: the database has no table of them yet. The service makes it at its next start.",
    )
    return 0
  } finally {
    await db.close()
  }
  const images = createProfileImages(
    podmanProfileImageDeps({
      instance: config.sandbox.instance,
      onOutput: (text) => process.stderr.write(text),
    }),
  )
  let failed = 0
  for (const profile of current) {
    const result = await images.ensure(profile)
    if (!result.ok) {
      console.error(result.reason)
      failed++
    } else if (result.how === "built") {
      console.log(`Built ${result.image} for ${profile.repository}.`)
    } else if (result.how === "present") {
      console.log(`${result.image} for ${profile.repository} is up to date.`)
    }
  }
  if (current.length === 0) console.log("No approved run profiles.")
  return failed === 0 ? 0 : 1
}

// The fake service of the UI work. Optional variables change what a run of
// the `echo` fixture agent plays:
//   LISTEN_PORT     the port (the default is 3000).
//   FAKE_RECORDING  a recording of tests/fixtures/sdk with the tools of that
//                   agent. `echo-read` (the default) is 2 steps, `notes-plan`
//                   is 12 steps, enough to fold the earlier ones.
//   FAKE_DELAY_MS   milliseconds between two messages (the default is 30).
//                   A larger value keeps a run live for longer.
//   FAKE_DELTA_DELAY_MS  the same for the text and thinking deltas only
//                   (the default is FAKE_DELAY_MS).
async function dev(): Promise<void> {
  const { z } = await import("zod")
  const { startFakeService } = await import("../scripts/fake-service")
  const env = z
    .object({
      LISTEN_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
      FAKE_RECORDING: z
        .string()
        .regex(/^[a-z0-9.-]+$/)
        .default("echo-read"),
      FAKE_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(30),
      FAKE_DELTA_DELAY_MS: z.coerce
        .number()
        .int()
        .min(0)
        .max(60_000)
        .optional(),
    })
    .parse(process.env)
  // The signal handlers come first. A stop that arrives while the service
  // starts waits for the start, then stops it, so the exit code stays 0.
  let stopping = false
  type FakeService = Awaited<ReturnType<typeof startFakeService>>
  const state: { service?: FakeService } = {}
  const stopAndExit = async (service: FakeService) => {
    await service.stop()
    process.exit(0)
  }
  const stop = () => {
    if (stopping) return
    stopping = true
    if (state.service) void stopAndExit(state.service)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  const started = await startFakeService({
    port: env.LISTEN_PORT,
    recording: env.FAKE_RECORDING,
    delayMs: env.FAKE_DELAY_MS,
    deltaDelayMs: env.FAKE_DELTA_DELAY_MS,
    runsToken: process.env.RUNS_API_TOKEN,
    ticketsToken: process.env.TICKETS_API_TOKEN,
  })
  state.service = started
  if (stopping) return stopAndExit(started)
  console.log(`Service at ${started.url}`)
  // Each /api/ route needs a credential: this link gives the browser one.
  console.log(`Sign in at ${started.signInUrl}`)
}

// runs, reminders and tickets are the client commands. They call the service over HTTP
// and import no npm package, so they work from an install with no
// node_modules (platform/runs/no-packages.test.ts). Every other command is a
// host command: it opens the database, loads the agents or runs podman, so it
// needs the npm packages of the service's own install.

// Every host command imports zod (through config.ts, define or dev), so an
// install where it does not resolve has no packages.
function hasPackages(): boolean {
  try {
    Bun.resolveSync("zod", import.meta.dir)
    return true
  } catch {
    return false
  }
}

/** The host command that `args` names, or undefined for none. */
function hostCommand(
  args: readonly string[],
): (() => Promise<number | null>) | undefined {
  const [name, ...tail] = args
  const none = tail.length === 0
  if (name === "start" && none) return () => start().then(() => null)
  if (name === "check" && none) return check
  if (name === "test") return () => test(tail)
  if (name === "types" && none) return types
  if (name === "migrate" && none) return migrateCommand
  if (name === "store") return () => store(tail)
  if (name === "pair") return () => access("pair", tail)
  if (name === "devices") return () => access("devices", tail)
  if (name === "model-picks") return () => modelPicks(tail)
  if (name === "blocked") return () => blocked(tail)
  if (name === "reset") return () => reset(tail)
  if (name === "sandbox" && tail[0] === "ensure" && tail.length === 1) {
    return () => sandboxEnsure(false)
  }
  if (
    name === "sandbox" &&
    tail[0] === "ensure" &&
    tail[1] === "--profiles" &&
    tail.length === 2
  ) {
    return () => sandboxEnsure(true)
  }
  if (name === "sandbox" && tail[0] === "build") {
    return () => sandboxBuild(tail.slice(1))
  }
  if (name === "dev" && none) return () => dev().then(() => null)
  return undefined
}

/**
 * Runs one command. Returns the exit code, or null for a command that keeps
 * serving until a signal stops it.
 */
async function runCommand(args: readonly string[]): Promise<number | null> {
  const [command, ...rest] = args
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(usage)
    return 0
  }
  if (command === "runs") return runs(rest)
  if (command === "reminders") return reminders(rest)
  if (command === "tickets") return tickets(rest)
  const host = hostCommand(args)
  if (host === undefined) {
    console.error(usage)
    return 1
  }
  if (!hasPackages()) {
    console.error(
      `agents ${command} needs the npm packages of the service's own install, and this install has none. Run it on the service host. Here, only "tiller runs", "tiller reminders" and "tiller tickets" work.`,
    )
    return 1
  }
  withoutAutoInstall()
  return host()
}

if (import.meta.main) {
  try {
    const code = await runCommand(process.argv.slice(2))
    if (code !== null) process.exitCode = code
  } catch (error) {
    console.error(message(error))
    process.exit(1)
  }
}
