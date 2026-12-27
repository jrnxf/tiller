import { stat } from "node:fs/promises"
import { resolve, sep } from "node:path"

import { checkCredential } from "../access/credential"
import { MAX_UPLOAD_REQUEST_BYTES } from "../attachments/limits"
import { createCanceller } from "../controls/cancel"
import {
  createHubFileStore,
  HUB_FILE_REQUEST_BYTES,
  type HubFileStore,
} from "../hub/files"
import { createLineServer, type Line, type LineServer } from "../hub/line"
import { createRunMemory } from "../profile/run"
import { remember } from "../remember"
import { wakeCheckOf } from "../reminders/check-wake"
import { createLiveBuffer, type LiveBuffer } from "../runs/live-buffer"
import { createPullStates, pullReaderOf } from "../runs/pull-states"
import { createSkillLists, type SkillLists } from "../runs/skills"
import { compressJson, encodedSuffix, pickEncoding } from "./compress"
import {
  checkRequest,
  guardPolicy,
  sessionOf,
  type CredentialCheck,
  type RouteMarks,
} from "./guards"
import { pageReads, preloadHeader } from "./page-reads"
import {
  errorResponse,
  HttpError,
  Router,
  type Route,
  type RouteContext,
} from "./router"
import { accessRoutes } from "./routes/access"
import { agentRoutes } from "./routes/agents"
import { hubAttachmentRoutes } from "./routes/attachments"
import { automationRoutes } from "./routes/automations"
import { controlRoutes } from "./routes/controls"
import { credentialRoutes } from "./routes/credentials"
import { eventRoutes } from "./routes/events"
import { findingRoutes } from "./routes/findings"
import { hookRoutes } from "./routes/hooks"
import { hubFileRoutes } from "./routes/hub-files"
import { hubRunnerRoutes } from "./routes/hub-runners"
import { infoRoutes } from "./routes/info"
import { machineRoutes } from "./routes/machine"
import { mailboxRoutes } from "./routes/mailbox"
import { modelPickRoutes } from "./routes/model-pick"
import { outcomeRoutes } from "./routes/outcomes"
import { pushRoutes } from "./routes/push"
import { reminderRoutes } from "./routes/reminders"
import { repositoryRoutes } from "./routes/repositories"
import { repositoryMarkRoutes } from "./routes/repository-marks"
import { attachmentRoutes } from "./routes/run-attachments"
import { createRunExtras } from "./routes/run-extras"
import { hostThreads, runThreadRoutes } from "./routes/run-threads"
import { runRoutes } from "./routes/runs"
import { scheduleRoutes } from "./routes/schedule"
import { skillRoutes } from "./routes/skills"
import { threadRoutes } from "./routes/threads"
import { ticketRoutes } from "./routes/tickets"
import { usageRoutes } from "./routes/usage"

import type { Attachments } from "../attachments/service"
import type { Config } from "../config"
import type { Db } from "../db/pool"
import type { GitHubClient } from "../github/app"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"
import type { RunWatchers } from "../notify/watchers"
import type { ProfileHeads } from "../profile/heads"
import type { ProfileImages } from "../profile/image"
import type { Registry } from "../registry"
import type { MarkLookup } from "../repo/marks"
import type { CredentialHealth } from "../runs/credential-health"
import type { Executor } from "../runs/executor"
import type { Sandbox } from "../sandbox"
import type { Titler } from "../threads/titles"
import type { TicketReader } from "../tickets/github"
import type { ApiRelay } from "./api-types"

