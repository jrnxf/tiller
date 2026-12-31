import {
  applePushSubscribeSchema,
  liveStartSchema,
  PROTOCOL_VERSION,
  REFUSAL,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { targetOf } from "../alerts/target"
import { createAlerts, type Permission } from "./alerts"
import { createMachines } from "./store"

const TOKEN = "ab".repeat(32)
const tick = () => Bun.sleep(5)

/** A phone with the machines studio and laptop, and what each one holds. */
function phone() {
  const items = new Map<string, string>()
  const held = new Map<string, { token: string; key: string }>()
  /** The token that starts a Live Activity, at each machine that has it. */
  const live = new Map<string, string>()
  const off = new Set<string>()
  const says = {
    permission: "on" as Permission,
    token: TOKEN,
    start: null as string | null,
    liveChecks: 0,
  }
  const start = () => {
    const machines = createMachines({
      vault: {
        all: () => [...items.values()],
        save: (runner, value) => void items.set(runner, value),
        remove: (runner) => void items.delete(runner),
      },
      forget: () => undefined,
      send: async (input, init) => {
        const { hostname, pathname } = new URL(input)
        const runner = hostname.split(".")[0] ?? ""
        if (off.has(runner)) throw new TypeError("The network request failed.")
        if (pathname === "/v1/info") return Response.json({ id: runner })
        if (pathname === "/v1/push/live") {
          if (init?.method === "DELETE") live.delete(runner)
          else {
            const body: unknown = JSON.parse(String(init?.body))
            live.set(runner, liveStartSchema.parse(body).token)
          }
        } else if (init?.method === "DELETE") held.delete(runner)
        else {
          const body: unknown = JSON.parse(String(init?.body))
          held.set(runner, applePushSubscribeSchema.parse(body))
        }
        return Response.json({
          publicKey: "key",
          subscription: null,
          apple: { ready: true, subscription: null },
          lastPushAt: null,
        })
      },
    })
    const alerts = createAlerts({
      machines,
      againMs: 1,
      live: {
        start: async () => ({ isOn: true, token: says.start }),
        check: async () => void says.liveChecks++,
      },
      phone: {
        permission: async () => says.permission,
        request: async () => says.permission,
        address: async () => ({
          token: says.token,
          environment: "sandbox",
          topic: "com.example.phone",
        }),
      },
    })
    return { machines, alerts }
  }
  const { machines, alerts } = start()
  for (const runner of ["studio", "laptop"]) {
    machines.keep({
      runner,
      url: `https://${runner}.example.com`,
      name: runner,
      device: `phone-at-${runner}`,
      credential: `bearer-of-${runner}`,
    })
  }
  return { held, live, off, says, start, machines, alerts }
}

// The bug: the owner turns the alerts of a machine off while it sleeps, and it
// sends them again as soon as it wakes up.
test("a switch off reaches a machine that was away, and no other machine", async () => {
  const { held, off, machines, alerts } = phone()
  alerts.check()
  await tick()
  const laptop = held.get("laptop")
  if (laptop === undefined) throw new Error("The laptop heard nothing.")
  expect(held.get("studio")?.key).not.toBe(laptop.key)
  off.add("studio")
  machines.setAlerts("studio", false)
  await tick()
  expect(held.has("studio")).toBe(true)
  off.delete("studio")
  await tick()
  expect([...held]).toEqual([["laptop", laptop]])
})

// The bug: Apple gives the phone another token, or a machine lost its store,
// and no alert comes any more while the switch is on.
test("each start and each new token goes to every machine", async () => {
  const { held, says, alerts, start } = phone()
  alerts.check()
  await tick()
  const first = held.get("studio")
  says.token = "cd".repeat(32)
  alerts.check()
  await tick()
  expect(held.get("studio")).toMatchObject({
    key: first?.key ?? "",
    token: says.token,
  })
  const before = new Map(held)
  held.clear()
  start().alerts.check()
  await tick()
  // The same key: an alert that is on its way still opens.
  expect(held).toEqual(before)
})

// The bug: Apple gives the token of a Live Activity some seconds after the start
// of the app, and no machine ever starts one.
test("a start token that comes late goes to every machine", async () => {
  const { live, says, alerts } = phone()
  alerts.check()
  await tick()
  expect(live.size).toBe(0)
  says.start = "ef".repeat(64)
  alerts.check()
  await tick()
  expect([...live]).toEqual([
    ["studio", says.start],
    ["laptop", says.start],
  ])
})

// The bug: the owner turns the alerts of a Mac off, or removes it, while it
// sleeps, and its counts stay on the Lock Screen for hours.
test("the phone ends the activity of a machine that is off itself", async () => {
  const { live, off, says, machines, alerts } = phone()
  says.start = "ef".repeat(64)
  alerts.check()
  await tick()
  off.add("studio")
  machines.setAlerts("studio", false)
  expect(says.liveChecks).toBe(1)
  off.delete("studio")
  await tick()
  expect([...live.keys()]).toEqual(["laptop"])
  const checks = says.liveChecks
  machines.drop("laptop")
  expect(says.liveChecks).toBe(checks + 1)
})

// The bug: the protocol gets a new version, and only the Swift code
// fails, because Swift has its own copy of the values.
test("the Swift code speaks the protocol of the app", async () => {
  const read = (file: string) =>
    Bun.file(new URL(`../../modules/${file}`, import.meta.url)).text()
  const door = await read("tiller-vault/ios/Door.swift")
  const version = /protocolVersion = "(\d+)"/.exec(door)?.[1]
  expect(version).toBe(String(PROTOCOL_VERSION))
  const swift = await read("tiller-alerts/ios/Answer.swift")
  const closed = /closed: Set<String> = \[(.*)\]/.exec(swift)?.[1]
  expect(closed?.replaceAll('"', "").split(", ")).toEqual([
    REFUSAL.approvalAnswered,
    REFUSAL.approvalUnknown,
    REFUSAL.turnEnded,
  ])
})

// The bug: a tap on a real alert opens Home, because expo-notifications puts
// the values of a push at another place than the ones of a local alert.
test("a push and an alert of the app itself name the same thread", () => {
  const values = { runner: "studio", thread: "thread-1" }
  const aps = { alert: { title: "tiller" } }
  const push = { type: "push", payload: { ...values, aps } }
  const given = (data: unknown, trigger: unknown) =>
    targetOf({ request: { content: { data }, trigger } })
  expect(given(null, push)).toEqual(values)
  expect(given(values, null)).toEqual(values)
  expect(given({}, null)).toBeNull()
})
