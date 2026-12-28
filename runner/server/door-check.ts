// The check of the public origin (no server spec 5.3): does a device that
// opens the origin reach this runner? The runner asks the origin over HTTPS
// for a proof that only it knows. It makes the proof for one check, and gives
// it out at one path of its door while that check runs. So an answer with the
// proof came through the front to this door, and no other server can give it:
// the request itself holds only the id of the check, never the proof.
//
// It asks the stored origin only, with no credential, and follows no redirect.
import { randomBytes } from "node:crypto"
import { getCACertificates, rootCertificates } from "node:tls"

import type { DoorCheck } from "@jrnxf/tiller/chat/protocol"

/** The path of the proof at the door. `DOOR_PATHS` has its line. */
export const DOOR_CHECK_PATH = "/v1/door-check"

/** The time of one check, with its body. A cold front can need some seconds. */
const CHECK_MS = 10_000

/** An answer of the door is far smaller. */
const MAX_ANSWER_BYTES = 4 * 1024

export type DoorChecks = {
  /** The proof of a check that runs now, or null for another id. */
  proof(id: string): string | null
  /** Asks `origin`, whose front must send its requests to `port`. */
  run(origin: string, port: number): Promise<DoorCheck>
}

/**
 * The roots of Bun and those of the machine. A device trusts a certificate of
 * the owner's own authority once the owner installs it, and so does the
 * machine. Bun alone knows only the public ones.
 */
function trustedRoots(): string[] {
  try {
    return [...new Set([...rootCertificates, ...getCACertificates("system")])]
  } catch {
    return [...rootCertificates]
  }
}

/** The text of an answer, cut at its limit. */
async function shortText(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ""
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < MAX_ANSWER_BYTES) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks).toString("utf8")
    size += value.byteLength
    chunks.push(value)
  }
  reader.cancel().catch(() => undefined)
  return ""
}

/** A text field of a JSON answer, or null. */
function field(text: string, name: string): string | null {
  try {
    const value = (JSON.parse(text) as Record<string, unknown> | null)?.[name]
    return typeof value === "string" ? value : null
  } catch {
    return null
  }
}

/** Why a request got no answer. The codes are those of Bun 1.4, measured. */
function failure(error: unknown, origin: string): DoorCheck {
  const { hostname } = new URL(origin)
  const { name, code } = error as { name?: string; code?: unknown }
  const text = typeof code === "string" ? code : ""
  if (name === "TimeoutError") {
    return {
      result: "no_answer",
      message: `${origin} did not answer in ${CHECK_MS / 1000}s.`,
    }
  }
  if (text === "ENOTFOUND" || text === "EAI_AGAIN") {
    return {
      result: "no_answer",
      message: `This machine finds no server with the name ${hostname}.`,
    }
  }
  if (text === "EPROTO") {
    return {
      result: "certificate",
      message: `The server at ${origin} does not speak HTTPS.`,
    }
  }
  if (text === "CERT_HAS_EXPIRED") {
    return {
      result: "certificate",
      message: `The certificate of ${origin} has expired.`,
    }
  }
  if (text === "ERR_TLS_CERT_ALTNAME_INVALID") {
    return {
      result: "certificate",
      message: `The certificate of ${origin} is for another name.`,
    }
  }
  if (/CERT|SIGNATURE|SELF_SIGNED|ISSUER|ERR_TLS/.test(text)) {
    return {
      result: "certificate",
      message: `This machine does not trust the certificate of ${origin}.`,
    }
  }
  return { result: "no_answer", message: `No server answers at ${origin}.` }
}

export function doorChecks(options: {
  /** More roots, for a test. */
  ca?: readonly string[]
}): DoorChecks {
  const proofs = new Map<string, string>()

  async function ask(origin: string, port: number): Promise<DoorCheck> {
    const id = randomBytes(16).toString("hex")
    const proof = randomBytes(32).toString("hex")
    const door = `http://127.0.0.1:${port}`
    let response: Response
    let text: string
    proofs.set(id, proof)
    try {
      response = await fetch(new URL(`${DOOR_CHECK_PATH}/${id}`, origin), {
        redirect: "manual",
        cache: "no-store",
        // A held connection would skip the check of the certificate.
        keepalive: false,
        signal: AbortSignal.timeout(CHECK_MS),
        tls: { ca: [...trustedRoots(), ...(options.ca ?? [])] },
      })
      text = await shortText(response)
    } catch (error) {
      return failure(error, origin)
    } finally {
      proofs.delete(id)
    }
    if (response.ok && field(text, "proof") === proof) {
      return { result: "ok", message: `This runner answers at ${origin}.` }
    }
    if (response.status === 403 && field(text, "code") === "host_refused") {
      return {
        result: "host_changed",
        message: `The server at ${origin} changes the Host header, and it must pass it on as it is.`,
      }
    }
    if ([502, 503, 504].includes(response.status)) {
      return {
        result: "other_server",
        message: `The server at ${origin} cannot reach ${door} (it answers ${response.status}).`,
      }
    }
    return {
      result: "other_server",
      message: `Another server answers at ${origin}. It must send its requests to ${door}.`,
    }
  }

  return { proof: (id) => proofs.get(id) ?? null, run: ask }
}
