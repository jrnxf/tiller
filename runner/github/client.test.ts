// The tests of the GitHub client (thread-tools issue 04). Each one runs the
// real client on a program in a temp folder.
import { afterEach, expect, jest, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scheduler } from "node:timers/promises"

import { GithubError, makeGithubClient } from "./client"
import { makeFakeGh } from "./fake-gh"

const folders: string[] = []
const leftovers: number[] = []

afterEach(() => {
  jest.useRealTimers()
  for (const pid of leftovers.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Gone.
    }
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** The wait of each poll of `appears`, on the real clock. */
const POLL_MS = 5

/**
 * Waits for a file to exist, for at most `polls` polls. It polls, because
 * fs.watch on macOS sometimes gives no event at all. The fake timers of the
 * test also stop `Bun.sleep` and every clock, so the cap is a count of
 * polls, and each poll sleeps on the real clock.
 */
async function appears(path: string, polls: number): Promise<boolean> {
  for (let poll = 0; !existsSync(path); poll++) {
    if (poll >= polls) return false
    Bun.sleepSync(POLL_MS)
    await scheduler.yield()
  }
  return true
}

function stateOf(pid: number): string {
  const ps = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
  return ps.stdout.toString().trim()
}

test("a gh call whose child holds its output ends at the time limit and leaves no process", async () => {
  // A `gh` and its child both ignore SIGTERM, and the child keeps the output
  // pipe open. A kill of `gh` alone leaves the read of the output waiting for
  // the child, so the call holds a slot of the watch for good. Only a kill
  // of the group ends both.
  const folder = mkdtempSync(join(tmpdir(), "runner-github-"))
  folders.push(folder)
  const gh = join(folder, "gh")
  writeFileSync(
    gh,
    `#!/bin/sh
trap '' TERM
sleep 30 &
echo "$$ $!" > "$PIDS"
: > "$PIDS.ready"
wait`,
  )
  chmodSync(gh, 0o755)
  const file = join(folder, "pids")
  const limitMs = 1_000
  const client = makeGithubClient({
    dataFolder: folder,
    gh,
    limitMs,
    env: { PIDS: file, GH_CONFIG_DIR: folder },
  })

  // Start the real process group, but only advance the deadline once the
  // shell has written both pids. Starting the script can outlast the limit.
  // Under 48 concurrent starts the fixture alone can take nearly 5s.
  const readyPolls = 8_000 / POLL_MS
  jest.useFakeTimers()
  const outcome = client.read({ owner: "acme", name: "widgets" }, 1).then(
    () => "answered",
    (error: unknown) => (error instanceof GithubError ? error.kind : "other"),
  )
  if (!(await appears(`${file}.ready`, readyPolls))) {
    // End the group through the limit, and keep any pids for the cleanup.
    // A half-written file can give 0, and a kill of pid 0 hits this test.
    const seen = existsSync(file) ? readFileSync(file, "utf8") : ""
    leftovers.push(
      ...seen
        .split(/\s+/)
        .map(Number)
        .filter((pid) => pid > 0),
    )
    jest.advanceTimersByTime(limitMs)
    await outcome
    throw new Error(
      `The gh fixture never wrote pids.ready in ${readyPolls} polls of ${POLL_MS}ms`,
    )
  }
  const pids = readFileSync(file, "utf8").trim().split(" ").map(Number)
  expect(pids).toHaveLength(2)
  leftovers.push(...pids)
  jest.advanceTimersByTime(limitMs)
  expect(await outcome).toBe("timeout")
  jest.useRealTimers()

  // SIGKILL returns before the OS reaps the group. Wait for both entries
  // to disappear, including any zombies.
  const deadline = performance.now() + 1_000
  while (pids.some(stateOf) && performance.now() < deadline) {
    await scheduler.yield()
  }
  expect(pids.map(stateOf)).toEqual(["", ""])
}, 10_000)

// Bug: a `gh auth status` that passed its time limit read as signed out, so
// the watch logged "gh is signed_out" and stopped all reads for 10m. A wake
// with no network did the same: `gh` then calls its token invalid.
test("a gh auth status with no answer is a time-out, not a sign-out", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-github-"))
  folders.push(folder)
  const slow = join(folder, "slow-gh")
  writeFileSync(slow, "#!/bin/sh\nexec sleep 30\n")
  chmodSync(slow, 0o755)
  const late = makeGithubClient({
    dataFolder: folder,
    gh: slow,
    limitMs: 300,
    env: { GH_CONFIG_DIR: folder },
  })
  expect(await late.signIn()).toBe("timeout")

  const gh = makeFakeGh(folder, { auth: "offline" })
  const client = makeGithubClient({
    dataFolder: gh.folder,
    gh: gh.path,
    env: gh.env,
  })
  expect(await client.signIn()).toBe("timeout")
  // A real answer of signed out stays signed out.
  gh.set({ auth: "signed_out" })
  expect(await client.signIn()).toBe("signed_out")
})
