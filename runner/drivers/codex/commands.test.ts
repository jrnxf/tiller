import { afterEach, expect, test } from "bun:test"

import { endLeftovers } from "./commands"

const started: Bun.Subprocess[] = []

afterEach(async () => {
  for (const one of started.splice(0)) {
    one.kill("SIGKILL")
    await one.exited
  }
})

/** A process that the command with this item id left behind. */
function leftBy(item: string) {
  const one = Bun.spawn(["sleep", "30"], {
    detached: true,
    env: { ...process.env, CODEX_TOOL_CALL_ID: item },
    stdio: ["ignore", "ignore", "ignore"],
  })
  started.push(one)
  return one
}

// Bug: a stop ends the server that an earlier turn started, or it leaves a
// process of the stopped turn on. Linux only: macOS hides the environment of
// `sleep`.
test.skipIf(process.platform !== "linux")(
  "a stop ends the wrong process that a command left behind",
  async () => {
    const mine = `mine-${process.pid}`
    const stopped = leftBy(mine)
    // Its id starts with the same text.
    const earlier = leftBy(`${mine}-earlier`)

    const end = Date.now() + 5_000
    await endLeftovers(new Set([mine]), () => Date.now() > end)

    await stopped.exited
    expect(stopped.signalCode).toBe("SIGKILL")
    // Signal 0 only looks. It throws for a process that is gone.
    expect(process.kill(earlier.pid, 0)).toBe(true)
  },
)
