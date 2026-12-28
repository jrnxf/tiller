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
