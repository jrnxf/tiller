// `tiller-runner pair [--origin <url>]` (no server spec 5.2): makes a pairing
// for a device, on a machine with no screen. It asks the runner that serves
// the data folder, over its socket, as only that runner can write the store.
// The code goes to the terminal of the owner and nowhere else: no log.
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  runnerPairingCreateSchema,
  runnerPairingSchema,
} from "@jrnxf/tiller/chat/protocol"
import { renderUnicodeCompact } from "uqr"

import { formatPairingCode } from "../../shared/access/pairing"

const USAGE = "Usage: tiller-runner pair [--origin https://<host>]"

/** A local socket answers fast. The limit ends a wait for a hung runner. */
const ANSWER_MS = 5_000

/** The origin of the arguments, or null when they are wrong. */
function readArgs(args: readonly string[]): { origin?: string } | null {
  if (args.length === 0) return {}
  const [flag, origin] = args
  if (args.length !== 2 || flag !== "--origin" || !origin) return null
  return { origin }
}

export async function runPair(
  args: readonly string[],
  deps: { socket: string; print?: (line: string) => void },
): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line))
  const body = readArgs(args)
  if (body === null) {
    print(USAGE)
    return 2
  }
  // The runner checks it too. This line names the flag.
  if (!runnerPairingCreateSchema.safeParse(body).success) {
    print(
      "The --origin must be an https URL, such as https://tiller.example.com, or http on this computer.",
    )
    return 2
  }
  let response: Response
  try {
    response = await fetch("http://runner/v1/pairings", {
      method: "POST",
      unix: deps.socket,
      headers: {
        "content-type": "application/json",
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_MS),
    })
  } catch {
    print(`No runner answers at ${deps.socket}. Start the runner first.`)
    return 1
  }
  const answer: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const { message } = (answer ?? {}) as { message?: unknown }
    print(
      typeof message === "string"
        ? message
        : `The runner answered ${response.status}.`,
    )
    return 1
  }
  const pairing = runnerPairingSchema.safeParse(answer)
  if (!pairing.success) {
    // No detail: the answer can hold the code.
    print("The runner gave an answer that this version does not know.")
    return 1
  }
  const { code, link, expiresAt } = pairing.data
  const minutes = Math.max(1, Math.round((expiresAt - Date.now()) / 60_000))
  const lines = [
    `A pairing for one device. It works one time and ends in ${minutes}m.`,
    "",
    `  Code: ${formatPairingCode(code)}`,
  ]
  if (link !== null) {
    lines.push(`  Link: ${link}`, "", renderUnicodeCompact(link, { border: 2 }))
  }
  print(lines.join("\n"))
  return 0
}
