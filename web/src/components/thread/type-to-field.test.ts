import { expect, test } from "bun:test"

import { typesText } from "./type-to-field"

const press = (key: string, more: object = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  isComposing: false,
  ...more,
})

// The bug: a press that is no text takes the focus from the page (⌘C of a
// selected answer, Alt+F of a menu, Space that scrolls), or a character that
// needs ⌥ or AltGr gets lost.
test("only a press that types text goes to the field", () => {
  const altGr = { getModifierState: (key: string) => key === "AltGraph" }
  const cases: [string, object, boolean, boolean][] = [
    // key, modifiers, on a Mac, elsewhere
    ["s", {}, true, true],
    ["Dead", {}, true, true],
    ["Process", {}, true, true],
    [" ", {}, false, false],
    ["Enter", {}, false, false],
    ["c", { metaKey: true }, false, false],
    ["c", { ctrlKey: true }, false, false],
    ["v", { metaKey: true }, true, false],
    ["v", { ctrlKey: true }, false, true],
    ["å", { altKey: true }, true, false],
    ["f", { altKey: true }, true, false],
    ["@", { ctrlKey: true, altKey: true, ...altGr }, true, true],
  ]
  for (const [key, more, mac, other] of cases) {
    const got = [
      typesText(press(key, more), true),
      typesText(press(key, more), false),
    ]
    expect({ key, more, got }).toEqual({ key, more, got: [mac, other] })
  }
})
