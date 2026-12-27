// The routes of the agents in code. The server (./server.ts) serves none of
// them. The removal of the agents in code deletes this file.

import { createCanceller } from "../controls/cancel"
import { remember } from "../remember"
import { createLiveBuffer } from "../runs/live-buffer"
import { createPullStates, pullReaderOf } from "../runs/pull-states"
import { createSkillLists, type SkillLists } from "../runs/skills"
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
import { runEventRoutes } from "./routes/run-events"
import { createRunExtras } from "./routes/run-extras"
import { runThreadRoutes } from "./routes/run-threads"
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
import type { NotificationChannel } from "../notify/channel"
import type { ProfileHeads } from "../profile/heads"
import type { Registry } from "../registry"
import type { CredentialHealth } from "../runs/credential-health"
import type { Executor } from "../runs/executor"
import type { Sandbox } from "../sandbox"
import type { Titler } from "../threads/titles"
import type { TicketReader } from "../tickets/github"
import type { Route } from "./router"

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
  // The milliseconds between two keepalive comments of the stream of a run.
  // The default is KEEPALIVE_MS.
  keepaliveMs?: number
}

// How long the answer of a Podman read stays: the tools of an image change
// only with a build.
const PODMAN_READ_MS = 60_000

/** The routes, for the tests of the parts that they serve. */
export function engineRoutes(options: EngineRouteOptions): Route[] {
  const { config, ...deps } = options
  const { db, registry, executor, sandbox, attachments, ticketReader } = deps
  // It is one Podman command, and a screen asks again and again.
  const imageTools = remember(
    async (image: string) => (await sandbox?.imageTools(image)) ?? null,
    PODMAN_READ_MS,
  )
  const runExtras = createRunExtras(deps)
  // The ticket reader holds the GitHub App reads, so the pull request states
  // share its tokens.
  const pullStates = createPullStates({
    db,
    read: ticketReader && pullReaderOf(ticketReader),
  })
  const liveBuffer = createLiveBuffer(executor)
  const events = { ...deps, liveBuffer }
  return [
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
  ]
}
