import { expect, test } from "bun:test"

import { bounded, parseMeminfo, parseVmStat } from "./machine"

// The bug: a healthy Mac looks full, because its file cache counts as used.
// The lines are those that `vm_stat.c` of Apple prints. The values are made up.
test("the file cache of a Mac counts as memory in use", () => {
  const lines = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                                 5000.",
    "Pages active:                             400000.",
    "Pages inactive:                           390000.",
    "Pages speculative:                         10000.",
    "Pages wired down:                         120000.",
    "Pages purgeable:                           20000.",
    "File-backed pages:                        500000.",
    "Anonymous pages:                          300000.",
    "Pages stored in compressor:               260000.",
    "Pages occupied by compressor:             100000.",
  ]
  expect(parseVmStat(lines.join("\n"))).toBe(500_000 * 16_384)
  // A macOS that renames a line gives no number, not a number that is too low.
  expect(parseVmStat(lines.slice(0, -1).join("\n"))).toBeNull()
})

// The bug: a machine whose kernel gives no MemAvailable looks full or empty.
test("a missing line of /proc/meminfo reads as 0", () => {
  const total = "MemTotal:       16777216 kB\n"
  const free = "MemFree:         5821252 kB\n"
  expect(parseMeminfo(`${total}${free}MemAvailable:   12547678 kB\n`)).toEqual({
    used: 4_229_538 * 1024,
    total: 16_777_216 * 1024,
  })
  expect(parseMeminfo(`${total}${free}`)).toBeNull()
})

// The bug: a dead network disk keeps the card waiting, and each look at the
// card takes one more thread of the pool until the runner reads no file.
test("a read that hangs holds the answer, or starts again for each call", async () => {
  let reads = 0
  const hung = Promise.withResolvers<number>()
  const read = bounded(() => {
    reads += 1
    return hung.promise
  }, 10)
  expect(await read()).toBeUndefined()
  expect(await read()).toBeUndefined()
  expect(reads).toBe(1)

  hung.resolve(7)
  await hung.promise
  await Bun.sleep(0)
  expect(await read()).toBe(7)
  expect(reads).toBe(2)
})
