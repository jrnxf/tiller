// The service (spec 4, 5.5). It loads the agents of `agents/`, applies the
// migrations, takes the queue lock, recovers the runs that the last process
// left in `running`, and then serves the API and the UI. From the start, the
// sweeper removes what runs left in Podman (M4 6.6).
//
//   tiller start           (platform/cli.ts)
//
// With the relay settings (M2 spec 5.2), the puller reads the queue of the
// relay beside the queue worker.
//
// SIGTERM and SIGINT are the stop for a deploy: the queue stops, the live
// streams die at once and their runs stay in `running`, and the next start
// resumes them from the store. A kill with no stop goes the same way, as
// recover() reads only the store.

import { join, resolve } from "node:path"

import { watchCredentialRemovals } from "./access/connections"
import { createAttachments } from "./attachments/service"
import { createAttachmentStore } from "./attachments/store"
import {
  startAttachmentSweeper,
  type AttachmentSweeper,
} from "./attachments/sweep"
import { startRunTracker, type RunTracker } from "./automations/track"
import { isOverBudget } from "./budget/enforce"
import { loadConfig, type Env } from "./config"
import { createCanceller } from "./controls/cancel"
import { readAutomationLimits } from "./db/automation-settings"
import { readRunCounts } from "./db/machine"
import { migrate } from "./db/migrate"
import { createDb, ping, type Db } from "./db/pool"
import { listProfileHashesInUse } from "./db/profile-images"
import {
  listenTicketChanges,
  type TicketChangeListener,
} from "./db/ticket-changes"
import { createGitHubGraphQL } from "./github/app"
import { createGitHubClient } from "./github/app"
import { engineRoutes } from "./http/engine-routes"
import { handoffOf } from "./http/routes/run-extras"
import { startServer, type HttpServer } from "./http/server"
import {
  createHubFileStore,
  startHubFileSweeper,
  type HubFileSweeper,
} from "./hub/files"
import { createLineServer, type LineServer } from "./hub/line"
import { startMachineSampler, type MachineSampler } from "./machine/health"
import { createModelPicker } from "./model-pick/router"
import { createSdkRouterCall } from "./model-pick/sdk-call"
import { createModelProxy, type ModelProxy } from "./model-proxy"
import { startNotifier, type Notifier } from "./notify/notifier"
import { startThreadPush, type ThreadPushWatch } from "./notify/thread-push"
import { createRunWatchers } from "./notify/watchers"
import { createWebPushChannel } from "./notify/web-push"
import { createProfileHeads, type ProfileHeads } from "./profile/heads"
import { createProfileImages } from "./profile/image"
import { loadRegistry } from "./registry"
import { createMarkLookup, type MarkLookup } from "./repo/marks"
import { createMirrors } from "./repo/mirror"
import {
  createCredentialHealth,
  type CredentialHealth,
} from "./runs/credential-health"
import {
  createExecutor,
  type Executor,
  type RecoverReport,
} from "./runs/executor"
import { pullReaderOf } from "./runs/pull-states"
import { createSkillLists } from "./runs/skills"
import { createSdkRunner } from "./runtime/sdk-runner"
import { PostgresSessionStore } from "./runtime/session-store"
import { createEgress, createPodmanSandbox } from "./sandbox"
import { sandboxStartProblems } from "./sandbox/image-fit"
import { killOrderProblem } from "./sandbox/kill-order"
import { podmanProfileImageDeps } from "./sandbox/podman-profile-image"
import { startSweeper, type Sweeper } from "./sandbox/sweeper"
import { createTitler, type Titler } from "./threads/titles"
import { publishTicketChange } from "./tickets/changes"
import {
  createGitHubSpecClient,
  createGitHubTicketReader,
} from "./tickets/github"
import { engineTasks } from "./triggers/engine-tasks"
import { startTriggers, type Triggers } from "./triggers/queue"
import {
  relayOff,
  startRelayPuller,
  type RelayPuller,
  type RelayState,
} from "./triggers/relay"
import { receiveForAgents } from "./triggers/webhook-agents"

import type { query } from "@anthropic-ai/claude-agent-sdk"

