import { expect, test } from "bun:test"

import { machineNumbersView } from "./machine-numbers-view"

const read = (numbers: Parameters<typeof machineNumbersView>[0]) =>
  Object.fromEntries(
    machineNumbersView(numbers).map(({ id, reading }) => [id, reading]),
  )

// The bug: a full disk looks empty, because the bar shows the free share, or
// says "0 GB free" while some MB are left.
test("a machine that is full looks like one with room", () => {
  expect(
    read({
      runs: 6,
      load: { one: 24, five: 3, fifteen: 1, cores: 16 },
      memory: { used: 30 * 1024 ** 3, total: 32 * 1024 ** 3 },
      disk: { free: 420e6, total: 999.9e9 },
    }),
  ).toEqual({
    load: { value: "24.0 of 16 cores", percent: 100, warning: "busy" },
    memory: { value: "30 of 32 GB", percent: 94, warning: "almost full" },
    disk: {
      value: "420 MB free of 1 TB",
      percent: 100,
      warning: "almost full",
    },
  })
  // Under 90% nothing is amber, also when it rounds to 90%.
  expect(
    read({ runs: 0, disk: { free: 101e9, total: 1000e9 } }).disk?.warning,
  ).toBeNull()
})

// The bug: a number that the runner left out shows as 0, so a machine that the
// runner cannot read looks free.
test("a number that the runner left out reads as 0", () => {
  expect(read({ runs: 0 })).toEqual({ load: null, memory: null, disk: null })
})
