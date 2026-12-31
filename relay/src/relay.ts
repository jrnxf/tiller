// The tiller relay, alerts part (docs/relay.md). It checks who asks, and sends
// the push of a runner to Apple with the key of the app from the App Store.
//
// It writes no log. An address of a machine, a token or a push must not come
// into one, also not in the text of an error.
import {
  APPLE_ANSWER_CHARS,
  appleHeaders,
  applePath,
  LIVE_TOPIC_SUFFIX,
  outcomeOf,
  type AppleHosts,
  type AppleOutcome,
} from "../../shared/notify/apple-request"
import {
  RELAY_APP,
  RELAY_BODY_BYTES,
  relayPushSchema,
  relayTokensSchema,
  type RelayPush,
  type RelayRefusal,
  type RelayRefusalCode,
  type RelayToken,
} from "../../shared/relay/contract"
import {
  isSigned,
  machineOf,
  readSigned,
  RELAY_CLOCK_MS,
  slotOf,
} from "../../shared/relay/signed-request"
import { providerToken } from "./provider-token"

import type { Env } from "./env"

/** Shorter than the limit of the runner, so the runner hears why. */
const APPLE_LIMIT_MS = 10_000

const STATUS: Record<RelayRefusalCode, number> = {
  request: 400,
  clock: 401,
  signature: 401,
  copy: 409,
  blocked: 403,
  closed: 503,
  busy: 429,
  machine: 404,
  token: 404,
  minute: 429,
  day: 429,
  changes: 429,
  "bad-tokens": 429,
  apple: 503,
}

const refuse = (refusal: RelayRefusal) =>
  Response.json(refusal, { status: STATUS[refusal.code] })

/** The address of the sender. One home has a whole /64 network of IPv6. */
function senderOf(request: Request): string {
  const address = request.headers.get("cf-connecting-ip") ?? ""
  if (!address.includes(":")) return address
  const groups = (address.split("::")[0] ?? "").split(":")
  return [...groups, "0", "0", "0", "0"].slice(0, 4).join(":")
}

/** The text of the body, or null when it is too large. */
async function bodyOf(request: Request): Promise<string | null> {
  let size = 0
  let text = ""
  const decoder = new TextDecoder()
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > RELAY_BODY_BYTES) return null
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const isBlocked = (env: Env, machine: string) =>
  (env.BLOCKED ?? "").split(/[\s,]+/).includes(machine)

async function toApple(
  host: string,
  { token }: RelayToken,
  { payload, slot: _slot, ...push }: RelayPush,
  provider: string,
): Promise<AppleOutcome | "refused" | "foreign"> {
  const topic =
    push.type === "alert" ? RELAY_APP : `${RELAY_APP}${LIVE_TOPIC_SUFFIX}`
  try {
    const answer = await fetch(`${host}${applePath({ token })}`, {
      method: "POST",
      headers: appleHeaders({ ...push, topic }, provider),
      body: payload,
      redirect: "manual",
      signal: AbortSignal.timeout(APPLE_LIMIT_MS),
    })
    const body = (await answer.text()).slice(0, APPLE_ANSWER_CHARS)
    // The key of the relay is at fault, and not the runner.
    if (answer.status === 403) return "refused"
    if (body.includes('"DeviceTokenNotForTopic"')) return "foreign"
    return outcomeOf({ status: answer.status, body })
  } catch {
    return {
      state: "failed",
      message: "Apple did not answer the relay",
      again: true,
    }
  }
}

const PATH = /^\/m\/(?<machine>[\w-]{22})(?<push>\/push)?$/

/** `hosts` comes from the code of the Worker, and never from a request. */
export function makeRelay(hosts: AppleHosts) {
  async function answer(request: Request, env: Env): Promise<Response> {
    const { host, pathname } = new URL(request.url)
    if (request.method === "GET" && pathname === "/health") {
      return Response.json({
        alerts: (await providerToken(env)) !== null,
        newMachines: env.NEW_MACHINES === "on",
      })
    }
    const { machine, push } = PATH.exec(pathname)?.groups ?? {}
    const known = push === undefined ? ["PUT", "DELETE"] : ["POST"]
    if (machine === undefined || !known.includes(request.method)) {
      return refuse({ code: "request", message: "No such request." })
    }

    const sender = senderOf(request)
    if (!(await env.REQUESTS.limit({ key: sender })).success) {
      return refuse({
        code: "busy",
        message: "Too many requests from this network.",
        until: Date.now() + 60_000,
      })
    }

    const by = readSigned(request.headers.get("authorization"))
    if (by === null || (await machineOf(by.key)) !== machine) {
      return refuse({ code: "signature", message: "The signature is wrong." })
    }
    if (Math.abs(Date.now() - by.time) > RELAY_CLOCK_MS) {
      return refuse({
        code: "clock",
        message: "The clock of this machine is wrong.",
      })
    }
    const body = await bodyOf(request)
    if (body === null) {
      return refuse({ code: "request", message: "The request is too large." })
    }
    const call = { host, method: request.method, path: pathname, body }
    if (!(await isSigned(call, by))) {
      return refuse({ code: "signature", message: "The signature is wrong." })
    }

    const one = env.MACHINES.getByName(machine)
    const use = { id: by.id, time: by.time }
    if (request.method === "DELETE") {
      const refusal = await one.remove(use)
      return refusal === null ? Response.json({}) : refuse(refusal)
    }
    if (isBlocked(env, machine)) {
      return refuse({
        code: "blocked",
        message: "The relay does not take this machine.",
      })
    }

    if (request.method === "PUT") {
      const said = relayTokensSchema.safeParse(jsonOf(body))
      if (!said.success) {
        return refuse({ code: "request", message: "The list is not good." })
      }
      const tokens: Record<string, RelayToken> = {}
      for (const token of said.data.tokens) {
        tokens[await slotOf(token.token)] = token
      }
      let refusal = await one.sync(use, tokens, false)
      if (refusal?.code === "machine") {
        if (env.NEW_MACHINES !== "on") {
          return refuse({
            code: "closed",
            message: "The relay takes no new machine now.",
          })
        }
        if (!(await env.CLAIMS.limit({ key: sender })).success) {
          return refuse({
            code: "busy",
            message: "Too many new machines from this network.",
            until: Date.now() + 60_000,
          })
        }
        refusal = await one.sync(use, tokens, true)
      }
      return refusal === null ? Response.json({}) : refuse(refusal)
    }

    const said = relayPushSchema.safeParse(jsonOf(body))
    if (!said.success) {
      return refuse({ code: "request", message: "The push is not good." })
    }
    const provider = await providerToken(env)
    if (provider === null) {
      return refuse({ code: "apple", message: "The relay has no push key." })
    }
    // The object answers in one short call, and the Worker waits for Apple. So
    // the wait costs no time of the object.
    const token = await one.admit(use, said.data)
    if ("code" in token) return refuse(token)
    const outcome = await toApple(
      hosts[token.environment],
      token,
      said.data,
      provider,
    )
    if (outcome === "refused") {
      return refuse({
        code: "apple",
        message: "Apple does not take the key of the relay.",
      })
    }
    if (outcome === "foreign") {
      // A token of another app. No phone with this app gives one.
      await one.drop(said.data.slot, false)
      return Response.json({
        state: "failed",
        message: "Apple does not know this phone for this app",
        again: false,
      } satisfies AppleOutcome)
    }
    if (outcome.state === "gone") {
      await one.drop(said.data.slot, outcome.since !== null)
    }
    return Response.json(outcome)
  }

  return { fetch: answer } satisfies ExportedHandler<Env>
}
