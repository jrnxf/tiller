// The service that the UI work and the browser tests share. It starts a
// throwaway Postgres, applies the migrations, and serves the hub, the
// automations and the sign-in. No model runs and no real key is used.
//
// No runner is connected, so each repository shows its letters: only a runner
// sends an icon.
//
// A browser needs a device credential (sign-in spec 5.9). The service pairs
// one device at its first start: `session` holds its secret, and
// GET /dev/sign-in sets it as the cookie of the browser and opens the
// console. The browser tests put it in the storage state of each context.
import { join } from "node:path"

import {
  createPairing,
  createRedeemLimiter,
  redeemPairing,
} from "../platform/access/pairing"
import { loadConfig } from "../platform/config"
import { migrate } from "../platform/db/migrate"
import { createDb, type Db } from "../platform/db/pool"
import { SESSION_COOKIE } from "../platform/http/guards"
import { HttpError, type Route } from "../platform/http/router"
import { startServer, type HttpServer } from "../platform/http/server"
import { startPostgres } from "../platform/testing/postgres"
import { startTriggers, type Triggers } from "../platform/triggers/queue"

export type FakeServiceOptions = {
  /** The port to listen on. 0 asks the system for a free one. */
  port?: number
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /** RUNS_API_TOKEN of the service, so `tiller reminders` reaches `tiller dev`. */
  runsToken?: string
}

export type FakeService = {
  readonly url: string
  /** The page that signs a browser in and opens the console. */
  readonly signInUrl: string
  /**
   * The secret of the device credential of the service, the value of the
   * session cookie. It stays the same across a restart.
   */
  readonly session: string
  /**
   * The database of the service, for a command of the host that a test
   * runs against it, such as `tiller pair`.
   */
  readonly databaseUrl: string
  /**
   * Stops the service and starts it again on the same port and the same
   * database, as a restart of the real service does.
   */
  restart(): Promise<void>
  stop(): Promise<void>
}

// The sign-in of a browser. The pairing page of the hub comes in a later
// issue, and a fake service has no owner to pair, so this route hands the
// credential of the service to any browser that opens it. A real hub never
// has this route.
function devSignInRoute(session: () => string | undefined): Route {
  return {
    method: "GET",
    path: "/dev/sign-in",
    public: true,
    handler: () => {
      const secret = session()
      if (secret === undefined) {
        throw new HttpError(503, "unavailable", "The service is starting.")
      }
      return new Response(null, {
        status: 303,
        headers: {
          location: "/",
          // The cookie of sign-in spec 5.5, with no Max-Age: it ends with
          // the browser, as the fake service does.
          "set-cookie": `${SESSION_COOKIE}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict`,
        },
      })
    },
  }
}

// Pairs the one device of the service, as the pairing page will.
async function pairDevice(db: Db): Promise<string> {
  const { code } = await createPairing(db, { kind: "device", createdBy: null })
  const result = await redeemPairing(db, createRedeemLimiter(), {
    code,
    kind: "device",
    client: "browser",
    name: "Fake service browser",
  })
  if (!result.ok) throw new Error(`The device pairing failed: ${result.error}`)
  return result.credential.secret
}

type App = {
  readonly url: string
  /** The bound port: the system picks it when the start asked for 0. */
  readonly port: number
  stop(): Promise<void>
}

// The part of the service that a restart stops and starts again: the pool,
// the server and the queue. Postgres stays.
async function startApp(
  databaseUrl: string,
  port: number,
  options: FakeServiceOptions,
  session: () => string | undefined,
): Promise<App> {
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    // The origin check takes the local hosts at the bound port, so the
    // public origin is a name that no request uses. It is https as a real
    // hub is. The client does not check the scheme of a pairing link.
    PUBLIC_ORIGIN: "https://fake-service.invalid",
    // loadConfig drops an empty value, so a dev run with no token stays
    // as it was.
    RUNS_API_TOKEN: options.runsToken,
  })
  await migrate(config.databaseUrl)
  const db = createDb(config.databaseUrl)
  let server: HttpServer | undefined
  let triggers: Triggers | undefined
  const stop = async () => {
    // The queue stops first, so no automation fires during the stop.
    await triggers?.stop()
    await server?.stop()
    await db.close()
  }
  try {
    // The server binds the port itself. A port that a probe found and closed
    // can go to another process before the bind, as to the Postgres of the
    // same start or to a parallel browser worker.
    server = startServer({
      config,
      port,
      deps: { db },
      routes: [devSignInRoute(session)],
      staticDir: options.staticDir ?? join(import.meta.dir, "../web/dist"),
    })
    triggers = await startTriggers({ databaseUrl: config.databaseUrl, db })
    return { url: server.url, port: server.port, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

export async function startFakeService(
  options: FakeServiceOptions = {},
): Promise<FakeService> {
  const postgres = await startPostgres()
  let app: App
  let session: string | undefined
  const sessionOf = () => session
  try {
    app = await startApp(postgres.url, options.port ?? 0, options, sessionOf)
  } catch (error) {
    await postgres.stop()
    throw error
  }
  // Once, on the first start: a restart keeps the database.
  const pairDb = createDb(postgres.url)
  try {
    session = await pairDevice(pairDb)
  } catch (error) {
    await app.stop()
    await postgres.stop()
    throw error
  } finally {
    await pairDb.close()
  }
  const secret = session
  return {
    url: app.url,
    signInUrl: new URL("/dev/sign-in", app.url).href,
    session: secret,
    databaseUrl: postgres.url,
    async restart() {
      // The same port, so an open page and its url stay right. Another process
      // can still take the port between the stop and the new bind, as with a
      // restart of the real service. That window is short and rare.
      const { port } = app
      await app.stop()
      app = await startApp(postgres.url, port, options, sessionOf)
    },
    async stop() {
      await app.stop()
      await postgres.stop()
    },
  }
}
