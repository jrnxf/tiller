import "fake-indexeddb/auto"
import { PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { afterEach, expect, mock, test } from "bun:test"
import { openDB } from "idb"

import * as realShell from "../lib/shell"

import type { SourceInfo } from "@jrnxf/tiller/chat/protocol"

const HOME_URL = "https://home.example.com"
const versions = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION }

const storage = () => {
  const kept = new Map<string, string>()
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
}
const localStorage = storage()

/** What answers at an address. `other`: an answer in place of its own. */
type Machine = {
  id: string
  devices: Set<string>
  other: (path: string) => Response | null
}
const at = new Map<string, Machine>()
const sent: string[] = []
/** The address that gave each bearer, and each request that took one elsewhere. */
const givenBy = new Map<string, string>()
const strayed: string[] = []

function machine(host: string, id: string): Machine {
  const one: Machine = { id, devices: new Set(), other: () => null }
  at.set(`https://${host}`, one)
  return one
}

async function answer(input: string, init: RequestInit = {}) {
  const { origin, pathname } = new URL(input)
  const method = init.method ?? "GET"
  sent.push(`${method} ${origin}${pathname}`)
  const bearer = new Headers(init.headers).get("authorization")
  const device = bearer?.replace("Bearer ", "") ?? ""
  if (bearer !== null && givenBy.get(device) !== origin) {
    strayed.push(`${device} to ${method} ${origin}${pathname}`)
  }
  const one = at.get(origin)
  if (one === undefined) throw new TypeError("Failed to fetch")
  const other = one.other(pathname)
  if (other?.status === 307) {
    // As a browser does: the headers and the body go on to the next address.
    if (init.redirect === "error") throw new TypeError("Failed to fetch")
    return answer(other.headers.get("location") ?? "", init)
  }
  if (other !== null) return other
  if (pathname === "/v1/pair/versions") return Response.json({ versions })
  if (pathname === "/v1/pair/redeem") {
    const credential = `bearer-${crypto.randomUUID()}`
    givenBy.set(credential, origin)
    one.devices.add(credential)
    return Response.json({ id: "device", credential })
  }
  if (!one.devices.has(device)) {
    const code = "signin_required"
    return Response.json({ code, message: "Pair." }, { status: 401 })
  }
  if (pathname === "/v1/info") {
    return Response.json({ kind: "runner", id: one.id, name: one.id, versions })
  }
  if (method === "DELETE") one.devices.delete(device)
  return new Response(null, { status: 204 })
}

// The page of a door. Each test file has a global object of its own.
Object.assign(globalThis, {
  window: {
    localStorage,
    sessionStorage: storage(),
    location: new URL(HOME_URL),
    addEventListener: () => undefined,
    matchMedia: () => ({ matches: false }),
  },
  fetch: answer,
})
void mock.module("../lib/shell", () => ({ ...realShell, atDoor: true }))
const { addMachine, removeMachine } = await import("./machine-pairing")
const { otherMachines } = await import("./other-machines")
const { protocolInfoQuery } = await import("./protocol-source")
const { queryClient } = await import("./queries")
const home: SourceInfo = { kind: "runner", id: "home", name: "home", versions }
queryClient.setQueryData(protocolInfoQuery.queryKey, home)

const add = (host: string) =>
  addMachine(`https://${host}/pair#K7M2-9QXA-P4TB`, "home")
const facts = (id: string) => {
  const one = otherMachines.all().find(({ runner }) => runner === id)
  if (one === undefined) throw new Error(`No machine ${id}.`)
  return one
}
const open = (id: string) => {
  const one = otherMachines.at(`runner:${id}`)
  if (one === null) throw new Error(`${id} is not open.`)
  const { outbox, saved } = one
  if (outbox === null || saved === null) throw new Error(`${id} keeps nothing.`)
  return { ...one, outbox, saved }
}
const until = async (what: () => boolean | Promise<boolean>) => {
  while (!(await what())) await new Promise((r) => setTimeout(r, 5))
}

