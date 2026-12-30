import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
// The line of the shell to the socket of the runner (issue 08), with
// `node:http`, for the main process of Electron.
import { request } from "node:http"

/** An open stream. `ended` resolves when it ends for any cause. */
export type RunnerStream = { ended: Promise<void>; close(): void }

export type RunnerLink = {
  /** True when `GET /v1/info` answers 200. */
  info(): Promise<boolean>
  /** The states of the threads of `GET /v1/threads`, or null with no answer. */
  threads(): Promise<readonly { state: string }[] | null>
  /** Opens `GET /v1/threads/events`, or null when it cannot. */
  follow(): Promise<RunnerStream | null>
}

/** The time limit of one plain request, in ms. A local socket answers fast. */
const ANSWER_MS = 2_000

const headers = { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) }

export function socketLink(socketPath: string): RunnerLink {
  function get(path: string): Promise<{ status: number; body: string } | null> {
    return new Promise((resolve) => {
      const req = request(
        { socketPath, path, headers, timeout: ANSWER_MS },
        (res) => {
          let body = ""
          res.setEncoding("utf8")
          res.on("data", (chunk: string) => {
            body += chunk
          })
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
          res.on("error", () => resolve(null))
        },
      )
      req.on("timeout", () => req.destroy())
      req.on("error", () => resolve(null))
      req.end()
    })
  }

  return {
    async info() {
      return (await get("/v1/info"))?.status === 200
    },
    async threads() {
      const answer = await get("/v1/threads")
      if (answer?.status !== 200) return null
      try {
        const parsed = JSON.parse(answer.body) as {
          threads?: { state?: unknown }[]
        }
        if (!Array.isArray(parsed.threads)) return null
        return parsed.threads.map((one) => ({ state: String(one.state) }))
      } catch {
        return null
      }
    },
    follow() {
      return new Promise((resolve) => {
        // The limit holds until the headers come. A stopped or blocked
        // runner takes the connection in the kernel and answers nothing.
        const req = request(
          {
            socketPath,
            path: "/v1/threads/events",
            headers,
            timeout: ANSWER_MS,
          },
          (res) => {
            // The open stream is quiet for long times, so it has no limit.
            // Without this line, the 2s limit cuts each quiet stream.
            req.setTimeout(0)
            if (res.statusCode !== 200) {
              res.resume()
              resolve(null)
              return
            }
            const ended = new Promise<void>((end) => {
              res.on("end", () => end())
              res.on("close", () => end())
              res.on("error", () => end())
            })
            // The frames do not matter here: only the end does.
            res.resume()
            resolve({ ended, close: () => req.destroy() })
          },
        )
        req.on("timeout", () => req.destroy())
        req.on("error", () => resolve(null))
        req.end()
      })
    },
  }
}
