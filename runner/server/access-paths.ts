// The paths of the paired devices (no server spec 5.2 and 5.3): make a
// pairing, list the devices, remove one. Only the socket serves them: the
// file mode of the socket is the check of the owner. The door must not pass a
// request to them, or a device could pair another one. The version header
// check of `/v1/` ran before this.
import {
  runnerPairingCreateSchema,
  DEVICES_EVENT,
  type DeviceRow,
  type PairingStatus,
  type RunnerDeviceList,
  type RunnerPairing,
} from "@jrnxf/tiller/chat/protocol"

import { pairingLink } from "../../shared/access/pairing"

import type { Access, PairedDevice } from "../access/access"

const DEVICE_PATH = /^\/v1\/devices\/([^/]+)$/
const PAIRING_PATH = /^\/v1\/pairings\/([^/]+)$/

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** A device as a list shows it. `current`: the device that asks. */
export function deviceRow(device: PairedDevice, current: boolean): DeviceRow {
  return {
    id: device.id,
    name: device.name,
    client: device.client,
    createdAt: device.madeAt,
    lastUsedAt: device.lastUsedAt,
    // The door sees the address of the HTTPS front only.
    lastAddress: null,
    expired: device.expired,
    current,
  }
}

/**
 * The answer of an access path, or null for another path. `door` is the
 * public origin of the door, for the link of a pairing that names no other.
 * `lastPushes`: when each device last said that a push came.
 */
export async function accessPaths(
  access: Access,
  door: string | null,
  lastPushes: () => ReadonlyMap<string, number | null>,
  request: Request,
  url: URL,
): Promise<Response | null> {
  const method = request.method
  if (url.pathname === "/v1/pairings" && method === "POST") {
    const body = runnerPairingCreateSchema.safeParse(
      await request.json().catch(() => null),
    )
    if (!body.success) {
      return problem(
        400,
        "body_invalid",
        "The body must be { origin? }, with an https origin, or http on a loopback host, and no user name or password.",
      )
    }
    const { id, code, expiresAt } = access.makePairing()
    const origin = body.data.origin ?? door
    const answer: RunnerPairing = {
      id,
      code,
      link: origin === null ? null : pairingLink(origin, code),
      expiresAt,
    }
    return Response.json(answer, {
      status: 201,
      headers: { "cache-control": "no-store" },
    })
  }
  const pairingId = PAIRING_PATH.exec(url.pathname)?.[1]
  if (pairingId !== undefined && (method === "GET" || method === "DELETE")) {
    const unknown = () =>
      problem(404, "pairing_unknown", "No pairing has this id.")
    if (method === "DELETE") {
      return access.endPairing(pairingId)
        ? new Response(null, { status: 204 })
        : unknown()
    }
    const pairing = access.pairing(pairingId)
    if (pairing === null) return unknown()
    const { id, state, expiresAt, usedBy } = pairing
    const answer: PairingStatus = {
      id,
      kind: "device",
      state,
      expiresAt,
      usedBy: usedBy === null ? null : { ...usedBy, kind: "device" },
    }
    return Response.json(answer)
  }
  if (url.pathname === "/v1/devices" && method === "GET") {
    const pushes = lastPushes()
    const answer: RunnerDeviceList = {
      devices: access.devices().map((device) => ({
        // The owner asks on the socket, not a device.
        ...deviceRow(device, false),
        lastPushAt: pushes.get(device.id) ?? null,
      })),
    }
    return Response.json(answer)
  }
  if (url.pathname === "/v1/devices/events" && method === "GET") {
    return pairedEvents(access, request)
  }
  const match = DEVICE_PATH.exec(url.pathname)
  if (match === null || method !== "DELETE") return null
  return access.remove(match[1] ?? "")
    ? new Response(null, { status: 204 })
    : problem(404, "device_unknown", "No device has this id.")
}

/** A comment on the stream now and then, so a dead reader is found. */
const KEEPALIVE_MS = 15_000

/** An event at the start and for each new device, until the reader leaves. */
function pairedEvents(access: Access, request: Request): Response {
  const encoder = new TextEncoder()
  let close: (() => void) | null = null
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text))
      const tell = () => send(`event: ${DEVICES_EVENT}\ndata: {}\n\n`)
      const leave = access.onPaired(tell)
      tell()
      const keepalive = setInterval(() => send(": keepalive\n\n"), KEEPALIVE_MS)
      close = () => {
        close = null
        leave()
        clearInterval(keepalive)
        try {
          controller.close()
        } catch {
          // The reader cancelled it.
        }
      }
      request.signal.addEventListener("abort", () => close?.(), { once: true })
    },
    cancel: () => close?.(),
  })
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
    },
  })
}
