// The service (spec 4, 5.5). It applies the migrations, takes the queue lock,
// and serves the API and the UI. With an agents folder it also starts the
// agents in code (./engine.ts): it recovers the runs that the last process
// left in `running`, and the sweeper removes what runs left in Podman
// (M4 6.6). With none it starts no part of them.
//
//   tiller start           (platform/cli.ts)
//
// With the relay settings (M2 spec 5.2), the puller reads the queue of the
// relay beside the queue worker.
//
// The order of the start. A part marked (engine) is a part of the agents in
// code, and a service with no engine leaves it out:
//  1. the config, the migrations and the database
//  2. (engine) the agent files, the sandbox, the executor and its helpers, the
//     push channel, the notifier and the ticket parts
//  3. the queue: its lock, then (engine) the recovery of the credential pauses
//     and of the runs, then its first slot
//  4. (engine) the check of the paused pools, the two sweepers
//  5. the puller of the relay (with an engine only), the machine sampler, the
//     mark lookup
//  6. the line of the runners, the server, the sweep of the hub files
//  7. (engine) the listener of ticket changes
//  8. the watch of removed credentials, the push of runner threads, the run
//     tracker of automations
//
// The order of the stop:
//  1. the puller, the queue, the machine sampler
//  2. (engine) the notifier
//  3. the push of runner threads, the run tracker
//  4. (engine) the credential health, then the live runs
//  5. the server
//  6. (engine) the listener of ticket changes
//  7. the watch of removed credentials
//  8. (engine) the two sweepers
//  9. the sweep of the hub files
// 10. (engine) the title calls
// 11. the mark lookup
// 12. (engine) the cost records of the model proxy
// 13. the database
//
// A start that fails stops what it started, in the order of the `catch` of
// startService. An engine that fails in step 2 stops its own parts.
//
// SIGTERM and SIGINT are the stop for a deploy: the queue stops, the live
// streams die at once and their runs stay in `running`, and the next start
// resumes them from the store. A kill with no stop goes the same way, as
// recover() reads only the store.

import { resolve } from "node:path"

import { watchCredentialRemovals } from "./access/connections"
import { startRunTracker, type RunTracker } from "./automations/track"
import { loadConfig, type Env } from "./config"
import { readAutomationLimits } from "./db/automation-settings"
import { readRunCounts } from "./db/machine"
import { migrate } from "./db/migrate"
import { createDb, ping, type Db } from "./db/pool"
import {
  createEngine,
  type Engine,
  type EngineOptions,
  type EngineStops,
} from "./engine"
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
import { createMarkLookup, type MarkLookup } from "./repo/marks"
import { startTriggers, type Triggers } from "./triggers/queue"
import {
  relayOff,
  startRelayPuller,
  type RelayPuller,
  type RelayState,
} from "./triggers/relay"

import type { ChannelListener } from "./db/listen"
import type { RunWatchers } from "./notify/channel"

export type ServiceOptions = {
  /** The env of the service. platform/config.ts names the variables. */
  env: Env
  /**
   * The folder of the agent files. With none, the service starts no part of
   * the agents in code.
   */
  agentsDir?: string
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /**
   * The queue API of the puller. The default is the Cloudflare API. The
   * tests pass a server on the test machine.
   */
  relayApiBase?: string
  log?: (line: string) => void
} & Pick<EngineOptions, "query" | "executable">

export type Service = {
  readonly url: string
  /** The runs that the start recovered, for the log and the tests. */
  readonly recovered: readonly string[]
  /** The state of the puller, for the Relay card. Off with no relay settings. */
  relay(): RelayState
  /**
   * The stop for a deploy. It resolves when the live runs let go and the
   * connections are closed. Returns the runs that stay in `running`.
   */
  stop(): Promise<string[]>
}

/**
 * How long a stop may take before the process exits anyway. A stop kills
 * each child at once and the SDK sends SIGTERM 2 s after that, so a stop
 * takes about 2 to 3 s (the SDK runner tests measure it). The bound is 10 s:
 * room for the database writes of the last events, and far under the 90 s
 * that systemd waits before its SIGKILL. An exit at the bound loses no run,
 * as the runs are in `running` and the next start recovers them.
 */
export const stopBoundMs = 10_000

