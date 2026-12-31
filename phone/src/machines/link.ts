// Where a pairing link points. A link comes from outside, so only an https
// address passes, and nothing goes out before the owner starts the pairing.
import { machineOriginSchema } from "@jrnxf/tiller/chat/protocol"
import { readPairingLink } from "@shared/machine/pairing-link"

import type { PairTarget } from "./pairing"

/** The target of a scanned or pasted link, or null for another text. */
export function readTarget(text: string): PairTarget | null {
  const link = readPairingLink(text)
  return link !== null && link.origin.startsWith("https://") ? link : null
}

/**
 * The target of `tiller://pair?at=<host>&code=<code>`, or null. The link has
 * a host and no scheme, so it cannot ask for http.
 */
export function readAppLink(
  at: string | undefined,
  code: string | undefined,
): PairTarget | null {
  if (at === undefined || code === undefined || code === "") return null
  const link = `https://${at}`
  if (!URL.canParse(link)) return null
  const url = new URL(link)
  // `at` is a host only, so what the owner reads is where the code goes.
  if (url.host !== at.toLowerCase()) return null
  const origin = machineOriginSchema.safeParse(url.origin)
  return origin.success ? { origin: origin.data, code } : null
}
