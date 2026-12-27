// What the agents in code add to the server (./server.ts): their routes, and
// their part of the routes that stay. The removal of the agents in code
// deletes this file and the `engine` field of the server.

import { createCanceller } from "../controls/cancel"
import { readRunCounts } from "../db/machine"
import { listCurrentProfiles } from "../db/profile-images"
import { createRunMemory } from "../profile/run"
import { remember } from "../remember"
import { wakeCheckOf } from "../reminders/check-wake"
import { createLiveBuffer } from "../runs/live-buffer"
import { createPullStates, pullReaderOf } from "../runs/pull-states"
import { createSkillLists, type SkillLists } from "../runs/skills"
import { enginePageReads } from "./engine-page-reads"
import { agentRoutes } from "./routes/agents"
import { controlRoutes } from "./routes/controls"
import { credentialRoutes } from "./routes/credentials"
import { KEEPALIVE_MS } from "./routes/events"
import { findingRoutes } from "./routes/findings"
import { hookRoutes } from "./routes/hooks"
import { modelPickRoutes } from "./routes/model-pick"
import { outcomeRoutes } from "./routes/outcomes"
import { repositoryRoutes } from "./routes/repositories"
import { attachmentRoutes } from "./routes/run-attachments"
import { runEventRoutes, runLiveSource } from "./routes/run-events"
import { createRunExtras } from "./routes/run-extras"
import { hostThreads, runThreadRoutes } from "./routes/run-threads"
import { runRoutes } from "./routes/runs"
import { scheduleRoutes } from "./routes/schedule"
import { skillRoutes } from "./routes/skills"
import { ticketRoutes } from "./routes/tickets"
import { usageRoutes } from "./routes/usage"

import type { Attachments } from "../attachments/service"
import type { Config } from "../config"
import type { Db } from "../db/pool"
import type { GitHubClient } from "../github/app"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel, RunWatchers } from "../notify/channel"
import type { ProfileHeads } from "../profile/heads"
import type { ProfileImages } from "../profile/image"
import type { Registry } from "../registry"
import type { CredentialHealth } from "../runs/credential-health"
import type { Executor } from "../runs/executor"
import type { Sandbox } from "../sandbox"
import type { Titler } from "../threads/titles"
import type { TicketReader } from "../tickets/github"
import type { ServerEngine } from "./server"

export type EngineRouteOptions = {
  config: Pick<
    Config,
    | "webhookSecrets"
    | "githubOwnerLogin"
    | "planCeiling"
    | "agentPlanUsdPerWeek"
    | "apiCreditMonthlyUsd"
    | "sandbox"
  >
  registry: Registry
  db: Db
  executor: Executor
  // The sandboxes of the runs (M4 6.2), for the retry of a run with a
  // workspace. With none, such a retry can only start again.
  sandbox?: Sandbox
  // The log of the receive steps of the webhook route. With none, they write
  // to the console.
  log?: (message: string) => void
  // The GitHub read of the ticket loop. With none, the GitHub App is not set
  // up, and a proposed ticket list gets 503.
  ticketReader?: TicketReader
  // True when the dispatcher closes specs. With none, the Tickets card leaves
  // out the closed lists whose spec close is not settled.
  closesSpecs?: boolean
  // The push of a proposed ticket list. With none, push is off.
  channel?: NotificationChannel
  // The run pages in view, which the push channel skips. With none, the
  // report route keeps nothing.
  watchers?: RunWatchers
  // The uploads of the owner and their claim by a send (interactive session
  // spec 5.5). The service passes the one that its executor and its sweep
  // use. With none, the upload and read routes are off, and a send that
  // names an upload is refused.
  attachments?: Attachments
  // The skill lists, shared with the executor for the lists of live runs.
  // With none, the routes have no mirror and answer 503.
  skills?: SkillLists
  // The repository list and the workflow warning of the start form (M4
  // 6.15). With none, the GitHub App is not set up, and both get 503.
  github?: Pick<GitHubClient, "repositories" | "request">
  // The router of the model pick (model pick spec 5). With none, the start
  // form route answers 503, and a proposed list pins no picks.
  pickModel?: PickModel
  // The title calls of the threads (needs-you sidebar, issue 05). With none,
  // Generate a new title answers 503.
  titles?: Titler
  // The paused pools (credential health spec 4.7). With none, the
  // credential routes are off, and /api/events sends no credentials frame.
  credentialHealth?: Pick<CredentialHealth, "paused" | "check" | "subscribe">
  // The run profiles of the repositories (run profile spec 3.2). With none,
  // the profile routes answer 503.
  profiles?: ProfileHeads
  profileImages?: Pick<ProfileImages, "states">
  // The milliseconds between two keepalive comments of the stream of a run.
  // The default is KEEPALIVE_MS.
  keepaliveMs?: number
}

