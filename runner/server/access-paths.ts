// The paths of the paired devices (no server spec 5.2 and 5.3): make a
// pairing, list the devices, remove one. Only the socket serves them: the
// file mode of the socket is the check of the owner. The door must not pass a
// request to them, or a device could pair another one. The version header
// check of `/v1/` ran before this.
import {
  runnerPairingCreateSchema,
  type DeviceList,
  type DeviceRow,
  type RunnerPairing,
} from "@jrnxf/tiller/chat/protocol"

import { pairingLink } from "../../shared/access/pairing"

import type { Access, PairedDevice } from "../access/access"

const DEVICE_PATH = /^\/v1\/devices\/([^/]+)$/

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
 */
export async function accessPaths(
  access: Access,
  door: string | null,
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
    const { code, expiresAt } = access.makePairing()
    const origin = body.data.origin ?? door
    const answer: RunnerPairing = {
      code,
      link: origin === null ? null : pairingLink(origin, code),
      expiresAt,
    }
    return Response.json(answer, {
      status: 201,
      headers: { "cache-control": "no-store" },
    })
  }
  if (url.pathname === "/v1/devices" && method === "GET") {
    const answer: DeviceList = {
      // The owner asks on the socket, not a device.
      devices: access.devices().map((device) => deviceRow(device, false)),
    }
    return Response.json(answer)
  }
  const match = DEVICE_PATH.exec(url.pathname)
  if (match === null || method !== "DELETE") return null
  return access.remove(match[1] ?? "")
    ? new Response(null, { status: 204 })
    : problem(404, "device_unknown", "No device has this id.")
}
