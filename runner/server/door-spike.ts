// SPIKE, never merges (docs/specs/no-server, section 4). A loopback TCP door
// beside the socket: one fixed bearer, one cookie, the built web UI, and a
// push send from the runner.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import * as webpush from "web-push"

const COOKIE = "__Host-tiller_session"

type Handle = (request: Request) => Promise<Response>

function readJson<T>(file: string, fallback: () => T): T {
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as T)
    : fallback()
}

/** A comment line each `ms` between two messages of a stream. */
function withKeepalive(response: Response, ms: number): Response {
  if (response.body === null) return response
  const reader = response.body.getReader()
  const tick = new TextEncoder().encode(": keepalive\n\n")
  let timer: ReturnType<typeof setInterval> | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => controller.enqueue(tick), ms)
      void (async () => {
        try {
          for (;;) {
            const next = await reader.read()
            if (next.done) break
            controller.enqueue(next.value)
          }
          controller.close()
        } catch {
          // The reader went away.
        } finally {
          clearInterval(timer)
        }
      })()
    },
    cancel(reason) {
      clearInterval(timer)
      return reader.cancel(reason)
    },
  })
  return new Response(body, { headers: response.headers })
}

export function startDoor(options: {
  folder: string
  port: number
  secret: string
  web: string
  handle: Handle
}) {
  const { folder, port, secret, handle } = options
  const web = resolve(options.web)
  const keysFile = join(folder, "door-vapid.json")
  const keys = readJson(keysFile, () => {
    const made = webpush.generateVAPIDKeys()
    writeFileSync(keysFile, JSON.stringify(made), { mode: 0o600 })
    return made
  })
  const subsFile = join(folder, "door-subscriptions.json")
  const subs = readJson<Record<string, webpush.PushSubscription>>(
    subsFile,
    () => ({}),
  )
  const reports: unknown[] = []

  async function spike(request: Request, url: URL): Promise<Response> {
    switch (url.pathname) {
      case "/spike/headers":
        return Response.json(Object.fromEntries(request.headers))
      case "/spike/push/key":
        return Response.json({ key: keys.publicKey })
      case "/spike/push/subscribe": {
        const { name, subscription } = (await request.json()) as {
          name: string
          subscription: webpush.PushSubscription
        }
        subs[name] = subscription
        writeFileSync(subsFile, JSON.stringify(subs), { mode: 0o600 })
        return Response.json({ host: new URL(subscription.endpoint).host })
      }
      case "/spike/push/send": {
        const name = url.searchParams.get("name") ?? ""
        const subscription = subs[name]
        if (subscription === undefined) {
          return Response.json({ error: "no subscription" }, { status: 404 })
        }
        const id = crypto.randomUUID()
        const payload = JSON.stringify({
          web_push: 8030,
          notification: {
            title: "tiller spike",
            body: id,
            navigate: `https://${request.headers.get("host")}/`,
          },
        })
        const started = performance.now()
        try {
          const answer = await webpush.sendNotification(subscription, payload, {
            vapidDetails: { subject: "https://example.com", ...keys },
            TTL: 60,
            timeout: 15_000,
          })
          return Response.json({
            id,
            status: answer.statusCode,
            ms: Math.round(performance.now() - started),
          })
        } catch (error) {
          return Response.json({
            id,
            status:
              error instanceof webpush.WebPushError ? error.statusCode : null,
            error: String(error),
            body: error instanceof webpush.WebPushError ? error.body : null,
          })
        }
      }
      case "/spike/push/report":
        if (request.method === "POST") {
          reports.push({ ...((await request.json()) as object), at: Date.now() })
          console.log("The door got a push report.")
          return new Response(null, { status: 204 })
        }
        return Response.json(reports)
      default:
        return new Response("Not found", { status: 404 })
    }
  }

  async function file(url: URL): Promise<Response> {
    const named = /\.[^/.]+$/.test(url.pathname)
    const path = named ? resolve(web, `.${url.pathname}`) : join(web, "index.html")
    if (!path.startsWith(web + sep) || !(await Bun.file(path).exists())) {
      return new Response("Not found", { status: 404 })
    }
    return new Response(Bun.file(path), {
      headers: {
        "cache-control": url.pathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      },
    })
  }

  const idle = process.env.TILLER_SPIKE_IDLE
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    ...(idle === "default" ? {} : { idleTimeout: Number(idle ?? 0) }),
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/spike/sign-in") {
        if (url.searchParams.get("token") !== secret) {
          return new Response("No", { status: 401 })
        }
        return new Response(null, {
          status: 303,
          headers: {
            location: "/",
            "set-cookie": `${COOKIE}=${secret}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400`,
          },
        })
      }
      const api = /^\/(v1|api|spike)(\/|$)/.test(url.pathname)
      if (!api) return file(url)
      const cookie = new Bun.CookieMap(request.headers.get("cookie") ?? "")
      if (
        request.headers.get("authorization") !== `Bearer ${secret}` &&
        cookie.get(COOKIE) !== secret
      ) {
        return Response.json(
          { code: "signin_required", message: "Sign in." },
          { status: 401 },
        )
      }
      if (url.pathname.startsWith("/spike/")) return spike(request, url)
      const response = await handle(request)
      const ms = Number(url.searchParams.get("keepalive") ?? 0)
      return ms > 0 ? withKeepalive(response, ms) : response
    },
  })
  console.log(`The door spike listens on 127.0.0.1:${server.port}.`)
  return server
}
