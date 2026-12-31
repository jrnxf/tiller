import { afterEach, expect, setSystemTime, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { planLimits } from "../../limits"
import { codexProvider, probeCodex } from "../../providers/codex"
import { makeFakeCodex } from "./fake-app-server"
import { startCodex } from "./rpc"

const folders: string[] = []
function folder() {
  const path = mkdtempSync(join(tmpdir(), "fake-codex-"))
  folders.push(path)
  return path
}

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

test("an open request hangs after the Codex process exits", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "first" },
    { method: "second", exit: true },
  ])
  const rpc = startCodex(path)
  try {
    const answers = await Promise.allSettled([
      rpc.request("first"),
      rpc.request("second"),
    ])
    expect(answers.map((answer) => answer.status)).toEqual([
      "rejected",
      "rejected",
    ])
    await expect(rpc.request("later")).rejects.toThrow()
  } finally {
    await rpc.close()
  }
})

// Bug: the leader exits by itself and a child that it left keeps stdout
// open, so `close` never comes and each open request hangs.
test("a Codex process that leaves a child holds its open requests", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "first", grandchild: true, exit: true },
  ])
  const rpc = startCodex(path)
  try {
    const answer = await Promise.race([
      rpc.request("first").then(
        () => "answered",
        () => "rejected",
      ),
      Bun.sleep(3_000).then(() => "hung"),
    ])
    expect(answer).toBe("rejected")
  } finally {
    await rpc.close()
  }
})

// Bug: a process outside the group of Codex kept stdout open after the kill
// of the timeout, so the probe, and the cached provider answer that waits
// for it, never ended. Codex showed as checking until a runner restart.
test("a probe of a Codex that leaves a process outside its group answers unresponsive at the timeout", async () => {
  const dir = folder()
  const path = makeFakeCodex(dir, [{ method: "initialize", outsider: true }])
  try {
    const answer = await Promise.race([
      probeCodex(path).then(({ provider }) => provider.notReady),
      Bun.sleep(10_000).then(() => "hung"),
    ])
    expect(answer).toBe("unresponsive")
  } finally {
    const pid = Number(
      await Bun.file(join(dir, "outsider.pid"))
        .text()
        .catch(() => "0"),
    )
    try {
      if (pid > 1) process.kill(pid, "SIGKILL")
    } catch {
      // The process is gone already.
    }
  }
}, 15_000)

// The bug: a Codex that prints with no end keeps the event loop busy, so the
// time limit of the check never comes and the runner stops.
test("the probe of a Codex that prints with no end stops it, and a thread has no limit", async () => {
  const at = folder()
  const path = join(at, "codex")
  const lines = `head -c 2000000 /dev/zero | tr '\\0' x | fold -w 60`
  writeFileSync(path, `#!/bin/sh\n${lines}\nsleep 30\n`, { mode: 0o755 })
  expect((await probeCodex(path)).fault).toContain("too much")

  writeFileSync(
    path,
    `#!/bin/sh\n${lines}\necho; echo '{"id":1,"result":1}'\nsleep 30\n`,
  )
  const rpc = startCodex(path, { log: () => undefined })
  try {
    expect(await rpc.request("first")).toBe(1)
  } finally {
    await rpc.close()
  }
})

test("a Codex CLI older than the driver supports shows as ready", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "initialize", result: { userAgent: "codex/0.99.0 (macOS)" } },
  ])
  expect((await probeCodex(path)).provider).toMatchObject({
    ready: false,
    reason: "Update Codex CLI to 0.167.1 or later.",
    notReady: "outdated",
  })
})

// The bug: "the app tells a user with no Codex to sign in to Codex" (more
// drivers issue 10). Usage shows its sign-in line from this field, so a
// signed-out Codex must say so, apart from one that is not installed.
test("a signed-out Codex is named as signed out", async () => {
  const path = makeFakeCodex(folder(), [
    { method: "initialize", result: { userAgent: "codex/0.168.0 (macOS)" } },
    { method: "initialized" },
    {
      method: "account/read",
      result: { account: null, requiresOpenaiAuth: true },
    },
  ])
  expect((await probeCodex(path)).provider).toMatchObject({
    ready: false,
    notReady: "signed_out",
  })
})

