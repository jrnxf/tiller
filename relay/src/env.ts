import type { Machine } from "./machine"

/** The bindings are in `wrangler.jsonc`. The rest are secrets (docs/relay.md). */
export type Env = {
  MACHINES: DurableObjectNamespace<Machine>
  /** Requests of one address, and new machines of one address. */
  REQUESTS: RateLimit
  CLAIMS: RateLimit
  /** The text of the push key of Apple, a .p8 file. */
  APPLE_KEY?: string
  APPLE_KEY_ID?: string
  APPLE_TEAM_ID?: string
  /** "on" lets a new machine in. */
  NEW_MACHINES?: string
  /** The most pushes of a machine in a day, in place of the one in the code. */
  PUSHES_A_DAY?: string
  /** The addresses of blocked machines, with a space or a new line between. */
  BLOCKED?: string
}