import type { ChannelListener } from "./db/listen"
import type { NotificationChannel } from "./notify/channel"

export type ServiceOptions = {
  /** The env of the service. platform/config.ts names the variables. */
  env: Env
  /** The folder of the agent files. */
  agentsDir: string
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /**
   * The query function of the SDK. Only a live test passes one: on a
   * machine with no setup token, it takes the credential out of the env.
   */
  query?: typeof query
  /** The claude binary. The tests pass a fake. */
  executable?: string
  /**
   * The queue API of the puller. The default is the Cloudflare API. The
   * tests pass a server on the test machine.
   */
  relayApiBase?: string
  log?: (line: string) => void
}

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
  const registry = await loadRegistry(options.agentsDir, options.env)
  for (const { id } of registry.agents()) {
    const missing = registry.missingEnv?.(id) ?? []
    if (missing.length > 0) {
      log(`The agent ${id} is broken. Not set: ${missing.join(", ")}.`)
    }
  }
  const db = createDb(config.databaseUrl)
  let executor: Executor | undefined
  let credentialHealth: CredentialHealth | undefined
  let triggers: Triggers | undefined
  let server: HttpServer | undefined
  let sampler: MachineSampler | undefined
  let notifier: Notifier | undefined
  let relay: RelayPuller | undefined
  let sweeper: Sweeper | undefined
  let attachmentSweeper: AttachmentSweeper | undefined
  let hubFileSweeper: HubFileSweeper | undefined
  let markLookup: MarkLookup | undefined
  let ticketChanges: TicketChangeListener | undefined
  let accessRemovals: ChannelListener | undefined
  let modelProxy: ModelProxy | undefined
  let titles: Titler | undefined
  try {
    // Podman starts only for an agent with a workspace (M4 6.2). The proxy
    // and skill folders must outlive a reboot, so they sit in the data dir.
    // The images of the approved run profiles (run profile 3.6).
    const profileImages = createProfileImages(
      podmanProfileImageDeps({ instance: config.sandbox.instance }),
    )
    const sandbox = createPodmanSandbox({
      instance: config.sandbox.instance,
      skillsDir: join(resolve(config.dataDir), "skills"),
      memoryTotalMb: config.sandbox.memoryTotalMb,
    })
    // Once, at the start: these reads stay fixed until a restart.
    if (registry.agents().some((agent) => agent.workspace !== undefined)) {
      for (const line of sandboxStartProblems()) log(line)
      // Runs start with it, but a memory kill can take claude.
      const killOrder = killOrderProblem()
      if (killOrder !== null) log(killOrder)
      // The pool takes a changed SANDBOX_MEMORY_TOTAL_MB here, before a run.
      const pool = await sandbox.poolProblem()
      if (pool !== null) log(pool)
    }
    const egressDir = join(resolve(config.dataDir), "egress")
    const egress = createEgress({
      dir: egressDir,
      instance: config.sandbox.instance,
    })
    // The model proxy holds the plan token and the API key, so `claude` in
    // the sandbox never sees them (M4 6.11). Its socket sits in the socket
    // folder of the egress of the run, which the container mounts.
    modelProxy = createModelProxy({
      dir: egressDir,
      db,
      credentials: { planToken: config.planToken, apiKey: config.apiKey },
      log,
      // A refused request, the cost from the records and the plan windows
      // write lines into the transcript of the run.
      onLine: (runId, line) => executor?.serviceLine(runId, line),
    })
    // One GitHub App for all agents (M4 6.7). The mirror fetches with a read
    // token for the repository of the run.
    const github =
      config.githubApp === undefined
        ? undefined
        : createGitHubClient(config.githubApp)
    // The owner authors each commit of `pr.open`, and the bot user of the
    // App commits it. The config needs the App for the owner identity.
    const commitIdentity =
      github === undefined || config.commitAuthor === undefined
        ? undefined
        : { author: config.commitAuthor, committer: github.botUser }
    // The run profiles of the repositories (run profile spec 3.2). A run
    // that fetches the head of the default branch makes it look for a
    // changed profile. It reads through the mirrors, so it is made after.
    let profileHeads: ProfileHeads | undefined
    // One instance: the executor and the sweeper share its turn of each mirror.
    const mirrors = createMirrors({
      dir: join(resolve(config.dataDir), "mirrors"),
      // Each git command that reads a bundle of a workspace runs with a
      // memory and a processor limit (M4 6.7). The host is Linux.
      gitScope: process.platform === "linux" ? "systemd" : "none",
      ...(github === undefined
        ? {}
        : {
            token: (repository, signal) =>
              github.token(repository, { read: "contents" }, signal),
            refused: (repository, token) =>
              github.forget(repository, { read: "contents" }, token),
          }),
      onHead: (repository, commit) => profileHeads?.seen(repository, commit),
      log,
    })
    profileHeads = createProfileHeads({
      db,
      mirrors,
      poolMb: config.sandbox.memoryTotalMb,
      images: profileImages,
      log,
    })
    // One store for the service, so its count of the bytes in flight sees
    // every upload (interactive session spec 4.3).
    const attachments = createAttachments({
      db,
      registry,
      sandbox,
      log,
      store: createAttachmentStore({
        db,
        dataDir: resolve(config.dataDir),
        minFreeDiskGb: config.sandbox.minFreeDiskGb,
      }),
    })
    // The routes and the executor share the lists of the live runs.
    const skills = createSkillLists({ db, registry, mirrors, log })
    // The router of the model pick (model pick spec 5): one model call on
    // the host with the credential of the agent's pool.
    const hostCall = createSdkRouterCall({
      dataDir: resolve(config.dataDir),
      credentials: { planToken: config.planToken, apiKey: config.apiKey },
      sourceEnv: options.env,
      ...(options.query === undefined ? {} : { query: options.query }),
      ...(options.executable === undefined
        ? {}
        : { executable: options.executable }),
    })
    const pickModel = createModelPicker({ db, log, call: hostCall })
    // The title calls of the threads (needs-you sidebar, issue 05): the same
    // one-shot call on the host, off the path of each run.
    const titler = createTitler({
      db,
      log,
      call: hostCall,
      // No title call while the budget holds the run or the agent spent
      // its budget: a title spends from the same budget.
      mayCall: async (agentId, runId) => {
        if (runId !== undefined && executor?.hold(runId)?.layer === "budget")
          return false
        const agent = registry.getAgent(agentId)
        return agent === undefined || !(await isOverBudget(db, agent))
      },
    })
    titles = titler
    // The paused pools of the credential health spec. The recovery reads
    // the open pauses before a run can start.
    credentialHealth = createCredentialHealth({
      db,
      credentials: { planToken: config.planToken, apiKey: config.apiKey },
      log,
    })
    executor = createExecutor({
      db,
      credentialHealth,
      publicOrigin: config.publicOrigin,
      pushOn: config.push !== undefined,
      registry,
      pickModel,
      liveRunLimit: config.liveRunLimit,
      log,
      sandbox,
      egress,
      profileImages,
      modelProxy,
      mirrors,
      attachments,
      skills,
      ...(github === undefined ? {} : { github }),
      ...(commitIdentity === undefined ? {} : { commitIdentity }),
      sandboxLimits: config.sandbox,
      // The sweeper starts after the recovery, so the call finds it late.
      // Before it starts, its first pass does the same removal.
      onDiskHold: async () => (await sweeper?.freeDisk()) ?? 0,
      budget: {
        planCeiling: config.planCeiling,
        agentPlanUsdPerWeek: config.agentPlanUsdPerWeek,
        apiCreditMonthlyUsd: config.apiCreditMonthlyUsd,
      },
      runner: createSdkRunner({
        sessionStore: new PostgresSessionStore(db),
        // The work dirs must not move with the cwd: the store key derives
        // from the cwd of each agent.
        dataDir: resolve(config.dataDir),
        credentials: { planToken: config.planToken, apiKey: config.apiKey },
        sourceEnv: options.env,
        query: options.query,
        executable: options.executable,
      }),
    })
    // The title job hears each run before the triggers and the recovery
    // start a run.
    titler.listen(executor)
    // The notifications of spec 5.12. The notifier listens before the
    // triggers and the recovery start, so a recovered run that fails or asks
    // an approval at once sends its push. With no VAPID keys push is off.
    // The puller sends its notices through the same channel.
    // A push about a run that a page has in view only covers that page.
    const watchers = createRunWatchers()
    const channel: NotificationChannel | undefined =
      config.push === undefined
        ? undefined
        : createWebPushChannel({
            db,
            vapid: config.push,
            origin: config.publicOrigin,
            log,
            watchers,
          })
    if (channel !== undefined) {
      notifier = startNotifier({
        source: executor,
        channel,
        log,
        handoffOf: (run) => handoffOf(run, registry),
        credentialHealth,
      })
    }
    // The lock comes before the recovery: a second process must not resume
    // the runs that the first one runs. The recovery comes before the first
    // slot: a due slot must not take the live slot of a recovered run.
    const live = executor
    const health = credentialHealth
    // One reader for the routes and the dispatcher, so they share tokens.
    const ticketGraphQL =
      config.githubApp && createGitHubGraphQL(config.githubApp)
    const ticketReader =
      ticketGraphQL && createGitHubTicketReader(ticketGraphQL)
    const tickets =
      ticketReader && config.githubOwnerLogin !== undefined
        ? {
            reader: ticketReader,
            specs:
              github === undefined || ticketGraphQL === undefined
                ? undefined
                : createGitHubSpecClient(ticketGraphQL, github),
            executor,
            ownerLogin: config.githubOwnerLogin,
            channel,
            pickModel,
          }
        : undefined
    if (
      tickets === undefined &&
      registry
        .agents()
        .some((agent) => agent.triggers.some((t) => t.kind === "tickets"))
    ) {
      log(
        "An agent has a tickets trigger, but GITHUB_OWNER_LOGIN or the GitHub App is not set, so the dispatcher claims no ticket.",
      )
    }
    const recovery: { report?: RecoverReport } = {}
    // The queue starts before the line of the runners. A command that a fire
    // stores before then goes out when the line of its runner opens.
    let line: LineServer | undefined
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      engine: engineTasks({
        db,
        registry,
        executor,
        tickets,
        ...(ticketReader === undefined
          ? {}
          : { pullReader: pullReaderOf(ticketReader) }),
        log,
      }),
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
      beforeSlots: async () => {
        await health.recover()
        recovery.report = await live.recover()
      },
    })
    const report = recovery.report
    if (report === undefined) throw new Error("The recovery did not run.")
    if (report.recovered.length > 0) {
      log(`Recovering ${report.recovered.length} run(s) that were running.`)
    }
    // A restart is how the owner puts in a new token, so each paused pool
    // gets a check now. It runs after the recovery, so the resume finds the
    // recovered runs, and it does not hold up the start of the service.
    void health.checkAll()
    // After the lock and the recovery: a second process must not remove the
    // sandboxes of the first one.
    sweeper = startSweeper({
      db,
      sandbox,
      egress,
      mirrors,
      keepDays: config.sandbox.keepDays,
      minFreeDiskGb: config.sandbox.minFreeDiskGb,
      hasWorkspaceAgent: () =>
        registry.agents().some((agent) => agent.workspace !== undefined),
      log,
      onWorkspaceChange: (runId) => executor?.workspaceChanged(runId),
      profileImages: {
        images: profileImages,
        // The current profiles and the profiles of the live and kept
        // workspaces, so a resume finds its image.
        hashesInUse: () => listProfileHashesInUse(db),
      },
    })
    // After the recovery too: a recovered run may still read its files.
    attachmentSweeper = startAttachmentSweeper({
      db,
      store: attachments.store,
      keepDays: config.sandbox.keepDays,
      log,
    })
    // After the recovery, as a slot: a message must not take the live slot
    // of a recovered run. With no relay settings the service works as V1.
    if (config.relay !== undefined) {
      const deps = {
        registry,
        db,
        executor,
        webhookSecrets: config.webhookSecrets,
        ownerLogin: config.githubOwnerLogin,
        ...(tickets === undefined
          ? {}
          : { tickets: { canceller: createCanceller({ db, executor }) } }),
        log,
      }
      relay = startRelayPuller({
        relay: config.relay,
        receive: (delivery) => receiveForAgents(deps, delivery),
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
      runCounts: () => readRunCounts(db),
      version,
      log,
    })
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
        engine: engineRoutes({
          config,
          registry,
          db,
          executor,
          sandbox,
          log,
          ticketReader,
          closesSpecs: tickets?.specs !== undefined,
          pickModel,
          titles,
          channel,
          watchers,
          attachments,
          skills,
          credentialHealth,
          profiles: profileHeads,
          profileImages,
          ...(github === undefined ? {} : { github }),
        }),
      },
      staticDir: options.staticDir,
    })
    hubFileSweeper = startHubFileSweeper({ store: hubFiles, log })
    // The CLI writes ticket lists in its own process, so the live stream
    // hears each change through Postgres.
    ticketChanges = listenTicketChanges(
      config.databaseUrl,
      publishTicketChange,
      { log },
    )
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
      executor,
      triggers,
      server,
      threadPush,
      runTracker,
      sampler,
      notifier,
      relay,
      sweeper,
      attachmentSweeper,
      hubFileSweeper,
      markLookup,
      ticketChanges,
      accessRemovals,
      modelProxy,
      credentialHealth,
      titles,
      recovered: report.recovered,
    })
  } catch (error) {
    await ticketChanges?.stop().catch(() => undefined)
    await accessRemovals?.stop().catch(() => undefined)
    await relay?.stop().catch(() => undefined)
    notifier?.stop()
    credentialHealth?.close()
    await sweeper?.stop().catch(() => undefined)
    await attachmentSweeper?.stop().catch(() => undefined)
    await hubFileSweeper?.stop().catch(() => undefined)
    await markLookup?.stop().catch(() => undefined)
    await sampler?.stop().catch(() => undefined)
    await triggers?.stop().catch(() => undefined)
    await executor?.suspend().catch(() => undefined)
    await server?.stop().catch(() => undefined)
    await titles?.close().catch(() => undefined)
    // The cost records that wait go to the database before it closes.
    await modelProxy?.flush().catch(() => undefined)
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
  executor: Executor
  triggers: Triggers
  server: HttpServer
  sampler?: Pick<MachineSampler, "stop">
  notifier?: Pick<Notifier, "stop">
  threadPush?: Pick<ThreadPushWatch, "stop">
  runTracker?: Pick<RunTracker, "stop">
  relay?: RelayPuller
  sweeper?: Pick<Sweeper, "stop">
  attachmentSweeper?: Pick<AttachmentSweeper, "stop">
  hubFileSweeper?: Pick<HubFileSweeper, "stop">
  markLookup?: Pick<MarkLookup, "stop">
  ticketChanges?: Pick<TicketChangeListener, "stop">
  accessRemovals?: Pick<ChannelListener, "stop">
  modelProxy?: Pick<ModelProxy, "flush">
  credentialHealth?: Pick<CredentialHealth, "close">
  titles?: Pick<Titler, "close">
  recovered: string[]
}): Service {
  const {
    db,
    executor,
    triggers,
    server,
    sampler,
    notifier,
    threadPush,
    relay,
    sweeper,
    attachmentSweeper,
    markLookup,
    ticketChanges,
    modelProxy,
  } = parts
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
        await attempt(async () => notifier?.stop())
        await attempt(async () => threadPush?.stop())
        await attempt(async () => parts.runTracker?.stop())
        parts.credentialHealth?.close()
        // A new run gets 503 from here. The live runs write to the pool, so
        // the pool closes after them.
        const held = await attempt(() => executor.suspend())
        await attempt(() => server.stop())
        await attempt(async () => ticketChanges?.stop())
        await attempt(async () => parts.accessRemovals?.stop())
        // A sweep that is in flight reads the pool, so the pool closes after
        // it. The live runs let go first.
        await attempt(async () => sweeper?.stop())
        await attempt(async () => attachmentSweeper?.stop())
        await attempt(async () => parts.hubFileSweeper?.stop())
        // An open title call writes to the pool.
        await attempt(async () => parts.titles?.close())
        await attempt(async () => markLookup?.stop())
        // The cost records that wait in memory get one last write.
        await attempt(async () => modelProxy?.flush())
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
