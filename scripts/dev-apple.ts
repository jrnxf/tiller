// A server in the place of Apple, for `bun run dev:phone` (./dev-phone.ts). It
// gives each alert that the runner sends to the simulator, so no request goes
// to Apple. The push key is a throwaway one, made at each start.
//
// The simulator never starts the extension of the app that opens an alert. So
// each payload gets `"rehearse": <seconds>`: a Debug build that is in front
// does that work, and shows the alert after that time (phone/README.md).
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

async function toSimulator(app: string, payload: string): Promise<void> {
  const push = Bun.spawn(["xcrun", "simctl", "push", "booted", app, "-"], {
    stdin: new Blob([payload]),
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await push.exited) === 0) return
  throw new Error(`simctl push: ${await new Response(push.stderr).text()}`)
}

export async function startDevApple(rehearse: number): Promise<DevApple> {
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
      if (headers["apns-push-type"] !== "alert") return
      const payload = { ...(JSON.parse(body) as object), rehearse }
      try {
        await toSimulator(
          String(headers["apns-topic"]),
          JSON.stringify(payload),
        )
        console.log(`An alert went to the simulator: ${body.length} bytes.`)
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