// What the routes need. Later tasks add their own deps here.
export type ServerDeps = {
  registry: Registry
  db: Db
  executor: Executor
  // The sandboxes of the runs (M4 6.2), for the retry of a run with a
  // workspace. With none, such a retry can only start again.
  sandbox?: Sandbox
  // The version of the service, for the machine screen. Null if unknown.
  version?: string | null
  // The state of the puller of the relay, for the machine screen. With none,
  // the relay is off.
  relay?: () => ApiRelay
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
  // The lookup of the repository marks (needs-you sidebar, issue 06). With
  // none, the removal of an upload reads no file of the repository.
  markLookup?: Pick<MarkLookup, "check">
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
  // The line server of the hub (hub copy spec 5.2). With none, the server
  // makes its own.
  line?: LineServer
  // The files on the hub (hub copy spec 5.10). The sweep of the service
  // shares the store, and so its lock of each id. With none, the server
  // makes its own in the data folder.
  hubFiles?: HubFileStore
  // The timing of the copy streams of the hub: their quiet tick and their
  // age. With none, the defaults of the routes. Tests make it short.
  copyStreams?: { keepaliveMs?: number; maxAgeMs?: () => number }
}

export type ServerOptions = {
  config: Config
  deps: ServerDeps
  // The built UI. The default is `web/dist` of the app, from the place of
  // this file: in the project of an installer, the working folder is that
  // project, and the app is a package under it.
  staticDir?: string
  // 0 picks a free port, for tests. Default `config.listenPort`.
  port?: number
  hostname?: string
  // Extra routes, added after the default ones. Tests use it for fakes.
  routes?: readonly Route[]
  sse?: {
    // Milliseconds between two keepalive comments. Default 15000.
    keepaliveMs?: number
  }
}

export type HttpServer = {
  readonly port: number
  readonly url: string
  readonly router: Router
  stop(): Promise<void>
}

