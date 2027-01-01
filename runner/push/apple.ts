// The sender to Apple (phone app spec 5.5): HTTP/2 with a token that the push
// key of the owner signs. The caller gives the type, the topic, the priority
// and the body, so the sender knows nothing of an alert.
//
// Apple wants one connection that stays. So each server of Apple has one, with
// one request at a time: a new connection takes a single stream until Apple
// accepted its token.
import { sign } from "node:crypto"
import {
  connect,
  constants,
  type ClientHttp2Session,
  type ClientHttp2Stream,
} from "node:http2"

import {
  APPLE_ANSWER_CHARS,
  APPLE_HOSTS,
  appleHeaders,
  applePath,
  outcomeOf,
  type AppleEnvironment,
  type AppleHosts,
  type AppleOutcome,
  type AppleRequest,
} from "../../shared/notify/apple-request"

import type { AppleKey } from "./apple-key"

/**
 * The life of a token. Apple refuses one older than 60m, and a new one more
 * than each 20m.
 */
const TOKEN_MS = 40 * 60 * 1000

/** The most time that one request takes, from its start to the answer. */
const SEND_LIMIT_MS = 15_000

/** A connection with no request for this long closes. */
const IDLE_MS = 60_000

export type AppleSender = {
  /** It never rejects. No message holds a token or a key. */
  send(request: AppleRequest): Promise<AppleOutcome>
  /**
   * The word of Apple when it refused the key, until a send works. A key can be
   * good for one environment and not for the other.
   */
  fault(environment: AppleEnvironment): string | null
  /**
   * The key changed: forget the token and the faults of the old one. Apple
   * refuses a second key on an open connection, so the next send makes one.
   */
  reset(): void
  /**
   * Cuts the request that runs: it can have come, so it is not `again`. One
   * that waits for its turn is. It ends when each send has its outcome.
   */
  close(): Promise<void>
}

type Answer = { status: number; body: string }
/** `refused`: Apple did not work on the request, so it can go again at once. */
type Tried = Answer | { refused: true } | { broken: string }

const failed = (message: string, again: boolean): AppleOutcome => ({
  state: "failed",
  message,
  again,
})

const base64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

/** The provider token of Apple: a JWT with ES256. */
function tokenOf({ keyId, sign: key, teamId }: AppleKey, at: number): string {
  const text = `${base64url({ alg: "ES256", kid: keyId })}.${base64url({ iss: teamId, iat: Math.floor(at / 1000) })}`
  const signature = sign("sha256", Buffer.from(text), {
    key,
    dsaEncoding: "ieee-p1363",
  })
  return `${text}.${signature.toString("base64url")}`
}

