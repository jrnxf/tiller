// The phone access of the fake runner (no server issue 05): the door, the
// check of its address, Tailscale, the pairings, the devices and the push key
// of Apple, in the shapes of `runner/server/door.ts`, `access-paths.ts` and
// `apple-key-path.ts`. The fake opens no port, and its Tailscale makes the rule
// at once. A code redeems itself after some seconds, as if a phone scanned it.
import {
  appleKeyPutSchema,
  appleRelayPutSchema,
  DEVICES_EVENT,
  DOOR_PORT,
  doorPatchSchema,
  doorServeBodySchema,
  type AppleKeyState,
  type AppleKeyTest,
  type Door,
  type DoorCheck,
  type DoorServe,
  type DoorTailscale,
  type PairingStatus,
  type RunnerDeviceRow,
} from "@jrnxf/tiller/chat/protocol"

import { problem, sse, stream, type FakeModule } from "./http"

import type { FakeStore } from "./store"

const REDEEM_MS = 12_000
const PAIRING_MS = 10 * 60_000
const CHECK_MS = 700
const SERVE_MS = 500
const ORIGIN = "https://my-mac.example.ts.net"

type FakePhone = {
  door: Door
  /** Tailscale serves the door at `ORIGIN`. */
  served: boolean
  devices: RunnerDeviceRow[]
  pairings: Map<string, PairingStatus>
  listeners: Set<() => void>
  appleKey: AppleKeyState
}

const held = new WeakMap<FakeStore, FakePhone>()

function phoneOf(store: FakeStore): FakePhone {
  const made = held.get(store) ?? {
    door: { on: false, port: DOOR_PORT, origin: null, state: "off" },
    served: false,
    devices: [],
    pairings: new Map(),
    listeners: new Set(),
    appleKey: {
      keyId: null,
      fault: null,
      phones: 1,
      relay: { on: false, leaving: false, fault: null },
    },
  }
  held.set(store, made)
  return made
}

const none = () => new Response(null, { status: 204 })

async function changeDoor(
  request: Request,
  phone: FakePhone,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null)
  const patch = doorPatchSchema.safeParse(body)
  if (!patch.success) {
    return problem(400, "door_invalid", "The body is not a door change.")
  }
  const { on, port, origin } = patch.data
  const { door } = phone
  const next = {
    on: on ?? door.on,
    port: port ?? door.port,
    origin: origin === undefined ? door.origin : origin,
  }
  if (next.on && next.origin === null) {
    return problem(400, "origin_missing", "The door needs a public origin.")
  }
  phone.door = { ...next, state: next.on ? "on" : "off" }
  return Response.json(phone.door)
}

const tailscaleOf = ({ door, served }: FakePhone): DoorTailscale =>
  served
    ? { state: "serving", origin: ORIGIN, command: null }
    : {
        state: "ready",
        origin: ORIGIN,
        command: `tailscale serve --bg ${door.port}`,
      }

async function serve(request: Request, phone: FakePhone): Promise<Response> {
  const body = doorServeBodySchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!body.success) {
    return problem(400, "body_invalid", "The body must be { on }.")
  }
  await new Promise((done) => setTimeout(done, SERVE_MS))
  const { on } = body.data
  phone.served = on
  const { door } = phone
  if (on && (door.origin === null || door.origin === ORIGIN)) {
    phone.door = { ...door, origin: ORIGIN, on: true, state: "on" }
  } else if (!on && door.origin === ORIGIN) {
    phone.door = { ...door, origin: null, on: false, state: "off" }
  }
  const answer: DoorServe = {
    door: phone.door,
    tailscale: tailscaleOf(phone),
    problem: null,
  }
  return Response.json(answer)
}

async function check({ door, served }: FakePhone): Promise<Response> {
  await new Promise((done) => setTimeout(done, CHECK_MS))
  const answer: DoorCheck =
    served && door.origin === ORIGIN
      ? { result: "ok", message: `This runner answers at ${door.origin}.` }
      : { result: "no_answer", message: `No server answers at ${door.origin}.` }
  return Response.json(answer)
}