export async function startService(options: ServiceOptions): Promise<Service> {
  const log = options.log ?? ((line: string) => console.warn(line))
  const config = loadConfig(options.env)
  // The migrations run first, so a broken agent file never holds back a
  // migration. Then a missing folder or a broken agent file stops the start.
  await migrate(config.databaseUrl)
  const db = createDb(config.databaseUrl)
  let engine: Engine | undefined
  let triggers: Triggers | undefined
  let server: HttpServer | undefined
  let sampler: MachineSampler | undefined
  let relay: RelayPuller | undefined
  let hubFileSweeper: HubFileSweeper | undefined
  let markLookup: MarkLookup | undefined
  let accessRemovals: ChannelListener | undefined
  try {
    // With no VAPID keys push is off.
    const openChannel = (watchers?: Pick<RunWatchers, "watched">) =>
      config.push === undefined
        ? undefined
        : createWebPushChannel({
            db,
            vapid: config.push,
            origin: config.publicOrigin,
            log,
            watchers,
          })
    if (options.agentsDir !== undefined) {
      engine = await createEngine({
        config,
        env: options.env,
        agentsDir: options.agentsDir,
        db,
        openChannel,
        query: options.query,
        executable: options.executable,
        log,
      })
    }
    const channel = engine === undefined ? openChannel() : engine.channel
    // The lock comes before the recovery: a second process must not resume
    // the runs that the first one runs.
    // The queue starts before the line of the runners. A command that a fire
    // stores before then goes out when the line of its runner opens.
    let line: LineServer | undefined
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      ...engine?.queue,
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
    const recovered = engine?.queueStarted() ?? []
    // After the recovery, as a slot: a message must not take the live slot
    // of a recovered run. With no relay settings the service works as V1.
    // With no engine nothing receives a message, so the puller stays off and
    // each message waits in the queue.
    if (config.relay !== undefined && engine === undefined) {
      log("The relay settings are set, and no part reads the relay yet.")
    } else if (config.relay !== undefined && engine !== undefined) {
      relay = startRelayPuller({
        relay: config.relay,
        receive: engine.receive,
        ready: () => ping(db),
        channel,
        log,
        apiBase: options.relayApiBase,
      })
    }
    const version = await readVersion()
    sampler = startMachineSampler({
      db,
      dataDir: config.dataDir,
      liveRunLimit: config.liveRunLimit,
      ...(engine === undefined ? {} : { runCounts: () => readRunCounts(db) }),
      version,
      log,
    })
    const github = engine?.github
    // The icon files of the repositories that threads name (needs-you
    // sidebar, issue 06). It needs the GitHub App.
    if (github !== undefined) {
      markLookup = createMarkLookup({ db, github })
      markLookup.start()
    }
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
        relay: () => relay?.state() ?? relayOff,
        log,
        channel,
        hubFiles,
        ...(markLookup === undefined ? {} : { markLookup }),
        ...(engine === undefined ? {} : { engine: engine.server() }),
      },
      staticDir: options.staticDir,
    })
    hubFileSweeper = startHubFileSweeper({ store: hubFiles, log })
    engine?.serverStarted()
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
      engine: engine?.stops,
      triggers,
      server,
      threadPush,
      runTracker,
      sampler,
      relay,
      hubFileSweeper,
      markLookup,
      accessRemovals,
      recovered,
    })
  } catch (error) {
    const stops = engine?.stops
    await stops?.ticketChanges().catch(() => undefined)
    await accessRemovals?.stop().catch(() => undefined)
    await relay?.stop().catch(() => undefined)
    stops?.notifier()
    stops?.credentialHealth()
    await stops?.sweeper().catch(() => undefined)
    await stops?.attachmentSweeper().catch(() => undefined)
    await hubFileSweeper?.stop().catch(() => undefined)
    await markLookup?.stop().catch(() => undefined)
    await sampler?.stop().catch(() => undefined)
    await triggers?.stop().catch(() => undefined)
    await stops?.runs().catch(() => undefined)
    await server?.stop().catch(() => undefined)
    await stops?.titles().catch(() => undefined)
    // The cost records that wait go to the database before it closes.
    await stops?.modelProxy().catch(() => undefined)
    await db.close().catch(() => undefined)
    throw error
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
  /** The parts of the agents in code. */
  engine?: EngineStops
  triggers: Triggers
  server: HttpServer
  sampler?: Pick<MachineSampler, "stop">
  threadPush?: Pick<ThreadPushWatch, "stop">
  runTracker?: Pick<RunTracker, "stop">
  relay?: RelayPuller
  hubFileSweeper?: Pick<HubFileSweeper, "stop">
  markLookup?: Pick<MarkLookup, "stop">
  accessRemovals?: Pick<ChannelListener, "stop">
  recovered: string[]
}): Service {
  const { db, engine, triggers, server, sampler, threadPush, relay } = parts
  let stopped: Promise<string[]> | undefined
  return {
    url: server.url,
    recovered: parts.recovered,
    relay: () => relay?.state() ?? relayOff,
    stop() {
      stopped ??= (async () => {
        // Each part stops, also when an earlier one failed: a part left
        // running would keep a claude child alive. The first error comes
        // out at the end.
        const errors: unknown[] = []
        const attempt = async <T>(work: () => Promise<T>) => {
          try {
            return await work()
          } catch (error) {
            errors.push(error)
            return undefined
          }
        }
        // The puller and the queue stop first, so no message and no slot
        // starts a run during the stop. The puller ends its batch while the
        // executor still takes runs, and leaves the rest in the queue.
        await attempt(async () => relay?.stop())
        await attempt(() => triggers.stop())
        await attempt(async () => sampler?.stop())
        await attempt(async () => engine?.notifier())
        await attempt(async () => threadPush?.stop())
        await attempt(async () => parts.runTracker?.stop())
        engine?.credentialHealth()
        // A new run gets 503 from here. The live runs write to the pool, so
        // the pool closes after them.
        const held = await attempt(async () => engine?.runs())
        await attempt(() => server.stop())
        await attempt(async () => engine?.ticketChanges())
        await attempt(async () => parts.accessRemovals?.stop())
        // A sweep that is in flight reads the pool, so the pool closes after
        // it. The live runs let go first.
        await attempt(async () => engine?.sweeper())
        await attempt(async () => engine?.attachmentSweeper())
        await attempt(async () => parts.hubFileSweeper?.stop())
        // An open title call writes to the pool.
        await attempt(async () => engine?.titles())
        await attempt(async () => parts.markLookup?.stop())
        // The cost records that wait in memory get one last write.
        await attempt(async () => engine?.modelProxy())
        await attempt(() => db.close())
        if (errors.length > 0) throw errors[0]
        return held ?? []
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
    log(`${signal}: stopping. The live runs resume at the next start.`)
    const bound = setTimeout(() => {
      log(
        `The stop took more than ${boundMs} ms. Exiting. The runs resume at the next start.`,
      )
      process.exit(1)
    }, boundMs)
    service.stop().then(
      (held) => {
        clearTimeout(bound)
        log(`Stopped. ${held.length} live run(s) stopped.`)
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
