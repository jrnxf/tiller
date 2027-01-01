// Tells each machine what this phone wants of it, at one path of the door. A
// machine that is off hears it later.
import type { Machines, OpenMachine } from "./store"

const ANSWER_MS = 10_000

export type Teller = {
  /** Tells each machine that did not hear the present body yet. */
  tell(): void
  /** The machine hears the present body again. */
  forget(machine: OpenMachine): void
}

export function createTeller({
  machines,
  path,
  wanted,
  heard,
  failed,
}: {
  machines: Machines
  path: string
  /** The body for a machine, "" for a DELETE, or null when nobody knows yet. */
  wanted(machine: OpenMachine): Promise<string | null>
  heard(machine: OpenMachine, body: string, answer: Response): Promise<void>
  /** A machine did not hear it. */
  failed(): void
}): Teller {
  /** What each machine took in this run. A new pairing is another machine. */
  const told = new WeakMap<OpenMachine, string>()
  const busy = new WeakSet<OpenMachine>()

  async function match(machine: OpenMachine) {
    if (busy.has(machine)) return
    busy.add(machine)
    try {
      // A switch can turn while the machine answers, so it looks again.
      while (machines.open().includes(machine)) {
        const body = await wanted(machine)
        if (body === null || told.get(machine) === body) return
        // With no answer, nobody knows whether the machine took it.
        told.delete(machine)
        const answer = await machine.fetch(`${machine.url}${path}`, {
          method: body === "" ? "DELETE" : "PUT",
          headers: { "content-type": "application/json" },
          ...(body === "" ? {} : { body }),
          signal: AbortSignal.timeout(ANSWER_MS),
        })
        if (answer.status >= 500) throw new Error(`${answer.status}`)
        told.set(machine, body)
        await heard(machine, body, answer)
      }
    } catch {
      failed()
    } finally {
      busy.delete(machine)
    }
  }

  return {
    tell() {
      for (const machine of machines.open()) void match(machine)
    },
    forget: (machine) => void told.delete(machine),
  }
}