function pair(phone: FakePhone): Response {
  const id = crypto.randomUUID()
  const code = "K7QM2XWPR4TD"
  const expiresAt = Date.now() + PAIRING_MS
  const made = { id, kind: "device", expiresAt } as const
  phone.pairings.set(id, { ...made, state: "open", usedBy: null })
  setTimeout(() => {
    if (phone.pairings.get(id)?.state !== "open") return
    const device = { id: crypto.randomUUID(), name: "My phone" }
    phone.pairings.set(id, {
      ...made,
      state: "used",
      usedBy: { kind: "device", client: "browser", ...device },
    })
    const now = Date.now()
    phone.devices.unshift({
      ...device,
      client: "browser",
      createdAt: now,
      lastUsedAt: now,
      lastAddress: null,
      expired: false,
      current: false,
      lastPushAt: null,
    })
    for (const tell of phone.listeners) tell()
  }, REDEEM_MS)
  return Response.json({
    id,
    code,
    link: `${phone.door.origin}/pair#${code}`,
    expiresAt,
  })
}

async function putAppleKey(
  request: Request,
  phone: FakePhone,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null)
  const asked = appleKeyPutSchema.safeParse(body)
  if (!asked.success || !asked.data.key.includes("PRIVATE KEY")) {
    return problem(
      400,
      "key_invalid",
      "This is not a push key of Apple. Use the whole text of the .p8 file.",
    )
  }
  phone.appleKey = { ...phone.appleKey, keyId: asked.data.keyId, fault: null }
  return Response.json(phone.appleKey)
}

async function putRelay(request: Request, phone: FakePhone): Promise<Response> {
  const asked = appleRelayPutSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!asked.success) {
    return problem(400, "body_invalid", "The body must be { on }.")
  }
  await new Promise((done) => setTimeout(done, CHECK_MS))
  const relay = { on: asked.data.on, leaving: false, fault: null }
  phone.appleKey = { ...phone.appleKey, relay }
  return Response.json(phone.appleKey)
}

async function testAppleKey({ appleKey }: FakePhone): Promise<Response> {
  await new Promise((done) => setTimeout(done, CHECK_MS))
  const answer: AppleKeyTest = {
    sent: appleKey.phones,
    problem: null,
    state: appleKey,
  }
  return Response.json(answer)
}

export const phoneModule: FakeModule = {
  name: "phone",
  handle(request, url, store) {
    const phone = phoneOf(store)
    const [, , family, id] = url.pathname.split("/")
    switch (`${request.method} ${url.pathname}`) {
      case "GET /v1/door":
        return Response.json(phone.door)
      case "PATCH /v1/door":
        return changeDoor(request, phone)
      case "POST /v1/door/check":
        return check(phone)
      case "GET /v1/door/tailscale":
        return Response.json(tailscaleOf(phone))
      case "POST /v1/door/tailscale":
        return serve(request, phone)
      case "GET /v1/push/apple-key":
        return Response.json(phone.appleKey)
      case "PUT /v1/push/apple-key":
        return putAppleKey(request, phone)
      case "DELETE /v1/push/apple-key":
        phone.appleKey = { ...phone.appleKey, keyId: null, fault: null }
        return Response.json(phone.appleKey)
      case "PUT /v1/push/relay":
        return putRelay(request, phone)
      case "POST /v1/push/apple-key/test":
        return testAppleKey(phone)
      case "POST /v1/pairings":
        return pair(phone)
      case "GET /v1/devices":
        return Response.json({ devices: phone.devices })
      case "GET /v1/devices/events":
        return stream(request, [sse(DEVICES_EVENT, {})], (send) => {
          const tell = () => send(sse(DEVICES_EVENT, {}))
          phone.listeners.add(tell)
          return () => phone.listeners.delete(tell)
        })
    }
    if (id === undefined) return null
    if (family === "pairings") {
      const pairing = phone.pairings.get(id)
      if (pairing === undefined) {
        return problem(404, "pairing_unknown", "No such pairing.")
      }
      if (request.method === "GET") return Response.json(pairing)
      if (pairing.state === "open") {
        phone.pairings.set(id, { ...pairing, state: "ended" })
      }
      return none()
    }
    if (family === "devices" && request.method === "DELETE") {
      phone.devices = phone.devices.filter((each) => each.id !== id)
      return none()
    }
    return null
  },
}