// One line for each route module. A later task adds its factory here and
// edits nothing else.
export function defaultRoutes(
  deps: ServerDeps,
  config: Pick<
    Config,
    | "webhookSecrets"
    | "githubOwnerLogin"
    | "planCeiling"
    | "agentPlanUsdPerWeek"
    | "apiCreditMonthlyUsd"
    | "dataDir"
    | "liveRunLimit"
    | "push"
    | "sandbox"
    | "publicOrigin"
  >,
  streams: { liveBuffer: LiveBuffer; keepaliveMs: number },
): Route[] {
  const { sandbox } = deps
  // Each is one Podman command, and a screen asks again and again.
  const imageTools = remember(
    async (image: string) => (await sandbox?.imageTools(image)) ?? null,
    PODMAN_READ_MS,
  )
  const storage = remember(async () => {
    if (sandbox === undefined) throw new Error("The service has no sandbox.")
    return sandbox.storage()
  }, PODMAN_READ_MS)
  const { attachments } = deps
  const runExtras = createRunExtras(deps)
  // The ticket reader holds the GitHub App reads, so the pull request states
  // share its tokens.
  const { ticketReader } = deps
  const pullStates = createPullStates({
    db: deps.db,
    read: ticketReader && pullReaderOf(ticketReader),
  })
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
    ...(deps.line === undefined
      ? []
      : threadRoutes({
          db: deps.db,
          line: deps.line,
          host: hostThreads(deps),
          copyStreams: deps.copyStreams,
        })),
    ...runThreadRoutes({ ...deps, runExtras, pullStates }),
    ...controlRoutes(deps),
    ...(attachments === undefined
      ? []
      : attachmentRoutes({ db: deps.db, store: attachments.store })),
    ...skillRoutes({
      skills:
        deps.skills ??
        createSkillLists({ db: deps.db, registry: deps.registry }),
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
    ...eventRoutes({ ...deps, ...streams }),
    ...scheduleRoutes(deps),
    ...reminderRoutes({
      ...deps,
      checkWake: wakeCheckOf((id) => deps.registry.getAgent(id)),
    }),
    ...automationRoutes({
      db: deps.db,
      line: deps.line,
      channel: deps.channel,
      log: deps.log,
    }),
    ...findingRoutes(deps),
    ...outcomeRoutes(deps),
    ...repositoryRoutes(deps),
    ...repositoryMarkRoutes({
      db: deps.db,
      ...(deps.profileImages === undefined
        ? {}
        : { profileImages: deps.profileImages }),
      ...(deps.markLookup === undefined ? {} : { lookup: deps.markLookup }),
    }),
    ...pushRoutes({
      db: deps.db,
      push: config.push,
      watchers: deps.watchers,
    }),
    ...ticketRoutes(deps),
    ...machineRoutes({
      db: deps.db,
      dataDir: config.dataDir,
      liveRunLimit: config.liveRunLimit,
      version: deps.version ?? null,
      sandboxes: {
        memoryTotalMb: config.sandbox.memoryTotalMb,
        runMemoryMb: createRunMemory(deps.db, deps.registry),
        live: () => deps.executor.liveSandboxes(),
        storage: () => storage(""),
      },
      relay: deps.relay,
    }),
    ...(deps.credentialHealth === undefined
      ? []
      : credentialRoutes({
          db: deps.db,
          credentialHealth: deps.credentialHealth,
        })),
    ...usageRoutes({
      ...deps,
      settings: {
        planCeiling: config.planCeiling,
        agentPlanUsdPerWeek: config.agentPlanUsdPerWeek,
        apiCreditMonthlyUsd: config.apiCreditMonthlyUsd,
      },
    }),
    ...infoRoutes(deps, config.publicOrigin),
    ...(deps.line?.routes ?? []),
    ...(deps.line === undefined
      ? []
      : [
          ...mailboxRoutes({ db: deps.db, line: deps.line }),
          ...hubRunnerRoutes({ db: deps.db, line: deps.line }),
        ]),
    ...(deps.hubFiles === undefined
      ? []
      : [
          ...hubFileRoutes({ db: deps.db, store: deps.hubFiles }),
          ...hubAttachmentRoutes({ db: deps.db, store: deps.hubFiles }),
        ]),
    ...accessRoutes(deps, config.publicOrigin),
  ]
}

// How long the answer of a Podman read stays: the tools of an image and the
// size of the container storage. Both change only with a build or with the
// work of a run, and `system df` walks every volume.
const PODMAN_READ_MS = 60_000

// A proxy or a client that waits for data drops a connection that is quiet
// for a minute or more. 15 s is well under that.
const defaultKeepaliveMs = 15_000

// Fits a Vite build of a React app: its scripts and styles are files of this
// origin. `style-src 'unsafe-inline'` is for the style attributes that Base
// UI and the positioning code set at run time. Scripts stay strict.
// `worker-src` and `manifest-src` are for the push service worker and the
// web app manifest. `img-src blob:` is for the preview of an image that the
// composer is about to upload: only a script of this origin can make a blob
// URL. HSTS is left out on purpose: the private network may serve
// plain http, and a pinned wrong choice would lock the browser out.
// `default-src 'self'` is also the `frame-src` of the app, and it holds part
// of the page frame boundary (notes spec 5.5): the sandbox lets an agent
// page navigate its own frame, and this policy keeps the frame from leaving
// its `srcdoc` for an outside page, where no nonce policy applies. Do not
// add a `frame-src` that lets an outside page in (e2e/page-frame.spec.ts).
const securityHeaders: Record<string, string> = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}