/** What the device holds: the messages that wait, and the saved copies. */
async function onDevice() {
  const outbox = await openDB("tiller-outbox")
  const rows = (await outbox.getAll("commands")) as { base: string }[]
  outbox.close()
  const saved = await openDB("tiller-saved")
  const copies = [
    ...(await saved.getAllKeys("machines")),
    ...(await saved.getAllKeys("lists")),
  ]
  saved.close()
  return { waiting: rows.map(({ base }) => base), copies }
}

afterEach(async () => {
  for (const one of otherMachines.all()) await removeMachine(one)
  at.clear()
  sent.length = 0
  givenBy.clear()
  strayed.length = 0
})

// The bugs: the page lists the home two times, one machine two times, or gives
// a code or a bearer to the address that a redirect names.
test("a pairing keeps no machine that is the home, is here already, or redirects", async () => {
  const alias = machine("alias.example.com", "home")
  await expect(add("alias.example.com")).rejects.toThrow("another address of")
  expect(alias.devices.size).toBe(0)
  expect(otherMachines.all()).toEqual([])

  machine("build.example.com", "build")
  await add("build.example.com")
  const twin = machine("twin.example.com", "build")
  await expect(add("twin.example.com")).rejects.toThrow("is here already")
  expect(twin.devices.size).toBe(0)

  machine("trap.example.com", "trap")
  const moved = machine("moved.example.com", "moved")
  for (const path of ["/v1/pair/versions", "/v1/pair/redeem", "/v1/info"]) {
    moved.other = (asked) =>
      asked === path
        ? new Response(null, {
            status: 307,
            headers: { location: `https://trap.example.com${path}` },
          })
        : null
    await expect(add("moved.example.com")).rejects.toThrow()
    expect(moved.devices.size).toBe(0)
  }
  expect(sent.filter((one) => one.includes("trap."))).toEqual([])
  expect(strayed).toEqual([])
  expect(otherMachines.all().map(({ origin }) => origin)).toEqual([
    "https://build.example.com",
  ])
})

// The bug: the next owner of the device finds the threads and the messages of
// a machine that this device left. A message that moved with its machine to a
// new address must go too, and a 401 of a proxy must take nothing.
test.each(["removal", "signin_required"])(
  "a %s leaves no copy and no waiting message",
  async (end) => {
    const old = machine("build.example.com", "build")
    await add("build.example.com")
    const info = { kind: "runner" as const, id: "build", name: "b", versions }
    await open("build").saved.saveList(info, [], Date.now())
    const proxy = () => new Response("Sign in.", { status: 401 })
    old.other = proxy
    const { outbox, fetch } = open("build")
    const command = {
      type: "message.send" as const,
      id: crypto.randomUUID(),
      thread: "thread",
      draft: { id: crypto.randomUUID(), text: "Hello" },
      how: "auto" as const,
    }
    const went = await outbox.send({ kind: "command", command }, "build")
    expect(went.state).toBe("waiting")
    expect(await onDevice()).toEqual({
      waiting: ["https://build.example.com"],
      copies: ["https://build.example.com", "build"],
    })

    // Another machine takes the address, and this one comes back at a new one.
    at.delete("https://build.example.com")
    const taker = machine("build.example.com", "taker")
    taker.devices = old.devices
    await fetch("https://build.example.com/v1/info")
    expect(facts("build").replaced).toBe(true)
    const next = machine("new.example.com", "build")
    next.other = (path) => (path.endsWith("/commands") ? proxy() : null)
    await add("new.example.com")
    expect((await onDevice()).waiting).toEqual(["https://new.example.com"])
    await open("build").saved.saveList(info, [], Date.now())

    if (end === "removal") {
      await removeMachine(facts("build"))
      expect(otherMachines.all()).toEqual([])
    } else {
      next.devices.clear()
      await open("build").fetch("https://new.example.com/v1/threads")
      expect(facts("build").signedOut).toBe(true)
      expect(localStorage.getItem("tiller-machines")).not.toContain("bearer")
    }
    await until(async () => (await onDevice()).copies.length === 0)
    expect(await onDevice()).toEqual({ waiting: [], copies: [] })
    // The runner id is a claim: a new address must not get the old bearer.
    expect(strayed).toEqual([])
  },
)
