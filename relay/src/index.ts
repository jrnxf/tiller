// The relay (M2 spec 4.3): one Worker that takes a webhook from the internet
// and puts it in a queue. It has no state and no dependency. It knows no event
// and does not parse a body. It writes no body and no header to a log.

import { agentIdPattern } from "../../platform/config-values"

/** One message of the queue. The service reads it and checks it again. */
export type RelayMessage = {
  agentId: string
  /** The time at the relay, ISO 8601. */
  receivedAt: string
  /** The headers of the fixed list that the request had, in lower case. */
  headers: Record<string, string>
  /** The bytes of the body, as base64. */
  body: string
}

export type Env = {
  QUEUE: {
    send(
      message: RelayMessage,
      options: { contentType: "json" },
    ): Promise<unknown>
  }
  /** One secret per agent: WEBHOOK_SECRET_DAILY_DIGEST is `daily-digest`. */
  [secret: `WEBHOOK_SECRET_${string}`]: string | undefined
}

const routePrefix = "/tiller/"
// The limits of the route of the service (V1 5.9).
const maxBodyBytes = 64 * 1024
const maxDeliveryIdLength = 200
// The only headers that the relay forwards. The signature and the delivery id
// each have the name that GitHub uses and the default name of the service.
const forwardedHeaders = [
  "x-hub-signature-256",
  "x-signature-256",
  "x-github-delivery",
  "x-delivery-id",
  "x-github-event",
  "x-github-hook-id",
  "content-type",
]

const answer = (status: number) => new Response(null, { status })

function agentOf(request: Request): string | null {
  const { pathname } = new URL(request.url)
  if (request.method !== "POST" || !pathname.startsWith(routePrefix)) {
    return null
  }
  const id = pathname.slice(routePrefix.length)
  return agentIdPattern.test(id) ? id : null
}

function isJson(contentType: string | null): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json"
}

/** The body, or null when it is larger than the limit. */
async function readBody(
  request: Request,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length")) > maxBodyBytes) return null
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBodyBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

/**
 * True when the agent has a secret and `header` is `sha256=<hex>`, the HMAC of
 * `body` under it. An agent with no secret is checked against a random one, so
 * its answer and its time do not show that it has none.
 */
async function isSigned(
  secret: string | undefined,
  body: Uint8Array<ArrayBuffer>,
  header: string | null,
): Promise<boolean> {
  const hex = header?.match(/^sha256=([0-9a-fA-F]{64})$/)?.[1]
  if (hex === undefined) return false
  const key = await crypto.subtle.importKey(
    "raw",
    secret
      ? new TextEncoder().encode(secret)
      : crypto.getRandomValues(new Uint8Array(32)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  )
  const signature = Uint8Array.from({ length: hex.length / 2 }, (_, at) =>
    Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16),
  )
  // `verify` compares in constant time. A comparison of two strings does not.
  const matches = await crypto.subtle.verify("HMAC", key, signature, body)
  return matches && Boolean(secret)
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function handle(request: Request, env: Env): Promise<Response> {
  const agentId = agentOf(request)
  if (agentId === null) return answer(404)
  if (!isJson(request.headers.get("content-type"))) return answer(415)
  const body = await readBody(request)
  if (body === null) return answer(413)

  const { headers } = request
  const secret =
    env[`WEBHOOK_SECRET_${agentId.toUpperCase().replaceAll("-", "_")}`]
  const signature =
    headers.get("x-hub-signature-256") ?? headers.get("x-signature-256")
  if (!(await isSigned(secret, body, signature))) return answer(401)

  const deliveryId =
    headers.get("x-github-delivery") ?? headers.get("x-delivery-id")
  if (!deliveryId || deliveryId.length > maxDeliveryIdLength) {
    return answer(400)
  }

  const forwarded: RelayMessage["headers"] = {}
  for (const name of forwardedHeaders) {
    const value = headers.get(name)
    if (value !== null) forwarded[name] = value
  }
  try {
    await env.QUEUE.send(
      {
        agentId,
        receivedAt: new Date().toISOString(),
        headers: forwarded,
        body: toBase64(body),
      },
      // The service pulls over HTTP and parses JSON. The default type, v8,
      // gives it bytes that it cannot read.
      { contentType: "json" },
    )
  } catch {
    // The sender must see a failure, so the owner can send the delivery again.
    return answer(503)
  }
  return answer(202)
}

export default { fetch: handle }
