// The receive path of webhooks (spec 5.9, 5.13). The sender signs the raw body
// with HMAC-SHA256 and the secret of the route, and sends the hex digest in a
// header as `sha256=<hex>` (the GitHub scheme). A delivery id in a second
// header makes a repeat harmless. `receiveDelivery` holds the receive steps
// (M2 spec 5.2) for each way that a delivery arrives, and ends in one function
// that the caller gives: the receiver.
//
// The signature has no timestamp, because the spec asks for none. A captured
// request can replay only with its own delivery id, and that is a no-op. Its
// protection against a replay ends when the table of ids is cleaned, and V1
// never cleans it.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import { claimDelivery, releaseDelivery, setDeliveryRun } from "../db/triggers"

import type { Db } from "../db/pool"

const prefix = "sha256="
const maxDeliveryIdLength = 200

// The header of a route that has no receiver. No signature can match there.
const defaultSignatureHeader = "x-signature-256"

// A secret for the check of a delivery to a route without one. It is random
// for each process and never leaves it.
const unknownSecret = randomBytes(32).toString("hex")

function warn(message: string): void {
  console.warn(message)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// A sender can choose an agent id and a delivery id with no signature. The log
// takes one only in this shape, so no sender can add words to a line.
const loggable = /^[A-Za-z0-9._:-]{1,200}$/

/**
 * The line of one outcome (M2 spec 5.2). It takes the two ids and the outcome,
 * and no body, no other header and no secret.
 */
export function outcomeLine(
  agentId: string,
  deliveryId: string | null,
  outcome: ReceiveOutcome["kind"] | "error",
): string {
  return `Delivery: agent ${shownId(agentId)}, id ${shownId(deliveryId ?? "")}, outcome ${outcome}.`
}

// An id goes into the log only when it has a safe form.
export function shownId(id: string): string {
  return loggable.test(id) ? id : "(not shown)"
}

export function signBody(secret: string, body: Uint8Array): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex")
}

/** True when `header` is the signature of `body`. Compares in constant time. */
export function verifySignature(
  secret: string,
  body: Uint8Array,
  header: string | null,
): boolean {
  if (header === null || !header.startsWith(prefix)) return false
  const given = header.slice(prefix.length)
  // Reject a wrong shape first: timingSafeEqual needs two buffers of one
  // length, and the length of a SHA-256 digest is public.
  if (!/^[0-9a-f]{64}$/i.test(given)) return false
  const expected = createHmac("sha256", secret).update(body).digest()
  return timingSafeEqual(expected, Buffer.from(given, "hex"))
}

export type DeliveryProblem = {
  kind: "bad_delivery_id" | "bad_input"
  message: string
}

/**
 * What happened to a delivery (M2 spec 5.2). The caller answers the sender or
 * the queue from it. A failure that a later try can pass, such as a database
 * that is down or a service that is stopping, is a thrown error instead.
 */
export type ReceiveOutcome<Run = unknown> =
  | { kind: "started"; run: Run }
  // The delivery id is known. Nothing new started.
  | { kind: "repeat"; run: Run }
  // The receiver has no use for it. No run, and nothing is stored.
  | { kind: "ignored" }
  // The same delivery gets the same answer each time. `message` is for the
  // sender. It can name a field of the body, so a log line takes `reason`.
  | {
      kind: "rejected"
      reason:
        | DeliveryProblem["kind"]
        // A bad signature, or a route with no secret or no receiver. They are
        // one reason, so no answer tells them apart.
        | "unauthorized"
        | "bad_json"
        | "select_failed"
      message: string
    }
  // The first request of this delivery has not set its run yet.
  | { kind: "busy" }

export type DeliveryResult<Run = unknown> = Extract<
  ReceiveOutcome<Run>,
  { kind: "started" | "repeat" | "busy" }
>

export function validateDeliveryId(
  header: string,
  value: string | null,
): string | DeliveryProblem {
  const id = value?.trim() ?? ""
  if (id === "" || id.length > maxDeliveryIdLength) {
    return {
      kind: "bad_delivery_id",
      message: `The header ${header} must hold an id of 1 to ${maxDeliveryIdLength} characters.`,
    }
  }
  return id
}

/**
 * Starts the run of a delivery, once for each delivery id of `name`. A receiver
 * calls it for an event that it wants, so an event of no interest writes
 * nothing.
 */
