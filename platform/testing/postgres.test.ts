// The bugs: a test run that is killed, or stopped with Ctrl-C, leaves its
// cluster running and its files in the temp folder. In a sandbox the temp
// folder is memory, so each left cluster takes memory from the next run.

import { afterAll, beforeAll, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// An own temp dir keeps the test away from the cluster of this test run.
let sandbox = ""

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "tiller-pg-test-"))
})

afterAll(async () => {
  await rm(sandbox, { recursive: true, force: true })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function clusters(): string[] {
  return readdirSync(sandbox)
    .filter((n) => n.startsWith("tiller-pg-"))
    .map((n) => join(sandbox, n))
}

function serverPid(folder: string): number {
  const file = join(folder, "data", "postmaster.pid")
  return Number(readFileSync(file, "utf8").split("\n")[0])
}

async function waitFor(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(25)
  }
}

/** Starts a process that holds a cluster in the sandbox, as a test run does. */
async function holder() {
  const source = join(import.meta.dir, "postgres.ts")
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      `const { startPostgres } = await import(${JSON.stringify(source)});
       await startPostgres();
       console.log("ready");
       setInterval(() => {}, 1000);`,
    ],
    {
      env: { ...process.env, TMPDIR: sandbox },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const reader = child.stdout.getReader()
  let output = ""
  while (!output.includes("ready")) {
    const { done, value } = await reader.read()
    if (done) throw new Error(`child ended early: ${output}`)
    output += new TextDecoder().decode(value)
  }
  return child
}

test("a killed test run leaves no cluster", async () => {
  let pid: number | undefined
  const run = await holder()
  try {
    const [folder] = clusters()
    if (folder === undefined) throw new Error("the cluster is missing")
    const server = serverPid(folder)
    pid = server

    // A hard kill of the test run runs no code of it. The reaper still stops
    // the cluster and removes its folder.
    run.kill("SIGKILL")
    await run.exited
    await waitFor("the reaper", () => !alive(server) && clusters().length === 0)
  } finally {
    run.kill("SIGKILL")
    if (pid !== undefined && alive(pid)) process.kill(pid, "SIGKILL")
  }
}, 60_000)
