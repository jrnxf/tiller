// The requests of an app to a machine that it paired with (no server spec
// 5.7). The web app and the phone app both send them through here:
// - The bearer goes to the origin of that one machine, in a header, with no
//   cookie and no redirect. No error text has it.
// - A write goes only to the runner that the owner paired. Another runner at
//   the same address gets nothing, also when it takes the bearer.
// - A 401 `signin_required` ends the machine: it gets no request more. Any
//   other 401 is from a proxy at that address, so the machine is only away.
import {
  ACCESS_REFUSAL,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"

import type { Fetch } from "@jrnxf/tiller/chat/client"

/** A runner id that was right this long ago is right for the next write. */
const SURE_MS = 5000
/** A machine that is on says who it is in this time. */
const ASK_MS = 5000

/** The words for an address that another runner took. */
export const REPLACED =
  "Another machine answers at this address now. Pair this one again at its new address, or remove it."

/** The machine did not say who it is, so the write never left. */
export class NotSentError extends TypeError {
  constructor(cause: unknown) {
    super("The machine does not answer.", { cause })
    this.name = "NotSentError"
  }
}

const refusal = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ code, message }), {
    status,
    headers: { "content-type": "application/json" },
  })

const signedOut = () =>
  refusal(
    401,
    ACCESS_REFUSAL.signinRequired,
    "That machine does not know this device any more. Pair again.",
  )

const wrong = () => refusal(410, "machine_replaced", REPLACED)

/** One request with a bearer. Nothing else in an app sends one. */
export type BearerFetch = (
  origin: string,
  credential: string,
  input: string,
  init?: RequestInit,
) => Promise<Response>

export const bearerFetch =
  (send: Fetch): BearerFetch =>
  (origin, credential, input, init = {}) => {
    // A bearer goes to its own machine, whatever the caller asks for.
    if (new URL(input).origin !== origin) {
      return Promise.reject(
        new TypeError("This is the URL of another machine."),
      )
    }
    const headers = new Headers(init.headers)
    headers.set("Authorization", `Bearer ${credential}`)
    return send(input, {
      ...init,
      headers,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    })
  }

async function codeOf(response: Response): Promise<unknown> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null)
  return typeof body === "object" && body !== null && "code" in body
    ? body.code
    : null
}

/** The machine itself says that it does not know this device any more. */
export const saysSignedOut = async (response: Response): Promise<boolean> =>
  response.status === 401 &&
  (await codeOf(response)) === ACCESS_REFUSAL.signinRequired

/**
 * A signal that aborts with the first of `signals`. `AbortSignal.any` of React
 * Native keeps its listeners until one of them aborts, and `stop` lives as
 * long as the pairing. So each try to a machine that is off would stay there.
 */
function linkedSignal(signals: readonly (AbortSignal | null | undefined)[]) {
  const link = new AbortController()
  const ends: (() => void)[] = []
  const release = () => {
    for (const end of ends.splice(0)) end()
  }
  for (const signal of signals) {
    if (!signal) continue
    const abort = () => {
      release()
      link.abort(signal.reason)
    }
    if (signal.aborted) {
      abort()
      break
    }
    signal.addEventListener("abort", abort)
    ends.push(() => signal.removeEventListener("abort", abort))
  }
  return { signal: link.signal, release }
}

/** The `fetch` of one machine. `runner`: the only one that gets a request. */
export function machineFetch({
  send: network,
  origin,
  runner,
  credential,
  stop,
  onSignedOut,
  onReplaced,
  onName = () => undefined,
}: {
  /** The `fetch` to a door (`./door-fetch`). */
  send: Fetch
  origin: string
  runner: string
  credential: string
  stop: AbortSignal
  onSignedOut: () => void
  onReplaced: () => void
  onName?: (name: string) => void
}): Fetch {
  const withBearer = bearerFetch(network)
  let sureAt = Number.NEGATIVE_INFINITY
  /** Aborts what runs when another runner answers. */
  const other = new AbortController()

  async function send(input: string, init: RequestInit): Promise<Response> {
    const link = linkedSignal([stop, other.signal, init.signal])
    let response: Response
    try {
      response = await withBearer(origin, credential, input, {
        ...init,
        signal: link.signal,
      })
    } catch (error) {
      link.release()
      throw error
    }
    // An answer that is good can go on as a stream, which must still stop.
    if (!response.ok) link.release()
    if (await saysSignedOut(response)) {
      onSignedOut()
      return response
    }
    if (response.ok && new URL(input).pathname === "/v1/info") {
      const info: unknown = await response
        .clone()
        .json()
        .catch(() => null)
      if (typeof info !== "object" || info === null || !("id" in info)) {
        return response
      }
      if (info.id !== runner) {
        other.abort()
        onReplaced()
        return wrong()
      }
      sureAt = Date.now()
      if ("name" in info && typeof info.name === "string") onName(info.name)
    }
    return response
  }

  return async (input, init = {}) => {
    if (stop.aborted) return signedOut()
    if (other.signal.aborted) return wrong()
    const method = init.method ?? "GET"
    const reads = method === "GET" || method === "HEAD"
    // The clock can also go back.
    if (!reads && Math.abs(Date.now() - sureAt) >= SURE_MS) {
      const limit = AbortSignal.timeout(ASK_MS)
      const info = await send(`${origin}/v1/info`, {
        headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
        cache: "no-store",
        signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
      }).catch((error: unknown) => {
        throw init.signal?.aborted === true ? error : new NotSentError(error)
      })
      // A proxy or a runner that has a fault now. The write is still here.
      if (info.status >= 500) throw new NotSentError(`${info.status}`)
      if (!info.ok) return info
      if (sureAt === Number.NEGATIVE_INFINITY) {
        throw new NotSentError("The machine gave no id.")
      }
    }
    return send(input, init)
  }
}