function withSecurityHeaders(response: Response): Response {
  // A response from Bun.file can have immutable headers, so build a new one.
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(securityHeaders)) {
    // A route may set a stricter policy of its own, as the read of an upload
    // does (interactive session spec 4.3), or a resource policy of its own,
    // as the page layer file does.
    if (
      (name === "Content-Security-Policy" ||
        name === "Cross-Origin-Resource-Policy") &&
      headers.has(name)
    ) {
      continue
    }
    headers.set(name, value)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// Paths that belong to the service and never to the UI.
function isServicePath(pathname: string): boolean {
  return ["/api", "/hooks", "/v1"].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

// The marks of a read of a file of the web build or of the sign-in page,
// which match no route. They hold no data (sign-in spec 5.9).
const webFiles: RouteMarks = { public: true }

const hasExtension = /\.[^/.]+$/

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

// The page layer file of the web build (web/src/components/notes/
// page-document.ts names the same path). The browser test of the page frame
// fails when the two differ.
const PAGE_LAYER_PATH = "/page-layer.js"

async function serveStatic(
  root: string,
  pathname: string,
  acceptEncoding: string | null,
  reads: (pathname: string) => Promise<string[]>,
): Promise<Response | null> {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes("\0")) return null
  const target = resolve(root, `.${decoded}`)
  if (target !== root && !target.startsWith(root + sep)) return null

  // A path with an extension names a file. A miss is a 404: serving
  // index.html for a missing script would hide the error as a parse error.
  const isFileRequest = hasExtension.test(decoded)
  const path = isFileRequest ? target : resolve(root, "index.html")
  if (!(await isFile(path))) return null

  const immutable = isFileRequest && decoded.startsWith("/assets/")
  const headers = new Headers({
    // Vite puts a content hash in each file name under /assets/.
    "Cache-Control": immutable
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  })
  // The page frame loads the page layer from an opaque origin (notes spec
  // 5.5), and to that origin a `same-origin` resource policy blocks the file.
  // The file is public code of the build, as each other script is.
  if (decoded === PAGE_LAYER_PATH) {
    headers.set("Cross-Origin-Resource-Policy", "cross-origin")
  }
  // A page names the API reads that it makes on load, so the browser starts
  // them with the script (platform/http/page-reads.ts).
  if (!isFileRequest) {
    const urls = await reads(pathname)
    if (urls.length > 0) headers.set("Link", preloadHeader(urls))
  }
  // The web build writes a .br and a .gz copy beside each file that
  // compresses well (web/precompress.ts).
  const encoding = pickEncoding(acceptEncoding)
  if (encoding !== null) {
    const encodedPath = `${path}${encodedSuffix[encoding]}`
    if (await isFile(encodedPath)) {
      headers.set("Content-Type", Bun.file(path).type)
      headers.set("Content-Encoding", encoding)
      headers.set("Vary", "Accept-Encoding")
      return new Response(Bun.file(encodedPath), { headers })
    }
  }
  if (await isFile(`${path}${encodedSuffix.gzip}`)) {
    headers.set("Vary", "Accept-Encoding")
  }
  return new Response(Bun.file(path), { headers })
}

const defaultStaticDir = resolve(import.meta.dir, "../../web/dist")

const notFound = () => new HttpError(404, "not_found", "Not found.")

const pageReadsTimeoutMs = 250

export function startServer(options: ServerOptions): HttpServer {
  const { config, deps } = options
  const staticRoot = resolve(options.staticDir ?? defaultStaticDir)
  const liveBuffer = createLiveBuffer(deps.executor)
  const line = deps.line ?? createLineServer({ db: deps.db })
  const hubFiles =
    deps.hubFiles ??
    createHubFileStore({
      db: deps.db,
      dataDir: config.dataDir,
      minFreeDiskGb: config.sandbox.minFreeDiskGb,
    })
  const router = new Router([
    ...defaultRoutes({ ...deps, line, hubFiles }, config, {
      liveBuffer,
      keepaliveMs: options.sse?.keepaliveMs ?? defaultKeepaliveMs,
    }),
    ...(options.routes ?? []),
  ])
  // The policy needs the bound port, which is known after `serve` returns.
  // `fetch` runs later, so it reads `policy` when a request arrives.
  let policy = guardPolicy(config, options.port ?? config.listenPort)
  // A failed or slow lookup must not fail the page: the app then makes its
  // reads after the script, as it would with no header. A lookup that takes
  // over 250ms costs only the preload.
  const readsOfPage = async (
    pathname: string,
    search: string,
    session: string | null,
    credentials: CredentialCheck,
  ): Promise<string[]> => {
    // A page with no valid cookie names no read: each would get 401, and the
    // app shows the sign-in page (sign-in spec 5.5).
    if (session === null) return []
    const reads = async () => {
      const credential = await credentials(session)
      return credential?.kind === "device"
        ? pageReads(deps, pathname, search)
        : []
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<string[]>((resolve) => {
      timer = setTimeout(() => resolve([]), pageReadsTimeoutMs)
    })
    try {
      return await Promise.race([reads(), timeout])
    } catch (error) {
      console.error("The reads of a page failed:", error)
      return []
    } finally {
      clearTimeout(timer)
    }
  }

  async function handle(
    request: Request,
    server: Bun.Server<Line>,
  ): Promise<Response> {
    const url = new URL(request.url)
    const match = router.match(request.method, url.pathname)
    const isRead = request.method === "GET" || request.method === "HEAD"
    const route =
      match.kind === "found"
        ? match.route
        : isRead && !isServicePath(url.pathname)
          ? webFiles
          : null

    const peer = server.requestIP(request)?.address ?? null
    const credentials: CredentialCheck = (secret) =>
      checkCredential(deps.db, secret, { address: peer })
    const checked = await checkRequest(
      request,
      policy,
      route,
      peer,
      credentials,
    )
    if (!checked.ok) return errorResponse(checked.error)
    const { proof } = checked

    if (match.kind === "found") {
      const context: RouteContext = {
        request,
        url,
        params: match.params,
        server,
        byTicketToken: proof.kind === "ticket-token",
        byRunsToken: proof.kind === "runs-token",
        credentialId: proof.kind === "credential" ? proof.credential.id : null,
        credential: proof.kind === "credential" ? proof.credential : null,
      }
      const response = await match.route.handler(context)
      // A route may set its own value, for example for an SSE stream.
      if (response.headers.has("Cache-Control")) return response
      const headers = new Headers(response.headers)
      headers.set("Cache-Control", "no-store")
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    if (match.kind === "method") {
      return errorResponse(
        new HttpError(
          405,
          "method_not_allowed",
          `Use ${match.allowed.join(" or ")} here.`,
          { Allow: match.allowed.join(", ") },
        ),
      )
    }

    if (route !== webFiles) return errorResponse(notFound())
    return (
      (await serveStatic(
        staticRoot,
        url.pathname,
        request.headers.get("Accept-Encoding"),
        (pathname) =>
          readsOfPage(pathname, url.search, sessionOf(request), credentials),
      )) ?? errorResponse(notFound())
    )
  }

  const server = Bun.serve<Line>({
    port: options.port ?? config.listenPort,
    hostname: options.hostname ?? config.listenHost,
    // A hard cap for every route, before a handler reads the body: the put
    // of a hub file takes a file of 50 MiB (hub copy spec 5.10), and the
    // upload of a host run one of 25 MiB. Every other route keeps its own cap
    // inside: the guard refuses a declared body over 1 MiB, readBody reads
    // 64 KiB, the set route of the agent store 68 KiB (interactive session
    // spec 8), and each byte route checks its Content-Length first.
    maxRequestBodySize: Math.max(
      MAX_UPLOAD_REQUEST_BYTES,
      HUB_FILE_REQUEST_BYTES,
    ),
    // The seconds that a quiet request stays open. A route can wait 15 s for
    // Podman (the storage read of the Machine screen), and the default of 10 s
    // cuts that request before its answer.
    idleTimeout: 60,
    async fetch(request, bunServer) {
      try {
        return withSecurityHeaders(
          await compressJson(request, await handle(request, bunServer)),
        )
      } catch (error) {
        if (error instanceof HttpError) {
          return withSecurityHeaders(errorResponse(error))
        }
        // The text stays in the log. The client gets a fixed message.
        console.error("Unhandled error in a route:", error)
        return withSecurityHeaders(
          errorResponse(new HttpError(500, "internal", "Internal error.")),
        )
      }
    },
    // The line of each runner (hub copy spec 5.2).
    websocket: line.websocket,
  })

  const port = server.port
  if (port === undefined) throw new Error("The server has no port.")
  policy = guardPolicy(config, port)

  return {
    port,
    url: `http://${options.hostname ?? config.listenHost}:${port}`,
    router,
    stop: async () => {
      liveBuffer.close()
      // A stop closes each line with 1001 first: Bun would end them with
      // 1006, which tells the runner nothing.
      await line.close()
      await server.stop(true)
    },
  }
}