// The bug: after a sign-out, or with an API key, Usage kept "this week 70" of
// the old account, and "Sign in to Codex to see its limits." never showed.
test("the Codex limits go with the account, and stay when Codex is silent", async () => {
  const start = [
    { method: "initialize", result: { userAgent: "codex/0.168.0 (macOS)" } },
    { method: "initialized" },
  ]
  const signedIn = (account: { type: string } | null) => ({
    method: "account/read",
    result: { account, requiresOpenaiAuth: true },
  })
  const models = {
    method: "model/list",
    result: { data: [], nextCursor: null },
  }
  const plan = [
    ...start,
    signedIn({ type: "chatgpt" }),
    models,
    {
      method: "account/rateLimits/read",
      result: {
        rateLimits: {
          primary: null,
          secondary: {
            usedPercent: 70,
            windowDurationMins: 10_080,
            resetsAt: Math.floor(Date.now() / 1000) + 86_400,
          },
        },
      },
    },
  ]
  const noLimits = {
    method: "account/rateLimits/read",
    error: { code: 1, message: "no plan" },
  }
  const usedAfter = async (steps: Parameters<typeof makeFakeCodex>[1]) => {
    await probeCodex(makeFakeCodex(folder(), steps))
    return planLimits
      .list()
      .filter(({ provider }) => provider === "codex")
      .flatMap(({ windows }) => windows.map((one) => one.utilization))
  }
  try {
    expect(await usedAfter(plan)).toEqual([0.7])
    // Codex exits before it names an account.
    expect(await usedAfter(start)).toEqual([0.7])
    expect(await usedAfter([...start, signedIn(null)])).toEqual([])
    expect(await usedAfter(plan)).toEqual([0.7])
    expect(
      await usedAfter([
        ...start,
        signedIn({ type: "apiKey" }),
        models,
        noLimits,
      ]),
    ).toEqual([])
  } finally {
    planLimits.agent("codex").signedOut()
  }
})

test("a turn hangs when Codex asks for an unknown method", async () => {
  const path = makeFakeCodex(folder(), [
    {
      method: "first",
      send: [{ method: "unknown" }, { id: 0, method: "unknown" }],
      result: null,
    },
    { reply: { id: 0, error: { code: -32601, message: "Method not found" } } },
    { method: "next", result: "done" },
  ])
  const rpc = startCodex(path, { handle: () => false, log: () => {} })
  try {
    await rpc.request("first")
    expect(await rpc.request("next")).toBe("done")
  } finally {
    await rpc.close()
  }
})

/** Waits until the cache gives the answer of the probe that runs now. */
async function untilReady(codex: string, ready: boolean): Promise<void> {
  for (let tries = 0; tries < 1_000; tries++) {
    if ((await codexProvider(codex)).provider.ready === ready) return
    await Bun.sleep(10)
  }
  throw new Error(`Codex never answered ready: ${ready}.`)
}

// Bug: each read after the cache ended waited for a new probe (1-5s), so
// Settings, which cuts its read at 2s, said "The runner did not answer." for
// a healthy runner. A read gives the last answer while the probe runs.
test("Codex keeps its last answer while it probes again after the cache ends", async () => {
  const dir = folder()
  const codex = join(dir, "codex")
  const now = Date.now()
  try {
    setSystemTime(new Date(now))
    makeFakeCodex(dir, [
      { method: "initialize", result: { userAgent: "codex/0.99.0" } },
    ])
    expect((await codexProvider(codex)).provider.ready).toBe(false)
    makeFakeCodex(dir, [
      { method: "initialize", result: { userAgent: "codex/0.168.0-alpha.1" } },
      { method: "initialized" },
      {
        method: "account/read",
        result: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
      },
      { method: "model/list", result: { data: [], nextCursor: null } },
      {
        method: "account/rateLimits/read",
        result: { rateLimits: { primary: null, secondary: null } },
      },
    ])
    // A not-ready answer lasts 15s. Then a read gets it once more, at once.
    setSystemTime(new Date(now + 15_000))
    expect((await codexProvider(codex)).provider.ready).toBe(false)
    await untilReady(codex, true)
    makeFakeCodex(dir, [
      { method: "initialize", result: { userAgent: "codex/0.99.0" } },
    ])
    // A ready answer lasts 10m.
    setSystemTime(new Date(now + 15_000 + 599_000))
    expect((await codexProvider(codex)).provider.ready).toBe(true)
    setSystemTime(new Date(now + 15_000 + 600_000))
    expect((await codexProvider(codex)).provider.ready).toBe(true)
    await untilReady(codex, false)
  } finally {
    setSystemTime()
  }
})
