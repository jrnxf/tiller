import {
  applePushSubscribeSchema,
  liveStartSchema,
  PROTOCOL_VERSION,
  REFUSAL,
} from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { targetOf } from "../alerts/target"
import { createAlerts, type Permission } from "./alerts"
import { createCopies } from "./copies"
import { testPhone } from "./phone.fixtures"
import { createMachines } from "./store"

const TOKEN = "ab".repeat(32)
const tick = () => Bun.sleep(5)

/** A phone with the machines studio and laptop, and what each one holds. */
function phone() {
  const items = new Map<string, string>()
  const held = new Map<string, { token: string; key: string }>()
  /** The token that starts a Live Activity, at each machine that has it. */
  const live = new Map<string, string>()
  /** The activity that each machine holds open. */
  const open = new Map<string, string>()
  /** The word of the phone that an activity is lost, as each machine got it. */
  const lost: string[] = []
  const off = new Set<string>()
  const says = {
    permission: "on" as Permission,
    token: TOKEN,
    start: null as string | null,
    liveChecks: 0,
    questions: 0,
    /** A runner of before does not know the field `lost`. */
    isOldRunner: false,
    saidLostAt: null as number | null,
  }
  /** It does what the phone asks, and its answer does not arrive. */
  const mute = new Set<string>()
  const files = testPhone()
  const start = () => {
    const machines = createMachines({
      copies: createCopies(files.start()),
      vault: {
        all: () => [...items.values()],
        save: (runner, value) => void items.set(runner, value),
        remove: (runner) => void items.delete(runner),
      },
      forget: async () => undefined,
      send: async (input, init) => {
        const { hostname, pathname } = new URL(input)
        const runner = hostname.split(".")[0] ?? ""
        if (off.has(runner)) throw new TypeError("The network request failed.")
        if (pathname === "/v1/info") return Response.json({ id: runner })
        if (pathname === "/v1/push/live") {
          if (init?.method === "DELETE") live.delete(runner)
          else {
            const body: unknown = JSON.parse(String(init?.body))
            const start = liveStartSchema.parse(body)
            live.set(runner, start.token)
            if (start.lost !== undefined) {
              lost.push(`${runner}: ${start.lost}`)
              if (!says.isOldRunner) open.set(runner, `${start.lost}-next`)
            }
          }
        } else if (init?.method === "DELETE") held.delete(runner)
        else {
          const body: unknown = JSON.parse(String(init?.body))
          held.set(runner, applePushSubscribeSchema.parse(body))
        }
        if (mute.has(runner)) throw new TypeError("The network request failed.")
        return Response.json({
          publicKey: "key",
          subscription: null,
          apple: { ready: true, subscription: null },
          live: { activity: open.get(runner) ?? null },
          lastPushAt: null,
        })
      },
    })
    const alerts = createAlerts({
      machines,
      againMs: 1,
      onItsWayMs: 1,
      live: {
        start: async () => ({ isOn: true, token: says.start }),
        check: async () => void says.liveChecks++,
        // A new install: no activity is here, and the phone remembers none.
        trace: async () => ({
          isHere: false,
          seenAt: null,
          isSwiped: false,
          isUpdated: false,
          saidLostAt: says.saidLostAt,
          bootedAt: 1,
        }),
        noteSwiped: async () => undefined,
        noteLost: async () => void (says.saidLostAt = 2),
      },
      phone: {
        permission: async () => says.permission,
        async request() {
          says.questions++
          await tick()
          return (says.permission = "on")
        },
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
  return { held, live, open, lost, off, mute, says, start, machines, alerts }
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

// The bug: the machine takes the alerts, its answer gets lost, and the owner
// turns the switch off again. The app thinks that the machine heard nothing.
test("a switch off goes to a machine whose last answer got lost", async () => {
  const { held, mute, machines, alerts } = phone()
  machines.setAlerts("studio", false)
  alerts.check()
  await tick()
  mute.add("studio")
  machines.setAlerts("studio", true)
  await tick()
  expect(held.has("studio")).toBe(true)
  machines.setAlerts("studio", false)
  mute.delete("studio")
  await tick()
  expect(held.has("studio")).toBe(false)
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
  await machines.drop("laptop")
  expect(says.liveChecks).toBe(checks + 1)
})

// The bugs: I install the app again, and the Lock Screen stays empty for hours.
// Or iOS shows no activity on this phone, and the app asks a machine for a new
// one again and again, also one that does not know the word.
test("a machine hears one time that its activity is lost", async () => {
  for (const isOldRunner of [false, true]) {
    const { lost, open, says, alerts, start } = phone()
    says.start = "ef".repeat(64)
    says.isOldRunner = isOldRunner
    open.set("studio", "a")
    alerts.check()
    await Bun.sleep(30)
    alerts.check()
    await Bun.sleep(30)
    expect(lost).toEqual(["studio: a"])
    if (isOldRunner) continue
    // The next one does not come either, and the app starts again.
    expect(open.get("studio")).toBe("a-next")
    start().alerts.check()
    await Bun.sleep(30)
    expect(lost).toEqual(["studio: a"])
  }
})

// The bug: I install the app again, each Mac is still there with its alerts on,
// and no alert and no activity comes, because nothing asks iOS again.
test("a new install asks iOS again when a machine has its alerts on", async () => {
  const { held, says, machines, alerts } = phone()
  says.permission = "ask"
  machines.setAlerts("studio", false)
  // A link can open the app on a pairing, so a check alone never asks.
  alerts.check()
  await tick()
  expect(says.questions).toBe(0)
  void alerts.askAgain()
  void alerts.askAgain()
  await tick()
  await tick()
  expect([...held.keys()]).toEqual(["laptop"])
  // With two questions at once, iOS answers one of them "ask", and the app
  // then takes this phone off the machine.
  expect(says.questions).toBe(1)
  says.permission = "ask"
  machines.setAlerts("laptop", false)
  alerts.check()
  await alerts.askAgain()
  await tick()
  expect(alerts.state().permission).toBe("ask")
  expect(says.questions).toBe(1)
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