export async function startOnce<Run extends { id: string }>(deps: {
  db: Db
  /** Who takes the delivery: the same id for another name is a new delivery. */
  name: string
  deliveryId: string
  /** It stores the delivery id with the run, in the same write. */
  start: () => Promise<Run>
  /** The run that `start` made for this delivery id, or null. */
  find: () => Promise<Run | null>
  log?: (message: string) => void
}): Promise<DeliveryResult<Run>> {
  const { db, name, deliveryId } = deps
  const log = deps.log ?? warn
  const claim = await claimDelivery(db, name, deliveryId)
  if (!claim.claimed) {
    const run = await deps.find()
    // The first request holds the claim and has not made its run yet.
    return run === null ? { kind: "busy" } : { kind: "repeat", run }
  }
  let run: Run
  let kind: "started" | "repeat" = "started"
  try {
    // The claim can come from a request that made its run and then could not
    // store the run id. That run is the run of this delivery.
    const earlier = await deps.find()
    if (earlier !== null) kind = "repeat"
    run = earlier ?? (await deps.start())
  } catch (error) {
    // No run started, so the sender may send the same delivery again.
    await releaseDelivery(db, name, deliveryId, claim.token)
    throw error
  }
  // The run exists from here on, so the claim stays whatever happens. A repeat
  // finds the run when the write of the run id fails.
  try {
    await setDeliveryRun(db, name, deliveryId, run.id)
  } catch (error) {
    log(
      `The run ${run.id} started, but its delivery id was not stored: ${errorText(error)}`,
    )
  }
  return { kind, run }
}

/** A delivery that passed the signature, the id and the JSON checks. */
export type SignedDelivery = {
  deliveryId: string
  event: string | null
  body: unknown
  receivedAt: Date
}

/** The headers of one route, and the function that takes its deliveries. */
export type Receiver<Run = unknown> = {
  signatureHeader: string
  deliveryIdHeader: string
  eventHeader?: string
  /** It claims the id with `startOnce` and logs its own outcomes. */
  receive(delivery: SignedDelivery): Promise<ReceiveOutcome<Run>>
}

export type ReceiveDeps<Run = unknown> = {
  webhookSecrets: Readonly<Record<string, string>>
  /** The receiver of the route `name`. Undefined when it has none. */
  receiverOf: (name: string) => Receiver<Run> | undefined
  log?: (message: string) => void
}

export type Delivery = {
  /** The name in the route: an agent id, or a source of many agents. */
  agentId: string
  headers: Headers
  // The bytes as sent: the signature covers them.
  body: Uint8Array
  receivedAt: Date
}

/**
 * The receive steps (M2 spec 5.2, 5.3): signature, delivery id, JSON, then the
 * receiver of the route. The caller limits the size of the body. A delivery
 * that fails before the receiver gets one log line with the name of the route.
 */
export async function receiveDelivery<Run>(
  deps: ReceiveDeps<Run>,
  delivery: Delivery,
): Promise<ReceiveOutcome<Run>> {
  const log = deps.log ?? warn
  const { agentId: name, headers } = delivery
  const receiver = deps.receiverOf(name)
  const secret = Object.hasOwn(deps.webhookSecrets, name)
    ? deps.webhookSecrets[name]
    : undefined
  // With no receiver, the line takes the default name or the one of GitHub.
  const deliveryIdHeader =
    receiver === undefined
      ? (headers.get("x-delivery-id") ?? headers.get("x-github-delivery"))
      : headers.get(receiver.deliveryIdHeader)
  const logRejected = () => log(outcomeLine(name, deliveryIdHeader, "rejected"))

  // The raw bytes are signed, so they are checked before any parse. A delivery
  // without a valid signature gets one outcome for every name, whether the
  // name has a receiver or a secret, so a stranger cannot learn which names
  // exist. The check runs against a secret that nobody knows when the name has
  // none, so the time is the same too. A name that is not real never gets past
  // this check.
  const real = receiver !== undefined && secret !== undefined
  const signed = verifySignature(
    real ? secret : unknownSecret,
    delivery.body,
    headers.get(receiver?.signatureHeader ?? defaultSignatureHeader),
  )
  if (!signed || !real) {
    logRejected()
    return {
      kind: "rejected",
      reason: "unauthorized",
      message: "The signature is missing or does not match.",
    }
  }

  const deliveryId = validateDeliveryId(
    receiver.deliveryIdHeader,
    headers.get(receiver.deliveryIdHeader),
  )
  if (typeof deliveryId !== "string") {
    logRejected()
    const { kind: reason, message } = deliveryId
    return { kind: "rejected", reason, message }
  }

  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(delivery.body))
  } catch {
    logRejected()
    return {
      kind: "rejected",
      reason: "bad_json",
      message: "The body is not valid JSON.",
    }
  }

  const event =
    receiver.eventHeader === undefined
      ? null
      : headers.get(receiver.eventHeader)
  return receiver.receive({
    deliveryId,
    event,
    body,
    receivedAt: delivery.receivedAt,
  })
}
