import { expect, test } from "bun:test"

import { formatBytes } from "./message"

// Bug: the line of an attached file gives the model a wrong size.
test("a size at the edge of a unit reads as another size", () => {
  const KIB = 1024
  expect(
    [0, 1023, KIB, 1.5 * KIB, 3.4 * KIB ** 2, 12 * KIB ** 2, KIB ** 3].map(
      formatBytes,
    ),
  ).toEqual(["0 B", "1023 B", "1 KiB", "1.5 KiB", "3.4 MiB", "12 MiB", "1 GiB"])
})
