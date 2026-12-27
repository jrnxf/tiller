// The Podman sandbox with a stand-in for the Podman binary, for what a real
// Podman cannot show on demand. The probes against containers are in
// podman.sandbox.ts.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  writeHungPodman,
  type HungPodman,
} from "../../tests/support/hung-podman"
import { until } from "../../tests/support/service-process"
import { createPodmanSandbox } from "./podman"

let hung: HungPodman

beforeAll(async () => {
  hung = await writeHungPodman()
})

afterAll(async () => {
  await hung.remove()
})

function isGone(pid: number): true | null {
  try {
    process.kill(pid, 0)
    return null
  } catch {
    return true
  }
}

// The bug: a hung Podman made the agent pages, the run lists and the Machine
// screen spin, as no read had a time limit. A kill of Podman alone also left
// its child to run.
test("a read for a screen fails in its time and leaves no process", async () => {
  const sandbox = createPodmanSandbox({
    instance: "test",
    // This test makes no run, so it writes no skill.
    skillsDir: join(tmpdir(), "no-skills"),
    binary: hung.binary,
    readLimits: { imageToolsMs: 500, storageMs: 500, freeDiskMs: 500 },
  })

  await Promise.all([
    expect(sandbox.imageTools("tiller-sandbox:1")).rejects.toThrow(
      "podman image did not answer",
    ),
    expect(sandbox.storage()).rejects.toThrow("did not answer"),
    expect(
      sandbox.volumeBytes(randomUUID(), { timeLimitMs: 500 }),
    ).rejects.toThrow("podman unshare did not answer"),
  ])

  // Each of the four commands (image inspect, info, system df and unshare)
  // starts at most one child. On a loaded machine, the time limit can kill a
  // command before its child starts, so fewer than four can show. At least
  // one must show, or the test proves nothing about the children.
  const children = await hung.children()
  expect(children.length).toBeGreaterThan(0)
  expect(children.length).toBeLessThanOrEqual(4)
  for (const pid of children) {
    await until(`end of the process ${pid}`, () => isGone(pid), 2000)
  }
})
