// The pairings and the devices of a runner, as the pairing sheet and the list of
// devices show them (sign-in spec 5.10 and 5.11).
import type {
  DeviceClient,
  PairingStatus,
  RunnerPairing,
} from "@jrnxf/tiller/chat/protocol"
import type { QueryClient } from "@tanstack/react-query"

/** The words of each client. A client of a newer runner reads "Device". */
export const CLIENT_LABEL: Record<DeviceClient | "unknown", string> = {
  browser: "Browser",
  "mac-app": "Mac app",
  "phone-app": "Phone app",
  unknown: "Device",
}

/**
 * `<origin>/pair#<code>`: the code only in the fragment, so it never reaches a
 * server through the address (sign-in spec section 4).
 */
export function isPairingLink(link: string, code: string): boolean {
  const url = new URL(link)
  return (
    url.pathname === "/pair" && url.search === "" && url.hash === `#${code}`
  )
}

/** A pairing with a link to show. */
export type Pairing = Pick<RunnerPairing, "id" | "code" | "expiresAt"> & {
  /** `<origin>/pair#<code>` */
  link: string
}

/** Where the pairings of a sheet come from, and its words. */
export type PairingSource = {
  /** A stable logical id. */
  id: string
  title: string
  /** Under the code: what to do with it. */
  line: string
  description: string
  /** Under "Paired: <name>". */
  pairedLine: string
  failedTitle: string
  create: () => Promise<Pairing>
  read: (id: string, signal: AbortSignal) => Promise<PairingStatus>
  end: (id: string) => Promise<unknown>
  /** Ends a pairing while the page goes away. */
  endOnPageHide: (id: string) => void
  /** After a redeem: the list of the devices reads the new row. */
  onUsed: (client: QueryClient) => void
}
