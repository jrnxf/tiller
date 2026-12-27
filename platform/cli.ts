#!/usr/bin/env bun
// The `tiller` command.
//
// Every file of the app itself (the migrations, the built UI) resolves from
// the place of its module, never from the working folder.
//
// Each command imports its module when it runs, so `tiller --help` loads
// nothing, and `start` does not load the fake service.

const usage = `Usage: tiller <command>

Commands:
  start                  Run the service
  migrate                Apply the database migrations
  pair [--runner]        Make a one-time pairing for a new device, or a runner with --runner
  devices list|remove    List the paired devices and runners, or remove one by its id
  reset [--all --yes]    Show what the database holds, or delete it all with --all --yes
  dev                    Run the app on a throwaway database. No key is needed

Run each command in the service's own install, with its npm packages.`

/**
 * Starts Bun again in this process with the auto-install of Bun off: the
 * process id, the streams and the environment stay, so systemd and a signal
 * see one process. With it on, Bun fetches an import that it does not find
 * from npm, such as an optional package of a dependency. Only a flag at the
 * start of Bun turns it off. The command sets the flag itself, so no unit
 * file, script or shell can leave it out.
 */
function withoutAutoInstall(): void {
  if (process.execArgv.includes("--no-install")) return
  if (process.execve === undefined) {
    throw new Error(
      "This Bun has no process.execve. Install Bun 1.4.5 or later.",
    )
  }
  process.execve(
    process.execPath,
    [
      process.execPath,
      "--no-install",
      ...process.execArgv,
      ...process.argv.slice(1),
    ],
    process.env,
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function start(): Promise<void> {
  const { startService, stopOnSignals } = await import("./main")
  const service = await startService({ env: process.env })
  console.log(`Service at ${service.url}`)
  stopOnSignals(service)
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

// The app on a throwaway Postgres, for the UI work. LISTEN_PORT is the port
// (the default is 3000).
async function dev(): Promise<void> {
  const { z } = await import("zod")
  const { startFakeService } = await import("../scripts/fake-service")
  const env = z
    .object({
      LISTEN_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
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
  const started = await startFakeService({ port: env.LISTEN_PORT })
  state.service = started
  if (stopping) return stopAndExit(started)
  console.log(`Service at ${started.url}`)
  // Each /api/ route needs a credential: this link gives the browser one.
  console.log(`Sign in at ${started.signInUrl}`)
}

/** The command that `args` names, or undefined for none. */
function commandOf(
  args: readonly string[],
): (() => Promise<number | null>) | undefined {
  const [name, ...tail] = args
  const none = tail.length === 0
  if (name === "start" && none) return () => start().then(() => null)
  if (name === "migrate" && none) return migrateCommand
  if (name === "pair") return () => access("pair", tail)
  if (name === "devices") return () => access("devices", tail)
  if (name === "reset") return () => reset(tail)
  if (name === "dev" && none) return () => dev().then(() => null)
  return undefined
}

/**
 * Runs one command. Returns the exit code, or null for a command that keeps
 * serving until a signal stops it.
 */
async function runCommand(args: readonly string[]): Promise<number | null> {
  const [name] = args
  if (name === "--help" || name === "-h" || name === "help") {
    console.log(usage)
    return 0
  }
  const command = commandOf(args)
  if (command === undefined) {
    console.error(usage)
    return 1
  }
  withoutAutoInstall()
  return command()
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