export function openAppleSender(options: {
  key: () => AppleKey | null
  hosts?: AppleHosts
  now?: () => number
  limitMs?: number
  idleMs?: number
}): AppleSender {
  const hosts = options.hosts ?? APPLE_HOSTS
  const now = options.now ?? Date.now
  const limitMs = options.limitMs ?? SEND_LIMIT_MS
  const idleMs = options.idleMs ?? IDLE_MS

  let closed = false
  const faults = new Map<AppleEnvironment, string>()
  let made: { token: string; at: number } | null = null
  const sessions = new Map<string, ClientHttp2Session>()
  const queues = new Map<string, Promise<unknown>>()
  const idle = new Map<string, ReturnType<typeof setTimeout>>()
  /** Each ends a request that runs, also one on a connection that closes. */
  const cuts = new Set<() => void>()

  function bearer(key: AppleKey): string {
    const at = now()
    // A clock that went back makes a new one too.
    if (made === null || at < made.at || at - made.at >= TOKEN_MS) {
      made = { token: tokenOf(key, at), at }
    }
    return made.token
  }

  function drop(host: string, session: ClientHttp2Session): void {
    if (sessions.get(host) === session) sessions.delete(host)
  }

  function sessionTo(host: string): ClientHttp2Session {
    const open = sessions.get(host)
    if (open !== undefined && !open.closed && !open.destroyed) return open
    const session = connect(host)
    sessions.set(host, session)
    // It stays for the whole life of the session: an error with no listener
    // ends the process. The request hears of it too.
    session.on("error", () => drop(host, session))
    session.on("close", () => drop(host, session))
    // Apple closes the connection. The next request opens a new one.
    session.on("goaway", () => {
      drop(host, session)
      session.close()
    })
    session.unref()
    return session
  }

  function tryOnce(host: string, request: AppleRequest, token: string) {
    return new Promise<Tried>((resolve) => {
      const session = sessionTo(host)
      let stream: ClientHttp2Stream
      /** The last request that Apple worked on, when it closes the connection. */
      let lastId: number | null = null
      const onGoaway = (_code: number, last: number) => (lastId = last)
      let ended = false
      const end = (tried: Tried) => {
        if (ended) return
        ended = true
        clearTimeout(limit)
        cuts.delete(cut)
        session.off("goaway", onGoaway)
        session.off("error", onError)
        resolve(tried)
      }
      const onError = (error: NodeJS.ErrnoException) =>
        end({ broken: error.code ?? "the connection failed" })
      const giveUp = (broken: string) => {
        end({ broken })
        drop(host, session)
        session.destroy()
      }
      // The connection can be dead, as after a sleep of the Mac.
      const limit = setTimeout(() => giveUp("no answer in time"), limitMs)
      const cut = () => giveUp("the runner stopped")
      cuts.add(cut)
      session.on("goaway", onGoaway)
      session.on("error", onError)
      try {
        stream = session.request({
          ":method": "POST",
          ":path": applePath(request),
          ...appleHeaders(request, token),
        })
      } catch {
        drop(host, session)
        end({ refused: true })
        return
      }
      let status = 0
      let body = ""
      stream.setEncoding("utf8")
      stream.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0)
      })
      stream.on("data", (text: string) => {
        if (body.length < APPLE_ANSWER_CHARS) body += text
      })
      stream.on("error", () => {
        // `close` follows, with the code.
      })
      stream.on("close", () => {
        if (status !== 0) return end({ status, body })
        drop(host, session)
        const untouched =
          stream.rstCode === constants.NGHTTP2_REFUSED_STREAM ||
          (lastId !== null && (stream.id ?? 0) > lastId)
        end(untouched ? { refused: true } : { broken: "the connection closed" })
      })
      stream.end(request.payload)
    })
  }

  async function work(
    host: string,
    request: AppleRequest,
  ): Promise<AppleOutcome> {
    clearTimeout(idle.get(host))
    const key = options.key()
    if (key === null) return failed("no push key of Apple", false)
    const token = bearer(key)
    let tried: Tried = { refused: true }
    for (let tries = 0; tries < 2 && "refused" in tried; tries += 1) {
      if (closed) return failed("the runner stops", true)
      tried = await tryOnce(host, request, token)
    }
    if ("refused" in tried) return failed("the connection was refused", true)
    if ("broken" in tried) return failed(tried.broken, !closed)
    const outcome = outcomeOf(tried)
    // The key can change while a request runs. The answer is about the old one.
    if (options.key() !== key) return outcome
    if (outcome.state === "sent") faults.delete(request.environment)
    if (outcome.state === "failed" && tried.status === 403) {
      const word = outcome.message.replace("status 403", "").trim()
      faults.set(request.environment, word || "Forbidden")
    }
    return outcome
  }

  function rest(host: string): void {
    clearTimeout(idle.get(host))
    const timer = setTimeout(() => sessions.get(host)?.close(), idleMs)
    timer.unref()
    idle.set(host, timer)
  }

  return {
    send(request) {
      const host = hosts[request.environment]
      const next = (queues.get(host) ?? Promise.resolve())
        .then(() => work(host, request))
        .catch((): AppleOutcome => ({
          state: "failed",
          message: "the request could not be made",
          again: false,
        }))
        .finally(() => rest(host))
      queues.set(host, next)
      return next
    },
    fault: (environment) => faults.get(environment) ?? null,
    reset() {
      made = null
      faults.clear()
      // A request that runs still gets its answer.
      for (const session of sessions.values()) session.close()
      sessions.clear()
    },
    async close() {
      closed = true
      for (const timer of idle.values()) clearTimeout(timer)
      for (const cut of cuts) cut()
      for (const session of sessions.values()) session.destroy()
      sessions.clear()
      await Promise.all(queues.values())
    },
  }
}
