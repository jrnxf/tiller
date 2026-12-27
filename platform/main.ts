// The service (spec 4, 5.5). It applies the migrations, takes the queue lock,
// and serves the API and the UI.
//
//   tiller start           (platform/cli.ts)
//
// The order of the start:
//  1. the config, the migrations, the database and the push channel
//  2. the queue, with its lock
//  3. the machine sampler
//  4. the line of the runners with the mark lookup, the server, the sweep of
//     the hub files
//  5. the watch of removed credentials, the push of runner threads, the run
//     tracker of automations
//
// The order of the stop:
//  1. the queue, the machine sampler
//  2. the push of runner threads, the run tracker
//  3. the server, with the line and the mark lookup
//  4. the watch of removed credentials, the sweep of the hub files
//  5. the database
//
// A start that fails stops what it started, in the order of the `catch` of
// startService.
//
// SIGTERM and SIGINT are the stop for a deploy. A kill with no stop is safe
// too: the next start releases the jobs of the dead queue.

import { existsSync } from "node:fs"
import { resolve } from "node:path"

import { watchCredentialRemovals } from "./access/connections"
import { startRunTracker, type RunTracker } from "./automations/track"
import { agentsFolder, loadConfig, type Env } from "./config"
import { readAutomationLimits } from "./db/automation-settings"
import { migrate } from "./db/migrate"
import { createDb, type Db } from "./db/pool"
import { startServer, type HttpServer } from "./http/server"
import {
  createHubFileStore,
  startHubFileSweeper,
  type HubFileSweeper,
} from "./hub/files"
import { createLineServer, type LineServer } from "./hub/line"
import { startMachineSampler, type MachineSampler } from "./machine/health"
import { startThreadPush, type ThreadPushWatch } from "./notify/thread-push"
import { createWebPushChannel } from "./notify/web-push"
import { startTriggers, type Triggers } from "./triggers/queue"
import { relayOff } from "./triggers/relay"

import type { ChannelListener } from "./db/listen"

export type ServiceOptions = {
  /** The env of the service. platform/config.ts names the variables. */
  env: Env
  /** The built UI. The default is web/dist. */
  staticDir?: string
  log?: (line: string) => void
}

export type Service = {
  readonly url: string
  /** The stop for a deploy. It resolves when the connections are closed. */
  stop(): Promise<void>
}

/**
 * How long a stop may take before the process exits anyway. It is far under
 * the 90 s that systemd waits before its SIGKILL. An exit at the bound loses
 * no job, as the next start releases the jobs of the dead queue.
 */
export const stopBoundMs = 10_000

export async function startService(options: ServiceOptions): Promise<Service> {
  const log = options.log ?? ((line: string) => console.warn(line))
  const config = loadConfig(options.env)
  await migrate(config.databaseUrl)
  const db = createDb(config.databaseUrl)
  let triggers: Triggers | undefined
  let server: HttpServer | undefined
  let sampler: MachineSampler | undefined
  let hubFileSweeper: HubFileSweeper | undefined
  let accessRemovals: ChannelListener | undefined
  try {
    noteUnread(options.env, config.relay !== undefined, log)
    // With no VAPID keys push is off.
    const channel =
      config.push === undefined
        ? undefined
        : createWebPushChannel({
            db,
            vapid: config.push,
            origin: config.publicOrigin,
            log,
          })
    // The queue starts before the line of the runners. A command that a fire
    // stores before then goes out when the line of its runner opens.
    let line: LineServer | undefined
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      channel,
      automations: {
        limits: () => readAutomationLimits(db),
        onMailboxChange: (runner, thread) => {
          line?.bus.publish(thread)
          line?.mailbox.kick(runner)
        },
        isWatched: (thread) => line?.isWatched(thread) ?? false,
      },
      log,
    })
    const version = await readVersion()
    sampler = startMachineSampler({
      db,
      dataDir: config.dataDir,
      version,
      log,
    })
    // One store for the routes and the sweep, so they share the lock of
    // each id (hub copy spec 5.10).
    const hubFiles = createHubFileStore({
      db,
      dataDir: resolve(config.dataDir),
      minFreeDiskGb: config.sandbox.minFreeDiskGb,
    })
    // The line of each runner (hub copy spec 5.2). The service makes it, so
    // the push of runner threads hears the writes of its copy.
    line = createLineServer({
      db,
      log: (message) => log(`line: ${message}`),
    })
    server = startServer({
      config,
      deps: {
        db,
        line,
        version,
        // The receive path is parked: no part starts the puller
        // (docs/specs/remove-agents-in-code/spec.md, section 4).
        relay: () => relayOff,
        log,
        channel,
        hubFiles,
      },
      staticDir: options.staticDir,
    })
    hubFileSweeper = startHubFileSweeper({ store: hubFiles, log })
    // `tiller devices remove` removes in its own process, so the service
    // hears each removal through Postgres and closes its streams.
    accessRemovals = watchCredentialRemovals({
      databaseUrl: config.databaseUrl,
      db,
      log,
    })
    // The push of runner threads (hub copy spec 5.11). It starts last: no
    // step after it can fail, and no await since the server started lets a
    // line write a copy before it listens. With no VAPID keys push is off.
    const threadPush =
      channel === undefined
        ? undefined
        : startThreadPush({ db, line, channel, log })
    // The history of the automations. It listens from here for the same
    // reason, and it reads each open run once at its start.
    const runTracker = startRunTracker({ db, bus: line.bus, log })
    return serviceOf({
      db,
      triggers,
      server,
      threadPush,
      runTracker,
      sampler,
      hubFileSweeper,
      accessRemovals,
    })
  } catch (error) {
    await accessRemovals?.stop().catch(() => undefined)
    await hubFileSweeper?.stop().catch(() => undefined)
    await sampler?.stop().catch(() => undefined)
    await triggers?.stop().catch(() => undefined)
    await server?.stop().catch(() => undefined)
    await db.close().catch(() => undefined)
    throw error
  }
}

