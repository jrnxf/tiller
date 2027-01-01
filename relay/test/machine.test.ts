// The one rule of a machine that needs 90 days, so the runtime of Cloudflare
// cannot show it. The object runs here with a clock and a storage of the test.
import { afterEach, expect, mock, setSystemTime, test } from "bun:test"
import { join } from "node:path"

const DAY_MS = 24 * 60 * 60 * 1000
const START = Date.UTC(2026, 0, 1)

afterEach(() => {
  setSystemTime()
})

type MachineClass = new (
  ctx: unknown,
  env: unknown,
) => {
  sync(call: object, tokens: object, mayMake: boolean): Promise<unknown>
  alarm(): Promise<void>
}

async function openMachine() {
  void mock.module("cloudflare:workers", () => ({
    DurableObject: class {
      constructor(
        readonly ctx: unknown,
        readonly env: unknown,
      ) {}
    },
  }))
  // By its path, because its types are the ones of the other runtime.
  const { Machine } = (await import(
    join(import.meta.dir, "../src/machine.ts")
  )) as { Machine: MachineClass }
  const rows = new Map<string, unknown>()
  let alarm: number | null = null
  const storage = {
    kv: {
      get: (key: string) => structuredClone(rows.get(key)),
      put: (key: string, value: unknown) => rows.set(key, value),
    },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => {
      alarm = at
    },
    deleteAll: async () => rows.clear(),
  }
  const machine = new Machine({ storage }, {})
  return {
    rows,
    list: (day: number) => {
      const time = START + day * DAY_MS
      setSystemTime(time)
      const tokens = { slot: { token: "ab", environment: "sandbox" } }
      return machine.sync({ id: "id", time }, tokens, true)
    },
    /** Lets the time go to the next alarm. Gives the day of it. */
    async ring() {
      if (alarm === null) return null
      const at = alarm
      alarm = null
      setSystemTime(at)
      await machine.alarm()
      return (at - START) / DAY_MS
    },
  }
}

// The bug: the relay keeps the phones of a runner that is gone for ever, and
// the text of the switch says 90 days.
test("the phones of a runner go 90 days after its last list, and not before", async () => {
  const machine = await openMachine()
  await machine.list(0)
  await machine.list(60)
  expect(await machine.ring()).toBe(90)
  expect(machine.rows.size).toBe(1)
  expect(await machine.ring()).toBe(150)
  expect(machine.rows.size).toBe(0)
  expect(await machine.ring()).toBeNull()
})
