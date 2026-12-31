import { expect, test } from "bun:test"

import { colors } from "./tokens"

// The bug: a color of the app changes, and the widget keeps the old one,
// because Swift has its own copy.
test("the widget has the colors of the app", async () => {
  const swift = await Bun.file(
    new URL("../../targets/widget/Tone.swift", import.meta.url),
  ).text()
  const tones = [
    ...swift.matchAll(/static let (\w+) = Tone\("(\S+)", "(\S+)"\)/g),
  ].map(([, name, light, dark]) => [name, [light, dark]])
  expect(tones.length).toBeGreaterThan(0)
  expect(colors).toMatchObject(Object.fromEntries(tones))
})
