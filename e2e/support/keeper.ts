// The parent of a runner of the browser tests (./door.ts):
//
//   bun keeper.ts <folder of the runner>
//
// A run that is stopped hard runs no cleanup, and a runner never ends by
// itself. So this process holds the read end of a pipe from the test process.
// A line on it stops the runner, and the folder stays. The line "kill" ends the
// runner as a crash does, with no word to it. The end of the pipe
// means that the test process is gone: the runner stops, and the folder goes.
import { rm } from "node:fs/promises"
import { join } from "node:path"

/** How long a runner gets to stop. */
const STOP_MS = 10_000
/** How long the end of the pipe can come after the end of the runner. */
const GONE_MS = 2000

const folder = process.argv[2]
if (folder === undefined) throw new Error("Give the folder of the runner.")

// A stop of the whole process tree sends these here too. The runner takes its
// own, and this process still has the folder to remove.
for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(name, () => {})
}

const runner = Bun.spawn(
  [process.execPath, join(import.meta.dir, "../../runner/main.ts")],
  { stdin: "ignore", stdout: "inherit", stderr: "inherit" },
)

let ending = false
async function end(signal: "SIGTERM" | "SIGKILL"): Promise<number> {
  ending = true
  runner.kill(signal)
  const timer = setTimeout(() => runner.kill("SIGKILL"), STOP_MS)
  const code = await runner.exited
  clearTimeout(timer)
  return code
}

// A runner that ends by itself: the test process reads its last words when
// this process ends too.
void runner.exited.then(async (code) => {
  await Bun.sleep(GONE_MS)
  if (!ending) process.exit(code)
})

const { done, value } = await Bun.stdin.stream().getReader().read()
const crash = !done && new TextDecoder().decode(value).trim() === "kill"
const code = await end(crash ? "SIGKILL" : "SIGTERM")
if (done) await rm(folder, { recursive: true, force: true })
process.exit(code)
