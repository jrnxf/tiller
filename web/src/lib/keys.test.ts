import { describe, expect, test } from "bun:test"

import { chordKeyOf, matchesKey } from "./keys"

const map = (letters: Record<string, string>) => ({
  get: (code: string) => letters[code],
})

describe("chordKeyOf", () => {
  // The bug: ⌘⌥A does not turn the "Needs you" filter on with a French Mac
  // keyboard, and AltGr+A (Polish "ą") turns it on while the owner types.
  test("a chord with ⌥ reads the letter of the key in its layout", () => {
    const azerty = map({ KeyQ: "a", KeyA: "q" })
    // A US Mac: ⌥A types "å".
    expect(chordKeyOf({ key: "å", code: "KeyA" }, true, null)).toBe("a")
    // A French Mac: the A key has the code KeyQ.
    expect(chordKeyOf({ key: "æ", code: "KeyQ" }, true, azerty)).toBe("a")
    expect(chordKeyOf({ key: "‡", code: "KeyA" }, true, azerty)).toBe("q")
    // AltGr types a character, so it is no chord.
    const altGr = {
      key: "ą",
      code: "KeyA",
      getModifierState: (key: string) => key === "AltGraph",
    }
    expect(chordKeyOf(altGr, true, null)).toBeNull()
  })
})

describe("matchesKey", () => {
  // The bug: the key of Automations types a character in a text field.
  test("⌘⌥S opens Automations, and ⌥S alone types its character", () => {
    // A US Mac: ⌥S types "ß".
    const press = (mod: boolean) => {
      const event = {
        key: "ß",
        code: "KeyS",
        altKey: true,
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
      }
      // ⌘ on a Mac, Ctrl elsewhere.
      return [
        { ...event, metaKey: mod },
        { ...event, ctrlKey: mod },
      ].some((one) => matchesKey(one as KeyboardEvent, "automations"))
    }
    expect(press(true)).toBe(true)
    expect(press(false)).toBe(false)
  })

  // The bug: ⌥E is a dead key on a US Mac, so the press names no letter.
  test("⌘⌥E settles the thread with a dead key", () => {
    const event = {
      key: "Dead",
      code: "KeyE",
      altKey: true,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
    }
    const presses = [
      { ...event, metaKey: true },
      { ...event, ctrlKey: true },
    ]
    expect(
      presses.some((one) => matchesKey(one as KeyboardEvent, "thread-settle")),
    ).toBe(true)
  })
})
