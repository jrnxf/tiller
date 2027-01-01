// Reads the pairing link that a runner shows (sign-in spec 5.3).
import { machineOriginSchema } from "@jrnxf/tiller/chat/protocol"

import { PAIR_PATH } from "../access/pairing-code"

/** The code in a typed value, or in the fragment of a pasted link. */
export function typedCode(value: string): string {
  const hash = value.lastIndexOf("#")
  return (hash === -1 ? value : value.slice(hash + 1)).trim()
}

/** The machine and the code of a pairing link, or null for another text. */
export function readPairingLink(
  typed: string,
): { origin: string; code: string } | null {
  const text = typed.trim()
  const link = text.includes("://") ? text : `https://${text}`
  if (!URL.canParse(link)) return null
  const url = new URL(link)
  const origin = machineOriginSchema.safeParse(url.origin)
  const code = typedCode(url.hash)
  if (!origin.success || url.pathname !== PAIR_PATH || code === "") return null
  return { origin: origin.data, code }
}
