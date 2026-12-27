// The agents in code, as one part of the service. `startService` of ./main.ts
// makes it with one call, and the service works with none. The removal of the
// agents in code deletes this file and that call
// (docs/specs/remove-agents-in-code/spec.md).
//
// The parts of the service start and stop between the parts of the engine, so
// the engine has a function for each point. The two orders are at the top of
// ./main.ts.

import { join, resolve } from "node:path"

import { createAttachments } from "./attachments/service"
import { createAttachmentStore } from "./attachments/store"
import {
  startAttachmentSweeper,
  type AttachmentSweeper,
} from "./attachments/sweep"
import { isOverBudget } from "./budget/enforce"
import { createCanceller } from "./controls/cancel"
import { listProfileHashesInUse } from "./db/profile-images"
import {
  listenTicketChanges,
  type TicketChangeListener,
} from "./db/ticket-changes"
import {
  createGitHubClient,
  createGitHubGraphQL,
  type GitHubClient,
} from "./github/app"
import { engineRoutes } from "./http/engine-routes"
import { handoffOf } from "./http/routes/run-extras"
import { createModelPicker } from "./model-pick/router"
import { createSdkRouterCall } from "./model-pick/sdk-call"
import { createModelProxy, type ModelProxy } from "./model-proxy"
import { startNotifier, type Notifier } from "./notify/notifier"
import { createRunWatchers } from "./notify/watchers"
import { createProfileHeads, type ProfileHeads } from "./profile/heads"
import { createProfileImages } from "./profile/image"
import { loadRegistry } from "./registry"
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
import { receiveForAgents } from "./triggers/webhook-agents"

import type { query } from "@anthropic-ai/claude-agent-sdk"

import type { Config, Env } from "./config"
import type { Db } from "./db/pool"
import type { ServerEngine } from "./http/server"
import type { NotificationChannel, RunWatchers } from "./notify/channel"
import type { TriggerOptions } from "./triggers/queue"
import type { RelayDelivery } from "./triggers/relay"
import type { ReceiveOutcome } from "./triggers/webhook"

export type EngineOptions = {
  config: Config
  /** The env of the service. An agent file names the keys that it reads. */
  env: Env
  /** The folder of the agent files. */
  agentsDir: string
  db: Db
  /**
   * Makes the push channel of the service, or none when push is off. A push
   * about a run skips a device that shows this run.
   */
  openChannel: (
    watchers: Pick<RunWatchers, "watched">,
  ) => NotificationChannel | undefined
  /**
   * The query function of the SDK. Only a live test passes one: on a
   * machine with no setup token, it takes the credential out of the env.
   */
  query?: typeof query
  /** The claude binary. The tests pass a fake. */
  executable?: string
  log: (line: string) => void
}

export type Engine = {
  /** What `openChannel` gave. */
  channel: NotificationChannel | undefined
  /** The GitHub App. Undefined when the config has none. */
  github: GitHubClient | undefined
  /** The tasks of the queue, and the recovery that runs before them. */
  queue: Required<Pick<TriggerOptions, "engine" | "beforeSlots">>
  /** The queue runs, so the recovery ended. Returns the recovered runs. */
  queueStarted(): string[]
  /** The receive steps of a delivery. */
  receive(delivery: RelayDelivery): Promise<ReceiveOutcome>
  /** The part of the server, for one start of it. */
  server(): ServerEngine
  serverStarted(): void
  stops: EngineStops
}

/**
 * The stop of each part. The service calls them in its own order. A part that
 * did not start has nothing to stop.
 */
export type EngineStops = {
  notifier(): void
  credentialHealth(): void
  /** Lets go of the live runs. Returns the runs that stay in `running`. */
  runs(): Promise<string[]>
  ticketChanges(): Promise<void>
  sweeper(): Promise<void>
  attachmentSweeper(): Promise<void>
  titles(): Promise<void>
  modelProxy(): Promise<void>
}

export async function createEngine(options: EngineOptions): Promise<Engine> {
  const { config, db, log } = options
  const registry = await loadRegistry(options.agentsDir, options.env)
  for (const { id } of registry.agents()) {
    const missing = registry.missingEnv?.(id) ?? []
    if (missing.length > 0) {
      log(`The agent ${id} is broken. Not set: ${missing.join(", ")}.`)
    }
  }
  let executor: Executor | undefined
  let credentialHealth: CredentialHealth | undefined
  let notifier: Notifier | undefined
  let sweeper: Sweeper | undefined
  let attachmentSweeper: AttachmentSweeper | undefined
  let ticketChanges: TicketChangeListener | undefined
  let modelProxy: ModelProxy | undefined
  let titles: Titler | undefined
  const stops: EngineStops = {
    notifier: () => notifier?.stop(),
    credentialHealth: () => credentialHealth?.close(),
    runs: async () => (await executor?.suspend()) ?? [],
    ticketChanges: async () => ticketChanges?.stop(),
    sweeper: async () => sweeper?.stop(),
    attachmentSweeper: async () => attachmentSweeper?.stop(),
    titles: async () => titles?.close(),
    modelProxy: async () => modelProxy?.flush(),
  }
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
    // A push about a run that a page has in view only covers that page.
    const watchers = createRunWatchers()
    const channel = options.openChannel(watchers)
    if (channel !== undefined) {
      notifier = startNotifier({
        source: executor,
        channel,
        log,
        handoffOf: (run) => handoffOf(run, registry),
        credentialHealth,
      })
    }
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
    let report: RecoverReport | undefined
    const receiveDeps = {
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
    return {
      channel,
      github,
      queue: {
        engine: engineTasks({
          db,
          registry,
          executor: live,
          tickets,
          ...(ticketReader === undefined
            ? {}
            : { pullReader: pullReaderOf(ticketReader) }),
          log,
        }),
        // The recovery comes before the first slot: a due slot must not take
        // the live slot of a recovered run.
        beforeSlots: async () => {
          await health.recover()
          report = await live.recover()
        },
      },
      queueStarted() {
        if (report === undefined) throw new Error("The recovery did not run.")
        if (report.recovered.length > 0) {
          log(`Recovering ${report.recovered.length} run(s) that were running.`)
        }
        // A restart is how the owner puts in a new token, so each paused
        // pool gets a check now. It runs after the recovery, so the resume
        // finds the recovered runs, and it does not hold up the start of the
        // service.
        void health.checkAll()
        // After the lock and the recovery: a second process must not remove
        // the sandboxes of the first one.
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
        return report.recovered
      },
      receive: (delivery) => receiveForAgents(receiveDeps, delivery),
      server: () =>
        engineRoutes({
          config,
          registry,
          db,
          executor: live,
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
      serverStarted() {
        // The CLI writes ticket lists in its own process, so the live stream
        // hears each change through Postgres.
        ticketChanges = listenTicketChanges(
          config.databaseUrl,
          publishTicketChange,
          { log },
        )
      },
      stops,
    }
  } catch (error) {
    stops.notifier()
    stops.credentialHealth()
    await stops.runs().catch(() => undefined)
    await stops.titles().catch(() => undefined)
    // The cost records that wait go to the database before it closes.
    await stops.modelProxy().catch(() => undefined)
    throw error
  }
}
