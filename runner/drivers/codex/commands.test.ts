import { afterEach, expect, test } from "bun:test"

import { endLeftovers } from "./commands"
import { itemKey } from "./work"

const started: Bun.Subprocess[] = []

afterEach(async () => {
  for (const one of started.splice(0)) {
    one.kill("SIGKILL")
    await one.exited
  }
})

/** A process that the command with this item id left behind. */
function leftBy(thread: string, item: string) {
  const one = Bun.spawn(["sleep", "30"], {
    detached: true,
    env: {
      ...process.env,
      CODEX_THREAD_ID: thread,
      CODEX_TOOL_CALL_ID: item,
    },
    stdio: ["ignore", "ignore", "ignore"],
  })
  started.push(one)
  return one
}

// Bug: a stop ends the server that an earlier turn started, or it leaves a
// process of the stopped turn on. A local model can give the same id to a
// command of another thread. Linux only: macOS hides the environment of
// `sleep`.
test.skipIf(process.platform !== "linux")(
  "a stop ends the wrong process that a command left behind",
  async () => {
    const thread = crypto.randomUUID()
    const stopped = leftBy(thread, "call_1")
    const others = [
      // Its id starts with the same text.
      leftBy(thread, "call_10"),
      leftBy(crypto.randomUUID(), "call_1"),
    ]

    const end = Date.now() + 5_000
    const items = new Set([itemKey(thread, "call_1")])
    await endLeftovers(items, () => Date.now() > end)

    await stopped.exited
    expect(stopped.signalCode).toBe("SIGKILL")
    // Signal 0 only looks. It throws for a process that is gone.
    for (const { pid } of others) expect(process.kill(pid, 0)).toBe(true)
  },
)