/** Says at the start which settings of the host this version does not read. */
function noteUnread(env: Env, relay: boolean, log: (line: string) => void) {
  const agents = agentsFolder(env)
  if (env.TILLER_AGENTS || existsSync(agents)) {
    log(
      `This version runs no agents in code, so it does not read the agents folder ${agents}.`,
    )
  }
  if (relay) {
    log("The relay settings are set, and no part reads the relay yet.")
  }
}

// The version field of the package.json of the app, or null when it has none.
// The path is relative to this file, not to the working folder: in the project
// of an installer, the working folder holds the package.json of that project.
async function readVersion(): Promise<string | null> {
  try {
    const pkg: unknown = await Bun.file(
      resolve(import.meta.dir, "../package.json"),
    ).json()
    const version =
      typeof pkg === "object" && pkg !== null && "version" in pkg
        ? pkg.version
        : null
    return typeof version === "string" ? version : null
  } catch {
    return null
  }
}

/** The service over its parts. Exported for the test of the stop. */
export function serviceOf(parts: {
  db: Db
  triggers: Triggers
  server: HttpServer
  sampler?: Pick<MachineSampler, "stop">
  threadPush?: Pick<ThreadPushWatch, "stop">
  runTracker?: Pick<RunTracker, "stop">
  hubFileSweeper?: Pick<HubFileSweeper, "stop">
  accessRemovals?: Pick<ChannelListener, "stop">
}): Service {
  const { db, triggers, server, sampler, threadPush } = parts
  let stopped: Promise<void> | undefined
  return {
    url: server.url,
    stop() {
      stopped ??= (async () => {
        // Each part stops, also when an earlier one failed. The first error
        // comes out at the end.
        const errors: unknown[] = []
        const attempt = async (work: () => Promise<unknown>) => {
          try {
            await work()
          } catch (error) {
            errors.push(error)
          }
        }
        // The queue stops first, so no automation fires during the stop.
        await attempt(() => triggers.stop())
        await attempt(async () => sampler?.stop())
        await attempt(async () => threadPush?.stop())
        await attempt(async () => parts.runTracker?.stop())
        await attempt(() => server.stop())
        await attempt(async () => parts.accessRemovals?.stop())
        // A sweep that is in flight reads the pool, so the pool closes after
        // it.
        await attempt(async () => parts.hubFileSweeper?.stop())
        await attempt(() => db.close())
        if (errors.length > 0) throw errors[0]
      })()
      return stopped
    },
  }
}

/**
 * The stop for a deploy on SIGTERM and SIGINT: stops the service, and exits
 * at the end of the stop, or at the bound. A second signal does nothing.
 */
export function stopOnSignals(
  service: Pick<Service, "stop">,
  options: { boundMs?: number; log?: (line: string) => void } = {},
): void {
  const boundMs = options.boundMs ?? stopBoundMs
  const log = options.log ?? ((line: string) => console.warn(line))
  let stopping = false
  const stop = (signal: string) => {
    if (stopping) return
    stopping = true
    log(`${signal}: stopping.`)
    const bound = setTimeout(() => {
      log(`The stop took more than ${boundMs} ms. Exiting.`)
      process.exit(1)
    }, boundMs)
    service.stop().then(
      () => {
        clearTimeout(bound)
        log("Stopped.")
        process.exit(0)
      },
      (error: unknown) => {
        clearTimeout(bound)
        log(error instanceof Error ? error.message : String(error))
        process.exit(1)
      },
    )
  }
  process.on("SIGTERM", () => stop("SIGTERM"))
  process.on("SIGINT", () => stop("SIGINT"))
}
