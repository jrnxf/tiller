// Which machine gets a request about an automation (no server spec 5.8).
import { expect, test } from "bun:test"

import {
  AUTOMATIONS_PATH,
  createAutomationMachines,
} from "./automation-machines"

const source = (key: string, runner: string | null) =>
  ({
    config: { key, kind: "runner", baseUrl: `https://${key}.example.com` },
    info: runner === null ? null : { id: runner },
  }) as never

/** Machines that take each request, but do not say who they are. */
function machines(sources: never[]) {
  const sent: string[] = []
  const all = createAutomationMachines({
    sources: () => sources,
    fetch: (input, init) => {
      const { hostname, pathname } = new URL(input)
      const [key] = hostname.split(".")
      sent.push(`${init?.method ?? "GET"} ${key} ${pathname}`)
      if (pathname.endsWith("/info")) return Promise.reject(new Error("off"))
      return Promise.resolve(Response.json({}))
    },
  })
  return { all, sent }
}

// The bug: an automation that I made for one machine ran on the other.
test("a new automation goes to its machine, and to no other one", async () => {
  const { all, sent } = machines([
    source("studio", "studio-id"),
    source("laptop", "laptop-id"),
  ])
  const key = await all.ofRunner("laptop-id")
  await all.at(key).post(AUTOMATIONS_PATH, {})
  expect(sent).toEqual([`POST laptop ${AUTOMATIONS_PATH}`])
})

test("a machine with no connection refuses, and no other one takes it", async () => {
  const { all, sent } = machines([
    source("studio", "studio-id"),
    source("laptop", null),
  ])
  await expect(all.ofRunner("laptop-id")).rejects.toMatchObject({
    code: "not_connected",
  })
  expect(sent.filter((line) => line.startsWith("POST"))).toEqual([])
})

// The bug: an added machine that gives the id of another runner gets the
// automations of that runner.
test("an added machine that names another runner gets nothing for it", async () => {
  const added = {
    config: {
      key: "runner:added-id",
      kind: "runner",
      baseUrl: "https://added.example.com",
      runner: "added-id",
    },
    info: null,
  } as never
  const all = createAutomationMachines({
    sources: () => [source("studio", "studio-id"), added],
    fetch: () =>
      Promise.resolve(
        Response.json({
          kind: "runner",
          id: "laptop-id",
          name: "Laptop",
          versions: { min: 1, max: 99 },
        }),
      ),
  })
  await expect(all.ofRunner("laptop-id")).rejects.toMatchObject({
    code: "not_connected",
  })
  expect(await all.ofRunner("added-id")).toBe("runner:added-id")
})

// The bug: a link to an automation never opened, because another machine took
// the request and gave no answer.
test("a machine that gives no answer does not hide the machine of a link", async () => {
  const automation = {
    id: "standup",
    kind: "run",
    name: "Standup",
    prompt: "Write my standup.",
    trigger: {
      kind: "time",
      rule: { type: "cron", cron: "0 9 * * 1-5", timeZone: "UTC" },
    },
    words: "At 09:00 AM, Monday through Friday, UTC",
    state: "active",
    nextAt: 0,
    next: [0],
    runner: "laptop-id",
    place: { folder: "/home/user/app" },
    result: "fresh_session",
    thread: null,
    provider: "claude",
    model: "",
    effort: null,
    permissionMode: null,
    quiet: true,
    dailyCap: 24,
    note: null,
    noteAt: null,
    lastRun: null,
    madeBy: { kind: "owner" },
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  }
  const all = createAutomationMachines({
    sources: () => [
      source("studio", "studio-id"),
      source("laptop", "laptop-id"),
    ],
    fetch: (input) =>
      new URL(input).hostname.startsWith("studio")
        ? new Promise(() => {})
        : Promise.resolve(Response.json(automation)),
  })
  expect(await all.ofAutomation(automation.id)).toBe("laptop")
})
