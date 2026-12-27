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
  reminders <command>    Set, list, move and cancel the reminders of the service that runs now
  reset [--all] [--yes]  Delete the run history, or every table with --all
  dev                    Run the app on a throwaway database. No key is needed

reminders calls the service over HTTP, so it works on any machine.
The other commands work only in the service's own install, with its npm packages.`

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

// The reminder commands call the service over HTTP, so they need no
// database. They also import no npm package: a machine that is not the
// service host runs them from a copy of the source with no node_modules.
// TILLER_URL names the service on such a machine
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
  const started = await startFakeService({
    port: env.LISTEN_PORT,
    runsToken: process.env.RUNS_API_TOKEN,
  })
  state.service = started
  if (stopping) return stopAndExit(started)
  console.log(`Service at ${started.url}`)
  // Each /api/ route needs a credential: this link gives the browser one.
  console.log(`Sign in at ${started.signInUrl}`)
}

// reminders is the client command. It calls the service over HTTP and imports
// no npm package, so it works from an install with no node_modules
// (platform/reminders/no-packages.test.ts). Every other command is a host command:
// it needs the npm packages of the service's own install.

// Every host command imports zod (through config.ts or dev), so an install
// where it does not resolve has no packages.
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
  const [command, ...rest] = args
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(usage)
    return 0
  }
  if (command === "reminders") return reminders(rest)
  const host = hostCommand(args)
  if (host === undefined) {
    console.error(usage)
    return 1
  }
  if (!hasPackages()) {
    console.error(
      `tiller ${command} needs the npm packages of the service's own install, and this install has none. Run it on the service host. Here, only "tiller reminders" works.`,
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
