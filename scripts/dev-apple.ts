// A server in the place of Apple, for `bun run dev:phone` (./dev-phone.ts). It
// gives each alert that the runner sends to the simulator, so no request goes
// to Apple. The push key is a throwaway one, made at each start.
//
// The simulator never starts the extension of the app that opens an alert. So
// each payload gets `"rehearse": <seconds>`: a Debug build that is in front
// does that work, and shows the alert after that time (phone/README.md).
//
// It takes no push of a Live Activity either. With `live`, each one goes as an
// alert that holds it, and the same build does what iOS does with it.
import { generateKeyPairSync } from "node:crypto"
import {
  createServer,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from "node:http2"

export type DevApple = {
  /** The value of TILLER_RUNNER_APPLE_HOST. */
  host: string
  stop(): void
}

/** What Settings sends to `/v1/push/apple-key`. */
export function throwawayAppleKey() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  return {
    key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
    keyId: "EXAMPLEKEY",
    teamId: "EXAMPLETEM",
  }
}

/** How the pushes of a Live Activity go to the simulator. */
export type DevLive = {
  /** Seconds after which the counts are stale, in place of the runner's. */
  staleAfter: number | null
}

/** The payload for the simulator, or null for a push that it cannot show. */
function rehearsed(
  { type, token, body }: { type: unknown; token: string; body: string },
  seconds: number,
  live: DevLive | null,
): object | null {
  const payload = JSON.parse(body) as { aps: Record<string, unknown> }
  if (type === "alert") return { ...payload, rehearse: seconds }
  if (type !== "liveactivity" || live === null) return null
  const { aps } = payload
  if (live.staleAfter !== null && "stale-date" in aps) {
    aps["stale-date"] = Date.now() / 1000 + seconds + live.staleAfter
  }
  return {
    aps: { alert: { title: "Live Activity", body: String(aps["event"]) } },
    live: { aps, token, after: seconds },
  }
}

async function toSimulator(app: string, payload: string): Promise<void> {
  const push = Bun.spawn(["xcrun", "simctl", "push", "booted", app, "-"], {
    stdin: new Blob([payload]),
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await push.exited) === 0) return
  throw new Error(`simctl push: ${await new Response(push.stderr).text()}`)
}

export async function startDevApple(
  seconds: number,
  live: DevLive | null = null,
): Promise<DevApple> {
  const sessions = new Set<ServerHttp2Session>()
  const server = createServer()
  server.on("session", (session) => {
    sessions.add(session)
    session.on("close", () => sessions.delete(session))
  })
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    let body = ""
    stream.setEncoding("utf8")
    stream.on("data", (text: string) => (body += text))
    stream.on("end", async () => {
      stream.respond({ ":status": 200 })
      stream.end()
      const type = headers["apns-push-type"]
      const token = String(headers[":path"]).split("/").at(-1) ?? ""
      const payload = rehearsed({ type, token, body }, seconds, live)
      if (payload === null) return
      const app = String(headers["apns-topic"]).replace(
        ".push-type.liveactivity",
        "",
      )
      try {
        await toSimulator(app, JSON.stringify(payload))
        console.log(`Sent to the simulator: ${type}, ${body.length} bytes.`)
      } catch (error) {
        console.error(error)
      }
    })
  })
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, "127.0.0.1", resolve)
  await promise
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port.")
  }
  return {
    host: `http://127.0.0.1:${address.port}`,
    stop() {
      for (const session of sessions) session.destroy()
      server.close()
    },
  }
}
