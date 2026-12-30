import { expect, test } from "bun:test"

import { openPidfd } from "./pidfd"

// The bug: the stop checks the pid of the run file, then signals the pid. A
// process that took the pid in that gap got the SIGTERM. A test cannot make
// the system give a pid to a new process, so it proves the guard on a child
// that ended and was reaped: the send through its pidfd fails. It covers the
// pidfd calls of the compiled runner, not the order in `stopRunner`.
test.skipIf(process.platform !== "linux")(
  "on Linux, the stop does not signal a process that took the pid of the runner after the check",
  async () => {
    const live = Bun.spawn(["sleep", "30"])
    const held = openPidfd(live.pid)
    if (held === null || held === "gone") throw new Error(`no pidfd: ${held}`)
    held.send(15)
    held.close()
    await live.exited
    expect(live.signalCode).toBe("SIGTERM")

    const ended = Bun.spawn(["sleep", "0.1"])
    const late = openPidfd(ended.pid)
    if (late === null || late === "gone") throw new Error(`no pidfd: ${late}`)
    await ended.exited
    expect(() => late.send(15)).toThrow()
    late.close()
  },
)
