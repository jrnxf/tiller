import { initialThreadLog } from "@jrnxf/tiller/chat/client"
import { formatCursor, PROTOCOL_VERSION } from "@jrnxf/tiller/chat/protocol"
import { expect, test } from "bun:test"

import { createCopies } from "./copies"
import { readAppLink, readTarget } from "./link"
import { createPairing } from "./pairing"
import {
  join,
  readdirSync,
  readFileSync,
  summary,
  testPhone,
} from "./phone.fixtures"
import { createMachines, NotDeleted, type PairedMachine } from "./store"

import type { Fetch } from "@jrnxf/tiller/chat/client"

const STUDIO = "https://studio.example.com"
const LAPTOP = "https://laptop.example.com"
const CODE = "K7M2-9QXA-P4TB"

const record = (url: string, runner: string): PairedMachine => ({
  url,
  runner,
  name: runner,
  device: `phone-at-${runner}`,
  credential: `bearer-of-${runner}`,
})

/** A phone with these machines, and what goes out of it. */
function phone(
  answer: (request: string) => Response | null,
  kept: (PairedMachine & { from?: string[] })[] = [],
  files = testPhone(),
) {
  const items = new Map(kept.map((one) => [one.runner, JSON.stringify(one)]))
  const sent: string[] = []
  const send: Fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${input}`
    sent.push(request)
    const response = answer(request)
    if (response === null) throw new TypeError("The network request failed.")
    return response
  }
  const vault = {
    all: () => [...items.values()],
    save: (runner: string, value: string) => void items.set(runner, value),
    remove: (runner: string) => void items.delete(runner),
  }
  const forgotten = new Set<string>()
  const machines = createMachines({
    vault,
    send,
    copies: createCopies(files.start()),
    forget: async (runner) => void forgotten.add(runner),
  })
  const pairing = createPairing({ machines, send, phoneName: "iPhone" })
  return { items, sent, forgotten, machines, pairing }
}

async function until(isSo: () => Promise<boolean>) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await isSo()) return
    await Bun.sleep(10)
  }
  throw new Error("It did not come.")
}

const versions = () =>
  Response.json({ versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION } })
const infoOf = (runner: string) =>
  Response.json({
    kind: "runner",
    id: runner,
    name: runner,
    versions: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
  })
const signedOut = () =>
  Response.json({ code: "signin_required", message: "" }, { status: 401 })

// The bug: the owner removes this phone on the machine, and each stream of the
// phone asks again with the dead credential for as long as the app is open.
test("a 401 clears the credential of that machine, and it gets no request more", async () => {
  const { items, sent, forgotten, machines } = phone(
    (request) => (request.includes(STUDIO) ? signedOut() : Response.json([])),
    [record(STUDIO, "studio"), record(LAPTOP, "laptop")],
  )
  const studio = machines.open().find(({ url }) => url === STUDIO)
  await studio?.fetch(`${STUDIO}/v1/threads`)
  expect((await studio?.fetch(`${STUDIO}/v1/threads`))?.status).toBe(401)
  expect(sent).toEqual([`GET ${STUDIO}/v1/threads`])
  expect(items.get("studio")).not.toContain("bearer-of-studio")
  expect(machines.open().map(({ runner }) => runner)).toEqual(["laptop"])
  expect(machines.all().map(({ signedOut: out }) => out)).toEqual([false, true])
  // The web pages of a machine keep the credential too.
  expect([...forgotten]).toEqual(["studio"])
  machines.setAlerts("laptop", false)
  expect([...forgotten]).toEqual(["studio"])
  await machines.drop("laptop")
  expect([...forgotten]).toEqual(["studio", "laptop"])
})

const message = (runner: string) => ({
  kind: "command" as const,
  command: {
    type: "message.send" as const,
    id: crypto.randomUUID(),
    thread: "00000000-0000-4000-8000-000000000001",
    draft: { id: crypto.randomUUID(), text: `Words for ${runner}` },
    how: "auto" as const,
  },
})
const info = { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION }

// The bug: a phone that its owner removed on the machine still holds the words
// of its threads, or another machine loses the messages that wait for it.
test("a 401 clears the copy and the outbox of that machine only", async () => {
  const files = testPhone()
  const { machines } = phone(
    (request) => (request.includes(STUDIO) ? signedOut() : null),
    [record(STUDIO, "studio"), record(LAPTOP, "laptop")],
    files,
  )
  const [studio, laptop] = ["studio", "laptop"].map((name) =>
    machines.open().find(({ runner }) => runner === name),
  )
  if (studio === undefined || laptop === undefined) throw new Error("Not open.")
  const thread = "00000000-0000-4000-8000-000000000001"
  const logOf = (name: string) => ({
    ...initialThreadLog(),
    cursor: formatCursor({ log: "log-1", seq: 1 }),
    entries: [
      {
        seq: 1,
        at: 1,
        turn: null,
        event: { type: "user.message" as const, text: `Log of ${name}` },
      },
    ],
  })
  for (const one of [studio, laptop]) {
    await one.saved.saveList(
      { kind: "runner", id: one.runner, name: one.runner, versions: info },
      [summary({ id: thread })],
      1,
    )
    const copy = one.saved.follow(thread)
    copy.keep(logOf(one.runner), 1)
    copy.stop()
    one.facts.keep(`Facts of ${one.runner}`)
    await until(async () => (await one.saved.read(thread)) !== null)
  }
  void laptop.outbox.send(message("laptop"), "laptop")
  await studio.outbox.send(message("studio"), "studio").catch(() => undefined)
  await studio.fetch(`${STUDIO}/v1/threads`)

  const holds = (text: string) => isOnDisk(files, text)
  expect(holds("Log of laptop")).toBe(true)
  await until(async () =>
    ["Log of studio", "Words for studio", "Facts of studio"].every(
      (text) => !holds(text),
    ),
  )

  // What a restart of the app finds.
  const copies = createCopies(files.start())
  const fetch: Fetch = () => Promise.reject(new TypeError("Off."))
  const read = async (url: string) => {
    const { outbox, saved, facts } = copies.open({
      url,
      fetch,
      onSignedOut: () => undefined,
    })
    await outbox.ready
    return [
      outbox.snapshot().rows.length,
      (await saved.read(thread)) !== null,
      facts.read(),
    ]
  }
  await until(async () => (await read(STUDIO)).join() === "0,false,")
  expect(await read(LAPTOP)).toEqual([1, true, "Facts of laptop"])
})

/** A file of the phone has the text, also in a part that SQLite does not use. */
const isOnDisk = (files: ReturnType<typeof testPhone>, text: string) =>
  readdirSync(files.dir).some((file) =>
    readFileSync(join(files.dir, file)).includes(text),
  )

// The bug: the disk refuses the delete, the machine leaves the list, and its
// words stay on the phone with nothing that clears them later.
test("a removed machine stays in the list until its words are gone", async () => {
  const files = testPhone()
  const { machines } = phone(() => null, [record(STUDIO, "studio")], files)
  const [studio] = machines.open()
  if (studio === undefined) throw new Error("Not open.")
  void studio.outbox.send(message("studio"), "studio")
  await studio.outbox.ready
  studio.facts.keep("Facts of studio")
  {
    using _ = files.fail("write")
    expect(
      await machines.drop("studio").catch((error) => error),
    ).toBeInstanceOf(NotDeleted)
  }
  expect(machines.open()).toEqual([])
  expect(machines.all().map(({ signedOut: out }) => out)).toEqual([true])

  await machines.drop("studio")
  expect(machines.all()).toEqual([])
  expect(isOnDisk(files, "Words for studio")).toBe(false)
  expect(isOnDisk(files, "Facts of studio")).toBe(false)
}, 20_000)

// The bug: the machine has a new address and its messages still move there. A
// 401 then clears the new address only.
test("a 401 clears the messages at the old address of that machine too", async () => {
  const files = testPhone()
  const before = createCopies(files.start()).open({
    url: LAPTOP,
    fetch: () => Promise.reject(new TypeError("Off.")),
    onSignedOut: () => undefined,
  })
  void before.outbox.send(message("studio"), "studio")
  await before.outbox.ready
  before.outbox.close()
  expect(isOnDisk(files, "Words for studio")).toBe(true)

  // The disk refuses the move, so the messages are at the old address.
  using _ = files.fail("write", 1)
  const { machines } = phone(
    signedOut,
    [{ ...record(STUDIO, "studio"), from: [LAPTOP] }],
    files,
  )
  await machines.open()[0]?.fetch(`${STUDIO}/v1/threads`)
  await until(async () => !isOnDisk(files, "Words for studio"))
})

// The bug: the machine had no message, so nothing emptied the write-ahead log,
// and the names of its projects stayed in it.
test("a removed machine leaves the names of its projects in no file", async () => {
  const files = testPhone()
  const { machines } = phone(() => null, [record(STUDIO, "studio")], files)
  machines.open()[0]?.facts.keep("Facts of studio")
  expect(isOnDisk(files, "Facts of studio")).toBe(true)
  await machines.drop("studio")
  expect(isOnDisk(files, "Facts of studio")).toBe(false)
})

// The bug: a message for the older machine at an address goes to the new one.
test("a phone pairs with no machine while the messages of the old one stay", async () => {
  const files = testPhone()
  const { machines, items, sent, pairing } = phone(
    (request) => {
      if (request.endsWith("/v1/pair/versions")) {
        return Response.json({ versions: info })
      }
      if (request.endsWith("/v1/pair/redeem")) {
        return Response.json({ id: "phone-1", credential: "bearer-1" })
      }
      return request.startsWith("DELETE")
        ? new Response(null, { status: 204 })
        : infoOf("laptop")
    },
    [],
    files,
  )
  const old = createCopies(files.start()).open({
    url: STUDIO,
    fetch: () => Promise.reject(new TypeError("Off.")),
    onSignedOut: () => undefined,
  })
  void old.outbox.send(message("studio"), "studio")
  await old.outbox.ready
  old.outbox.close()
  {
    using _ = files.fail("write")
    expect(await pairing.pair({ origin: STUDIO, code: CODE })).toMatchObject({
      ok: false,
      problem: { why: "old-messages" },
    })
  }
  expect(items.size).toBe(0)
  expect(machines.open()).toEqual([])
  expect(sent.at(-1)).toBe(`DELETE ${STUDIO}/v1/devices/current`)
}, 15_000)

// The bug: the camera reports one code twice, the second redeem fails, and the
// screen says that a pairing that works did not work.
test("a code goes out one time, also when a scan fires twice", async () => {
  let isOn = false
  const { sent, pairing } = phone((request) => {
    if (!isOn) return null
    if (request.endsWith("/v1/pair/versions")) return versions()
    return Response.json(
      { code: "pairing_invalid", message: "" },
      { status: 400 },
    )
  })
  const target = { origin: STUDIO, code: CODE }
  const off = await pairing.pair(target)
  expect(off).toMatchObject({ problem: { why: "off" } })
  // The code did not go out, so the same code can try again.
  isOn = true
  const twice = [
    pairing.pair(target),
    pairing.pair({ origin: STUDIO, code: "k7m29qxap4tb" }),
  ]
  for (const answer of await Promise.all(twice)) {
    expect(answer).toMatchObject({ problem: { why: "code" } })
  }
  await pairing.pair(target)
  expect(sent.filter((one) => one.startsWith("POST"))).toHaveLength(1)
})

// The bug: the owner removes this phone on the machine and pairs again from the
// same QR code. The app says that it worked, and nothing is paired.
test("a code that worked goes out again when the pairing is gone", async () => {
  let isRemoved = false
  const { sent, machines, pairing } = phone((request) => {
    if (request.endsWith("/v1/pair/versions")) return versions()
    if (request.endsWith("/v1/pair/redeem")) {
      return isRemoved
        ? Response.json(
            { code: "pairing_invalid", message: "" },
            { status: 400 },
          )
        : Response.json({ id: "phone-1", credential: "bearer-1" })
    }
    return isRemoved ? signedOut() : infoOf("studio")
  })
  const target = { origin: STUDIO, code: CODE }
  expect(await pairing.pair(target)).toMatchObject({ ok: true })
  expect(await pairing.pair(target)).toMatchObject({ ok: true })
  expect(sent.filter((one) => one.startsWith("POST"))).toHaveLength(1)
  isRemoved = true
  await machines.open()[0]?.fetch(`${STUDIO}/v1/threads`)
  expect(await pairing.pair(target)).toMatchObject({ problem: { why: "code" } })
})

// The bug: a link from a message sends the code to an address that the owner
// did not read, or in clear text.
test("a link gives only an https address, the one that the owner reads", () => {
  const good = { origin: STUDIO, code: CODE }
  expect(readTarget(`${STUDIO}/pair#${CODE}`)).toEqual(good)
  expect(readTarget(`http://studio.example.com/pair#${CODE}`)).toBeNull()
  expect(readAppLink("studio.example.com", CODE)).toEqual(good)
  for (const at of [
    "studio.example.com@evil.example.com",
    "studio.example.com/x",
    "http://studio.example.com",
  ]) {
    expect(readAppLink(at, CODE)).toBeNull()
  }
})
