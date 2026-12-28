import "fake-indexeddb/auto"
import { expect, test } from "bun:test"

import { type Command, type Draft } from "../../protocol"
import { openOutbox, type OutboxBody, type OutboxRow } from "./outbox"

const until = async (what: () => boolean) => {
  while (!what()) await new Promise((resolve) => setTimeout(resolve, 5))
}

/**
 * A machine that keeps its answers by the id of the command, as the runner
 * does. `turns` holds the text of each message that had an effect.
 */
function machineOf(name: string) {
  const answers = new Map<string, unknown>()
  const machine = {
    base: `https://${name}.example.com`,
    turns: [] as string[],
    on: true,
    /** The next answers that get lost on the way back. */
    lost: 0,
    /** Holds each command at the door until it resolves. */
    door: Promise.resolve(),
    async fetch(input: string, init?: RequestInit): Promise<Response> {
      if (!machine.on) throw new TypeError("Failed to fetch")
      if (input.endsWith("/v1/info")) {
        const versions = { min: 1, max: 1 }
        return Response.json({ kind: "runner", id: name, name, versions })
      }
      const command = JSON.parse(String(init?.body)) as Command & {
        draft: Draft
      }
      await machine.door
      if (!answers.has(command.id)) {
        machine.turns.push(command.draft.text)
        answers.set(command.id, { command: command.id, state: "accepted" })
      }
      if (machine.lost > 0) {
        machine.lost -= 1
        throw new TypeError("Failed to fetch")
      }
      return Response.json(answers.get(command.id))
    },
  }
  return machine
}

const message = (text: string, thread: string): OutboxBody => ({
  kind: "command",
  command: {
    type: "message.send",
    id: crypto.randomUUID(),
    thread,
    draft: { id: crypto.randomUUID(), text },
    how: "auto",
  },
})

const idOf = (rows: readonly OutboxRow[], text: string) =>
  rows.find(
    ({ body }) =>
      body.kind === "command" &&
      body.command.type === "message.send" &&
      body.command.draft.text === text,
  )?.id ?? ""

test("my message arrived two times", async () => {
  const mac = machineOf("twice")
  const pages = [openOutbox(mac), openOutbox(mac)]
  const [page] = pages
  if (page === undefined) return

  // The machine takes it, and its answer gets lost. Then both pages send it.
  mac.lost = 2
  await page.send(message("ship it", "one"), "twice")
  await until(() => mac.turns.length > 0)
  for (const one of pages) one.wake()
  await until(() => mac.lost === 0)
  for (const one of pages) one.wake()
  await until(() => page.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["ship it"])
  for (const one of pages) one.close()
})

test("my second message arrived before the first", async () => {
  const mac = machineOf("order")
  mac.on = false
  const page = openOutbox(mac)
  for (const text of ["first", "second", "third"]) {
    expect(await page.send(message(text, "one"), "order")).toEqual({
      state: "waiting",
    })
  }
  page.close()

  // A new page, and the machine is back. The first answer gets lost.
  mac.on = true
  mac.lost = 1
  const next = openOutbox(mac)
  await next.ready
  expect(next.snapshot().rows).toHaveLength(3)
  await until(() => mac.turns.length > 0)
  await next.send(message("fourth", "one"), "order")
  next.wake()
  await until(() => next.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["first", "second", "third", "fourth"])
  next.close()
})

test("a message that I took back still started a turn", async () => {
  const mac = machineOf("back")
  mac.on = false
  const page = openOutbox(mac)
  await page.send(message("delete it all", "one"), "back")
  await page.send(message("wait for me", "one"), "back")
  const { rows } = page.snapshot()
  expect(await page.takeBack(idOf(rows, "delete it all"))).toBe(true)

  // The other one is on its way, so the app must not say that it is not.
  let open = () => {}
  mac.door = new Promise((resolve) => (open = resolve))
  mac.on = true
  page.wake()
  await until(() => page.snapshot().rows[0]?.starts === 1)
  expect(await page.takeBack(idOf(rows, "wait for me"))).toBe(false)
  open()
  await until(() => page.snapshot().rows.length === 0)
  expect(mac.turns).toEqual(["wait for me"])
  page.close()
})