// How long the answer of a Podman read stays: the tools of an image and the
// size of the container storage. Both change only with a build or with the
// work of a run, and `system df` walks every volume.
const PODMAN_READ_MS = 60_000

/** The `engine` field for one start of the server. */
export function engineRoutes(options: EngineRouteOptions): ServerEngine {
  const { config, ...deps } = options
  const { db, registry, executor, sandbox, attachments, ticketReader } = deps
  const { profileImages } = deps
  // Each is one Podman command, and a screen asks again and again.
  const imageTools = remember(
    async (image: string) => (await sandbox?.imageTools(image)) ?? null,
    PODMAN_READ_MS,
  )
  const storage = remember(async () => {
    if (sandbox === undefined) throw new Error("The service has no sandbox.")
    return sandbox.storage()
  }, PODMAN_READ_MS)
  const runExtras = createRunExtras(deps)
  // The ticket reader holds the GitHub App reads, so the pull request states
  // share its tokens.
  const pullStates = createPullStates({
    db,
    read: ticketReader && pullReaderOf(ticketReader),
  })
  const liveBuffer = createLiveBuffer(executor)
  const events = { ...deps, liveBuffer }
  return {
    routes: [
      ...agentRoutes({
        ...deps,
        workspaceFacts: {
          keepDays: config.sandbox.keepDays,
          // An agent page must show also when Podman does not answer.
          tools: (image) => imageTools(image).catch(() => null),
        },
      }),
      ...modelPickRoutes(deps),
      ...runRoutes({ ...deps, runExtras }),
      ...runThreadRoutes({ ...deps, runExtras, pullStates }),
      ...controlRoutes(deps),
      ...(attachments === undefined
        ? []
        : attachmentRoutes({ db, store: attachments.store })),
      ...skillRoutes({
        skills: deps.skills ?? createSkillLists({ db, registry }),
      }),
      ...hookRoutes({
        ...deps,
        webhookSecrets: config.webhookSecrets,
        ownerLogin: config.githubOwnerLogin,
        // As the dispatcher: the sub_issues event needs the reader and the
        // owner login.
        ...(ticketReader && config.githubOwnerLogin !== undefined
          ? { tickets: { canceller: createCanceller(deps) } }
          : {}),
      }),
      ...runEventRoutes({
        ...events,
        keepaliveMs: deps.keepaliveMs ?? KEEPALIVE_MS,
      }),
      ...scheduleRoutes(deps),
      ...findingRoutes(deps),
      ...outcomeRoutes(deps),
      ...repositoryRoutes(deps),
      ...ticketRoutes(deps),
      ...(deps.credentialHealth === undefined
        ? []
        : credentialRoutes({ db, credentialHealth: deps.credentialHealth })),
      ...usageRoutes({
        ...deps,
        settings: {
          planCeiling: config.planCeiling,
          agentPlanUsdPerWeek: config.agentPlanUsdPerWeek,
          apiCreditMonthlyUsd: config.apiCreditMonthlyUsd,
        },
      }),
    ],
    pageReads: enginePageReads({ db, registry }),
    host: hostThreads(deps),
    live: runLiveSource(events),
    checkWake: wakeCheckOf((id) => registry.getAgent(id)),
    profiles: {
      repositories: async () =>
        (await listCurrentProfiles(db)).map((profile) => profile.repository),
      images: async () =>
        (await profileImages?.states(await listCurrentProfiles(db))) ?? {},
    },
    watchers: deps.watchers,
    machine: {
      runCounts: () => readRunCounts(db),
      sandboxes: {
        memoryTotalMb: config.sandbox.memoryTotalMb,
        runMemoryMb: createRunMemory(db, registry),
        live: () => executor.liveSandboxes(),
        storage: () => storage(""),
      },
    },
    close: () => liveBuffer.close(),
  }
}
