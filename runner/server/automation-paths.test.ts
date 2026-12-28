// The automations over the socket of the runner (no server spec 5.8), as the
// Automations page calls them.
import {
  type Automation,
  automationListSchema,
  automationRunPageSchema,
  automationSchema,
  automationSettingsSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startRunner } from "../core/core"
import { makeFakeDriver, stoppedResult } from "../drivers/fake"
import { startServer } from "./server"

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

const HOUR = 60 * 60_000

function setUp() {
  const folder = mkdtempSync(join(tmpdir(), "automation-paths-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  let time = Date.parse("2026-12-01T08:00:00Z")
  const core = startRunner({
    folder,
    now: () => time,
    keepAwake: { setTurns() {}, stop() {} },
    makeDriver: ({ sink }) =>
      makeFakeDriver({
        sink,
        script: () => ({ steps: [], result: stoppedResult }),
      }),
  })
  const server = startServer({ folder, core, name: "Mac" })
  cleanups.push(async () => {
    await server.stop()
    await core.stop()
  })
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`http://runner/v1${path}`, {
      unix: server.path,
      method,
      headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  /** An act that answers the automation. */
  const act = async (method: string, path: string, body?: unknown) => {
    const response = await send(method, `/automations${path}`, body)
    return automationSchema.parse(await response.json())
  }
  const daily = (more: Record<string, unknown> = {}) => ({
    kind: "run",
    name: "Morning report",
    prompt: "Report.",
    madeBy: { kind: "page" },
    runner: core.id,
    provider: "claude",
    model: "claude-haiku-5-5",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 * * *", timeZone: "UTC" },
    },
    ...more,
  })
  return {
    core,
    send,
    act,
    daily,
    make: (more?: Record<string, unknown>) => act("POST", "", daily(more)),
    async runs({ id }: Automation) {
      const response = await send("GET", `/automations/${id}/runs`)
      return automationRunPageSchema.parse(await response.json()).runs
    },
    pass(ms: number) {
      time += ms
      core.clock.tick()
    },
  }
}

// The bug: I paused an automation on the phone and it still ran.
test("an automation that the owner paused still runs", async () => {
  const s = setUp()
  await s.core.ready
  const paused = await s.make()
  const active = await s.make({ name: "Evening report" })
  expect((await s.act("POST", `/${paused.id}/pause`)).state).toBe("paused")
  s.pass(2 * HOUR)
  // The other one shows that the due time came.
  expect(await s.runs(active)).toHaveLength(1)
  expect(await s.runs(paused)).toEqual([])
})

// The bug: a button of the page does nothing, as its path is not served.
test("an act of the page has no path on the runner", async () => {
  const s = setUp()
  await s.core.ready
  const made = await s.send("POST", "/automations", s.daily())
  expect(made.status).toBe(201)
  const { id } = automationSchema.parse(await made.json())

  const changed = await s.act("PATCH", `/${id}`, { name: "Report" })
  expect(changed.name).toBe("Report")
  await s.act("POST", `/${id}/pause`)
  expect((await s.act("POST", `/${id}/resume`)).state).toBe("active")
  await s.act("POST", `/${id}/run`)
  expect(await s.runs(changed)).toHaveLength(1)
  await s.act("DELETE", `/${id}/note`)

  const list = async () => {
    const response = await s.send("GET", "/automations")
    return automationListSchema.parse(await response.json()).automations
  }
  await s.act("DELETE", `/${id}`)
  expect(await list()).toEqual([])
  // An old link still opens it, to restore it.
  expect((await s.act("GET", `/${id}`)).deletedAt).not.toBeNull()
  await s.act("POST", `/${id}/restore`)
  expect((await list()).map((one) => one.id)).toEqual([id])

  const settings = async (method: string, body?: unknown) =>
    automationSettingsSchema.parse(
      await (await s.send(method, "/automations/settings", body)).json(),
    )
  const { limits } = await settings("GET")
  const active = limits.active + 1
  await settings("PATCH", { limits: { ...limits, active } })
  expect((await settings("GET")).limits.active).toBe(active)
})

// The bug: the page says "an unexpected body" in place of the reason.
test("a refusal has no reason that the page can read", async () => {
  const s = setUp()
  const refusal = async (method: string, path: string, body?: unknown) => {
    const response = await s.send(method, `/automations${path}`, body)
    const { error, ...rest } = (await response.json()) as {
      error: { code: string; message: string }
    }
    expect(error.message).not.toBe("")
    return { status: response.status, code: error.code, ...rest }
  }
  const madeBy = { kind: "thread", thread: crypto.randomUUID() }
  const first = await s.make({ madeBy })
  expect(await refusal("POST", "", s.daily({ madeBy }))).toMatchObject({
    status: 400,
    code: "name_taken",
    automation: { id: first.id },
  })
  expect(await refusal("POST", "", {})).toMatchObject({ status: 400 })
  expect(await refusal("POST", `/${crypto.randomUUID()}/pause`)).toEqual({
    status: 404,
    code: "not_found",
  })
  for (const query of ["before=x", "limit=0", "limit=201"]) {
    expect(await refusal("GET", `/${first.id}/runs?${query}`)).toEqual({
      status: 400,
      code: "bad_request",
    })
  }
})

// The bug: Claude Code takes the hooks, the permissions and `.mcp.json` of a
// worktree from its main checkout, and the trust check reads the folder only.
test("an automation makes the agent load the config of a folder that I never trusted", async () => {
  const s = setUp()
  await s.core.ready
  const place = { worktree: { main: "/etc", base: "abc" } }
  const { id } = await s.make()
  for (const [method, path, body] of [
    ["POST", "", s.daily({ name: "Other", place })],
    ["PATCH", `/${id}`, { place }],
  ] as const) {
    const response = await s.send(method, `/automations${path}`, body)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: "invalid" } })
  }
  expect((await s.act("GET", `/${id}`)).place).toBeNull()
})

// The bug: a page that is open shows the automation as it was.
test("an open list hears nothing of an automation that changed", async () => {
  const s = setUp()
  await s.core.ready
  const response = await s.send("GET", "/threads/events")
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error("The list has no stream.")
  cleanups.push(() => reader.cancel())
  const decoder = new TextDecoder()
  let text = ""
  const until = async (part: string) => {
    while (!text.includes(part)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`The stream ended before "${part}".`)
      text += decoder.decode(value, { stream: true })
    }
    text = ""
  }
  await until("event: live")
  const { id } = await s.make()
  await until("event: automations")
  await s.act("POST", `/${id}/pause`)
  await until("event: automations")
})
